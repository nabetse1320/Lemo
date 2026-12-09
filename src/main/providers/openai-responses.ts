// Motor de la OpenAI Responses API (clave de OpenAI o plan de ChatGPT, que solo admite POST /v1/responses).
import OpenAI from "openai";
import type { CharacterState, Settings } from "../../shared/types";
import { getProvider } from "../../shared/types";
import type { EngineDeps, IAssistant } from "./types";
import {
  COMPUTER_TOOL_DESCRIPTION,
  COMPUTER_TOOL_PARAMETERS,
  ComputerTurn,
  NOT_EXECUTED,
  STOPPED_BY_USER,
  describeEngineError,
  effortParams,
  genericSystemPrompt,
  keepRecentResponseImages,
  runComputerCalls,
  type ComputerImage,
} from "./shared";

type InputItem = OpenAI.Responses.ResponseInputItem;
type ResponsesCreateParams = OpenAI.Responses.ResponseCreateParamsStreaming;

const BASE_URL = "https://api.openai.com/v1";
const MAX_ITERATIONS = 60;
const MAX_HISTORY_ENTRIES = 300;
const LONG_CONVERSATION = "La conversación era muy larga; empecé una nueva.";
const CUT_OFF = "(respuesta cortada)";

interface PendingCall {
  call_id: string;
  name: string;
  arguments: string;
}

interface StreamedTurn {
  text: string;
  calls: PendingCall[];
  incomplete: boolean;
}

export class ResponsesAssistant implements IAssistant {
  /** Historial stateless (store: false): se reconstruye sin ids del servidor ni elementos de razonamiento. */
  private items: InputItem[] = [];
  private client: OpenAI | null = null;
  private clientKey = "";
  private abort: AbortController | null = null;
  private _busy = false;

  /** Tras un rechazo por parámetros de razonamiento, no se vuelven a enviar. */
  private omitReasoning = false;

  // Estado por petición (send).
  private visibleTurns: string[] = [];
  private talking = false;

  constructor(
    private readonly deps: EngineDeps,
    private readonly provider: "openai" | "chatgpt",
  ) {}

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
    if (this.items.length > MAX_HISTORY_ENTRIES) {
      this.reset(LONG_CONVERSATION);
    }

    this._busy = true;
    const abort = new AbortController();
    this.abort = abort;
    this.visibleTurns = [];
    this.talking = false;

    const label = getProvider(this.provider).label;
    let history: InputItem[] | null = null;
    let ctx: ComputerTurn | null = null;
    try {
      const settings = this.deps.getSettings();
      if (!settings.providers[this.provider].model.trim()) {
        this.deps.emit({ type: "error", message: `Elige un modelo de ${label} en Ajustes (⚙).` });
        this.setState("error");
        return;
      }

      // Se captura la referencia: si reset() se llama durante la petición,
      // esta lista queda desconectada y no contamina la nueva conversación.
      history = this.items;
      history.push({ role: "user", content: [{ type: "input_text", text }] });
      ctx = new ComputerTurn(text, abort.signal, this.deps, settings);
      this.setState("thinking");

      await this.runLoop(settings, history, ctx, label);
    } catch (err) {
      if (!abort.signal.aborted) {
        this.deps.emit({ type: "error", message: describeEngineError(err, label) });
        this.setState("error");
      }
    } finally {
      const stopped = abort.signal.aborted;
      if (history) {
        // Cada function_call necesita su function_call_output.
        closeDanglingCalls(history, stopped ? STOPPED_BY_USER : NOT_EXECUTED);
      }
      const joined = this.visibleTurns
        .filter((t) => t.length > 0)
        .join("\n\n")
        .trim();
      this.deps.emit({
        type: "message_done",
        text: stopped ? `${joined} (detenido)`.trim() : joined,
      });
      this.setState("idle");
      ctx?.finish();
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
    this.items = [];
    this.deps.emit({ type: "conversation_reset", reason });
  }

  // ---------------------------------------------------------------------------

  /** Pide credenciales antes de cada petición: el token de ChatGPT puede haberse refrescado. */
  private async clientFor(label: string): Promise<OpenAI> {
    const creds = await this.deps.getCredentials(this.provider);
    const apiKey = creds.apiKey ?? creds.accessToken;
    if (!apiKey) {
      throw new Error(`Falta la clave de ${label}. Pégala en Ajustes (⚙).`);
    }
    if (!this.client || this.clientKey !== apiKey) {
      this.client = new OpenAI({ apiKey, baseURL: BASE_URL });
      this.clientKey = apiKey;
    }
    return this.client;
  }

  private async runLoop(
    settings: Settings,
    history: InputItem[],
    ctx: ComputerTurn,
    label: string,
  ): Promise<void> {
    const signal = ctx.signal;
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      if (signal.aborted) return;

      const client = await this.clientFor(label);
      keepRecentResponseImages(history);
      const turn = await this.streamTurn(client, settings, history, signal);

      // Solo texto visible y llamadas: nunca se devuelven elementos de razonamiento.
      if (turn.text) history.push({ role: "assistant", content: turn.text });
      for (const call of turn.calls) {
        history.push({ type: "function_call", call_id: call.call_id, name: call.name, arguments: call.arguments });
      }
      if (signal.aborted) return;

      if (turn.text.trim()) this.visibleTurns.push(turn.text.trim());

      if (turn.incomplete) {
        this.visibleTurns.push(CUT_OFF);
        return;
      }
      if (turn.calls.length === 0) return;

      const run = await runComputerCalls(
        turn.calls.map((call) => ({ id: call.call_id, name: call.name, argumentsJson: call.arguments })),
        ctx,
      );
      // Se envían todos los resultados juntos, también si se detuvo a mitad del lote.
      for (const result of run.results) {
        history.push({ type: "function_call_output", call_id: result.id, output: result.text });
      }
      if (run.images.length > 0) {
        history.push({
          role: "user",
          content: [{ type: "input_text", text: "Resultado en pantalla:" }, ...run.images.map(imagePart)],
        });
      }
      if (signal.aborted) return;
      this.setState("thinking");
    }

    this.deps.emit({ type: "error", message: "Llegué al límite de pasos para esta tarea." });
    this.setState("error");
  }

  /** Un turno con reintento sin parámetros de razonamiento si el proveedor los rechaza. */
  private async streamTurn(
    client: OpenAI,
    settings: Settings,
    history: InputItem[],
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const effort = this.omitReasoning
      ? {}
      : effortParams(getProvider(this.provider).effortStyle, settings.effort, "responses");
    const sentEffort = Object.keys(effort).length > 0;
    try {
      return await this.streamOnce(client, settings, history, effort, signal);
    } catch (err) {
      if (sentEffort && !signal.aborted && isReasoningRejection(err)) {
        this.omitReasoning = true;
        return this.streamOnce(client, settings, history, {}, signal);
      }
      throw err;
    }
  }

  private async streamOnce(
    client: OpenAI,
    settings: Settings,
    history: InputItem[],
    extra: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const cfg = settings.providers[this.provider];
    const vision = cfg.vision;
    const tool: OpenAI.Responses.FunctionTool = {
      type: "function",
      name: "computer",
      description: COMPUTER_TOOL_DESCRIPTION,
      parameters: COMPUTER_TOOL_PARAMETERS,
      strict: false,
    };

    // No se envían max_output_tokens, temperature, top_p, truncation, metadata, user ni previous_response_id
    // (el plan de ChatGPT los rechaza). effortParams solo produce el campo de razonamiento.
    const body: ResponsesCreateParams = {
      model: cfg.model.trim(),
      instructions: genericSystemPrompt(vision),
      input: history,
      tools: vision ? [tool] : [],
      stream: true,
      store: false,
      ...(extra as Partial<ResponsesCreateParams>),
    };

    const stream = await client.responses.create(body, { signal });

    this.talking = false;
    let text = "";
    const calls: PendingCall[] = [];
    let completed = false;
    let incomplete = false;

    for await (const event of stream) {
      switch (event.type) {
        case "response.output_text.delta":
          text += event.delta;
          if (!this.talking) {
            this.talking = true;
            this.setState("talking");
          }
          this.deps.emit({ type: "text_delta", text: event.delta });
          break;
        case "response.output_item.done":
          if (event.item.type === "function_call") {
            calls.push({
              call_id: event.item.call_id,
              name: event.item.name,
              arguments: event.item.arguments,
            });
          }
          break;
        case "response.completed":
          completed = true;
          if (event.response.status === "incomplete") incomplete = true;
          break;
        case "response.incomplete":
          completed = true;
          incomplete = true;
          break;
        case "response.failed":
          throw new Error(event.response.error?.message ?? `La respuesta de ${getProvider(this.provider).label} falló.`);
        case "error":
          throw new Error(event.message);
        default:
          break;
      }
    }

    // Solo cuenta como correcto un turno que llegó a response.completed.
    if (!completed) {
      throw new Error("La conexión se cortó antes de terminar la respuesta.");
    }
    return { text, calls, incomplete };
  }

  private setState(state: CharacterState): void {
    this.deps.emit({ type: "state", state });
  }
}

// ---------------------------------------------------------------------------

function imagePart(image: ComputerImage): OpenAI.Responses.ResponseInputImage {
  return {
    type: "input_image",
    image_url: `data:${image.mediaType};base64,${image.data}`,
    detail: "high",
  };
}

/** Añade un function_call_output a cada function_call que no tenga respuesta. */
function closeDanglingCalls(items: InputItem[], reason: string): void {
  const answered = new Set<string>();
  for (const item of items) {
    // call_id es opcional en algunos miembros de la unión del SDK; solo cuenta si es string.
    if (item.type === "function_call_output" && typeof item.call_id === "string") answered.add(item.call_id);
  }
  const missing: string[] = [];
  for (const item of items) {
    if (item.type === "function_call" && !answered.has(item.call_id)) missing.push(item.call_id);
  }
  for (const callId of missing) {
    items.push({ type: "function_call_output", call_id: callId, output: reason });
  }
}

function isReasoningRejection(err: unknown): boolean {
  if (!(err instanceof OpenAI.BadRequestError)) return false;
  // err.param puede ser null o undefined; ?? "" lo cubre.
  return /reasoning/i.test(err.message) || /reasoning/i.test(err.param ?? "");
}
