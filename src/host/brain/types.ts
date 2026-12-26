// Contrato del cerebro de Lemo Host (fase 4): lo implementa src/host/brain/** y lo usan las rutas
// de src/host/server.ts. Protocolo HTTP y tipos de datos: sección "Fase 4" de shared/host-protocol.ts.
import type {
  AgentEnvelope,
  AgentSendRequest,
  AgentSendResponse,
  AgentSessionsResponse,
  BrainCredentials,
  BrainMcpStatus,
  BrainSettingsPatch,
  BrainStatus,
  BrainErrorCode,
  ScheduledTask,
  TaskRunsResponse,
  TasksResponse,
} from "../../shared/host-protocol";

/** Error con código HTTP para las rutas del cerebro. message en español, para mostrar. */
export class BrainError extends Error {
  constructor(
    readonly code: BrainErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BrainError";
  }
}

/** Suscripción al flujo de eventos (una por conexión SSE). */
export interface AgentSubscription {
  /** Eventos ya ocurridos con seq > after (o [resync] si `after` ya no está en el búfer o es de otro epoch). */
  replay: AgentEnvelope[];
  /** Deja de recibir eventos (al cerrarse la conexión). */
  close(): void;
}

export interface AgentEventHub {
  readonly epoch: string;
  /**
   * `after` = último seq que tiene el cliente (undefined = solo eventos nuevos). `epoch` = el que tenía
   * el cliente: si no coincide con el actual, replay es [resync]. `listener` recibe cada evento nuevo.
   */
  subscribe(after: number | undefined, epoch: string | undefined, listener: (e: AgentEnvelope) => void): AgentSubscription;
}

/**
 * El cerebro. Las rutas lo llaman tras autenticar; cualquier dispositivo emparejado puede usarlo.
 * Todos los métodos que fallan por culpa de la petición lanzan BrainError.
 */
export interface IBrain {
  readonly events: AgentEventHub;
  status(): BrainStatus;
  models(raw: unknown): Promise<{ models: import("../../shared/host-protocol").BrainModel[] }>;
  select(raw: unknown): Promise<BrainStatus>;
  /** Valida y guarda (cifrado junto a las credenciales en ~/.lemo-host/brain.json). */
  putSettings(patch: BrainSettingsPatch): Promise<BrainStatus>;
  putCredentials(c: BrainCredentials): Promise<BrainStatus>;
  /** Con ChatGPT revoca el refresh token (mejor esfuerzo) antes de olvidarlo. */
  deleteCredentials(provider?: string): Promise<BrainStatus>;
  /** Servicios conectados (MCP) del host y su estado. */
  mcpStatus(): BrainMcpStatus;
  /** Alta o cambio de un servicio (BrainMcpPut, se valida aquí). */
  putMcp(raw: unknown): Promise<BrainMcpStatus>;
  deleteMcp(id: unknown): Promise<BrainMcpStatus>;
  /** La lista entera o, con `page`, una página. */
  sessions(page?: import("../session-list").SessionPageRequest): AgentSessionsResponse;
  // Los hilos sin fin van por su id: MAIN_ID o el de un bot. Lanzan un 404 si ese bot no existe.
  /** Con sus últimos días; undefined si aún no tiene mensajes. */
  threadSession(id?: string): import("../../shared/types").OpenedSession | undefined;
  /** Los últimos días, o los anteriores a `before` (AAAAMMDD). */
  threadPage(id?: string, before?: string): Promise<import("../../shared/host-protocol").AgentMainPage>;
  /** Borra un día o, sin él, la conversación entera. */
  threadDelete(id?: string, day?: string): Promise<void>;
  /** Otro equipo escribió en él o borró algo: avisa a las apps. */
  threadChanged(id: string): void;
  bots(): import("../../shared/host-protocol").AgentBotsResponse;
  /** Lo crea o, con `id`, lo cambia (AgentBotSave, se valida aquí). */
  saveBot(raw: unknown): Promise<import("../../shared/bots").Bot>;
  saveGroup(raw: unknown): Promise<import("../../shared/groups").Group>;
  deleteGroup(id: string): Promise<void>;
  deleteBot(id: string): Promise<void>;
  /** Cambió la lista de bots desde el PC: avisa a las apps. */
  botsChanged(): void;
  /** Todas las conversaciones, con la principal y la de cada bot como una sola. */
  searchable(): Iterable<import("../../shared/types").Session>;
  /** Estado del teléfono (PhoneStatusRequest, se valida aquí). */
  phoneStatus(raw: unknown): void;
  /** Resultado de una acción del teléfono (PhoneResultRequest). false si ya no esperaba (404). */
  phoneResult(raw: unknown): boolean;
  /** Control del teléfono por ADB (PhoneAdbRequest; undefined = solo leer el estado). */
  phoneAdb(raw: unknown): Promise<import("../../shared/host-protocol").PhoneAdbStatus>;
  /** Estado del Lemo del PC (PcStatusRequest). */
  pcStatus(raw: unknown): void;
  /** Respuesta de un encargo al PC (PcResultRequest). false si ya no esperaba (404). */
  pcResult(raw: unknown): boolean;
  /** Permiso del PC durante un encargo (PcApprovalRequest); espera la respuesta. 404 si el encargo terminó. */
  pcApproval(raw: unknown, signal: AbortSignal): Promise<import("../../shared/host-protocol").PcApprovalResponse>;
  /** Valores (o cancelación) de un formulario seguro (SecureFormSubmit). false si ya no estaba pendiente (404). */
  secureFormSubmit(raw: unknown): boolean;
  /** Texto de un type de formulario seguro para el móvil (PhoneSecretRequest), una vez. null = 404. */
  phoneSecret(raw: unknown): import("../../shared/host-protocol").PhoneSecretResponse | null;
  /**
   * Empieza a responder en segundo plano y devuelve enseguida el id de la conversación (nueva si
   * sessionId es null/ausente). 409 brain_not_configured / busy, 404 not_found, 400 bad_request.
   */
  send(req: AgentSendRequest): Promise<AgentSendResponse>;
  stop(sessionId: string): void;
  /** false si ese permiso ya no estaba pendiente (la ruta responde 404). */
  approve(id: string, allow: boolean, choice?: number): boolean;
  /** Tareas programadas (lista y hora actual del host). */
  tasksList(): TasksResponse;
  /** Crea una tarea. raw se valida aquí: BrainError bad_request con mensaje en español. */
  tasksCreate(raw: unknown): Promise<ScheduledTask>;
  /** Cambios parciales de una tarea. 404 not_found si no existe. */
  tasksUpdate(id: string, raw: unknown): Promise<ScheduledTask>;
  /** Borra la tarea (su conversación se conserva). */
  tasksDelete(id: string): Promise<void>;
  /** Ejecuta ahora sin cambiar el horario. Devuelve la conversación de la tarea; 409 busy si ya corre. */
  tasksRun(id: string): Promise<{ sessionId: string }>;
  /** Historial de ejecuciones de una tarea (404 not_found si la tarea no existe). */
  tasksRuns(id: string): TaskRunsResponse;
  /** Bytes JPEG de una captura de una ejecución (404 not_found si no existe). */
  tasksShot(id: string, runId: string, n: number): Promise<Buffer>;
  /** Detiene todo (al parar el servicio). */
  dispose(): void;
}
