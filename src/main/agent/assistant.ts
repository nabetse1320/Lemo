import Anthropic from "@anthropic-ai/sdk";
import type { AssistantEvent, CharacterState, Settings } from "../../shared/types";
import type { IComputer, ToolOutput } from "../computer/types";
import { READ_ONLY_ACTIONS } from "../computer/types";
import type { Credentials, EngineDeps, IAssistant } from "../providers/types";
import { SYSTEM_PROMPT } from "./prompt";

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaMessage = Anthropic.Beta.BetaMessage;
type BetaToolUseBlock = Anthropic.Beta.BetaToolUseBlock;
type BetaToolUseBlockParam = Anthropic.Beta.BetaToolUseBlockParam;
type BetaToolResultBlockParam = Anthropic.Beta.BetaToolResultBlockParam;

const DEFAULT_MODEL = "claude-opus-5-5";
const MAX_ITERATIONS = 80;
const MAX_TOOL_IMAGES_IN_HISTORY = 30;
const APPROVAL_GOAL_MAX = 140;
const SCREENSHOT_DELAY_MS = 600;
const SCREENSHOT_ACTIONS = new Set(["screenshot", "zoom"]);

const STOPPED_BY_USER = "Detenido por el usuario.";
const NOT_EXECUTED = "No ejecutado.";
const UNKNOWN_TOOL = "Herramienta desconocida.";
const EARLIER_FAILED = "Not executed: an earlier computer action in this turn failed.";
const DENIED =
  "El usuario no dio permiso para controlar el mouse y el teclado. Pregúntale qué prefiere o explícale cómo hacerlo él mismo.";
const NO_CREDENTIALS =
  "No encontré credenciales. Abre Ajustes (⚙) y pega tu clave de API de Anthropic, o ejecuta `ant auth login`.";

export class Assistant implements IAssistant {
  private messages: BetaMessageParam[] = [];
  private client: Anthropic | null = null;
  private clientKey: string | undefined = undefined;
  private abort: AbortController | null = null;
  private _busy = false;

  // Estado por petición (send).
  private approved = false;
  private workingStarted = false;
  private lastProgress = "";
  private requestText = "";
  private visibleTurns: string[] = [];
  private talking = false;

  constructor(private readonly deps: EngineDeps) {}

  get busy(): boolean {
    return this._busy;
  }

  /** Nunca lanza: los problemas se notifican con emit({type:"error"}). */
  async send(text: string): Promise<void> {
    if (this._busy) {
      this.deps.emit({
        type: "error",
        message: "Estoy terminando otra tarea; pulsa detener o espera un momento.",
      });
      return;
    }

    // Antes de marcar la petición como activa: reset() llama a stop().
    if (countToolImages(this.messages) > MAX_TOOL_IMAGES_IN_HISTORY) {
      this.reset("La conversación tenía muchas capturas; empecé una nueva para seguir rápido.");
    }

    this._busy = true;
    const abort = new AbortController();
    this.abort = abort;
    this.approved = false;
    this.workingStarted = false;
    this.lastProgress = "";
    this.requestText = text;
    this.visibleTurns = [];
    this.talking = false;

    let history: BetaMessageParam[] | null = null;
    try {
      const settings = this.deps.getSettings();
      const model = settings.providers.anthropic.model || DEFAULT_MODEL;
      const client = await this.getClient();
      if (!client) return;

      // Se captura la referencia: si reset() se llama durante la petición,
      // esta lista queda desconectada y no contamina la nueva conversación.
      history = this.messages;
      history.push({ role: "user", content: text });
      this.setState("thinking");

      await this.runLoop(client, settings, model, history, abort.signal);
    } catch (err) {
      if (!abort.signal.aborted) {
        this.deps.emit({ type: "error", message: describeError(err) });
        this.setState("error");
      }
    } finally {
      const stopped = abort.signal.aborted;
      if (history) {
        // Mantiene el historial válido: cada tool_use debe tener su tool_result.
        this.closeDanglingToolUses(history, stopped ? STOPPED_BY_USER : NOT_EXECUTED);
      }
      const joined = this.visibleTurns.filter((t) => t.length > 0).join("\n\n").trim();
      this.deps.emit({
        type: "message_done",
        text: stopped ? `${joined} (detenido)`.trim() : joined,
      });
      this.setState("idle");
      if (this.workingStarted) {
        try {
          this.deps.onWorkingChange?.(false);
        } catch {
          // El callback de UI no debe romper el asistente.
        }
      }
      if (this.abort === abort) this.abort = null;
      this._busy = false;
    }
  }

  /** Aborta la petición en curso. El cierre del historial ocurre en el finally de send(). */
  stop(): void {
    const abort = this.abort;
    if (abort && !abort.signal.aborted) abort.abort();
  }

  reset(reason = "Conversación reiniciada."): void {
    this.stop();
    // Se reemplaza el array (no se vacía) para que una petición en curso no escriba en la nueva conversación.
    this.messages = [];
    this.deps.emit({ type: "conversation_reset", reason });
  }

  // ---------------------------------------------------------------------------

  private async getClient(): Promise<Anthropic | null> {
    let creds: Credentials;
    try {
      creds = await this.deps.getCredentials("anthropic");
    } catch (err) {
      // Mensaje en español del proveedor de credenciales (p. ej. falta la clave).
      this.deps.emit({ type: "error", message: errorMessage(err) });
      this.setState("error");
      return null;
    }

    try {
      if (!this.client || this.clientKey !== creds.apiKey) {
        this.client = new Anthropic(creds.apiKey ? { apiKey: creds.apiKey } : {});
        this.clientKey = creds.apiKey;
      }
      return this.client;
    } catch {
      this.client = null;
      this.deps.emit({ type: "error", message: NO_CREDENTIALS });
      this.setState("error");
      return null;
    }
  }

  private async runLoop(
    client: Anthropic,
    settings: Settings,
    model: string,
    history: BetaMessageParam[],
    signal: AbortSignal,
  ): Promise<void> {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      if (signal.aborted) return;

      const msg = await this.streamTurn(client, settings, model, history, signal);
      // Se añade tal cual llega (incluidos bloques de thinking): el historial es append-only.
      history.push({ role: "assistant", content: msg.content });
      if (signal.aborted) return;

      let turnText = "";
      for (const block of msg.content) {
        if (block.type === "text") turnText += block.text;
      }
      if (turnText.trim()) this.visibleTurns.push(turnText.trim());

      switch (msg.stop_reason) {
        case "refusal": {
          const explanation = msg.stop_details?.explanation;
          this.deps.emit({
            type: "error",
            message: explanation ? `No puedo ayudar con eso. ${explanation}` : "No puedo ayudar con eso.",
          });
          this.setState("error");
          return;
        }
        case "pause_turn":
          continue;
        case "max_tokens":
          this.visibleTurns.push("(respuesta cortada)");
          return;
        default:
          break;
      }

      const toolUses: BetaToolUseBlock[] = [];
      for (const block of msg.content) {
        if (block.type === "tool_use") toolUses.push(block);
      }
      if (toolUses.length === 0) return;

      const results = await this.runToolUses(toolUses, settings, signal);
      // Se envían todos los resultados juntos, también si se detuvo a mitad del lote.
      history.push({ role: "user", content: results });
      if (signal.aborted) return;
      this.setState("thinking");
    }

    this.deps.emit({ type: "error", message: "Llegué al límite de pasos para esta tarea." });
    this.setState("error");
  }

  private async streamTurn(
    client: Anthropic,
    settings: Settings,
    model: string,
    history: BetaMessageParam[],
    signal: AbortSignal,
  ): Promise<BetaMessage> {
    const isHaiku = model.startsWith("claude-haiku");

    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: 32000,
        ...(isHaiku
          ? {}
          : {
              betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"] as Anthropic.Beta.AnthropicBeta[],
              fallbacks: "default" as const,
            }),
        thinking: isHaiku
          ? { type: "adaptive" as const }
          : { type: "adaptive" as const, display: "updates" as const },
        output_config: { effort: settings.effort },
        system: SYSTEM_PROMPT,
        tools: [{ type: "computer_toolset_20260801", cache_control: { type: "ephemeral" } }],
        messages: history,
        cache_control: { type: "ephemeral" },
      },
      { signal },
    );

    stream.on("text", (delta: string) => {
      if (!this.talking) {
        this.talking = true;
        this.setState("talking");
      }
      this.deps.emit({ type: "text_delta", text: delta });
    });

    stream.on("contentBlock", (block) => {
      this.talking = false;
      if (block.type === "thinking") {
        const note = block.thinking.trim();
        if (note) {
          this.lastProgress = note;
          this.deps.emit({ type: "progress", text: note });
        }
      }
    });

    return stream.finalMessage();
  }

  /** Ejecuta los tool_use en orden y devuelve un tool_result por cada uno. */
  private async runToolUses(
    toolUses: BetaToolUseBlock[],
    settings: Settings,
    signal: AbortSignal,
  ): Promise<BetaToolResultBlockParam[]> {
    const computer = this.deps.computer;
    const results: BetaToolResultBlockParam[] = [];
    let failed = false;
    let ranAction = false;
    let lastExecuted: string | null = null;

    for (const block of toolUses) {
      const input: Record<string, unknown> = isRecord(block.input) ? block.input : {};
      let content: ToolOutput;
      let isError = false;

      if (signal.aborted) {
        content = STOPPED_BY_USER;
        isError = true;
      } else if (block.toolset_name !== "computer") {
        content = UNKNOWN_TOOL;
        isError = true;
        failed = true;
      } else if (failed) {
        content = EARLIER_FAILED;
        isError = true;
      } else {
        const readOnly = READ_ONLY_ACTIONS.has(block.name);
        let allowed = true;
        if (!readOnly && settings.requireApproval && !this.approved) {
          allowed = await this.askApproval(block.name, input, signal);
          if (allowed) this.approved = true;
        }

        if (signal.aborted) {
          content = STOPPED_BY_USER;
          isError = true;
        } else if (!allowed) {
          content = DENIED;
          isError = true;
          failed = true;
        } else {
          try {
            if (!readOnly && !this.workingStarted) {
              this.workingStarted = true;
              this.deps.onWorkingChange?.(true);
            }
            this.deps.emit({ type: "action", label: computer.describe(block.name, input) });
            this.setState("working");
            content = await computer.execute(block.name, input);
            lastExecuted = block.name;
            if (!readOnly) ranAction = true;
          } catch (err) {
            content = `Error: ${errorMessage(err)}`;
            isError = true;
            failed = true;
          }
        }
      }

      results.push({
        type: "tool_result",
        tool_use_id: block.id,
        toolset_name: "computer",
        content,
        is_error: isError,
      });
    }

    // Tras acciones que cambian la pantalla, se adjunta una captura al último resultado.
    if (ranAction && !failed && !signal.aborted && lastExecuted !== null && !SCREENSHOT_ACTIONS.has(lastExecuted)) {
      await new Promise<void>((resolve) => setTimeout(resolve, SCREENSHOT_DELAY_MS));
      try {
        const shot = await computer.screenshot();
        const last = results[results.length - 1];
        const prev = last.content;
        const before: Array<{ type: "text"; text: string }> =
          typeof prev === "string" ? (prev ? [{ type: "text", text: prev }] : []) : [];
        const rest = typeof prev === "string" ? [] : (prev ?? []);
        last.content = [
          ...before,
          ...rest,
          {
            type: "image",
            source: { type: "base64", media_type: shot.mediaType, data: shot.data },
          },
        ];
      } catch {
        // Sin captura: el modelo recibe los resultados igualmente.
      }
    }

    return results;
  }

  /** Pide permiso al usuario. Resuelve false si se detiene mientras espera. */
  private askApproval(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);

    const goal = truncate(this.lastProgress || this.requestText, APPROVAL_GOAL_MAX);
    const summary = `Quiero usar el mouse y el teclado para: ${goal}. Primera acción: ${this.deps.computer.describe(name, input)}`;

    this.setState("idle");
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onAbort = (): void => finish(false);
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => this.deps.requestApproval(summary))
        .then(finish, () => finish(false));
    });
  }

  /** Añade tool_result de error a cada tool_use del último mensaje del asistente que no tenga respuesta. */
  private closeDanglingToolUses(history: BetaMessageParam[], reason: string): void {
    const last = history[history.length - 1];
    if (!last || last.role !== "assistant" || typeof last.content === "string") return;

    const uses: BetaToolUseBlockParam[] = [];
    for (const block of last.content) {
      if (block.type === "tool_use") uses.push(block);
    }
    if (uses.length === 0) return;

    history.push({
      role: "user",
      content: uses.map((use) => ({
        type: "tool_result" as const,
        tool_use_id: use.id,
        toolset_name: "computer",
        content: reason,
        is_error: true,
      })),
    });
  }

  private setState(state: CharacterState): void {
    this.deps.emit({ type: "state", state });
  }
}

// ---------------------------------------------------------------------------

function countToolImages(messages: BetaMessageParam[]): number {
  let count = 0;
  for (const message of messages) {
    if (!message.content || typeof message.content === "string") continue;
    for (const block of message.content) {
      if (block.type === "tool_result" && Array.isArray(block.content)) {
        for (const item of block.content) {
          if (item.type === "image") count++;
        }
      }
    }
  }
  return count;
}

function describeError(err: unknown): string {
  if (err instanceof Anthropic.CredentialsError) return NO_CREDENTIALS;
  if (err instanceof Anthropic.AuthenticationError) return "La clave de API no es válida. Revísala en Ajustes.";
  if (err instanceof Anthropic.PermissionDeniedError) return "Tu cuenta no tiene acceso a este modelo o función.";
  if (err instanceof Anthropic.RateLimitError) return "Límite de uso alcanzado; intenta de nuevo en un momento.";
  if (err instanceof Anthropic.BadRequestError) return `Error de la API: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "No hay conexión con la API de Anthropic.";
  if (err instanceof Anthropic.APIError) return `Error ${err.status}: ${err.message}`;
  return String(err);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
