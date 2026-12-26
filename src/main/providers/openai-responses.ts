// Motor de la OpenAI Responses API (clave de OpenAI o plan de ChatGPT, que solo admite POST /v1/responses).
import { prepareAttachments, responsesContent, type EngineAttachment } from "./attachments";
import { interjectionPrompt, joinInterjections } from "./interject";
import { EXPRESSIONS_TOOL_DESCRIPTION, EXPRESSIONS_TOOL_NAME, EXPRESSIONS_TOOL_PARAMETERS } from "../expressions";
import { END_CALL_TOOL_DESCRIPTION, END_CALL_TOOL_NAME, END_CALL_TOOL_PARAMETERS } from "../voice-call";
import { CUT_OFF, doneEvent, emitPart } from "./visible";
import { BOARD_TOOL_DESCRIPTION, BOARD_TOOL_NAME, BOARD_TOOL_PARAMETERS } from "../board/tool";
import { CAMERA_TOOL_DESCRIPTION, CAMERA_TOOL_NAME, CAMERA_TOOL_PARAMETERS } from "../camera";
import { SHOW_IMAGE_TOOL } from "../agent/show-image";
import { SUBAGENTS_TOOL, workerPrompt, workerTools } from "../agent/subagents";
import { PHONE_TOOL_DESCRIPTION, PHONE_TOOL_NAME, PHONE_TOOL_PARAMETERS } from "../phone";
import { PC_TOOL_DESCRIPTION, PC_TOOL_NAME, PC_TOOL_PARAMETERS, PC_TOOL_PARAMETERS_TEXT } from "../pc";
import { SECURE_FORM_TOOL_DESCRIPTION, SECURE_FORM_TOOL_NAME, SECURE_FORM_TOOL_PARAMETERS } from "../secure-form";
import OpenAI from "openai";
import type { CharacterState, SessionTurn, Settings } from "../../shared/types";
import { getProvider, webSearchMode } from "../../shared/types";
import type { McpToolset } from "../mcp/toolset";
import type { EngineDeps, IAssistant } from "./types";
import { computeContextUsage, type ToolSpec } from "../context/usage";
import { capWindow, contextWindow, rememberWindow } from "../context/window";
import { FINISH_SKILL, SkillLearner } from "../skill-learning";
import { TaskRoute, SHORT_PROMPT } from "./auto-model";
import { markResult, markScreen } from "../context/repeated-results";
import { PLAN, CHECK, CHECK_PROMPT, controlTool, draftMessage, forgetDrafts } from "../agent/work";
import { NOTE_RULE, stateNote } from "../agent/note";
import { NoteFilter, stripNotes } from "../../shared/state-note";
import { ASK_USER } from "../agent/decision";
import { historyTool } from "../context/history";
import { HistoryCompactor, estimateTokens, type CompleteFn } from "../context/compact";
import { autoMemories } from "../memory/auto";
import { BOTS_TOOL } from "../bots";
import { ERRANDS_PROMPT, ERRANDS_TOOL } from "../errands/errands";
import { diaryContext } from "../sessions/diary";
import {
  MEMORY_TOOL_DESCRIPTION,
  MEMORY_TOOL_NAME,
  MEMORY_TOOL_PARAMETERS,
  lastSaid,
  memoryPromptSection,
  showsForgotten,
} from "../memory/tool";
import { WEB_SEARCH_PROMPT, searchLabel } from "../search/tavily";
import { FILES_TOOL_NAME, COMMAND_TOOL_NAME } from "../hands/types";
import { BROWSER_TOOL_DESCRIPTION, BROWSER_TOOL_NAME, BROWSER_TOOL_PARAMETERS } from "../browser/tool";
import {
  NOTIFY_TOOL_DESCRIPTION,
  NOTIFY_TOOL_NAME,
  NOTIFY_TOOL_PARAMETERS,
  TASKS_TOOL_DESCRIPTION,
  TASKS_TOOL_NAME,
  TASKS_TOOL_PARAMETERS,
  tasksPromptSection,
} from "../tasks/tool";
import {
  COMMAND_TOOL_DESCRIPTION,
  COMMAND_TOOL_PARAMETERS,
  FILES_TOOL_DESCRIPTION,
  FILES_TOOL_PARAMETERS,
} from "../hands/tool";
import { SCREEN_TOOL_DESCRIPTION, SCREEN_TOOL_NAME, SCREEN_TOOL_PARAMETERS } from "../screen";
import {
  COMPUTER_TOOL_DESCRIPTION,
  COMPUTER_TOOL_PARAMETERS,
  ComputerTurn,
  NOT_EXECUTED,
  STOPPED_BY_USER,
  describeEngineError,
  modelEffortParams,
  genericSystemPrompt,
  keepRecentResponseImages,
  runComputerCalls,
  screenActions,
  type ComputerImage,
} from "./shared";

type InputItem = OpenAI.Responses.ResponseInputItem;
type ResponsesCreateParams = OpenAI.Responses.ResponseCreateParamsStreaming;

const BASE_URL = "https://api.openai.com/v1";

interface PendingCall {
  call_id: string;
  name: string;
  arguments: string;
}

interface StreamedTurn {
  text: string;
  calls: PendingCall[];
  incomplete: boolean;
  /** Uso que devolvió la API al completar la respuesta. */
  /** Uso que devolvió la API, si lo dio. `input` no incluye `cache`. */
  usage?: { input: number; output: number; cache: number };
  /** ms hasta el primer dato de la respuesta. */
  first?: number;
}

export class ResponsesAssistant implements IAssistant {
  /** Historial stateless (store: false): se reconstruye sin ids del servidor ni elementos de razonamiento. */
  private items: InputItem[] = [];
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
  /** true cuando la sección de manos aún hay que calcularla (en la siguiente petición). */
  private handsPending = false;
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
  /** Sección "## Pantalla" del prompt, fijada al empezar la conversación (ver IScreenRouter.promptSection). */
  private screenSection = "";
  /** true cuando la pantalla de la conversación aún hay que elegir (reset) en la siguiente petición. */
  private screenPending = false;
  /** Servicios conectados (MCP) de la conversación, fijados al empezarla (ver mcp/toolset.ts). */
  private mcp: McpToolset | null = null;
  /** true cuando las herramientas MCP aún hay que prepararlas (en la siguiente petición). */
  private mcpPending = false;
  private client: OpenAI | null = null;
  private clientKey = "";
  /** Instrucciones y herramientas de la última petición, para el uso de contexto. */
  private lastRequest: { system: string; tools: ToolSpec[] } | null = null;
  /** Resume el historial al acercarse al límite de contexto (ver context/compact.ts). */
  private readonly compactor = new HistoryCompactor<InputItem>(
    e => this.deps.emit(e),
    (summary, previous) => this.deps.saveCheckpoint?.(summary, previous),
    () => autoMemories(this.deps),
  );
  private abort: AbortController | null = null;
  private _busy = false;

  /** Tras un rechazo por parámetros de razonamiento, no se vuelven a enviar. */
  private readonly omitReasoning = new Set<string>();

  // Estado por petición (send).
  private visibleTurns: string[] = [];
  /** Trozos de visibleTurns ya enviados como message_part. */
  private partsSent = 0;
  private talking = false;

  constructor(
    private readonly deps: EngineDeps,
    private readonly provider: "openai" | "chatgpt",
  ) {}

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
    this.visibleTurns = [];
    this.partsSent = 0;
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
      const config = settings.providers[this.provider];
      const prepared = prepareAttachments(attachments, this.provider, config.model, config.vision);
      for (const notice of prepared.notices) this.deps.emit({ type: "notice", text: notice });
      // Lo que se habló en el otro equipo desde la última vez (conversación principal), en su sitio del historial.
      for (const t of this.deps.news?.() ?? []) history.push(savedMessage(t));
      this.compactor.beginTurn(history.length);
      if (this.deps.skills) await this.compactor.loadSkills(this.deps.skills, text, abort.signal);
      history.push({ role: "user", content: responsesContent(text, prepared) });
      ctx = new ComputerTurn(text, abort.signal, this.deps, settings);
      ctx.mcp = this.mcp;
      ctx.history = history;
      this.setState("thinking");

      const route = new TaskRoute(settings, this.deps, text, !!attachments?.length || this.compactor.usingSkill, this.compactor.usingSkill ? undefined : prepared.included);
      const reply = await route.delegate(abort.signal);
      if (reply) {
        history.push({ role: "assistant", content: reply });
        this.visibleTurns.push(reply);
        this.deps.emit({ type: "text_delta", text: reply });
        return;
      }
      await this.runLoop(settings, history, ctx, label, route);
    } catch (err) {
      if (!abort.signal.aborted) {
        this.deps.emit({ type: "error", message: describeEngineError(err, label) });
        this.setState("error");
      }
    } finally {
      this.compactor.clearSkills();
      const stopped = abort.signal.aborted;
      if (history) {
        forgetDrafts(history);
        // Cada function_call necesita su function_call_output.
        closeDanglingCalls(history, stopped ? STOPPED_BY_USER : NOT_EXECUTED);
      }
      this.deps.emit(doneEvent(this.visibleTurns, this.partsSent, stopped));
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
    this.compactor.reset();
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
    this.deps.emit({ type: "conversation_reset", reason });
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

  /**
   * Igual que reset(), pero en silencio y rellenando el historial con la conversación guardada.
   * No hay estado en el servidor que limpiar: el motor trabaja con store: false y sin previous_response_id.
   */
  loadHistory(turns: readonly SessionTurn[]): void {
    this.stop();
    // Array nuevo (no se modifica el anterior) para que una petición en curso no contamine la conversación cargada.
    const restored = this.compactor.restore(turns, this.deps.getSummary?.());
    this.items = restored.map(savedMessage);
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
  }

  // ---------------------------------------------------------------------------

  /** Búsqueda web activa para una conversación nueva: ajuste activo y (nativa o con clave de Tavily). */
  private webSearchFor(settings: Settings): boolean {
    return settings.webSearch && (webSearchMode(this.provider) === "native" || Boolean(this.deps.getSearchKey()));
  }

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
    route: TaskRoute,
  ): Promise<void> {
    const signal = ctx.signal;
    const supplemental = await ctx.work.begin(route,signal);
    if (supplemental) history.push(draftMessage(supplemental));
    const learner = new SkillLearner(this.deps, ctx.requestText, this.compactor.usingSkill);
    while (!signal.aborted) {
      if (ctx.work.exhausted) { this.visibleTurns.push(ctx.work.exhausted); return; }
      const client = await this.clientFor(label);
      keepRecentResponseImages(history);
      const learn = !ctx.work.incomplete && await learner.available();
      ctx.clock.start();
      const { value: turn, used } = await route.run(signal, selected =>
        this.fitTurn(client, selected, history, signal, ctx.work.guidance, learn, route.compact, ctx.work.checkOnly, ctx.requestText), ctx.work.calm);
      ctx.clock.thought(used, turn.first, turn.usage);
      if (ctx.work.checkOnly && turn.calls.some(call => call.name !== PLAN.name))
        throw new Error("Se rechazó una acción ajena a la verificación.");
      if (turn.calls.length === 1 && turn.calls[0].name === FINISH_SKILL.name && !turn.incomplete) {
        const reply = ctx.work.incomplete ? undefined : await learner.finish(turn.calls[0].arguments, signal);
        if (reply) {
          turn.text = [turn.text.trim(), reply].filter(Boolean).join("\n\n");
          turn.calls = [];
        }
      }

      // Solo texto visible y llamadas: nunca se devuelven elementos de razonamiento.
      if (turn.text) history.push({ role: "assistant", content: turn.text });
      for (const call of turn.calls) {
        history.push({ type: "function_call", call_id: call.call_id, name: call.name, arguments: call.arguments });
      }
      this.reportUsage(used, history, turn.usage);
      if (signal.aborted) return;

      if (turn.text.trim()) this.visibleTurns.push(turn.text.trim());

      if (turn.incomplete) {
        this.visibleTurns.push(CUT_OFF);
        return;
      }
      if (turn.calls.length === 0) {
        if (!ctx.work.review(turn.text)) return;
        // Sustituye la pausa por un nuevo intento sin simular un mensaje del usuario.
        history.pop();
        this.visibleTurns.pop();
        continue;
      }

      // Lo escrito antes de usar las herramientas sale ya como mensaje propio.
      this.partsSent = emitPart(this.visibleTurns, this.partsSent, this.deps.emit);

      const run = await runComputerCalls(
        turn.calls.map((call) => ({ id: call.call_id, name: call.name, argumentsJson: call.arguments })),
        ctx,
      );
      // Se envían todos los resultados juntos, también si se detuvo a mitad del lote.
      const { observations } = run;
      ctx.clock.acted(screenActions(observations, ctx.work.toolName), !!run.attention);
      const hasImage = run.images.length > 0;
      ctx.work.observe(observations, hasImage,run.images[0]?.data,run.attention);
      learner.observe(observations, hasImage);
      const proposal = await ctx.work.assist(observations,signal,run.images.length === 1 ? run.images[0] : undefined);
      if (proposal) run.results[0].text += "\n" + proposal;
      for (const result of run.results) {
        history.push(markResult<InputItem>({ type: "function_call_output", call_id: result.id, output: result.text },result.version));
      }
      if (run.images.length > 0) {
        history.push({
          role: "user",
          content: [{ type: "input_text", text: "Resultado en pantalla:" }, ...run.images.map(imagePart)],
        });
      }
      if (signal.aborted) return;
      this.pushInterjections(history, ctx);
      this.setState("thinking");
    }
  }

  /** Añade como mensaje del usuario lo que escribió mientras se trabajaba (nada si no hay). */
  private pushInterjections(history: InputItem[], ctx: ComputerTurn): void {
    const items = this.deps.takeInterjections?.() ?? [];
    if (items.length === 0) return;
    ctx.work.redirect();
    const joined = joinInterjections(items);
    const config = this.deps.getSettings().providers[this.provider];
    const prepared = prepareAttachments(joined.attachments, this.provider, config.model, config.vision);
    for (const notice of prepared.notices) this.deps.emit({ type: "notice", text: notice });
    history.push({ role: "user", content: responsesContent(interjectionPrompt(joined.text), prepared) });
  }

  private buildPrompt(settings: Settings, learn: boolean) {
    const cfg = settings.providers[this.provider];
    const vision = cfg.vision;
    const tools: OpenAI.Responses.Tool[] = [];
    if (this.deps.worker) {
      // Subagente: solo leer.
      for (const { name, description, parameters } of workerTools(this.deps.worker, this.handsActive, this.mcp, false)) {
        tools.push({ type: "function", name, description, parameters, strict: false });
      }
      if (this.webSearchActive) tools.push({ type: "web_search" });
      return { instructions: workerPrompt(this.deps.worker, [this.handsSection, this.mcp?.section, this.webSearchActive && WEB_SEARCH_PROMPT]), tools };
    }
    if (vision) {
      tools.push(
        {
          type: "function",
          name: "computer",
          description: COMPUTER_TOOL_DESCRIPTION,
          parameters: COMPUTER_TOOL_PARAMETERS,
          strict: false,
        },
        // Cambio de pantalla (PC o host): solo con computer use, que es lo único que ofrece la visión.
        {
          type: "function",
          name: SCREEN_TOOL_NAME,
          description: SCREEN_TOOL_DESCRIPTION,
          parameters: SCREEN_TOOL_PARAMETERS,
          strict: false,
        },
      );
    }
    for (const tool of vision && (this.deps.windowsUI || this.deps.linuxUI) ? [PLAN, controlTool(this.deps)] : [PLAN]) {
      tools.push({ type: "function", ...tool, strict: false });
    }
    tools.push({ type: "function", ...ASK_USER, strict: false });
    if (this.deps.history) tools.push({ type: "function", ...historyTool(this.deps), strict: false });
    // La memoria se ofrece con o sin visión, según la fijada al empezar la conversación.
    if (this.memorySection) {
      tools.push({
        type: "function",
        name: MEMORY_TOOL_NAME,
        description: MEMORY_TOOL_DESCRIPTION,
        parameters: MEMORY_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Navegador del host: texto, así que con o sin visión.
    if (this.browserActive) {
      tools.push({
        type: "function",
        name: BROWSER_TOOL_NAME,
        description: BROWSER_TOOL_DESCRIPTION,
        parameters: BROWSER_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Enseñar en el chat una imagen que ya recibió: solo con visión.
    if (vision && this.deps.showImage) tools.push({ type: "function", ...SHOW_IMAGE_TOOL, strict: false });
    // Cámara del PC: solo con visión (el modelo tiene que ver la foto).
    if (vision && this.deps.camera) {
      tools.push({
        type: "function",
        name: CAMERA_TOOL_NAME,
        description: CAMERA_TOOL_DESCRIPTION,
        parameters: CAMERA_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Placa ESP32 vinculada a este PC: texto, así que con o sin visión.
    if (this.deps.board?.isAvailable()) {
      tools.push({
        type: "function",
        name: BOARD_TOOL_NAME,
        description: BOARD_TOOL_DESCRIPTION,
        parameters: BOARD_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Teléfono del usuario (cerebro del host): solo con visión (las capturas vuelven como imagen).
    if (vision && this.deps.phone) {
      tools.push({
        type: "function",
        name: PHONE_TOOL_NAME,
        description: PHONE_TOOL_DESCRIPTION,
        parameters: PHONE_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Formularios seguros: texto, así que con o sin visión.
    if (this.deps.secureForm) {
      tools.push({
        type: "function",
        name: SECURE_FORM_TOOL_NAME,
        description: SECURE_FORM_TOOL_DESCRIPTION,
        parameters: SECURE_FORM_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Lemo del PC (cerebro del host): la captura final solo con visión.
    if (this.deps.pc) {
      tools.push({
        type: "function",
        name: PC_TOOL_NAME,
        description: PC_TOOL_DESCRIPTION,
        parameters: vision ? PC_TOOL_PARAMETERS : PC_TOOL_PARAMETERS_TEXT,
        strict: false,
      });
    }
    // Expresiones de la cara: texto, así que con o sin visión.
    if (this.deps.expressions) {
      tools.push({
        type: "function",
        name: EXPRESSIONS_TOOL_NAME,
        description: EXPRESSIONS_TOOL_DESCRIPTION,
        parameters: EXPRESSIONS_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Colgar la llamada de voz: texto, así que con o sin visión.
    if (this.deps.voiceCall) {
      tools.push({
        type: "function",
        name: END_CALL_TOOL_NAME,
        description: END_CALL_TOOL_DESCRIPTION,
        parameters: END_CALL_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Tareas programadas y aviso al móvil: texto, así que con o sin visión.
    if (this.tasksActive) {
      tools.push({
        type: "function",
        name: TASKS_TOOL_NAME,
        description: TASKS_TOOL_DESCRIPTION,
        parameters: TASKS_TOOL_PARAMETERS,
        strict: false,
      });
    }
    if (this.errandsActive) tools.push({ type: "function", ...ERRANDS_TOOL, strict: false });
    if (this.deps.bots) tools.push({ type: "function", ...BOTS_TOOL, strict: false });
    if (this.notifyActive) {
      tools.push({
        type: "function",
        name: NOTIFY_TOOL_NAME,
        description: NOTIFY_TOOL_DESCRIPTION,
        parameters: NOTIFY_TOOL_PARAMETERS,
        strict: false,
      });
    }
    // Manos: files y run_command, con o sin visión, según las fijadas al empezar la conversación.
    if (this.handsActive) {
      tools.push(
        {
          type: "function",
          name: FILES_TOOL_NAME,
          description: FILES_TOOL_DESCRIPTION,
          parameters: FILES_TOOL_PARAMETERS,
          strict: false,
        },
        {
          type: "function",
          name: COMMAND_TOOL_NAME,
          description: COMMAND_TOOL_DESCRIPTION,
          parameters: COMMAND_TOOL_PARAMETERS,
          strict: false,
        },
      );
    }
    // Servicios conectados (MCP): texto, así que con o sin visión.
    for (const tool of this.mcp?.tools ?? []) {
      tools.push({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: false,
      });
    }
    // Subagentes: texto, así que con o sin visión.
    if (this.deps.subagents?.isAvailable()) tools.push({ type: "function", ...SUBAGENTS_TOOL, strict: false });
    // Búsqueda web nativa de OpenAI: herramienta "web_search" del propio proveedor.
    if (this.webSearchActive) {
      tools.push({ type: "web_search" });
    }
    const instructions =
      genericSystemPrompt(vision) + "\n" + NOTE_RULE + this.persona +
      (this.memorySection ? `\n\n${this.memorySection}` : "") +
      (vision && this.screenSection ? `\n\n${this.screenSection}` : "") +
      (this.handsActive && this.handsSection ? `\n\n${this.handsSection}` : "") +
      (this.browserActive && this.browserSection ? `\n\n${this.browserSection}` : "") +
      (this.tasksSection ? `\n\n${this.tasksSection}` : "") +
      (this.mcp ? `\n\n${this.mcp.section}` : "") +
      (this.webSearchActive ? `\n\n${WEB_SEARCH_PROMPT}` : "") +
      (this.deps.expressions ? `\n\n${this.deps.expressions.promptSection()}` : "");
    if (learn) tools.push({ type: "function", ...FINISH_SKILL, strict: false });
    return { instructions, tools };
  }

  /** Un turno que cabe en el contexto: resume el historial antes si hace falta (o si el servidor lo rechaza). */
  private fitTurn(client: OpenAI, settings: Settings, history: InputItem[], signal: AbortSignal, guidance: string, learn: boolean, compact: boolean, checking:boolean, text: string): Promise<StreamedTurn> {
    const model = settings.providers[this.provider].model.trim();
    // Las fases de una sola consulta llevan el estado en el prompt; en las demás va al final (ver note.ts).
    const single = checking || compact;
    const build = () => {
      const prompt = checking ? {instructions:CHECK_PROMPT,tools:[{type:"function" as const,...CHECK,strict:false}]} : compact
        ? { instructions: SHORT_PROMPT + this.persona + (this.memorySection ? "\n" + this.memorySection : ""), tools: [] }
        : this.buildPrompt(settings, learn);
      if (guidance && single) prompt.instructions += "\n" + guidance;
      return prompt;
    };
    let prompt = build();
    const note = single ? "" : stateNote(guidance);
    return this.compactor.guard(history, {
      signal,
      window: async () => capWindow(await contextWindow(this.provider, model), this.deps.getSettings().contextLimit).tokens,
      promptTokens: estimateTokens([prompt, note]),
      restWhenCold: this.deps.longThread?.(),
      onWindow: (tokens) => rememberWindow(this.provider, model, tokens),
      onCompacted: () => {
        if (!this.deps.longThread?.()) return;
        this.remember(text);
        prompt = build();
      },
      complete: (...query) => this.complete(client, model, ...query),
      request: () => this.streamTurn(client, settings, prompt, [
        ...this.compactor.withSummary(history, "input_text"),
        ...(note ? [{ role: "developer" as const, content: note }] : []),
      ], signal),
    });
  }

  private async complete(client: OpenAI, model: string, ...[system, user, signal]: Parameters<CompleteFn>): Promise<string> {
    // En streaming y sin max_output_tokens: el plan de ChatGPT no acepta otra cosa.
    const stream = await client.responses.create(
      {
        model,
        instructions: system,
        input: [{ role: "user", content: [{ type: "input_text", text: user }] }],
        stream: true,
        store: false,
      },
      { signal },
    );
    let text = "";
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") text += event.delta;
    }
    return text;
  }

  async ask(...query: Parameters<CompleteFn>): Promise<string> {
    const settings = this.deps.getSettings();
    return this.complete(await this.clientFor(getProvider(this.provider).label), settings.providers[this.provider].model.trim(), ...query);
  }

  /** Un turno con reintento sin parámetros de razonamiento si el proveedor los rechaza. */
  private async streamTurn(
    client: OpenAI,
    settings: Settings,
    prompt: ReturnType<ResponsesAssistant["buildPrompt"]>,
    history: InputItem[],
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const effort = this.omitReasoning.has(settings.providers[this.provider].model)
      ? {}
      : modelEffortParams(this.provider, settings, "responses");
    const sentEffort = Object.keys(effort).length > 0;
    try {
      return await this.streamOnce(client, settings, prompt, history, effort, signal);
    } catch (err) {
      if (sentEffort && !signal.aborted && isReasoningRejection(err)) {
        this.omitReasoning.add(settings.providers[this.provider].model);
        if (this.deps.worker) this.deps.worker.effortRejected = true;
        return this.streamOnce(client, settings, prompt, history, {}, signal);
      }
      throw err;
    }
  }

  private async streamOnce(
    client: OpenAI,
    settings: Settings,
    prompt: ReturnType<ResponsesAssistant["buildPrompt"]>,
    history: InputItem[],
    extra: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const instructions = prompt.instructions + this.compactor.section();
    const { tools } = prompt;
    this.lastRequest = {
      system: instructions,
      tools: tools.map((tool): ToolSpec => {
        if (tool.type !== "function") return { name: tool.type, fixedTokens: 300 };
        return {
          name: tool.name,
          description: tool.description ?? undefined,
          parameters: tool.parameters,
          mcp: this.mcp?.has(tool.name) ?? false,
        };
      }),
    };

    // No se envían max_output_tokens, temperature, top_p, truncation, metadata, user ni previous_response_id
    // (el plan de ChatGPT los rechaza). effortParams solo produce el campo de razonamiento.
    const body: ResponsesCreateParams = {
      model: settings.providers[this.provider].model.trim(),
      instructions,
      input: history,
      tools,
      stream: true,
      store: false,
      ...(extra as Partial<ResponsesCreateParams>),
    };

    const checking = instructions.startsWith(CHECK_PROMPT);
    if (checking) body.tool_choice = "required";
    const stream = await client.responses.create(body, { signal }).catch(err => {
      if (!checking || signal.aborted || ![400,422].includes(err?.status)) throw err;
      delete body.tool_choice;
      return client.responses.create(body, { signal });
    });

    this.talking = false;
    let text = "";
    const notes = new NoteFilter();
    const show = (shown: string): void => {
      if (!shown) return;
      text += shown;
      if (!this.talking) {
        this.talking = true;
        this.setState("talking");
      }
      this.deps.emit({ type: "text_delta", text: shown });
    };
    const calls: PendingCall[] = [];
    let completed = false;
    let incomplete = false;
    let usage: StreamedTurn["usage"];
    const began = Date.now();
    let first = 0;
    // Búsquedas ya anunciadas (una sola línea de estado por llamada).
    const searchesNoted = new Set<string>();

    for await (const event of stream) {
      first ||= Date.now() - began || 1;
      switch (event.type) {
        case "response.output_text.delta":
          show(notes.push(event.delta));
          break;
        case "response.web_search_call.in_progress":
        case "response.web_search_call.searching":
          // Solo informativo: la búsqueda la ejecuta OpenAI. Sin consulta visible en el evento.
          if (!searchesNoted.has(event.item_id)) {
            searchesNoted.add(event.item_id);
            this.deps.emit({ type: "action", label: searchLabel(undefined) });
          }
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
          usage = usageOf(event.response.usage) ?? usage;
          completed = true;
          if (event.response.status === "incomplete") incomplete = true;
          break;
        case "response.incomplete":
          usage = usageOf(event.response.usage) ?? usage;
          completed = true;
          incomplete = true;
          break;
        case "response.failed":
          throw Object.assign(new Error(event.response.error?.message ?? "Respuesta fallida."), {code:event.response.error?.code});
        case "error":
          throw Object.assign(new Error(event.message), {code:event.code});
        default:
          break;
      }
    }

    // Solo cuenta como correcto un turno que llegó a response.completed.
    if (!completed) {
      throw new Error("La conexión se cortó antes de terminar la respuesta.");
    }
    show(notes.end(calls.length === 0));
    return { text, calls, incomplete, usage, first };
  }

  /** Emite el uso de contexto tras una respuesta. No bloquea: la ventana del modelo se pide aparte. */
  private reportUsage(settings: Settings, history: InputItem[], usage: StreamedTurn["usage"]): void {
    const request = this.lastRequest;
    const model = settings.providers[this.provider].model.trim();
    // El gasto de tokens se acumula en la conversación aunque falte el prompt de la última petición.
    if (usage && (usage.input > 0 || usage.output > 0)) {
      this.deps.emit({
        type: "token_usage",
        provider: this.provider,
        model,
        cache: usage.cache,
        input: usage.input,
        output: usage.output,
      });
    }
    if (!request) return;
    // Lo leído de la caché cuesta menos, pero ocupa el mismo contexto.
    const actual = usage && { input: usage.input + usage.cache, output: usage.output };
    this.compactor.recordUsage(history.length, actual);
    const snapshot = [...this.compactor.withSummary(history, "input_text")];
    const memory = this.memorySection;
    const mcp = this.mcp?.section ?? "";
    const contextLimit = this.deps.getSettings().contextLimit;
    void contextWindow(this.provider, model).then((raw) => {
      const window = capWindow(raw, contextLimit);
      // Si la conversación cambió mientras tanto (reinicio, otra cargada), no se avisa.
      if (this.items !== history) return;
      this.deps.emit({
        type: "context_usage",
        usage: computeContextUsage({
          model,
          system: { instructions: request.system.replace(memory, "").replace(mcp, ""), memory, mcp },
          tools: request.tools,
          history: snapshot,
          actual: actual && actual.input > 0 ? actual : undefined,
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

// ---------------------------------------------------------------------------

function imagePart(image: ComputerImage): OpenAI.Responses.ResponseInputImage {
  const part:OpenAI.Responses.ResponseInputImage = {
    type: "input_image",
    image_url: `data:${image.mediaType};base64,${image.data}`,
    detail: "high",
  };
  return image.camera ? part : markScreen(part,image.data,image.mediaType);
}

/** Uso de la API de Responses, con la caché separada de la entrada. Los de caché son parte de input_tokens. */
function usageOf(usage: unknown): StreamedTurn["usage"] {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } | null };
  const cached = u.input_tokens_details?.cached_tokens ?? 0;
  return {
    cache: cached,
    input: Math.max(0, (u.input_tokens ?? 0) - cached),
    output: u.output_tokens ?? 0,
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

/** Un mensaje guardado, tal como va en el historial de este motor. */
function savedMessage(t: SessionTurn): InputItem {
  return t.role === "user"
    ? { role: "user", content: [{ type: "input_text", text: t.text }] }
    : { role: "assistant", content: stripNotes(t.text) };
}
