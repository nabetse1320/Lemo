import { afterInput, shotNote } from "../computer/types";
import Anthropic from "@anthropic-ai/sdk";
import type { AssistantEvent, CharacterState, SessionTurn, Settings } from "../../shared/types";
import { modelEffortChoice, modelEffortLevels, webSearchMode } from "../../shared/types";
import type { IComputer, ToolOutput } from "../computer/types";
import { READ_ONLY_ACTIONS } from "../computer/types";
import { ActionBatch, waitsAfter, type BatchAction } from "../computer/batch";
import type { Credentials, EngineDeps, IAssistant } from "../providers/types";
import {
  MEMORY_TOOL_DESCRIPTION,
  MEMORY_TOOL_NAME,
  MEMORY_TOOL_PARAMETERS,
  lastSaid,
  memoryPromptSection,
  runMemoryCall,
  showsForgotten,
} from "../memory/tool";
import { WEB_SEARCH_PROMPT, searchLabel } from "../search/tavily";
import { COMMAND_TOOL_NAME, FILES_TOOL_NAME, HANDS_TOOL_NAMES } from "../hands/types";
import {
  COMMAND_TOOL_DESCRIPTION,
  COMMAND_TOOL_PARAMETERS,
  FILES_TOOL_DESCRIPTION,
  FILES_TOOL_PARAMETERS,
} from "../hands/tool";
import { SCREEN_TOOL_DESCRIPTION, SCREEN_TOOL_NAME, SCREEN_TOOL_PARAMETERS } from "../screen";
import { BROWSER_TOOL_DESCRIPTION, BROWSER_TOOL_NAME, BROWSER_TOOL_PARAMETERS } from "../browser/tool";
import {
  NOTIFY_TOOL_DESCRIPTION,
  NOTIFY_TOOL_NAME,
  NOTIFY_TOOL_PARAMETERS,
  TASKS_TOOL_DESCRIPTION,
  TASKS_TOOL_NAME,
  TASKS_TOOL_PARAMETERS,
  isTasksToolName,
  runTasksTool,
  tasksPromptSection,
} from "../tasks/tool";
import type { McpToolset } from "../mcp/toolset";
import { FINISH_SKILL, SkillLearner } from "../skill-learning";
import { TaskRoute, SHORT_PROMPT } from "../providers/auto-model";
import { markResult, markScreen } from "../context/repeated-results";
import { Work, PLAN, CHECK, CHECK_PROMPT, controlTool, draftMessage, forgetDrafts, type Attention } from "./work";
import { ASK_USER, askUser, MISSING_SHOT, SEPARATE_DECISION } from "./decision";
import { SYSTEM_PROMPT } from "./prompt";
import { NOTE_RULE, stateNote } from "./note";
import { NoteFilter, stripNoteBlocks, stripNotes } from "../../shared/state-note";
import { StepClock } from "./pace";
import { CUT_OFF, doneEvent, emitPart } from "../providers/visible";
import { claudeContent, prepareAttachments, type EngineAttachment } from "../providers/attachments";
import { interjectionPrompt, joinInterjections } from "../providers/interject";
import { IMAGE_OMITTED, imagesToOmit, screenActions } from "../providers/shared";
import { EXPRESSIONS_TOOL_DESCRIPTION, EXPRESSIONS_TOOL_NAME, EXPRESSIONS_TOOL_PARAMETERS } from "../expressions";
import { END_CALL_TOOL_DESCRIPTION, END_CALL_TOOL_NAME, END_CALL_TOOL_PARAMETERS, runEndCall } from "../voice-call";
import { BOARD_TOOL_DESCRIPTION, BOARD_TOOL_NAME, BOARD_TOOL_PARAMETERS } from "../board/tool";
import { CAMERA_TOOL_DESCRIPTION, CAMERA_TOOL_NAME, CAMERA_TOOL_PARAMETERS } from "../camera";
import { runShowImage, SHOW_IMAGE_TOOL, SHOW_IMAGE_TOOL_NAME } from "./show-image";
import { SUBAGENTS_TOOL, SUBAGENTS_TOOL_NAME, workerPrompt, workerTools } from "./subagents";
import { PHONE_TOOL_DESCRIPTION, PHONE_TOOL_NAME, PHONE_TOOL_PARAMETERS } from "../phone";
import { PC_TOOL_DESCRIPTION, PC_TOOL_NAME, PC_TOOL_PARAMETERS } from "../pc";
import { SECURE_FORM_TOOL_DESCRIPTION, SECURE_FORM_TOOL_NAME, SECURE_FORM_TOOL_PARAMETERS } from "../secure-form";
import { computeContextUsage, type ToolSpec } from "../context/usage";
import { capWindow, contextWindow, rememberWindow } from "../context/window";
import { HISTORY_TOOL, historyLabel, historyTool, searchHistory } from "../context/history";
import { HistoryCompactor, estimateTokens, type CompleteFn } from "../context/compact";
import { autoMemories } from "../memory/auto";
import { BOTS_TOOL, BOTS_TOOL_NAME } from "../bots";
import { ERRANDS_PROMPT, ERRANDS_TOOL, ERRANDS_TOOL_NAME } from "../errands/errands";
import { diaryContext } from "../sessions/diary";

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaMessage = Anthropic.Beta.BetaMessage;
type BetaTool = Anthropic.Beta.BetaTool;
type BetaToolUnion = Anthropic.Beta.BetaToolUnion;
type BetaToolUseBlock = Anthropic.Beta.BetaToolUseBlock;
type BetaToolUseBlockParam = Anthropic.Beta.BetaToolUseBlockParam;
type BetaToolResultBlockParam = Anthropic.Beta.BetaToolResultBlockParam;

const DEFAULT_MODEL = "claude-opus-5-5";
const APPROVAL_GOAL_MAX = 140;
const SCREENSHOT_ACTIONS = new Set(["screenshot", "zoom"]);
const isComputerCall = (b: BetaToolUseBlock): boolean =>
  b.toolset_name === "computer" || (SCREENSHOT_ACTIONS.has(b.name) && !b.toolset_name);

const STOPPED_BY_USER = "Detenido por el usuario.";
const NOT_EXECUTED = "No ejecutado.";
const UNKNOWN_TOOL = "Herramienta desconocida.";
const EARLIER_FAILED = "Not executed: an earlier computer action in this turn failed.";
const DENIED =
  "El usuario no dio permiso para controlar el mouse y el teclado. Pregúntale qué prefiere o explícale cómo hacerlo él mismo.";
const NO_CREDENTIALS =
  "No encontré credenciales. Abre Ajustes (⚙) y pega tu clave de API de Anthropic, o ejecuta `ant auth login`.";

/**
 * Copia de la petición con la nota de estado al final. La caché se corta justo antes, en el último bloque que
 * se volverá a enviar igual, y también en el mensaje anterior del usuario, por si la respuesta trajo muchos bloques.
 */
function withNote(history: BetaMessageParam[], note: string): BetaMessageParam[] {
  const messages = [...history];
  const users = messages.flatMap((m, i) => (m.role === "user" ? [i] : [])).slice(-2);
  for (const i of users) {
    const message = messages[i];
    if (message.role !== "user") continue;
    const { content } = message;
    const blocks: Anthropic.Beta.BetaContentBlockParam[] = typeof content === "string"
      ? (content ? [{ type: "text", text: content }] : [])
      : [...content];
    const last = blocks.at(-1);
    if (last && (last.type === "text" || last.type === "image" || last.type === "tool_result" || last.type === "document"))
      blocks[blocks.length - 1] = { ...last, cache_control: { type: "ephemeral" } };
    if (i === messages.length - 1) blocks.push({ type: "text", text: note });
    messages[i] = { ...message, content: blocks };
  }
  if (messages.at(-1)?.role !== "user") messages.push({ role: "user", content: note });
  return messages;
}

export class Assistant implements IAssistant {
  private messages: BetaMessageParam[] = [];
  /** Memoria de la conversación (vacía si estaba desactivada al empezarla); no se recalcula por petición. */
  private memorySection = "";
  /** El trabajo del bot, con el salto que lo separa. Vacío fuera de la conversación de uno. */
  private persona = "";
  /** Búsqueda web de la conversación (fijada al empezar, como la memoria). */
  private webSearchActive = false;
  /** Manos de la conversación (fijadas al empezar, como la memoria). */
  private handsActive = false;
  /** Sección de manos del prompt de sistema; se calcula una vez por conversación. */
  private handsSection = "";
  /** Navegador del host fijado al empezar la conversación (hay host emparejado). */
  private browserActive = false;
  /** Sección «## Navegador del portátil» del prompt, fijada con browserActive. */
  private browserSection = "";
  /** Tareas programadas y aviso al móvil fijados al empezar la conversación (ver tasks/tool.ts). */
  private tasksActive = false;
  private notifyActive = false;
  private errandsActive = false;
  /** Secciones «## Tareas programadas» y «## Encargos» del prompt, fijadas con lo anterior. */
  private tasksSection = "";
  /** true cuando la sección de manos aún hay que calcularla (en la siguiente petición). */
  private handsPending = false;
  /** Sección "## Pantalla" del prompt, fijada al empezar la conversación (ver IScreenRouter.promptSection). */
  private screenSection = "";
  /** true cuando la pantalla de la conversación aún hay que elegir (reset) en la siguiente petición. */
  private screenPending = false;
  /** Servicios conectados (MCP) de la conversación, fijados al empezarla (ver mcp/toolset.ts). */
  private mcp: McpToolset | null = null;
  /** true cuando las herramientas MCP aún hay que prepararlas (en la siguiente petición). */
  private mcpPending = false;
  /**
   * Contenedor del entorno de ejecución que Anthropic crea para las herramientas de servidor
   * (búsqueda/lectura web). Se reenvía en las peticiones siguientes de la misma conversación.
   */
  private containerId: string | undefined = undefined;
  /** Prompt de sistema y herramientas de la última petición, para el uso de contexto. */
  /** Tiempos del encargo en curso (ver pace.ts) y ms hasta el primer dato de la última respuesta. */
  private clock: StepClock | null = null;
  private firstByte = 0;
  private lastRequest: { instructions: string; memory: string; mcp: string; tools: ToolSpec[] } | null = null;
  /** Resume el historial al acercarse al límite de contexto (ver context/compact.ts). */
  private readonly compactor = new HistoryCompactor<BetaMessageParam>(
    e => this.deps.emit(e),
    (summary, previous) => this.deps.saveCheckpoint?.(summary, previous),
    () => autoMemories(this.deps),
  );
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
  /** Trozos de visibleTurns ya enviados como message_part. */
  private partsSent = 0;
  private talking = false;
  /** Herramientas MCP aprobadas en esta petición. */
  private mcpApproved = new Set<string>();

  constructor(private readonly deps: EngineDeps) {}

  get busy(): boolean {
    return this._busy;
  }

  /** Nunca lanza: los problemas se notifican con emit({type:"error"}). */
  async send(text: string, attachments?: readonly EngineAttachment[]): Promise<void> {
    if (this._busy) {
      this.deps.emit({
        type: "error",
        message: "Estoy terminando otra tarea; pulsa detener o espera un momento.",
      });
      return;
    }

    this._busy = true;
    const abort = new AbortController();
    this.abort = abort;
    this.approved = false;
    this.workingStarted = false;
    this.lastProgress = "";
    this.requestText = text;
    this.visibleTurns = [];
    this.partsSent = 0;
    this.talking = false;
    this.mcpApproved = new Set();

    let history: BetaMessageParam[] | null = null;
    try {
      const settings = this.deps.getSettings();
      const model = settings.providers.anthropic.model || DEFAULT_MODEL;
      const client = await this.getClient();
      if (!client) return;

      // Se captura la referencia: si reset() se llama durante la petición,
      // esta lista queda desconectada y no contamina la nueva conversación.
      history = this.messages;
      // Al empezar la conversación se fija la memoria; durante toda ella se usa esa misma copia.
      if (history.length === 0) {
        this.remember(text);
        this.webSearchActive = this.webSearchFor(settings);
        this.handsActive = this.deps.hands.isEnabled();
        this.handsSection = "";
        this.handsPending = this.handsActive;
        this.fixBrowser();
        this.fixTasks();
        this.screenSection = "";
        this.screenPending = true;
        this.mcp = null;
        this.mcpPending = this.deps.mcp !== undefined;
      } else if (this.deps.longThread?.() && (this.compactor.cold || showsForgotten(this.memorySection, this.deps.memory.list()))) {
        this.remember(text);
      }
      if (this.mcpPending) {
        this.mcp = (await this.deps.mcp?.toolset().catch(() => null)) ?? null;
        this.mcpPending = false;
      }
      if (this.handsPending) {
        this.handsSection = await this.deps.hands.promptSection();
        this.handsPending = false;
      }
      if (this.screenPending) {
        // Elige la pantalla de la conversación (nunca lanza) y fija su sección del prompt.
        if (!this.deps.progress?.()?.resumed) await this.deps.computer.reset();
        this.screenSection = this.deps.computer.promptSection();
        this.screenPending = false;
      }
      const prepared = prepareAttachments(attachments, "anthropic", model, settings.providers.anthropic.vision);
      for (const notice of prepared.notices) this.deps.emit({ type: "notice", text: notice });
      // Lo que se habló en el otro equipo desde la última vez (conversación principal), en su sitio del historial.
      for (const t of this.deps.news?.() ?? []) history.push(savedMessage(t));
      this.compactor.beginTurn(history.length);
      if (this.deps.skills) await this.compactor.loadSkills(this.deps.skills, text, abort.signal);
      history.push({ role: "user", content: claudeContent(text, prepared) });
      this.setState("thinking");

      const route = new TaskRoute(settings, this.deps, text, !!attachments?.length || this.compactor.usingSkill, this.compactor.usingSkill ? undefined : prepared.included);
      const reply = await route.delegate(abort.signal);
      if (reply) {
        history.push({ role: "assistant", content: reply });
        this.visibleTurns.push(reply);
        this.deps.emit({ type: "text_delta", text: reply });
        return;
      }
      await this.runLoop(client, settings, model, history, abort.signal, route);
    } catch (err) {
      if (!abort.signal.aborted) {
        this.deps.emit({ type: "error", message: describeError(err) });
        this.setState("error");
      }
    } finally {
      this.compactor.clearSkills();
      const stopped = abort.signal.aborted;
      if (history) {
        forgetDrafts(history);
        // Mantiene el historial válido: cada tool_use debe tener su tool_result.
        this.closeDanglingToolUses(history, stopped ? STOPPED_BY_USER : NOT_EXECUTED);
      }
      this.deps.emit(doneEvent(this.visibleTurns, this.partsSent, stopped));
      this.setState("idle");
      this.clock?.flush();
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

/**
   * Lo que recuerda del usuario y, en la principal, el diario. Se fija al empezar la conversación; en la principal,
   * que no se acaba, se renueva cuando la caché del proveedor ya no vale.
   */
  private remember(about: string): void {
    const persona = this.deps.persona?.();
    this.persona = persona ? `\n\n${persona}` : "";
    this.memorySection = this.deps.getSettings().memory ? memoryPromptSection(this.deps.memory.list(), about, this.deps.memory.own) : "";
    this.compactor.background = diaryContext(this.deps);
  }

  /** Fija las tareas programadas, el aviso y los encargos de la conversación (síncrono, como el navegador). */
  private fixTasks(): void {
    this.tasksActive = this.deps.tasks?.isAvailable() ?? false;
    this.notifyActive = this.deps.notify !== undefined;
    this.errandsActive = this.deps.errands?.isAvailable() ?? false;
    this.tasksSection = [
      this.tasksActive || this.notifyActive ? tasksPromptSection(this.notifyActive) : "",
      this.errandsActive ? ERRANDS_PROMPT : "",
    ].filter(Boolean).join("\n\n");
  }

  /** Fija el navegador de la conversación (síncrono: disponibilidad y sección del prompt). */
  private fixBrowser(): void {
    const browser = this.deps.browser;
    this.browserActive = browser?.isAvailable() ?? false;
    this.browserSection = browser && this.browserActive ? browser.promptSection() : "";
  }

  /** Aprobación del navegador ligada a la de computer use de esta petición (`approved`). */
  private get browserApproval(): { approved: boolean } {
    const self = this;
    return {
      get approved() {
        return self.approved;
      },
      set approved(value: boolean) {
        self.approved = value;
      },
    };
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
    this.memorySection = "";
    this.webSearchActive = false;
    this.handsActive = false;
    this.handsSection = "";
    this.handsPending = false;
    this.browserActive = false;
    this.browserSection = "";
    this.tasksActive = false;
    this.notifyActive = false;
    this.errandsActive = false;
    this.tasksSection = "";
    this.screenSection = "";
    this.screenPending = false;
    this.mcp = null;
    this.mcpPending = false;
    this.containerId = undefined;
    this.compactor.reset();
    this.deps.emit({ type: "conversation_reset", reason });
  }

  /** Igual que reset(), pero en silencio y rellenando el historial con la conversación guardada. */
  loadHistory(turns: readonly SessionTurn[]): void {
    this.stop();
    // Array nuevo (no se modifica el anterior) para que una petición en curso no contamine la conversación cargada.
    const restored = this.compactor.restore(turns, this.deps.getSummary?.());
    this.messages = restored.map(savedMessage);
    this.remember(lastSaid(turns));
    this.webSearchActive = this.webSearchFor(this.deps.getSettings());
    // La sección de manos se calcula en la siguiente petición (es asíncrona).
    this.handsActive = this.deps.hands.isEnabled();
    this.handsSection = "";
    this.handsPending = this.handsActive;
    this.fixBrowser();
    this.fixTasks();
    // La pantalla se elige en la siguiente petición (reset es asíncrono).
    this.screenSection = "";
    this.screenPending = true;
    // Las herramientas MCP se preparan en la siguiente petición (es asíncrono).
    this.mcp = null;
    this.mcpPending = this.deps.mcp !== undefined;
    this.containerId = undefined;
  }

  // ---------------------------------------------------------------------------

  /** Búsqueda web activa para una conversación nueva: ajuste activo y (nativa o con clave de Tavily). */
  private webSearchFor(settings: Settings): boolean {
    return settings.webSearch && (webSearchMode("anthropic") === "native" || Boolean(this.deps.getSearchKey()));
  }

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
    route: TaskRoute,
  ): Promise<void> {
    const learner = new SkillLearner(this.deps, this.requestText, this.compactor.usingSkill);
    const work = Work.forTurn(this.deps);
    const clock = this.clock = new StepClock(this.deps.pace);
    const supplemental = await work.begin(route,signal);
    if (supplemental) history.push(draftMessage(supplemental));
    while (!signal.aborted) {
      if (work.exhausted) { this.visibleTurns.push(work.exhausted); return; }
      keepRecentToolImages(history);
      const learn = !work.incomplete && await learner.available();
      clock.start();
      this.firstByte = 0;
      const { value: msg, used } = await route.run(signal, selected =>
        this.fitTurn(client, selected, selected.providers.anthropic.model || model, history, signal, work.guidance, learn, route.compact, work.checkOnly), work.calm);
      clock.thought(used, this.firstByte, {
        input: msg.usage?.input_tokens ?? 0, output: msg.usage?.output_tokens ?? 0,
        cache: msg.usage?.cache_read_input_tokens ?? 0,
      });
      if (msg.container?.id) this.containerId = msg.container.id;
      const toolUses = msg.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
      if (msg.stop_reason === "tool_use" && toolUses.length === 1 && !toolUses[0].toolset_name && toolUses[0].name === FINISH_SKILL.name) {
        const reply = work.incomplete ? undefined : await learner.finish(toolUses[0].input, signal);
        if (reply) {
          const text = [...msg.content.flatMap(b => b.type === "text" ? [b.text] : []), reply].join("\n\n");
          history.push({ role: "assistant", content: text });
          this.reportUsage(client, used.providers.anthropic.model || model, history, msg.usage);
          if (!signal.aborted) this.visibleTurns.push(text);
          return;
        }
      }
      // Se añade tal cual llega (incluidos bloques de thinking): el historial es append-only.
      history.push({ role: "assistant", content: msg.content });
      this.reportUsage(client, used.providers.anthropic.model || model, history, msg.usage);
      if (signal.aborted) return;

      let turnText = "";
      for (const block of msg.content) {
        if (block.type === "text") turnText += block.text;
        // Búsqueda del servidor: ya terminada, se muestra la consulta exacta. Los resultados no se tocan.
        if (block.type === "server_tool_use" && block.name === "web_search") {
          const input = block.input;
          if (isRecord(input) && typeof input.query === "string") {
            this.deps.emit({ type: "action", label: searchLabel(input.query) });
          }
        }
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
          this.visibleTurns.push(CUT_OFF);
          return;
        default:
          break;
      }

      if (toolUses.length === 0) {
        if (!msg.content.every(b => b.type === "text" || b.type === "thinking") || !work.review(turnText)) return;
        // Sustituye la pausa por un nuevo intento sin simular un mensaje del usuario.
        history.pop();
        this.visibleTurns.pop();
        continue;
      }

      // Lo escrito antes de usar las herramientas sale ya como mensaje propio.
      this.partsSent = emitPart(this.visibleTurns, this.partsSent, this.deps.emit);
      if (work.checkOnly && toolUses.some(call => call.toolset_name || call.name !== PLAN.name))
        throw new Error("Se rechazó una acción ajena a la verificación.");
      const report: { skipped: Set<string>; attention: Attention } = { skipped: new Set(), attention: false };
      const results = await this.runToolUses(toolUses, settings, signal, work, history, report);
      const observations = toolUses.map((call, i) => ({
        name: isComputerCall(call) ? "computer" : call.name,
        input: isComputerCall(call) ? { ...(isRecord(call.input) ? call.input : {}), action: call.name } : call.input,
        failed: !!results[i].is_error, output: results[i].content, skipped: report.skipped.has(call.id),
      })).filter(o => !o.skipped);
      const hasImage = results.some(r => Array.isArray(r.content) && r.content.some(b => b.type === "image"));
      clock.acted(screenActions(observations, work.toolName), !!report.attention);
      work.observe(observations, hasImage, undefined, report.attention);
      learner.observe(observations, hasImage);
      const content = results[0]?.content;
      const images = Array.isArray(content) ? content.filter(b => b.type === "image") : [];
      const source = images.length === 1 ? images[0].source : undefined;
      const proposal = await work.assist(observations,signal,source?.type === "base64" ?
        {data:source.data,mediaType:source.media_type} : undefined);
      if (proposal) results[0].content = typeof content === "string" ? content + "\n" + proposal :
        [...(content ?? []),{type:"text",text:proposal}];
      // Se envían todos los resultados juntos, también si se detuvo a mitad del lote, y detrás lo
      // que el usuario escribió mientras tanto.
      history.push({ role: "user", content: [...results, ...(signal.aborted ? [] : this.interjections(settings, model, work))] });
      if (signal.aborted) return;
      this.setState("thinking");
    }
  }

  /** Bloques con los mensajes que el usuario escribió mientras se trabajaba ([] si no hay). */
  private interjections(settings: Settings, model: string, work: Work): Anthropic.Beta.BetaContentBlockParam[] {
    const items = this.deps.takeInterjections?.() ?? [];
    if (items.length === 0) return [];
    work.redirect();
    const joined = joinInterjections(items);
    const prepared = prepareAttachments(joined.attachments, "anthropic", model, settings.providers.anthropic.vision);
    for (const notice of prepared.notices) this.deps.emit({ type: "notice", text: notice });
    const content = claudeContent(interjectionPrompt(joined.text), prepared);
    return typeof content === "string" ? [{ type: "text", text: content }] : content;
  }

  private buildPrompt(learn: boolean) {
    const web: BetaToolUnion[] = this.webSearchActive ? [
      // Herramientas de servidor: Anthropic las ejecuta; sus resultados llegan como bloques en el mensaje.
      { type: "web_search_20260318", name: "web_search", max_uses: 5 },
      { type: "web_fetch_20260318", name: "web_fetch", max_uses: 5 },
    ] : [];
    if (this.deps.worker) {
      const own = workerTools(this.deps.worker, this.handsActive, this.mcp, false).map((t): BetaToolUnion => (
        { name: t.name, description: t.description, input_schema: t.parameters as BetaTool["input_schema"] }));
      const tools = [...own, ...web];
      if (tools.length > 0) tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: { type: "ephemeral" } };
      return { system: workerPrompt(this.deps.worker, [this.handsSection, this.mcp?.section, this.webSearchActive && WEB_SEARCH_PROMPT]), tools };
    }
    // El prompt de sistema y las herramientas dependen de la memoria fijada al empezar la conversación.
    const system =
      SYSTEM_PROMPT + "\n" + NOTE_RULE + this.persona +
      (this.memorySection ? `\n\n${this.memorySection}` : "") +
      (this.screenSection ? `\n\n${this.screenSection}` : "") +
      (this.handsActive && this.handsSection ? `\n\n${this.handsSection}` : "") +
      (this.browserActive && this.browserSection ? `\n\n${this.browserSection}` : "") +
      (this.tasksSection ? `\n\n${this.tasksSection}` : "") +
      (this.mcp ? `\n\n${this.mcp.section}` : "") +
      (this.webSearchActive ? `\n\n${WEB_SEARCH_PROMPT}` : "") +
      (this.deps.expressions ? `\n\n${this.deps.expressions.promptSection()}` : "");
    // Los tools personalizados no llevan toolset_name. cache_control va en la última herramienta.
    const memoryTool: BetaTool = {
      name: MEMORY_TOOL_NAME,
      description: MEMORY_TOOL_DESCRIPTION,
      input_schema: MEMORY_TOOL_PARAMETERS,
    };
    // Herramientas fijas durante toda la conversación (según lo fijado al empezarla).
    const tools: BetaToolUnion[] = [{ type: "computer_toolset_20260801" }];
    // Cambio de pantalla (PC o host): va con computer use, que Anthropic siempre ofrece.
    tools.push({
      name: SCREEN_TOOL_NAME,
      description: SCREEN_TOOL_DESCRIPTION,
      input_schema: SCREEN_TOOL_PARAMETERS,
    });
    for (const tool of this.deps.windowsUI || this.deps.linuxUI ? [PLAN, controlTool(this.deps)] : [PLAN]) {
      tools.push({ name: tool.name, description: tool.description, input_schema: tool.parameters });
    }
    tools.push({ name: ASK_USER.name, description: ASK_USER.description, input_schema: ASK_USER.parameters });
    if (this.deps.history) {
      const { name, description, parameters } = historyTool(this.deps);
      tools.push({ name, description, input_schema: parameters as BetaTool["input_schema"] });
    }
    if (this.memorySection) tools.push(memoryTool);
    // Expresiones de la cara: texto, así que con o sin visión.
    if (this.deps.expressions) {
      tools.push({ name: EXPRESSIONS_TOOL_NAME, description: EXPRESSIONS_TOOL_DESCRIPTION, input_schema: EXPRESSIONS_TOOL_PARAMETERS });
    }
    // Colgar la llamada de voz: texto, así que con o sin visión.
    if (this.deps.voiceCall) {
      tools.push({ name: END_CALL_TOOL_NAME, description: END_CALL_TOOL_DESCRIPTION, input_schema: END_CALL_TOOL_PARAMETERS as unknown as BetaTool["input_schema"] });
    }
    // Enseñar en el chat una imagen que ya recibió (Claude siempre tiene visión).
    if (this.deps.showImage) {
      tools.push({ name: SHOW_IMAGE_TOOL.name, description: SHOW_IMAGE_TOOL.description, input_schema: SHOW_IMAGE_TOOL.parameters });
    }
    // Cámara del PC: Claude siempre tiene visión.
    if (this.deps.camera) {
      tools.push({ name: CAMERA_TOOL_NAME, description: CAMERA_TOOL_DESCRIPTION, input_schema: CAMERA_TOOL_PARAMETERS });
    }
    // Placa ESP32 vinculada a este PC.
    if (this.deps.board?.isAvailable()) {
      tools.push({ name: BOARD_TOOL_NAME, description: BOARD_TOOL_DESCRIPTION, input_schema: BOARD_TOOL_PARAMETERS as unknown as BetaTool["input_schema"] });
    }
    // Teléfono del usuario (cerebro del host).
    if (this.deps.phone) {
      tools.push({ name: PHONE_TOOL_NAME, description: PHONE_TOOL_DESCRIPTION, input_schema: PHONE_TOOL_PARAMETERS });
    }
    // Lemo del PC (cerebro del host, solo mientras el PC acepta encargos).
    if (this.deps.secureForm) {
      tools.push({ name: SECURE_FORM_TOOL_NAME, description: SECURE_FORM_TOOL_DESCRIPTION, input_schema: SECURE_FORM_TOOL_PARAMETERS });
    }
    if (this.deps.pc) {
      tools.push({ name: PC_TOOL_NAME, description: PC_TOOL_DESCRIPTION, input_schema: PC_TOOL_PARAMETERS });
    }
    // Tareas programadas y aviso al móvil: texto, así que con o sin visión.
    if (this.tasksActive) {
      tools.push({ name: TASKS_TOOL_NAME, description: TASKS_TOOL_DESCRIPTION, input_schema: TASKS_TOOL_PARAMETERS });
    }
    if (this.errandsActive) {
      tools.push({ name: ERRANDS_TOOL.name, description: ERRANDS_TOOL.description, input_schema: ERRANDS_TOOL.parameters });
    }
    if (this.deps.bots) {
      tools.push({ name: BOTS_TOOL.name, description: BOTS_TOOL.description, input_schema: BOTS_TOOL.parameters });
    }
    if (this.notifyActive) {
      tools.push({ name: NOTIFY_TOOL_NAME, description: NOTIFY_TOOL_DESCRIPTION, input_schema: NOTIFY_TOOL_PARAMETERS });
    }
    // Manos: files y run_command, con o sin visión (el modelo sin visión también las usa).
    if (this.handsActive) {
      tools.push(
        { name: FILES_TOOL_NAME, description: FILES_TOOL_DESCRIPTION, input_schema: FILES_TOOL_PARAMETERS },
        { name: COMMAND_TOOL_NAME, description: COMMAND_TOOL_DESCRIPTION, input_schema: COMMAND_TOOL_PARAMETERS },
      );
    }
    // Navegador del host: texto, así que con o sin visión.
    if (this.browserActive) {
      tools.push({ name: BROWSER_TOOL_NAME, description: BROWSER_TOOL_DESCRIPTION, input_schema: BROWSER_TOOL_PARAMETERS });
    }
    // Servicios conectados (MCP): texto, así que con o sin visión.
    for (const tool of this.mcp?.tools ?? []) {
      tools.push({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters as BetaTool["input_schema"],
      });
    }
    // Subagentes: texto, así que con o sin visión.
    if (this.deps.subagents?.isAvailable()) {
      tools.push({ name: SUBAGENTS_TOOL.name, description: SUBAGENTS_TOOL.description, input_schema: SUBAGENTS_TOOL.parameters });
    }
    tools.push(...web);
    if (learn) tools.push({ name: FINISH_SKILL.name, description: FINISH_SKILL.description, input_schema: FINISH_SKILL.parameters });
    // cache_control va en la última herramienta (la caché cubre todo el bloque de herramientas).
    const lastTool = tools.length - 1;
    tools[lastTool] = { ...tools[lastTool], cache_control: { type: "ephemeral" } };
    return { system, tools };
  }

  /** Un turno que cabe en el contexto: resume el historial antes si hace falta (o si la API lo rechaza). */
  private fitTurn(
    client: Anthropic,
    settings: Settings,
    model: string,
    history: BetaMessageParam[],
    signal: AbortSignal,
    guidance: string,
    learn: boolean,
    compact: boolean,
    checking: boolean,
  ): Promise<BetaMessage> {
    // Las fases de una sola consulta llevan el estado en el prompt; en las demás va al final (ver note.ts).
    const single = checking || compact;
    const build = () => {
      const prompt = checking ? {system:CHECK_PROMPT,tools:[{name:CHECK.name,description:CHECK.description,input_schema:CHECK.parameters} as BetaTool]} : compact
        ? { system: SHORT_PROMPT + this.persona + (this.memorySection ? "\n" + this.memorySection : ""), tools: [] }
        : this.buildPrompt(learn);
      if (guidance && single) prompt.system += "\n" + guidance;
      return prompt;
    };
    let prompt = build();
    const note = single ? "" : stateNote(guidance);
    return this.compactor.guard(history, {
      signal,
      window: async () => capWindow(await contextWindow("anthropic", model, { anthropic: client }), settings.contextLimit).tokens,
      promptTokens: estimateTokens([prompt, note]) + 1500,
      restWhenCold: this.deps.longThread?.(),
      onWindow: (tokens) => rememberWindow("anthropic", model, tokens),
      onCompacted: () => {
        if (!this.deps.longThread?.()) return;
        this.remember(this.requestText);
        prompt = build();
      },
      complete: (...query) => this.complete(client, model, ...query),
      request: () => this.streamTurn(client, settings, prompt, model, this.compactor.withSummary(history), signal, note),
    });
  }

  private async complete(client: Anthropic, model: string, ...[system, user, signal, maxTokens]: Parameters<CompleteFn>): Promise<string> {
    const res = await client.beta.messages.create(
      { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] },
      { signal },
    );
    return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  }

  async ask(...query: Parameters<CompleteFn>): Promise<string> {
    // La de la última petición: pedir otra avisaría en el chat si falla.
    if (!this.client) throw new Error("Aún no se ha hablado con Claude.");
    return this.complete(this.client, this.deps.getSettings().providers.anthropic.model || DEFAULT_MODEL, ...query);
  }

  private async streamTurn(
    client: Anthropic,
    settings: Settings,
    prompt: ReturnType<Assistant["buildPrompt"]>,
    model: string,
    history: BetaMessageParam[],
    signal: AbortSignal,
    note: string,
  ): Promise<BetaMessage> {
    const isHaiku = model.startsWith("claude-haiku");

    const system = prompt.system + this.compactor.section();
    const { tools } = prompt;
    this.lastRequest = {
      instructions: system,
      memory: this.memorySection,
      mcp: this.mcp?.section ?? "",
      tools: tools.map((tool) => toolSpec(tool, this.mcp)),
    };

    const config = settings.providers.anthropic;
    const levels = modelEffortLevels("anthropic", config);
    const effort = levels ? modelEffortChoice(levels, config.reasoningEffort ?? settings.effort) : settings.effort;
    const outputConfig = effort === "auto" || effort === "none" || effort === "minimal" ? {} : { output_config: { effort } };
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: 32000,
        ...(this.containerId ? { container: this.containerId } : {}),
        ...(isHaiku
          ? {}
          : {
              betas: ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"] as Anthropic.Beta.AnthropicBeta[],
              fallbacks: "default" as const,
            }),
        ...(prompt.system.startsWith(CHECK_PROMPT) ? {tool_choice:{type:"tool" as const,name:CHECK.name}} : {
        thinking: isHaiku
          ? { type: "adaptive" as const }
          : { type: "adaptive" as const, display: "updates" as const },
        ...outputConfig }),
        system,
        tools,
        ...(note ? { messages: withNote(history, note) } : { messages: history, cache_control: { type: "ephemeral" as const } }),
      },
      { signal },
    );

    const notes = new NoteFilter();
    const show = (text: string): void => {
      if (!text) return;
      if (!this.talking) {
        this.talking = true;
        this.setState("talking");
      }
      this.deps.emit({ type: "text_delta", text });
    };
    stream.on("text", (delta: string) => show(notes.push(delta)));

    // Al empezar una herramienta de servidor (búsqueda o lectura web) se avisa en la línea de estado.
    const began = Date.now();
    stream.on("streamEvent", (event) => {
      this.firstByte ||= Date.now() - began || 1;
      if (event.type !== "content_block_start" || event.content_block.type !== "server_tool_use") return;
      const name = event.content_block.name;
      if (name === "web_search") this.deps.emit({ type: "action", label: searchLabel(undefined) });
      else if (name === "web_fetch") this.deps.emit({ type: "action", label: "Leyendo una página web" });
    });

    stream.on("contentBlock", (block) => {
      this.talking = false;
      if (block.type === "thinking") {
        const note = stripNotes(block.thinking).trim();
        if (note) {
          this.lastProgress = note;
          this.deps.emit({ type: "progress", text: note });
        }
      }
    });

    const msg = await stream.finalMessage();
    const answer = msg.stop_reason === "end_turn";
    show(notes.end(answer));
    return { ...msg, content: stripNoteBlocks(msg.content, answer) };
  }

  /** Ejecuta los tool_use en orden y devuelve un tool_result por cada uno. */
  private async runToolUses(
    toolUses: BetaToolUseBlock[],
    settings: Settings,
    signal: AbortSignal,
    work: Work,
    history: readonly BetaMessageParam[],
    /** Aquí se anotan las llamadas que no llegaron a ejecutarse y si algo no salió como se esperaba. */
    report: { skipped: Set<string>; attention: Attention },
  ): Promise<BetaToolResultBlockParam[]> {
    const computer = this.deps.computer;
    const results: BetaToolResultBlockParam[] = [];
    let failed = false;
    let ranAction = false;
    let lastExecuted: string | null = null;
    // Último resultado de computer use: ahí se adjunta la captura (la memoria no es de pantalla).
    let lastComputerResult: BetaToolResultBlockParam | null = null;
    // Lote: varias acciones seguidas, con una comprobación de la pantalla entre una y otra (ver batch.ts).
    const actions = toolUses.map((b): BatchAction | undefined =>
      isComputerCall(b) ? { name: b.name, input: isRecord(b.input) ? b.input : {} } : undefined);
    const batch = ActionBatch.of(computer, actions);
    let halted = false;

    const mixed = toolUses.length > 1 && toolUses.some(b => !b.toolset_name && b.name === ASK_USER.name);
    // Los controles van solos, salvo por el plan: así marcar un avance no gasta una consulta.
    const crowded = toolUses.some(b => !b.toolset_name && b.name === work.toolName) &&
      toolUses.filter(b => b.toolset_name || b.name !== PLAN.name).length > 1;
    for (const [index, block] of toolUses.entries()) {
      const input: Record<string, unknown> = isRecord(block.input) ? block.input : {};
      // Herramientas personalizadas (memoria y manos): no son acciones de computer use.
      const historyCall = block.name === HISTORY_TOOL.name && !block.toolset_name && this.deps.history;
      const handsCall = HANDS_TOOL_NAMES.has(block.name) && !block.toolset_name;
      const screenCall = block.name === SCREEN_TOOL_NAME && !block.toolset_name;
      const browserCall = block.name === BROWSER_TOOL_NAME && !block.toolset_name;
      const tasksCall = isTasksToolName(block.name) && !block.toolset_name;
      const errandsCall = block.name === ERRANDS_TOOL_NAME && !block.toolset_name ? this.deps.errands : undefined;
      const botsCall = block.name === BOTS_TOOL_NAME && !block.toolset_name ? this.deps.bots : undefined;
      const mcpCall = !block.toolset_name && (this.mcp?.has(block.name) ?? false);
      const faceCall = block.name === EXPRESSIONS_TOOL_NAME && !block.toolset_name;
      const endCall = block.name === END_CALL_TOOL_NAME && !block.toolset_name && !!this.deps.voiceCall;
      const cameraCall = block.name === CAMERA_TOOL_NAME && !block.toolset_name;
      const boardCall = block.name === BOARD_TOOL_NAME && !block.toolset_name;
      const phoneCall = block.name === PHONE_TOOL_NAME && !block.toolset_name;
      const pcCall = block.name === PC_TOOL_NAME && !block.toolset_name;
      const formCall = block.name === SECURE_FORM_TOOL_NAME && !block.toolset_name;
      const subagentsCall = block.name === SUBAGENTS_TOOL_NAME && !block.toolset_name && this.deps.subagents;
      const showCall = block.name === SHOW_IMAGE_TOOL_NAME && !block.toolset_name && this.deps.showImage;
      const decision = !block.toolset_name && block.name === ASK_USER.name;
      const planning = !block.toolset_name && (block.name === PLAN.name || block.name === work.toolName);
      const prior = this.deps.progress?.()?.priorResult(block.toolset_name === "computer" ? "computer" : block.name,
        block.toolset_name === "computer" ? {...input,action:block.name} : input);
      const isComputer = isComputerCall(block);
      // Acciones que ya no deben ejecutarse: la pantalla no es la que el modelo vio al pedirlas.
      let stopped: string | undefined;
      if (isComputer && !prior && !mixed && !signal.aborted) {
        if (failed || halted) stopped = EARLIER_FAILED;
        else if (batch?.started) {
          stopped = await batch.check(index, signal).catch(() => STOPPED_BY_USER);
          if (stopped) {
            halted = true;
            report.attention = "unfinished";
            this.deps.emit({ type: "action", label: "Revisando la pantalla antes de seguir" });
          }
        }
      }
      if (stopped) report.skipped.add(block.id);
      const blocked = !prior && !stopped && !mixed && !signal.aborted && work.before(isComputer ? "computer" : block.name,
        isComputer ? {...input,action:block.name} : input);
      const custom = planning || decision || !!showCall ||
        historyCall || handsCall || screenCall || browserCall || tasksCall || mcpCall || faceCall || endCall || cameraCall || boardCall || phoneCall || pcCall || formCall || !!subagentsCall || (block.name === MEMORY_TOOL_NAME && !block.toolset_name);
      let version:string | undefined;
      let content: ToolOutput;
      let isError = false;

      if (signal.aborted) {
        content = STOPPED_BY_USER;
        isError = true;
      } else if (mixed) {
        content = SEPARATE_DECISION;
        isError = true;
      } else if (crowded) {
        content = "No ejecutado. Llama " + work.toolName + " sola.";
        isError = true;
      } else if (stopped) {
        content = stopped;
        isError = true;
      } else if (blocked) {
        content = blocked;
        isError = true;
      } else if (prior) {
        content = prior;
      } else if (planning) {
        const result = failed && block.name === work.toolName ? { text: EARLIER_FAILED, isError: true }
          : await work.run(block.name, input, signal, this.browserApproval, toolUses.length === 1);
        content = result.text;
        isError = result.isError;
        if ("halted" in result && result.halted) report.attention = "unfinished";
        if ("capture" in result && result.capture && work.onTarget) {
          ranAction = true;
          lastExecuted = work.toolName;
        }
      } else if (decision) {
        const result = await askUser(input, this.deps.requestApproval);
        content = result.text;
        isError = result.isError;
      } else if (showCall) {
        // Va al chat del usuario: sin permiso, sin captura y sin contar como fallo.
        this.deps.emit({ type: "action", label: "Enviando una imagen" });
        const result = await runShowImage(input, history, showCall, signal);
        content = result.text;
        isError = result.isError;
      } else if (subagentsCall) {
        // Piden sus propios permisos: sin aprobación, sin captura y sin contar como fallo.
        this.deps.emit({ type: "action", label: subagentsCall.describe(input) });
        this.setState("working");
        const result = await subagentsCall.run(input, signal);
        content = result.text;
        isError = result.isError;
      } else if (historyCall) {
        this.deps.emit({ type: "action", label: historyLabel(input) });
        const result = searchHistory(historyCall, input, this.deps);
        content = result.text;
        isError = result.isError;
      } else if (screenCall) {
        // Cambio de pantalla: sin aprobación de computer use, sin "trabajando" y sin contar como fallo.
        this.deps.emit({ type: "action", label: "Cambiando de pantalla" });
        const result = await this.deps.computer.runSwitch(input);
        content = result.text;
        isError = result.isError;
      } else if (handsCall) {
        // Sin aprobación de computer use, sin captura y sin contar como fallo.
        this.deps.emit({ type: "action", label: this.deps.hands.describe(block.name, input) });
        this.setState("working");
        const result = await this.deps.hands.run(block.name, input, signal);
        if (result.reused) this.deps.emit({type:"action",label:"Resultado reutilizado · origen sin cambios"});
        version = result.version;
        content = result.text;
        isError = result.isError;
      } else if (browserCall) {
        // Sin captura y sin contar como fallo. La aprobación es la de esta petición (como computer use).
        const browser = this.deps.browser;
        if (!browser) {
          content = UNKNOWN_TOOL;
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: browser.describe(input) });
          this.setState("working");
          const result = await browser.run(input, signal, this.browserApproval);
          content = result.text;
          isError = result.isError;
        }
      } else if (mcpCall && this.mcp) {
        // Servicios conectados: su propia aprobación (por herramienta), sin captura y sin contar como fallo.
        this.deps.emit({ type: "action", label: this.mcp.describe(block.name) });
        this.setState("working");
        const result = await this.mcp.run(block.name, input, signal, this.mcpApproved);
        content = result.text;
        isError = result.isError;
      } else if (cameraCall) {
        // Cámara: sin aprobación de computer use y sin contar como fallo; la foto va en el resultado.
        const camera = this.deps.camera;
        if (!camera) {
          content = UNKNOWN_TOOL;
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: "Mirando por la cámara" });
          this.setState("working");
          const result = await camera.run(input, signal);
          isError = result.isError;
          content = result.image
            ? [
                { type: "text", text: result.text },
                { type: "image", source: { type: "base64", media_type: result.image.mediaType, data: result.image.data } },
              ]
            : result.text;
        }
      } else if (boardCall) {
        // Placa ESP32: su propio permiso (board.run), sin captura y sin contar como fallo.
        const board = this.deps.board;
        if (!board) {
          content = UNKNOWN_TOOL;
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: board.describe(input) });
          this.setState("working");
          const result = await board.run(input, signal);
          content = result.text;
          isError = result.isError;
        }
      } else if (phoneCall) {
        // Teléfono: su propio permiso (phone.run), sin contar como fallo; la captura va en el resultado.
        const phone = this.deps.phone;
        if (!phone) {
          content = UNKNOWN_TOOL;
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: phone.describe(input) });
          this.setState("working");
          const result = await phone.run(input, signal);
          isError = result.isError;
          content = result.image
            ? [
                { type: "text", text: result.text },
                { type: "image", source: { type: "base64", media_type: result.image.mediaType, data: result.image.data } },
              ]
            : result.text;
        }
      } else if (formCall) {
        // Formulario seguro: sin aprobación ni contar como fallo; el modelo solo recibe marcadores.
        const form = this.deps.secureForm;
        if (!form) {
          content = UNKNOWN_TOOL;
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: form.describe(input) });
          const result = await form.request(input, signal);
          content = result.text;
          isError = result.isError;
        }
      } else if (pcCall) {
        // Lemo del PC: su propio permiso (pc.run), sin contar como fallo; la captura final va en el resultado.
        const pc = this.deps.pc;
        if (!pc) {
          content = "El Lemo del PC ya no está disponible.";
          isError = true;
        } else {
          this.deps.emit({ type: "action", label: pc.describe(input) });
          this.setState("working");
          const result = await pc.run(input, signal);
          isError = result.isError;
          content = result.image
            ? [
                { type: "text", text: result.text },
                { type: "image", source: { type: "base64", media_type: result.image.mediaType, data: result.image.data } },
              ]
            : result.text;
        }
      } else if (endCall) {
        // Colgar la llamada: sin aprobación, sin captura y sin contar como fallo.
        const result = runEndCall(this.deps.voiceCall, this.deps.emit);
        if (result.label) this.deps.emit({ type: "action", label: result.label });
        content = result.text;
        isError = result.isError;
      } else if (faceCall) {
        // Expresiones de la cara: sin aprobación, sin captura y sin contar como fallo.
        const result = this.deps.expressions?.run(input) ?? { label: "", text: UNKNOWN_TOOL, isError: true };
        if (result.label) this.deps.emit({ type: "action", label: result.label });
        content = result.text;
        isError = result.isError;
      } else if (tasksCall) {
        // Tareas programadas y avisos: sin aprobación, sin captura y sin contar como fallo.
        const result = await runTasksTool(block.name, input, this.deps);
        this.deps.emit({ type: "action", label: result.label });
        content = result.text;
        isError = result.isError;
      } else if (errandsCall) {
        // Encargos: solo los deja en marcha. Cada uno pide sus propios permisos en su conversación.
        this.deps.emit({ type: "action", label: errandsCall.describe(input) });
        const result = errandsCall.run(input);
        content = result.text;
        isError = result.isError;
      } else if (botsCall) {
        // Bots: la tarjeta con la propuesta es su permiso.
        this.deps.emit({ type: "action", label: botsCall.describe(input) });
        const result = await botsCall.run(input);
        content = result.text;
        isError = result.isError;
      } else if (custom) {
        // Sin aprobación, sin estado "trabajando" y sin bloquear por fallos de acciones previas.
        const result = await runMemoryCall(this.deps.memory, input, this.deps.getSettings().memory);
        this.deps.emit({ type: "action", label: result.label });
        content = result.text;
        isError = result.isError;
      } else if (block.toolset_name !== "computer") {
        content = UNKNOWN_TOOL;
        isError = true;
        failed = true;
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
            // Solo con la pantalla local: la ventana de Lemo se hace click-through; en el host no hace falta.
            if (!readOnly && !this.workingStarted && computer.isLocal()) {
              this.workingStarted = true;
              this.deps.onWorkingChange?.(true);
            }
            this.deps.emit({ type: "action", label: computer.describe(block.name, input) });
            this.setState("working");
            if (block.name === "screenshot" && ranAction) {
              // Tras actuar en esta misma respuesta, la captura espera a que la pantalla se asiente.
              const shot = await afterInput(computer, signal);
              const note = shotNote(shot);
              if (note) report.attention ||= shot.unchanged ? "unfinished" : true;
              content = [
                { type: "image", source: { type: "base64", media_type: shot.mediaType, data: shot.data } },
                ...(note ? [{ type: "text" as const, text: note }] : []),
              ];
            } else {
              if (batch && !batch.started) await batch.check(index, signal);
              content = await computer.execute(block.name, input, {
                batched: batch?.started ?? false,
                noPause: waitsAfter(actions, index),
              });
            }
            if (Array.isArray(content)) for (const part of content) {
              if (part.type==="image" && part.source.type==="base64")
                markScreen(part,part.source.data,part.source.media_type);
            }
            lastExecuted = block.name;
            if (!readOnly) ranAction = true;
          } catch (err) {
            content = `Error: ${errorMessage(err)}`;
            isError = true;
            failed = true;
          }
        }
      }

      const result: BetaToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: block.id,
        content,
        is_error: isError,
      };
      if (block.name === work.toolName && ranAction) lastComputerResult = result;
      if (!custom) {
        result.toolset_name = "computer";
        lastComputerResult = result;
      }
      results.push(markResult(result,version));
    }

    // Tras acciones que cambian la pantalla, se adjunta una captura al último resultado.
    if (ranAction && !failed && !signal.aborted && lastExecuted !== null && !SCREENSHOT_ACTIONS.has(lastExecuted)) {
      try {
        const shot = await afterInput(computer, signal);
        const note = shotNote(shot);
        if (note) report.attention ||= shot.unchanged ? "unfinished" : true;
        const last = lastComputerResult ?? results[results.length - 1];
        const prev = last.content;
        const before: Array<{ type: "text"; text: string }> =
          typeof prev === "string" ? (prev ? [{ type: "text", text: prev }] : []) : [];
        const rest = typeof prev === "string" ? [] : (prev ?? []);
        last.content = [
          ...before,
          ...rest,
          markScreen({
            type: "image" as const,
            source: { type: "base64" as const, media_type: shot.mediaType, data: shot.data },
          },shot.data,shot.mediaType),
          ...(note ? [{ type: "text" as const, text: note }] : []),
        ];
      } catch {
        report.attention ||= true;
        if (lastComputerResult) {
          const previous = lastComputerResult.content;
          lastComputerResult.content = typeof previous === "string"
            ? previous + "\n" + MISSING_SHOT
            : [...(previous ?? []), { type: "text", text: MISSING_SHOT }];
        }
      }
      if (work.listing(lastExecuted) && lastComputerResult) {
        const list = await work.relist(signal);
        const previous = lastComputerResult.content;
        if (list) lastComputerResult.content = typeof previous === "string"
          ? previous + list
          : [...(previous ?? []), { type: "text", text: list.trim() }];
      }
    }

    return results;
  }

  /** Pide permiso al usuario. Resuelve false si se detiene mientras espera. */
  private askApproval(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);

    const goal = truncate(this.lastProgress || this.requestText, APPROVAL_GOAL_MAX);
    const summary = `Quiero usar el mouse y el teclado para: ${goal}. Primera acción: ${this.deps.computer.describe(name, input)}${this.deps.computer.isLocal() ? " (en tu PC)" : ""}`;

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
      content: uses.map((use): BetaToolResultBlockParam => ({
        type: "tool_result",
        tool_use_id: use.id,
        // Solo las herramientas del toolset llevan toolset_name en su resultado.
        ...(use.toolset_name ? { toolset_name: use.toolset_name } : {}),
        content: reason,
        is_error: true,
      })),
    });
  }

  /** Emite el uso de contexto tras una respuesta. No bloquea: la ventana del modelo se pide aparte. */
  private reportUsage(client: Anthropic, model: string, history: BetaMessageParam[], usage: BetaMessage["usage"] | undefined): void {
    const request = this.lastRequest;
    // El gasto de tokens se acumula en la conversación aunque falte el prompt de la última petición.
    // En Claude los tokens de caché (leídos y escritos) van aparte de input_tokens.
    if (usage && ((usage.input_tokens ?? 0) > 0 || (usage.output_tokens ?? 0) > 0)) {
      this.deps.emit({
        type: "token_usage",
        provider: "anthropic",
        model,
        cache: (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
        input: usage.input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
      });
    }
    if (!request) return;
    const input = (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);
    const actual = usage ? { input, output: usage.output_tokens ?? 0 } : undefined;
    this.compactor.recordUsage(history.length, actual);
    const snapshot = [...this.compactor.withSummary(history)];
    const contextLimit = this.deps.getSettings().contextLimit;
    void contextWindow("anthropic", model, { anthropic: client }).then((raw) => {
      const window = capWindow(raw, contextLimit);
      // Si la conversación cambió mientras tanto (reinicio, otra cargada), no se avisa.
      if (this.messages !== history) return;
      this.deps.emit({
        type: "context_usage",
        usage: computeContextUsage({
          model,
          system: {
            // El prompt completo menos lo que va en otras categorías.
            instructions: request.instructions.replace(request.memory, "").replace(request.mcp, ""),
            memory: request.memory,
            mcp: request.mcp,
          },
          tools: request.tools,
          history: snapshot,
          actual,
          limit: window.tokens,
          modelLimit: window.max,
          limitKnown: window.known,
        }),
      });
    });
  }

  private setState(state: CharacterState): void {
    this.deps.emit({ type: "state", state });
  }
}

/** Definición de herramienta para el uso de contexto. Las de servidor de Anthropic, a tanto fijo. */
function toolSpec(tool: BetaToolUnion, mcp: McpToolset | null): ToolSpec {
  const t = tool as { name?: string; description?: string; input_schema?: unknown; type?: string };
  if (t.type === "computer_toolset_20260801") return { name: "computer", fixedTokens: 1500 };
  if (t.input_schema === undefined) return { name: t.name, fixedTokens: 300 };
  return {
    name: t.name,
    description: t.description,
    parameters: t.input_schema,
    mcp: t.name !== undefined && (mcp?.has(t.name) ?? false),
  };
}

// ---------------------------------------------------------------------------

/** Sustituye por texto las capturas antiguas de los resultados de herramientas, por tandas (ver imagesToOmit). */
function keepRecentToolImages(history: BetaMessageParam[]): void {
  const refs: Array<{ list: Array<{ type: string }>; index: number }> = [];
  for (const message of history) {
    const content = message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type !== "tool_result" || !Array.isArray(block.content)) continue;
      const list = block.content;
      list.forEach((item, index) => {
        if (item.type === "image") refs.push({ list, index });
      });
    }
  }
  const omit = imagesToOmit(refs.length);
  for (let i = 0; i < omit; i++) {
    const ref = refs[i];
    (ref.list as unknown[])[ref.index] = { type: "text", text: IMAGE_OMITTED };
  }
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

/** Un mensaje guardado, tal como va en el historial de este motor. */
function savedMessage(t: SessionTurn): BetaMessageParam {
  return { role: t.role, content: t.role === "user" ? t.text : stripNotes(t.text) };
}
