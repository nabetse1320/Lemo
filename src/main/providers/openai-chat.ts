import { randomUUID } from "node:crypto";
// Motor para APIs compatibles con Chat Completions (OpenRouter, DeepSeek, Gemini, xAI, Ollama, otras).
import { chatContent, prepareAttachments, type EngineAttachment } from "./attachments";
import { interjectionPrompt, joinInterjections } from "./interject";
import { EXPRESSIONS_TOOL_DESCRIPTION, EXPRESSIONS_TOOL_NAME, EXPRESSIONS_TOOL_PARAMETERS } from "../expressions";
import { END_CALL_TOOL_DESCRIPTION, END_CALL_TOOL_NAME, END_CALL_TOOL_PARAMETERS } from "../voice-call";
import { doneEvent, emitPart } from "./visible";
import { CAMERA_TOOL_DESCRIPTION, CAMERA_TOOL_NAME, CAMERA_TOOL_PARAMETERS } from "../camera";
import { PHONE_TOOL_DESCRIPTION, PHONE_TOOL_NAME, PHONE_TOOL_PARAMETERS } from "../phone";
import { PC_TOOL_DESCRIPTION, PC_TOOL_NAME, PC_TOOL_PARAMETERS, PC_TOOL_PARAMETERS_TEXT } from "../pc";
import { SECURE_FORM_TOOL_DESCRIPTION, SECURE_FORM_TOOL_NAME, SECURE_FORM_TOOL_PARAMETERS } from "../secure-form";
import OpenAI from "openai";
import type { CharacterState, ProviderId, SessionTurn, Settings } from "../../shared/types";
import { getProvider, webSearchMode } from "../../shared/types";
import type { McpToolset } from "../mcp/toolset";
import type { EngineDeps, Credentials, IAssistant } from "./types";
import { computeContextUsage, type ToolSpec } from "../context/usage";
import { capWindow, contextWindow, rememberWindow } from "../context/window";
import { FINISH_SKILL, SkillLearner } from "../skill-learning";
import { TaskRoute, SHORT_PROMPT } from "./auto-model";
import { markResult, markScreen } from "../context/repeated-results";
import { PLAN, CHECK, CHECK_PROMPT, controlTool, draftMessage, forgetDrafts } from "../agent/work";
import { ASK_USER } from "../agent/decision";
import { HISTORY_TOOL } from "../context/history";
import { HistoryCompactor, estimateTokens } from "../context/compact";
import {
  MEMORY_TOOL_DESCRIPTION,
  MEMORY_TOOL_NAME,
  MEMORY_TOOL_PARAMETERS,
  memoryPromptSection,
} from "../memory/tool";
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
import {
  WEB_SEARCH_PROMPT,
  WEB_SEARCH_TOOL_DESCRIPTION,
  WEB_SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_PARAMETERS,
} from "../search/tavily";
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
  keepRecentChatImages,
  resolveBaseUrl,
  runComputerCalls,
  type ComputerCall,
  type ComputerImage,
  providerHeaders,
} from "./shared";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type AssistantParam = OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam & {
  /** DeepSeek (modo pensamiento): debe devolverse en las peticiones siguientes si hubo herramientas. */
  reasoning_content?: string;
};
type ToolCallParam = OpenAI.Chat.Completions.ChatCompletionMessageToolCall;
type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;
type ChatCreateParams = OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming;
/**
 * Extensión de OpenRouter: complemento "web" (búsqueda nativa). El SDK no tipa `plugins`,
 * así que se añade como campo extra al cuerpo de la petición.
 */
interface OpenRouterWebExtra {
  plugins: Array<{ id: "web"; max_results: number }>;
}
/** Delta del chunk con el campo extra de DeepSeek (el SDK no lo tipa). */
type ChunkDelta = OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & {
  reasoning_content?: string | null;
};

const CUT_OFF = "(respuesta cortada)";

interface StreamedTurn {
  text: string;
  reasoning: string;
  toolCalls: ComputerCall[];
  finishReason: string | null;
  /** Uso que devolvió la API (stream_options.include_usage), si lo dio. `input` no incluye `cache`. */
  usage?: { input: number; output: number; cache: number };
}

export class ChatAssistant implements IAssistant {
  private messages: ChatMessage[] = [];
  /** Id de la conversación para el proveedor (x-opencode-session en OpenCode Go); cambia con cada una nueva. */
  private conversationKey = randomUUID();
  /** Memoria de la conversación (vacía si estaba desactivada al empezarla); no se recalcula por petición. */
  private memorySection = "";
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
  /** Sección «## Tareas programadas» del prompt, fijada con tasksActive / notifyActive. */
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
  private clientSig = "";
  private abort: AbortController | null = null;
  private _busy = false;

  /** Tras un rechazo por parámetros de razonamiento, no se vuelven a enviar. */
  private readonly omitEffort = new Set<string>();
  /** Tras un rechazo de stream_options (servidores antiguos), no se vuelve a pedir el uso. */
  private omitUsage = false;
  /** Prompt de sistema y herramientas de la última petición, para el uso de contexto. */
  private lastRequest: { system: string; tools: ToolSpec[] } | null = null;
  /** URL base y clave de la conversación, para preguntar la ventana de contexto del modelo. */
  private windowSource: { baseUrl: string; apiKey?: string } | null = null;
  /** Resume el historial al acercarse al límite de contexto (ver context/compact.ts). */
  private readonly compactor: HistoryCompactor<ChatMessage>;

  // Estado por petición (send).
  private visibleTurns: string[] = [];
  /** Trozos de visibleTurns ya enviados como message_part. */
  private partsSent = 0;
  private talking = false;

  constructor(
    private readonly deps: EngineDeps,
    private readonly provider: ProviderId,
  ) {
    this.compactor = new HistoryCompactor<ChatMessage>(
      e => this.deps.emit(e),
      (summary, previous) => this.deps.saveCheckpoint?.(summary, previous),
    );
  }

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
    let history: ChatMessage[] | null = null;
    let ctx: ComputerTurn | null = null;
    try {
      const settings = this.deps.getSettings();
      if (!settings.providers[this.provider].model.trim()) {
        this.deps.emit({ type: "error", message: `Elige un modelo de ${label} en Ajustes (⚙).` });
        this.setState("error");
        return;
      }

      const creds = await this.deps.getCredentials(this.provider);
      const baseUrl = resolveBaseUrl(this.provider, settings);
      const client = this.getClient(creds, baseUrl);
      this.windowSource = { baseUrl, apiKey: creds.apiKey ?? creds.accessToken };

      // Se captura la referencia: si reset() se llama durante la petición,
      // esta lista queda desconectada y no contamina la nueva conversación.
      history = this.messages;
      // Al empezar la conversación se fija la memoria; durante toda ella se usa esa misma copia.
      if (history.length === 0) {
        this.memorySection = settings.memory ? memoryPromptSection(this.deps.memory.list()) : "";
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
      this.compactor.beginTurn(history.length);
      if (this.deps.skills) await this.compactor.loadSkills(this.deps.skills, text, abort.signal);
      history.push({ role: "user", content: chatContent(text, prepared) });
      ctx = new ComputerTurn(text, abort.signal, this.deps, settings);
      ctx.mcp = this.mcp;
      this.setState("thinking");

      const route = new TaskRoute(settings, this.deps, text, !!attachments?.length || this.compactor.usingSkill, this.compactor.usingSkill ? undefined : prepared.included);
      const reply = await route.delegate(abort.signal);
      if (reply) {
        history.push({ role: "assistant", content: reply });
        this.visibleTurns.push(reply);
        this.deps.emit({ type: "text_delta", text: reply });
        return;
      }
      await this.runLoop(client, settings, history, ctx, route);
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
        // Mantiene el historial válido: cada tool_call debe tener su mensaje tool.
        closeDanglingToolCalls(history, stopped ? STOPPED_BY_USER : NOT_EXECUTED);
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
    this.messages = [];
    this.conversationKey = randomUUID();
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
    this.tasksSection = "";
    this.screenSection = "";
    this.screenPending = false;
    this.mcp = null;
    this.mcpPending = false;
    this.deps.emit({ type: "conversation_reset", reason });
  }

  /** Fija las tareas programadas y el aviso de la conversación (síncrono, como el navegador). */
  private fixTasks(): void {
    this.tasksActive = this.deps.tasks?.isAvailable() ?? false;
    this.notifyActive = this.deps.notify !== undefined;
    this.tasksSection = this.tasksActive || this.notifyActive ? tasksPromptSection(this.notifyActive) : "";
  }

  /** Fija el navegador de la conversación (síncrono: disponibilidad y sección del prompt). */
  private fixBrowser(): void {
    const browser = this.deps.browser;
    this.browserActive = browser?.isAvailable() ?? false;
    this.browserSection = browser && this.browserActive ? browser.promptSection() : "";
  }

  /** Igual que reset(), pero en silencio y rellenando el historial con la conversación guardada. */
  loadHistory(turns: readonly SessionTurn[]): void {
    this.stop();
    // Array nuevo (no se modifica el anterior) para que una petición en curso no contamine la conversación cargada.
    const restored = this.compactor.restore(turns, this.deps.getSummary?.());
    this.conversationKey = randomUUID();
    this.messages = restored.map(
      (t): ChatMessage => (t.role === "user" ? { role: "user", content: t.text } : { role: "assistant", content: t.text }),
    );
    this.memorySection = this.deps.getSettings().memory ? memoryPromptSection(this.deps.memory.list()) : "";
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

  private getClient(creds: Credentials, baseURL: string): OpenAI {
    const apiKey = creds.apiKey ?? creds.accessToken ?? "no-key";
    const sig = `${baseURL}\n${apiKey}\n${this.conversationKey}`;
    if (!this.client || this.clientSig !== sig) {
      this.client = new OpenAI({
        apiKey,
        baseURL,
        defaultHeaders: providerHeaders(this.provider, this.conversationKey),
        maxRetries: 2,
      });
      this.clientSig = sig;
    }
    return this.client;
  }

  private async runLoop(
    client: OpenAI,
    settings: Settings,
    history: ChatMessage[],
    ctx: ComputerTurn,
    route: TaskRoute,
  ): Promise<void> {
    const signal = ctx.signal;
    const supplemental = await ctx.work.begin(route,signal);
    if (supplemental) history.push(draftMessage(supplemental));
    const learner = new SkillLearner(this.deps, ctx.requestText, this.compactor.usingSkill);
    while (!signal.aborted) {
      if (ctx.work.exhausted) { this.visibleTurns.push(ctx.work.exhausted); return; }
      keepRecentChatImages(history);
      const learn = !ctx.work.incomplete && await learner.available();
      const { value: turn, used } = await route.run(signal, selected =>
        this.fitTurn(client, selected, history, signal, ctx.work.guidance, learn, route.compact, ctx.work.checkOnly));
      if (ctx.work.checkOnly && turn.toolCalls.some(call => call.name !== PLAN.name))
        throw new Error("Se rechazó una acción ajena a la verificación.");
      if (turn.toolCalls.length === 1 && turn.toolCalls[0].name === FINISH_SKILL.name && turn.finishReason !== "length") {
        const reply = ctx.work.incomplete ? undefined : await learner.finish(turn.toolCalls[0].argumentsJson, signal);
        if (reply) {
          turn.text = [turn.text.trim(), reply].filter(Boolean).join("\n\n");
          turn.toolCalls = [];
        }
      }

      // Se añade tal cual llega (con reasoning_content si lo hubo): el historial es append-only.
      const assistant: AssistantParam = { role: "assistant", content: turn.text || null };
      if (turn.toolCalls.length > 0) {
        assistant.tool_calls = turn.toolCalls.map(
          (call): ToolCallParam => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.argumentsJson },
          }),
        );
      }
      if (turn.reasoning) assistant.reasoning_content = turn.reasoning;
      history.push(assistant);
      this.reportUsage(used, history, turn.usage);
      if (signal.aborted) return;

      if (turn.text.trim()) this.visibleTurns.push(turn.text.trim());

      if (turn.finishReason === "length") {
        this.visibleTurns.push(CUT_OFF);
        return;
      }
      if (turn.toolCalls.length === 0) {
        if (!ctx.work.review(turn.text)) return;
        // Sustituye la pausa por un nuevo intento sin simular un mensaje del usuario.
        history.pop();
        this.visibleTurns.pop();
        continue;
      }

      // Lo escrito antes de usar las herramientas sale ya como mensaje propio.
      this.partsSent = emitPart(this.visibleTurns, this.partsSent, this.deps.emit);

      const run = await runComputerCalls(turn.toolCalls, ctx);
      // Se envían todos los resultados juntos, también si se detuvo a mitad del lote.
      const observations = turn.toolCalls.map((call, i) => ({
        name: call.name, input: call.argumentsJson, failed: run.results[i]?.isError ?? true, output: run.results[i]?.text,
      }));
      const hasImage = run.images.length > 0;
      ctx.work.observe(observations, hasImage,run.images[0]?.data);
      learner.observe(observations, hasImage);
      const proposal = await ctx.work.assist(observations,signal,run.images.length === 1 ? run.images[0] : undefined);
      if (proposal) run.results[0].text += "\n" + proposal;
      for (const result of run.results) {
        history.push(markResult<ChatMessage>({ role: "tool", tool_call_id: result.id, content: result.text },result.version));
      }
      if (run.images.length > 0) {
        history.push({
          role: "user",
          content: [{ type: "text", text: "Resultado en pantalla:" }, ...run.images.map(imagePart)],
        });
      }
      if (signal.aborted) return;
      this.pushInterjections(history, ctx);
      this.setState("thinking");
    }
  }

  /** Añade como mensaje del usuario lo que escribió mientras se trabajaba (nada si no hay). */
  private pushInterjections(history: ChatMessage[], ctx: ComputerTurn): void {
    const items = this.deps.takeInterjections?.() ?? [];
    if (items.length === 0) return;
    ctx.work.redirect();
    const joined = joinInterjections(items);
    const config = this.deps.getSettings().providers[this.provider];
    const prepared = prepareAttachments(joined.attachments, this.provider, config.model, config.vision);
    for (const notice of prepared.notices) this.deps.emit({ type: "notice", text: notice });
    history.push({ role: "user", content: chatContent(interjectionPrompt(joined.text), prepared) });
  }

  private buildPrompt(settings: Settings, learn: boolean) {
    const cfg = settings.providers[this.provider];
    const vision = cfg.vision;
    const system =
      genericSystemPrompt(vision) +
      (this.memorySection ? `\n\n${this.memorySection}` : "") +
      (vision && this.screenSection ? `\n\n${this.screenSection}` : "") +
      (this.handsActive && this.handsSection ? `\n\n${this.handsSection}` : "") +
      (this.browserActive && this.browserSection ? `\n\n${this.browserSection}` : "") +
      (this.tasksSection ? `\n\n${this.tasksSection}` : "") +
      (this.mcp ? `\n\n${this.mcp.section}` : "") +
      (this.webSearchActive ? `\n\n${WEB_SEARCH_PROMPT}` : "") +
      (this.deps.expressions ? `\n\n${this.deps.expressions.promptSection()}` : "");
    const chatTools: ChatTool[] = [];
    if (vision) {
      chatTools.push({
        type: "function",
        function: {
          name: "computer",
          description: COMPUTER_TOOL_DESCRIPTION,
          parameters: COMPUTER_TOOL_PARAMETERS,
        },
      });
      // Cambio de pantalla (PC o host): solo con computer use, que es lo único que ofrece la visión.
      chatTools.push({
        type: "function",
        function: {
          name: SCREEN_TOOL_NAME,
          description: SCREEN_TOOL_DESCRIPTION,
          parameters: SCREEN_TOOL_PARAMETERS,
        },
      });
    }
    for (const tool of vision && (this.deps.windowsUI || this.deps.linuxUI) ? [PLAN, controlTool(this.deps)] : [PLAN]) {
      chatTools.push({ type: "function", function: tool });
    }
    chatTools.push({ type: "function", function: ASK_USER });
    if (this.deps.history) chatTools.push({ type: "function", function: HISTORY_TOOL });
    // La memoria se ofrece con o sin visión, según la fijada al empezar la conversación.
    if (this.memorySection) {
      chatTools.push({
        type: "function",
        function: {
          name: MEMORY_TOOL_NAME,
          description: MEMORY_TOOL_DESCRIPTION,
          parameters: MEMORY_TOOL_PARAMETERS,
        },
      });
    }
    // Navegador del host: texto, así que con o sin visión.
    if (this.browserActive) {
      chatTools.push({
        type: "function",
        function: { name: BROWSER_TOOL_NAME, description: BROWSER_TOOL_DESCRIPTION, parameters: BROWSER_TOOL_PARAMETERS },
      });
    }
    // Cámara del PC: solo con visión (el modelo tiene que ver la foto).
    if (vision && this.deps.camera) {
      chatTools.push({
        type: "function",
        function: { name: CAMERA_TOOL_NAME, description: CAMERA_TOOL_DESCRIPTION, parameters: CAMERA_TOOL_PARAMETERS },
      });
    }
    // Teléfono del usuario (cerebro del host): solo con visión (las capturas vuelven como imagen).
    if (vision && this.deps.phone) {
      chatTools.push({
        type: "function",
        function: { name: PHONE_TOOL_NAME, description: PHONE_TOOL_DESCRIPTION, parameters: PHONE_TOOL_PARAMETERS },
      });
    }
    // Formularios seguros: texto, así que con o sin visión.
    if (this.deps.secureForm) {
      chatTools.push({
        type: "function",
        function: { name: SECURE_FORM_TOOL_NAME, description: SECURE_FORM_TOOL_DESCRIPTION, parameters: SECURE_FORM_TOOL_PARAMETERS },
      });
    }
    // Lemo del PC (cerebro del host): la captura final solo con visión.
    if (this.deps.pc) {
      chatTools.push({
        type: "function",
        function: { name: PC_TOOL_NAME, description: PC_TOOL_DESCRIPTION, parameters: vision ? PC_TOOL_PARAMETERS : PC_TOOL_PARAMETERS_TEXT },
      });
    }
    // Expresiones de la cara: texto, así que con o sin visión.
    if (this.deps.expressions) {
      chatTools.push({
        type: "function",
        function: { name: EXPRESSIONS_TOOL_NAME, description: EXPRESSIONS_TOOL_DESCRIPTION, parameters: EXPRESSIONS_TOOL_PARAMETERS },
      });
    }
    // Colgar la llamada de voz: texto, así que con o sin visión.
    if (this.deps.voiceCall) {
      chatTools.push({
        type: "function",
        function: { name: END_CALL_TOOL_NAME, description: END_CALL_TOOL_DESCRIPTION, parameters: END_CALL_TOOL_PARAMETERS },
      });
    }
    // Tareas programadas y aviso al móvil: texto, así que con o sin visión.
    if (this.tasksActive) {
      chatTools.push({
        type: "function",
        function: { name: TASKS_TOOL_NAME, description: TASKS_TOOL_DESCRIPTION, parameters: TASKS_TOOL_PARAMETERS },
      });
    }
    if (this.notifyActive) {
      chatTools.push({
        type: "function",
        function: { name: NOTIFY_TOOL_NAME, description: NOTIFY_TOOL_DESCRIPTION, parameters: NOTIFY_TOOL_PARAMETERS },
      });
    }
    // Manos: files y run_command, con o sin visión, según las fijadas al empezar la conversación.
    if (this.handsActive) {
      chatTools.push(
        {
          type: "function",
          function: { name: FILES_TOOL_NAME, description: FILES_TOOL_DESCRIPTION, parameters: FILES_TOOL_PARAMETERS },
        },
        {
          type: "function",
          function: {
            name: COMMAND_TOOL_NAME,
            description: COMMAND_TOOL_DESCRIPTION,
            parameters: COMMAND_TOOL_PARAMETERS,
          },
        },
      );
    }
    // Servicios conectados (MCP): texto, así que con o sin visión.
    for (const tool of this.mcp?.tools ?? []) {
      chatTools.push({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      });
    }
    // Búsqueda web: con herramienta nativa (OpenRouter) va como complemento; con Tavily, como función propia.
    let webPlugins: OpenRouterWebExtra | undefined;
    if (this.webSearchActive) {
      if (webSearchMode(this.provider) === "native") {
        webPlugins = { plugins: [{ id: "web", max_results: 5 }] };
      } else {
        chatTools.push({
          type: "function",
          function: {
            name: WEB_SEARCH_TOOL_NAME,
            description: WEB_SEARCH_TOOL_DESCRIPTION,
            parameters: WEB_SEARCH_TOOL_PARAMETERS,
          },
        });
      }
    }
    if (learn) chatTools.push({ type: "function", function: FINISH_SKILL });
    const tools: ChatTool[] | undefined = chatTools.length > 0 ? chatTools : undefined;
    return { system, tools, webPlugins };
  }

  /** Un turno que cabe en el contexto: resume el historial antes si hace falta (o si el servidor lo rechaza). */
  private fitTurn(client: OpenAI, settings: Settings, history: ChatMessage[], signal: AbortSignal, guidance: string, learn: boolean, compact: boolean, checking:boolean): Promise<StreamedTurn> {
    const model = settings.providers[this.provider].model.trim();
    const prompt = checking ? {system:CHECK_PROMPT,tools:[{type:"function" as const,function:CHECK}],webPlugins:undefined} : compact
      ? { system: SHORT_PROMPT + (this.memorySection ? "\n" + this.memorySection : ""), tools: undefined, webPlugins: undefined }
      : this.buildPrompt(settings, learn);
    if (guidance) prompt.system += "\n" + guidance;
    return this.compactor.guard(history, {
      signal,
      window: async () => capWindow(await contextWindow(this.provider, model, this.windowSource ?? {}), this.deps.getSettings().contextLimit).tokens,
      promptTokens: estimateTokens([prompt]),
      onWindow: (tokens) => rememberWindow(this.provider, model, tokens),
      complete: async (system, user, sig, maxTokens) => {
        const res = await client.chat.completions.create(
          {
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            max_tokens: maxTokens,
            stream: false,
          },
          { signal: sig },
        );
        return res.choices[0]?.message?.content ?? "";
      },
      request: () => this.streamTurn(client, settings, prompt, this.compactor.withSummary(history), signal),
    });
  }

  /** Un turno con reintento sin parámetros de razonamiento si el proveedor los rechaza. */
  private async streamTurn(
    client: OpenAI,
    settings: Settings,
    prompt: ReturnType<ChatAssistant["buildPrompt"]>,
    history: ChatMessage[],
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const effort = this.omitEffort.has(settings.providers[this.provider].model)
      ? {}
      : modelEffortParams(this.provider, settings, "chat");
    const sentEffort = Object.keys(effort).length > 0;
    try {
      return await this.streamOnce(client, settings, prompt, history, effort, signal);
    } catch (err) {
      if (!this.omitUsage && !signal.aborted && isStreamOptionsRejection(err)) {
        this.omitUsage = true;
        return this.streamTurn(client, settings, prompt, history, signal);
      }
      if (sentEffort && !signal.aborted && isReasoningRejection(err)) {
        this.omitEffort.add(settings.providers[this.provider].model);
        return this.streamOnce(client, settings, prompt, history, {}, signal);
      }
      throw err;
    }
  }

  private async streamOnce(
    client: OpenAI,
    settings: Settings,
    prompt: ReturnType<ChatAssistant["buildPrompt"]>,
    history: ChatMessage[],
    extra: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<StreamedTurn> {
    const system = prompt.system + this.compactor.section();
    const { tools, webPlugins } = prompt;
    const messages: ChatMessage[] = [{ role: "system", content: system }, ...history];
    this.lastRequest = {
      system,
      tools: (tools ?? []).map((tool): ToolSpec => {
        const fn = tool.type === "function" ? tool.function : undefined;
        return {
          name: fn?.name,
          description: fn?.description,
          parameters: fn?.parameters,
          mcp: fn !== undefined && (this.mcp?.has(fn.name) ?? false),
        };
      }),
    };

    // effortParams solo produce campos válidos para este estilo; el cast evita tipar cada proveedor.
    const body: ChatCreateParams = {
      model: settings.providers[this.provider].model.trim(),
      messages,
      tools,
      stream: true,
      ...(this.omitUsage ? {} : { stream_options: { include_usage: true } }),
      ...(extra as Partial<ChatCreateParams>),
      ...webPlugins,
    };

    const checking = system.startsWith(CHECK_PROMPT);
    if (checking) body.tool_choice = "required";
    const stream = await client.chat.completions.create(body, { signal }).catch(err => {
      if (!checking || signal.aborted || ![400,422].includes(err?.status)) throw err;
      delete body.tool_choice;
      return client.chat.completions.create(body, { signal });
    });

    this.talking = false;
    let text = "";
    let reasoning = "";
    let finishReason: string | null = null;
    const calls = new Map<number, { id: string; name: string; args: string }>();

    let usage: StreamedTurn["usage"];
    for await (const chunk of stream) {
      // El uso llega en el último fragmento, a menudo sin choices. Los de caché son parte de prompt_tokens.
      if (chunk.usage) {
        const cached = (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details
          ?.cached_tokens ?? 0;
        usage = {
          cache: cached,
          input: Math.max(0, (chunk.usage.prompt_tokens ?? 0) - cached),
          output: chunk.usage.completion_tokens ?? 0,
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;

      // El tipo del SDK no incluye reasoning_content (DeepSeek); ChunkDelta lo añade como opcional.
      const delta = choice.delta as ChunkDelta;

      if (delta.content) {
        text += delta.content;
        if (!this.talking) {
          this.talking = true;
          this.setState("talking");
        }
        this.deps.emit({ type: "text_delta", text: delta.content });
      }
      if (delta.reasoning_content) reasoning += delta.reasoning_content;

      for (const part of delta.tool_calls ?? []) {
        const slot = calls.get(part.index) ?? { id: "", name: "", args: "" };
        if (part.id) slot.id = part.id;
        // El nombre llega completo en un fragmento; si un proveedor lo repite, no se duplica.
        if (!slot.name && part.function?.name) slot.name = part.function.name;
        if (part.function?.arguments) slot.args += part.function.arguments;
        calls.set(part.index, slot);
      }

      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    const toolCalls: ComputerCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        id: call.id || `call_${history.length}_${index}`,
        name: call.name,
        argumentsJson: call.args || "{}",
      }));

    return { text, reasoning, toolCalls, finishReason, usage };
  }

  /** Emite el uso de contexto tras una respuesta. No bloquea: la ventana del modelo se pide aparte. */
  private reportUsage(settings: Settings, history: ChatMessage[], usage: StreamedTurn["usage"]): void {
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
    this.compactor.recordUsage(history.length, usage);
    const snapshot = [...this.compactor.withSummary(history)];
    const memory = this.memorySection;
    const mcp = this.mcp?.section ?? "";
    const contextLimit = this.deps.getSettings().contextLimit;
    void contextWindow(this.provider, model, this.windowSource ?? {}).then((raw) => {
      const window = capWindow(raw, contextLimit);
      // Si la conversación cambió mientras tanto (reinicio, otra cargada), no se avisa.
      if (this.messages !== history) return;
      this.deps.emit({
        type: "context_usage",
        usage: computeContextUsage({
          model,
          system: { instructions: request.system.replace(memory, "").replace(mcp, ""), memory, mcp },
          tools: request.tools,
          history: snapshot,
          actual: usage && usage.input > 0 ? usage : undefined,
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

function imagePart(image: ComputerImage): OpenAI.Chat.Completions.ChatCompletionContentPartImage {
  const part:OpenAI.Chat.Completions.ChatCompletionContentPartImage = {
    type: "image_url",
    image_url: { url: `data:${image.mediaType};base64,${image.data}`, detail: "high" },
  };
  return image.camera ? part : markScreen(part,image.data,image.mediaType);
}

/** Si el último mensaje es un assistant con tool_calls sin respuesta, añade un mensaje tool por cada una. */
function closeDanglingToolCalls(history: ChatMessage[], reason: string): void {
  const last = history[history.length - 1];
  if (!last || last.role !== "assistant" || !last.tool_calls || last.tool_calls.length === 0) return;
  for (const call of last.tool_calls) {
    history.push({ role: "tool", tool_call_id: call.id, content: reason });
  }
}

/** Servidores que no aceptan stream_options (lo piden con un 400 que lo nombra). */
function isStreamOptionsRejection(err: unknown): boolean {
  return err instanceof OpenAI.BadRequestError && /stream_options|include_usage/i.test(err.message);
}

function isReasoningRejection(err: unknown): boolean {
  return err instanceof OpenAI.BadRequestError && /reasoning/i.test(err.message);
}
