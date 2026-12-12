// Cerebro de Lemo Host (fase 4): ejecuta los mismos motores que la app de escritorio para los
// clientes del host (la app Android). Nunca loguea texto de mensajes, tokens ni claves.
import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ATTACHMENTS_MAX_COUNT,
  ATTACHMENTS_ONLY_TEXT,
  attachmentSupport,
  guessMime,
  turnTextWithAttachments,
  type AttachmentKind,
} from "../../shared/attachments";
import { loadAttachment } from "../../main/attachments";
import type { EngineAttachment } from "../../main/providers/attachments";
import { inboxFile } from "../inbox";
import {
  AGENT_APPROVAL_TIMEOUT_MS,
  AGENT_MAX_CONCURRENT,
  type AgentSendRequest,
  type AgentSendResponse,
  type AgentSessionsResponse,
  type BrainCredentials,
  type BrainMcpStatus,
  type BrainSettingsPatch,
  type BrainStatus,
  type ScheduledTask,
  type TaskRunsResponse,
  type TasksResponse,
} from "../../shared/host-protocol";
import {
  getProvider,
  type AssistantEvent,
  type ProviderId,
  type Session,
  type SessionTurn,
  type ApprovalOptions,
  HANDOFF_APPROVAL_TIMEOUT_MS,
  type Settings,
  type SharedFile,
} from "../../shared/types";
import type { IComputer } from "../../main/computer/types";
import { Hands } from "../../main/hands/hands";
import { HostBrowserTool } from "../../main/browser/browser";
import { HostClient } from "../../main/host/client";
import { AssistantRouter } from "../../main/providers/router";
import type { EngineDeps } from "../../main/providers/types";
import { ScreenRouter } from "../../main/screen/router";
import { sessionTitle } from "../../main/sessions/turns";
import { HostTasks, type TasksBackend } from "../../main/tasks/tasks";
import { NOTIFY_TEXT_MAX } from "../../main/tasks/tool";
import type { HostPaths } from "../setup";
import type { HostStorage } from "../storage";
import { HOST_VERSION, SerialQueue, log as defaultLog } from "../util";
import { hostTimeZone, localClock, localDateTime } from "../tasks/schedule";
import type { TaskRunner, TaskRunOutcome, TaskRunStart, TaskScheduler } from "../tasks/scheduler";
import { TaskStore } from "../tasks/store";
import { TaskRunLog } from "../tasks/runs";
import {
  BrainConfigStore,
  canAuthenticate,
  chatGPTOf,
  forgetCredentials,
  getCredentials,
  mergeSettingsPatch,
  parseCredentials,
  parseSettingsPatch,
} from "./config";
import { AgentEvents } from "./events";
import { HostMemory } from "./memory";
import { HostMcp } from "./mcp";
import { BrainError, type IBrain } from "./types";

const MAX_TEXT_CHARS = 20_000;
/** Routers (motores con historial en memoria) que se conservan para conversaciones inactivas. */
const MAX_IDLE_ROUTERS = 4;
/** Mismo límite que el almacén de escritorio y que HostStorage. */
const MAX_SESSION_MESSAGES = 1000;
const MAX_TURN_TEXT = 200_000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const NO_PC_SCREEN = "Este cerebro no puede usar la pantalla de un PC.";

/** Pantalla local inexistente: el cerebro nunca la usa (pcAvailable false). */
const NO_LOCAL_COMPUTER: IComputer = {
  async screenshot() {
    throw new Error(NO_PC_SCREEN);
  },
  async execute() {
    throw new Error(NO_PC_SCREEN);
  },
  describe() {
    throw new Error(NO_PC_SCREEN);
  },
  dispose() {},
};

export interface BrainOptions {
  paths: HostPaths;
  storage: HostStorage;
  hostName: string;
  /** Puerto HTTPS del host (para el cliente de bucle local). */
  port: number;
  certPem: string;
  fingerprint256: string;
  /** Token aleatorio que el servidor acepta como dispositivo interno (bucle local). */
  internalToken: string;
  log?: (msg: string) => void;
  /** Clave del almacén (32 bytes). Por defecto, la de paths.key. */
  key?: Buffer;
  /** Solo para pruebas: tiempo de espera de un permiso (por defecto AGENT_APPROVAL_TIMEOUT_MS). */
  approvalTimeoutMs?: number;
}

/** Estado de una ejecución de tarea programada en curso (null en las conversaciones normales). */
interface TaskRunState {
  /** true si la IA llamó a notify_user durante la ejecución. */
  notified: boolean;
  /** Texto final del último turno. */
  reply: string;
  /** true si el motor reportó un error durante la ejecución. */
  failed: boolean;
}

interface ConversationState {
  /** true al descartar el router: sus eventos ya no se publican. */
  dropped: boolean;
  /** Mensajes de la conversación, al día. */
  messages: SessionTurn[];
  /** Mensajes antes del turno en curso (para que un cambio de motor no repita el mensaje). */
  before: SessionTurn[];
  /** Ejecución de tarea programada en curso, si la hay. */
  run: TaskRunState | null;
}

interface Conversation {
  readonly sessionId: string;
  readonly router: AssistantRouter;
  readonly screen: ScreenRouter;
  readonly state: ConversationState;
}

interface PendingApproval {
  id: string;
  sessionId: string;
  summary: string;
  at: number;
  /** handoff: el usuario tiene que hacer algo en el host (ver AssistantEvent approval_request). */
  kind?: "handoff";
  timer: ReturnType<typeof setTimeout>;
  resolve: (allow: boolean) => void;
}

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}

function newSessionId(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return `${Date.now().toString(36)}-${suffix}`;
}

function capped(turns: SessionTurn[]): SessionTurn[] {
  return turns.length > MAX_SESSION_MESSAGES ? turns.slice(turns.length - MAX_SESSION_MESSAGES) : turns;
}

function summaryOf(s: Session): AgentSessionsResponse["items"][number] {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: s.messageCount,
    provider: s.provider,
    model: s.model,
  };
}

/** Mensaje de una ejecución programada: nota para el modelo y, debajo, la instrucción de la tarea. */
function taskMessage(task: ScheduledTask, now: number): string {
  const note =
    `[Tarea programada «${task.title}» · ${localDateTime(now)}] Esta tarea se ejecuta sola: el usuario no está mirando la pantalla. ` +
    "Hazla y, si hay algo que contarle, usa notify_user con un resumen breve. " +
    "Si la tarea pide avisar solo cuando se cumpla algo y no se cumple, no avises.";
  return `${note}\n\n${task.prompt}`;
}

export class Brain implements IBrain, TaskRunner {
  readonly events = new AgentEvents();
  /** Tareas programadas (tasks.json). El planificador lo usa directamente. */
  readonly taskStore: TaskStore;
  /** Historial de ejecuciones de las tareas (task-runs/). El planificador lo usa directamente. */
  readonly taskRuns: TaskRunLog;
  private readonly config: BrainConfigStore;
  private readonly memory: HostMemory;
  private readonly client: HostClient;
  private readonly tasksTool: HostTasks;
  /** Servicios conectados (MCP) copiados desde la app (mcp.json). */
  private readonly mcp: HostMcp;
  private scheduler: TaskScheduler | null = null;
  private readonly log: (msg: string) => void;
  private readonly approvalTimeoutMs: number;
  /** Conversaciones con motor en memoria. El orden es de menos a más reciente (LRU). */
  private readonly conversations = new Map<string, Conversation>();
  private readonly running = new Set<string>();
  private readonly pending = new Map<string, PendingApproval>();
  /** Escrituras de conversaciones en orden: cada turno ve el anterior ya guardado. */
  private readonly turnQueue = new SerialQueue();
  private disposed = false;

  constructor(private readonly opts: BrainOptions) {
    this.log = opts.log ?? defaultLog;
    this.approvalTimeoutMs = opts.approvalTimeoutMs ?? AGENT_APPROVAL_TIMEOUT_MS;
    const key = opts.key ?? readFileSync(opts.paths.key);
    if (key.length !== 32) throw new Error("La clave de cifrado (key.bin) no es válida.");
    this.config = new BrainConfigStore(join(opts.paths.home, "brain.json"), key, this.log);
    this.config.load();
    this.mcp = new HostMcp({ file: join(opts.paths.home, "mcp.json"), key, log: this.log, clientVersion: HOST_VERSION });
    this.taskStore = new TaskStore(join(opts.paths.home, "tasks.json"), this.log);
    this.taskStore.load();
    this.taskStore.subscribe(() => this.events.publish("", { type: "tasks_changed" }));
    this.taskRuns = new TaskRunLog(join(opts.paths.home, "task-runs"), this.log, {
      onChange: () => this.events.publish("", { type: "tasks_changed" }),
    });
    this.taskRuns.load();
    // Acciones y capturas de las ejecuciones: se leen del mismo flujo de eventos que ven los clientes.
    this.events.subscribe(undefined, undefined, (env) => this.taskRuns.observe(env.sessionId, env.event));
    this.tasksTool = new HostTasks(this.localTasksBackend());
    this.memory = new HostMemory(opts.storage.collection("memories"));
    // Bucle local: las manos y la pantalla del host usan las rutas HTTPS del propio servicio.
    this.client = new HostClient({
      address: "127.0.0.1",
      port: opts.port,
      hostId: "",
      hostName: opts.hostName,
      deviceId: "",
      token: opts.internalToken,
      certPem: opts.certPem,
      fingerprint256: opts.fingerprint256,
    });
  }

  // ---------- Estado y configuración ----------

  status(): BrainStatus {
    const settings = this.config.effectiveSettings();
    const provider = settings.provider;
    const configured = canAuthenticate(this.config, provider);
    const account = chatGPTOf(this.config.snapshot().credentials)?.account;
    return {
      configured,
      provider,
      model: settings.providers[provider].model,
      ...(account ? { account } : {}),
      ...(configured ? {} : { reason: `Conecta el portátil a ${getProvider(provider).label} desde Lemo en tu PC.` }),
      busy: [...this.running],
      attachments: supportedKinds(settings.provider, settings.providers[provider].model, settings.providers[provider].vision),
      approvals: [...this.pending.values()].map((p) => ({
        id: p.id,
        sessionId: p.sessionId,
        summary: p.summary,
        at: p.at,
        ...(p.kind ? { kind: p.kind } : {}),
      })),
    };
  }

  async putSettings(patch: BrainSettingsPatch): Promise<BrainStatus> {
    const clean = parseSettingsPatch(patch);
    await this.config.update((draft) => {
      draft.settings = mergeSettingsPatch(draft.settings, clean);
    });
    this.log("Ajustes del cerebro guardados.");
    return this.status();
  }

  async putCredentials(c: BrainCredentials): Promise<BrainStatus> {
    const clean = parseCredentials(c);
    await this.config.update((draft) => {
      draft.credentials = clean;
    });
    this.log(`Credenciales del cerebro guardadas (${clean.provider}).`);
    return this.status();
  }

  mcpStatus(): BrainMcpStatus {
    return this.mcp.status();
  }

  async putMcp(raw: unknown): Promise<BrainMcpStatus> {
    const out = await this.mcp.put(raw);
    this.log("Servicio conectado guardado.");
    return out;
  }

  async deleteMcp(id: unknown): Promise<BrainMcpStatus> {
    const out = await this.mcp.remove(id);
    this.log("Servicio conectado quitado.");
    return out;
  }

  async deleteCredentials(): Promise<BrainStatus> {
    await forgetCredentials(this.config);
    this.log("Credenciales del cerebro olvidadas.");
    return this.status();
  }

  sessions(): AgentSessionsResponse {
    const col = this.opts.storage.collection("sessions");
    const items: AgentSessionsResponse["items"] = [];
    for (const entry of col.index(Date.now())) {
      if (!("updatedAt" in entry)) continue;
      const rec = col.get(entry.id);
      if (rec && "messages" in rec) items.push(summaryOf(rec));
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return { items };
  }

  // ---------- Conversación ----------

  async send(req: AgentSendRequest): Promise<AgentSendResponse> {
    if (this.disposed) throw new BrainError("busy", 409, "Lemo Host se está parando. Inténtalo de nuevo en un momento.");
    if (typeof req !== "object" || req === null) throw bad("Petición no válida.");
    if (typeof req.text !== "string") throw bad("El mensaje debe ser texto.");
    const text = req.text.trim();
    const refs = Array.isArray(req.attachments) ? req.attachments : [];
    if (text === "" && refs.length === 0) throw bad("El mensaje está vacío.");
    if (refs.length > ATTACHMENTS_MAX_COUNT) throw bad(`Puedes adjuntar como mucho ${ATTACHMENTS_MAX_COUNT} archivos.`);
    if (text.length > MAX_TEXT_CHARS) throw bad(`El mensaje es demasiado largo (máximo ${MAX_TEXT_CHARS} caracteres).`);
    const requested = req.sessionId ?? null;
    if (requested !== null && (typeof requested !== "string" || !SESSION_ID_RE.test(requested))) {
      throw bad("Id de conversación no válido.");
    }

    const settings = this.config.effectiveSettings();
    const provider = settings.provider;
    const existing = requested !== null ? this.getSession(requested) : undefined;
    if (requested !== null && !existing && !this.conversations.has(requested)) {
      throw new BrainError("not_found", 404, "No encontré esa conversación.");
    }
    if (!canAuthenticate(this.config, provider)) {
      throw new BrainError(
        "brain_not_configured",
        409,
        `Conecta el portátil a ${getProvider(provider).label} desde Lemo en tu PC.`,
      );
    }
    if (requested !== null && this.running.has(requested)) {
      throw new BrainError("busy", 409, "Esta conversación todavía está respondiendo.");
    }
    if (this.running.size >= AGENT_MAX_CONCURRENT) {
      throw new BrainError("busy", 409, "Lemo está atendiendo otras conversaciones. Espera un momento y vuelve a intentarlo.");
    }

    // Los adjuntos se leen antes de marcar la conversación como en curso (es la única espera).
    const files: EngineAttachment[] = [];
    for (const ref of refs) {
      const found = await inboxFile(ref.path);
      if (!found) throw bad("No encontré un adjunto en la carpeta de recibidos del portátil. Vuelve a enviarlo.");
      const name = basename(found.path);
      files.push(await loadAttachment(found.path, name, guessMime(name, ref.mime), found.size, "host"));
    }
    if (requested !== null && this.running.has(requested)) {
      throw new BrainError("busy", 409, "Esta conversación todavía está respondiendo.");
    }
    if (this.running.size >= AGENT_MAX_CONCURRENT) {
      throw new BrainError("busy", 409, "Lemo está atendiendo otras conversaciones. Espera un momento y vuelve a intentarlo.");
    }

    // Desde aquí no hay esperas hasta marcar la conversación como en curso: no hay carreras.
    const now = Date.now();
    const sessionId = requested ?? newSessionId();
    let conv = this.conversations.get(sessionId);
    if (!conv) conv = this.createConversation(sessionId, existing?.messages);
    this.touch(conv);

    const turn: SessionTurn = { role: "user", text: turnTextWithAttachments(text, files), at: now };
    conv.state.before = conv.state.messages.slice();
    conv.state.messages = capped([...conv.state.messages, turn]);
    this.running.add(sessionId);
    const created = requested === null ? { title: sessionTitle(text || files[0]?.name || ""), createdAt: now } : undefined;
    try {
      await this.appendTurn(sessionId, turn, settings, created);
    } catch {
      // appendTurn ya registra el fallo; la respuesta sigue igual que en la app de escritorio.
    }
    void this.runTurn(conv, sessionId, text || ATTACHMENTS_ONLY_TEXT, files);
    return { sessionId };
  }

  stop(sessionId: string): void {
    this.conversations.get(sessionId)?.router.stop();
    for (const p of [...this.pending.values()]) {
      if (p.sessionId === sessionId) this.settle(p.id, false);
    }
  }

  approve(id: string, allow: boolean): boolean {
    return this.settle(id, allow);
  }

  dispose(): void {
    this.disposed = true;
    void this.mcp.closeAll();
    for (const id of [...this.pending.keys()]) this.settle(id, false);
    for (const conv of [...this.conversations.values()]) {
      conv.router.stop();
      this.drop(conv);
    }
    this.running.clear();
  }

  // ---------- Tareas programadas ----------

  /** El planificador (tasks/scheduler.ts) se engancha aquí al arrancar; lo usa «ejecutar ahora». */
  attachScheduler(scheduler: TaskScheduler): void {
    this.scheduler = scheduler;
  }

  tasksList(): TasksResponse {
    const clock = localClock(Date.now());
    return { items: this.taskStore.list(), timeZone: hostTimeZone(), now: clock.now, weekday: clock.weekday };
  }

  tasksCreate(raw: unknown): Promise<ScheduledTask> {
    return this.taskStore.create(raw);
  }

  tasksUpdate(id: string, raw: unknown): Promise<ScheduledTask> {
    return this.taskStore.update(id, raw);
  }

  async tasksDelete(id: string): Promise<void> {
    await this.taskStore.remove(id);
    this.taskRuns.forget(id);
  }

  /** Historial de ejecuciones de una tarea, más reciente primero. 404 si la tarea no existe. */
  tasksRuns(id: string): TaskRunsResponse {
    this.taskStore.find(id);
    return { items: this.taskRuns.list(id) };
  }

  /** Bytes JPEG de una captura de una ejecución. 404 si la tarea, la ejecución o la captura no existen. */
  async tasksShot(id: string, runId: string, n: number): Promise<Buffer> {
    this.taskStore.find(id);
    return this.taskRuns.readShot(id, runId, n);
  }

  async tasksRun(id: string): Promise<{ sessionId: string }> {
    if (!this.scheduler) throw new BrainError("busy", 409, "Las tareas todavía no están listas. Inténtalo de nuevo.");
    return this.scheduler.runNow(id);
  }

  /** Backend de la herramienta scheduled_tasks dentro del cerebro: llamadas directas al almacén y al planificador. */
  private localTasksBackend(): TasksBackend {
    return {
      isAvailable: () => true,
      list: async () => this.tasksList(),
      create: (req) => this.tasksCreate(req),
      update: (id, patch) => this.tasksUpdate(id, patch),
      remove: (id) => this.tasksDelete(id),
      run: (id) => this.tasksRun(id),
    };
  }

  /** TaskRunner: hay una IA conectada para el cerebro. */
  isConfigured(): boolean {
    return canAuthenticate(this.config, this.config.effectiveSettings().provider);
  }

  /**
   * TaskRunner: ejecuta una tarea en su propia conversación (la crea la primera vez, con título
   * «⏰ <título>») y devuelve enseguida. `done` se resuelve al terminar el turno.
   */
  async startTask(task: ScheduledTask): Promise<TaskRunStart> {
    if (this.disposed) throw new BrainError("busy", 409, "Lemo Host se está parando. Inténtalo de nuevo en un momento.");
    const settings = this.config.effectiveSettings();
    if (!canAuthenticate(this.config, settings.provider)) {
      throw new BrainError(
        "brain_not_configured",
        409,
        `Conecta el portátil a ${getProvider(settings.provider).label} desde Lemo en tu PC.`,
      );
    }
    const sessionId = task.sessionId ?? newSessionId();
    if (this.running.has(sessionId) || this.running.size >= AGENT_MAX_CONCURRENT) {
      throw new BrainError("busy", 409, "Lemo está atendiendo otras conversaciones. Espera un momento y vuelve a intentarlo.");
    }
    const existing = task.sessionId !== null ? this.getSession(task.sessionId) : undefined;
    let conv = this.conversations.get(sessionId);
    if (!conv) conv = this.createConversation(sessionId, existing?.messages);
    this.touch(conv);

    const now = Date.now();
    const text = taskMessage(task, now);
    const turn: SessionTurn = { role: "user", text, at: now };
    conv.state.before = conv.state.messages.slice();
    conv.state.messages = capped([...conv.state.messages, turn]);
    const run: TaskRunState = { notified: false, reply: "", failed: false };
    conv.state.run = run;
    this.running.add(sessionId);
    const created = existing ? undefined : { title: `⏰ ${task.title}`, createdAt: now };
    await this.appendTurn(sessionId, turn, settings, created);

    const done = this.runTurn(conv, sessionId, text).then((): TaskRunOutcome => {
      if (conv.state.run === run) conv.state.run = null;
      return { ok: !run.failed, reply: run.reply, notified: run.notified };
    });
    return { sessionId, done };
  }

  /** TaskRunner y herramienta notify_user: publica un aviso para el móvil. Nunca registra su texto. */
  notify(sessionId: string, title: string, text: string, taskId?: string): void {
    this.events.publish(sessionId, {
      type: "notification",
      id: randomBytes(9).toString("base64url"),
      title: (title.trim() || "Lemo").slice(0, 120),
      text: text.trim().slice(0, NOTIFY_TEXT_MAX),
      ...(taskId ? { taskId } : {}),
    });
    this.log("Aviso enviado.");
  }

  // ---------- Internos ----------

  private async runTurn(conv: Conversation, sessionId: string, text: string, files: EngineAttachment[] = []): Promise<void> {
    try {
      await conv.router.send(text, files);
      // La respuesta ya se encoló para guardarse: esperar a que quede escrita antes de liberar la conversación.
      await this.turnQueue.run(async () => undefined);
    } catch (err) {
      if (conv.state.run) conv.state.run.failed = true;
      this.log(`Error inesperado en una conversación (${err instanceof Error ? err.name : "desconocido"}).`);
    } finally {
      this.running.delete(sessionId);
      this.prune();
    }
  }

  private createConversation(sessionId: string, seed?: SessionTurn[]): Conversation {
    const state: ConversationState = {
      dropped: false,
      messages: seed ? capped(seed.slice()) : [],
      before: [],
      run: null,
    };
    const emit = (e: AssistantEvent): void => {
      if (state.dropped) return;
      this.events.publish(sessionId, e);
      if (state.run) {
        if (e.type === "error") state.run.failed = true;
        if (e.type === "message_done") state.run.reply = e.text.trim();
      }
      if (e.type === "message_done") {
        const reply = e.text.trim();
        if (reply !== "") this.recordReply(sessionId, state, reply);
      }
    };
    const host = {
      getClient: () => this.client,
      hostName: () => this.opts.hostName,
    };
    const screen = new ScreenRouter({
      getSettings: () => this.config.effectiveSettings(),
      local: NO_LOCAL_COMPUTER,
      host,
      emit,
      pcAvailable: false,
    });
    const hands = new Hands({
      getSettings: () => this.config.effectiveSettings(),
      requestApproval: (summary) => this.requestApproval(sessionId, summary),
      host,
      trashLocal: () => Promise.reject(new Error("Este cerebro no puede usar la papelera de un PC.")),
      shareFile: (file: SharedFile) => emit({ type: "file_shared", file }),
      pcAvailable: false,
    });
    const browser = new HostBrowserTool({
      getSettings: () => this.config.effectiveSettings(),
      host,
      requestApproval: (summary, opts) => this.requestApproval(sessionId, summary, opts),
      shareFile: (file: SharedFile) => emit({ type: "file_shared", file }),
      emit,
    });
    // Aviso al móvil desde la herramienta notify_user: marca la ejecución de la tarea (si la hay).
    const notify = (title: string, text: string): void => {
      if (state.run) state.run.notified = true;
      this.notify(sessionId, title, text);
    };
    const deps: EngineDeps = {
      getSettings: () => this.config.effectiveSettings(),
      computer: screen,
      emit,
      requestApproval: (summary, opts) => this.requestApproval(sessionId, summary, opts),
      onWorkingChange: () => undefined,
      getCredentials: (provider: ProviderId) => getCredentials(this.config, provider),
      memory: this.memory,
      getSearchKey: () => undefined,
      hands,
      browser,
      tasks: this.tasksTool,
      // Servicios conectados: los permisos se piden en esta conversación (móvil o PC).
      mcp: { toolset: () => this.mcp.toolset((summary, opts) => this.requestApproval(sessionId, summary, opts)) },
      notify,
    };
    const router = new AssistantRouter(deps, { getTranscript: () => state.before });
    if (seed && seed.length > 0) router.loadHistory(seed);
    const conv: Conversation = { sessionId, router, screen, state };
    this.conversations.set(sessionId, conv);
    return conv;
  }

  /** Guarda la respuesta completa del asistente en el registro de la conversación. */
  private recordReply(sessionId: string, state: ConversationState, reply: string): void {
    const turn: SessionTurn = { role: "assistant", text: reply.slice(0, MAX_TURN_TEXT), at: Date.now() };
    state.messages = capped([...state.messages, turn]);
    void this.appendTurn(sessionId, turn, this.config.effectiveSettings());
  }

  /**
   * Añade un turno al registro guardado y publica session_updated. Va en cola (en orden) y nunca
   * falla hacia fuera: si no se puede guardar, se registra solo la acción.
   */
  private appendTurn(
    sessionId: string,
    turn: SessionTurn,
    settings: Settings,
    created?: { title: string; createdAt: number },
  ): Promise<void> {
    if (!settings.saveHistory) return Promise.resolve();
    return this.turnQueue
      .run(async () => {
        const current = this.getSession(sessionId);
        const base: Session | undefined =
          current ??
          (created
            ? {
                id: sessionId,
                title: created.title,
                createdAt: created.createdAt,
                updatedAt: created.createdAt,
                messageCount: 0,
                provider: settings.provider,
                model: "",
                messages: [],
              }
            : undefined);
        if (!base) return;
        const next: Session = {
          ...base,
          messages: capped([...base.messages, turn]),
          updatedAt: turn.at,
          provider: settings.provider,
          model: settings.providers[settings.provider].model,
        };
        next.messageCount = next.messages.length;
        const outcome = await this.opts.storage.collection("sessions").put(next, sessionId);
        if (outcome.applied) this.events.publish(sessionId, { type: "session_updated", session: summaryOf(next) });
      })
      .catch(() => {
        this.log("No pude guardar una conversación.");
      });
  }

  private getSession(id: string): Session | undefined {
    const rec = this.opts.storage.collection("sessions").get(id);
    return rec && "messages" in rec ? structuredClone(rec) : undefined;
  }

  private touch(conv: Conversation): void {
    this.conversations.delete(conv.sessionId);
    this.conversations.set(conv.sessionId, conv);
  }

  /** Deja como mucho MAX_IDLE_ROUTERS conversaciones inactivas con motor; las más antiguas se descartan en silencio. */
  private prune(): void {
    const idle = [...this.conversations.values()].filter((c) => !this.running.has(c.sessionId));
    const excess = idle.length - MAX_IDLE_ROUTERS;
    for (const conv of idle.slice(0, Math.max(0, excess))) this.drop(conv);
  }

  /** Descarta el motor de una conversación sin publicar nada (ni conversation_reset). */
  private drop(conv: Conversation): void {
    conv.state.dropped = true;
    this.conversations.delete(conv.sessionId);
    try {
      conv.router.reset();
    } catch {
      // Ya no importa: el motor se descarta igualmente.
    }
    conv.screen.dispose();
  }

  private requestApproval(sessionId: string, summary: string, opts?: ApprovalOptions): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const id = randomBytes(9).toString("base64url");
    const kind = opts?.kind;
    return new Promise<boolean>((resolve) => {
      // Un handoff espera a que el usuario haga algo en el host, aunque no haya nadie mirando: más tiempo.
      const timer = setTimeout(() => {
        this.settle(id, false);
      }, kind === "handoff" ? HANDOFF_APPROVAL_TIMEOUT_MS : this.approvalTimeoutMs);
      this.pending.set(id, { id, sessionId, summary, at: Date.now(), timer, resolve, ...(kind ? { kind } : {}) });
      this.events.publish(sessionId, { type: "approval_request", id, summary, ...(kind ? { kind } : {}) });
    });
  }

  /** Resuelve un permiso pendiente (aprobado, rechazado o caducado). false si ya no estaba pendiente. */
  private settle(id: string, allow: boolean): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    clearTimeout(p.timer);
    this.events.publish(p.sessionId, { type: "approval_resolved", id, allow });
    p.resolve(allow);
    return true;
  }
}

/** Clases de adjunto que admite el modelo, para BrainStatus.attachments. */
function supportedKinds(provider: ProviderId, model: string, vision: boolean): AttachmentKind[] {
  const support = attachmentSupport(provider, model, vision);
  return (Object.keys(support) as AttachmentKind[]).filter((k) => support[k]);
}
