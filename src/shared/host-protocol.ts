/**
 * Protocolo entre Lemo (la app, "cliente") y Lemo Host (el servicio sin interfaz que guarda los
 * datos en otro equipo). Este archivo es puro (sin Electron ni Node): lo usan los dos lados.
 *
 * Transporte: HTTPS con un certificado autofirmado del host. El cliente lo fija ("pinning") al
 * emparejarse: guarda el PEM y después solo acepta ese certificado. Cuerpo y respuestas en JSON
 * UTF-8. Autenticación: `Authorization: Bearer <token>` (salvo /v1/pair y /v1/ping).
 *
 * Sincronización: cada colección es un conjunto de registros con `id` y `updatedAt` (ms epoch).
 * Los borrados dejan una lápida { id, deletedAt }. Gana el cambio más reciente: el registro con
 * mayor updatedAt, o la lápida si su deletedAt es mayor o igual que el updatedAt del registro.
 * El host es la referencia; cada cliente guarda una copia completa y sincroniza cuando puede.
 */

/** Puerto TCP por defecto de Lemo Host. */
export const HOST_DEFAULT_PORT = 47821;

/** Versión del protocolo; el host la devuelve en /v1/ping y el cliente rechaza otra mayor. */
export const HOST_PROTOCOL_VERSION = 1;

/** Colecciones sincronizadas. */
export type HostCollection = "sessions" | "memories";
export const HOST_COLLECTIONS: readonly HostCollection[] = ["sessions", "memories"];

/** Las lápidas se guardan este tiempo y luego se olvidan (en el host y en el cliente). */
export const TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 días

/** Entrada del índice de una colección: un registro vivo o una lápida. */
export type IndexEntry = { id: string; updatedAt: number } | { id: string; deletedAt: number };

export function isTombstone(e: IndexEntry): e is { id: string; deletedAt: number } {
  return "deletedAt" in e;
}

/** Marca de tiempo de una entrada (updatedAt o deletedAt), para decidir quién gana. */
export function entryTime(e: IndexEntry): number {
  return isTombstone(e) ? e.deletedAt : e.updatedAt;
}

/**
 * ¿Gana `a` sobre `b`? (b puede faltar). A igual tiempo gana la lápida, para que un borrado no
 * "resucite" por un empate.
 */
export function wins(a: IndexEntry, b: IndexEntry | undefined): boolean {
  if (!b) return true;
  const ta = entryTime(a);
  const tb = entryTime(b);
  if (ta !== tb) return ta > tb;
  return isTombstone(a) && !isTombstone(b);
}

// ---------- Rutas ----------
//
// GET    /v1/ping                         → PingResponse (sin autenticación)
// POST   /v1/pair          PairRequest    → PairResponse (sin autenticación; código de un solo uso)
// GET    /v1/whoami                       → WhoAmIResponse
// POST   /v1/unpair                       → { ok: true } (revoca el token con el que se llama)
// GET    /v1/c/:collection/index          → IndexResponse
// GET    /v1/c/:collection/:id            → el registro (Session o MemoryItem) | 404 si no está o es lápida
// PUT    /v1/c/:collection/:id   registro → PutResponse (aplica solo si gana; si no, devuelve lo vigente)
// DELETE /v1/c/:collection/:id   DeleteRequest → PutResponse
//
// Errores: estado HTTP 4xx/5xx con ErrorResponse. 401 = token no válido o revocado (el cliente
// pasa a "no emparejado"). 429 = demasiados intentos de emparejamiento.

export interface PingResponse {
  app: "lemo-host";
  protocol: number;
  version: string;
  hostId: string;
  hostName: string;
}

export interface PairRequest {
  /** Código de un solo uso que muestra `lemo-host pair` (8 caracteres, sin guiones ni espacios). */
  code: string;
  /** Nombre del equipo cliente, para la lista de dispositivos del host. */
  deviceName: string;
}

export interface PairResponse {
  token: string;
  deviceId: string;
  hostId: string;
  hostName: string;
}

/**
 * GET /v1/addresses (Bearer): direcciones IPv4 actuales del host, primero las de la red local y al
 * final las de Tailscale (100.64.0.0/10). Los clientes las guardan y, si la dirección con la que se
 * emparejaron no responde (p. ej. fuera de casa), prueban las demás con la misma huella fijada.
 */
export const ADDRESSES_PATH = "/v1/addresses";

export interface AddressesResponse {
  addresses: string[];
  port: number;
}

export interface WhoAmIResponse {
  deviceId: string;
  deviceName: string;
  hostId: string;
  hostName: string;
}

export interface IndexResponse {
  entries: IndexEntry[];
}

export interface DeleteRequest {
  deletedAt: number;
}

export interface PutResponse {
  /** true si el host aplicó el cambio; false si ya tenía algo más reciente (va en `current`). */
  applied: boolean;
  current: IndexEntry;
}

export interface ErrorResponse {
  error: string;
  /** Mensaje en español para mostrar. */
  message: string;
}

/** Normaliza un código de emparejamiento tecleado ("k7q2-9xma" → "K7Q29XMA"). */
export function normalizePairCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/** Límites de tamaño: el host rechaza cuerpos mayores (413). */
export const HOST_MAX_BODY_BYTES = 8 * 1024 * 1024;

// ======================================================================================
// Fase 2: "manos" del host — archivos y comandos.
//
// Rutas (todas con Bearer; 403 ErrorResponse { error: "tools_disabled" } si el host no las
// tiene activadas con «lemo-host tools on»):
//   GET  /v1/tools/info  → ToolsInfo
//   POST /v1/tools/fs    FsRequest   → FsResponse
//   POST /v1/tools/exec  ExecRequest → ExecResponse   (si el cliente cierra la conexión antes
//                                                      de la respuesta, el host mata el proceso)
// Errores de herramienta: 400/404/409/413 con ErrorResponse { error: ToolErrorCode, message }.
//
// Rutas de archivo: "~" o "~/x" → carpeta personal; relativas → carpeta de trabajo; absolutas tal cual.
// Todas las respuestas devuelven la ruta absoluta resuelta en `path`.
// ======================================================================================

/** Carpeta de trabajo por defecto, dentro de la carpeta personal (host: ~/lemo; PC: %USERPROFILE%\Lemo). */
export const HOST_WORKSPACE_DIRNAME = "lemo";
export const PC_WORKSPACE_DIRNAME = "Lemo";

/** Límites. */
export const FS_READ_MAX_BYTES = 512 * 1024; // lectura de texto; más grande → truncated
export const FS_BINARY_MAX_BYTES = 4 * 1024 * 1024; // lectura/escritura base64 (copias entre equipos; cabe en HOST_MAX_BODY_BYTES)
export const FS_LIST_MAX_ENTRIES = 1000;
export const EXEC_DEFAULT_TIMEOUT_MS = 60_000;
export const EXEC_MAX_TIMEOUT_MS = 600_000;
export const EXEC_OUTPUT_MAX_BYTES = 200 * 1024; // por flujo (stdout / stderr); se conserva el final
export const EXEC_COMMAND_MAX_CHARS = 20_000;

export type ToolErrorCode =
  | "tools_disabled"
  | "bad_request"
  | "not_found"
  | "exists" // el destino ya existe y overwrite no es true
  | "not_a_directory"
  | "is_a_directory"
  | "not_text" // read en utf8 de un archivo binario
  | "too_large"
  | "edit_no_match" // edit: old_text no aparece
  | "edit_ambiguous" // edit: old_text aparece más de una vez
  | "permission_denied"
  | "io_error";

export interface ToolsInfo {
  enabled: boolean;
  /** Carpeta de trabajo absoluta (se crea si no existe). */
  workspace: string;
  home: string;
  platform: string; // process.platform
  /** Shell de run_command: "bash" en Linux/macOS, "powershell" en Windows. */
  shell: "bash" | "powershell";
  user: string;
  hostName: string;
}

export type FsRequest =
  | { op: "list"; path: string }
  /** utf8 por defecto. start_line/end_line (1-based, inclusivos) solo en utf8. */
  | { op: "read"; path: string; encoding?: "utf8" | "base64"; start_line?: number; end_line?: number }
  /** Crea las carpetas que falten. overwrite por defecto true. */
  | { op: "write"; path: string; content: string; encoding?: "utf8" | "base64"; overwrite?: boolean }
  /** Reemplaza old_text (debe aparecer exactamente una vez) por new_text. Solo texto. */
  | { op: "edit"; path: string; old_text: string; new_text: string }
  | { op: "mkdir"; path: string }
  /** Mueve o renombra. overwrite por defecto false. */
  | { op: "move"; path: string; to: string; overwrite?: boolean }
  /** Nunca borra de verdad: lo manda a la papelera (host: ~/.lemo-host/papelera; PC: papelera de Windows). */
  | { op: "delete"; path: string }
  | { op: "stat"; path: string };

export type FsOp = FsRequest["op"];

export interface FsEntry {
  name: string;
  type: "file" | "dir" | "link" | "other";
  size: number;
  mtime: number; // ms
}

export type FsResponse =
  | { op: "list"; path: string; entries: FsEntry[]; truncated: boolean }
  | {
      op: "read";
      path: string;
      encoding: "utf8" | "base64";
      content: string;
      size: number;
      /** Solo utf8: número total de líneas del archivo. */
      totalLines?: number;
      truncated: boolean;
    }
  | { op: "write"; path: string; size: number; created: boolean; verified?: boolean }
  | { op: "edit"; path: string; size: number; verified?: boolean }
  | { op: "mkdir"; path: string; created: boolean }
  | { op: "move"; path: string; to: string }
  | { op: "delete"; path: string; trashedTo: string }
  | { op: "stat"; path: string; exists: boolean; type?: FsEntry["type"]; size?: number; mtime?: number };

// Optional x-lemo-fs-version header. Older hosts ignore it and send a full result.
export type CheckedFsResponse = (FsResponse & { version?:string }) |
  {op:"unchanged";path:string;version:string};

export interface ExecRequest {
  command: string;
  /** Carpeta donde se ejecuta (misma resolución que las rutas de archivo). Por defecto, la de trabajo. */
  cwd?: string;
  timeoutMs?: number;
}

export interface ExecResponse {
  /** null si lo mató una señal o el tiempo límite. */
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** true si stdout o stderr se recortaron (se conserva el final). */
  truncated: boolean;
  durationMs: number;
  cwd: string;
}

// ---------- Transferencias por streaming (sin límite de 4 MB) ----------
//   GET /v1/tools/download?path=<ruta urlencoded>
//       → 200 bytes crudos, Content-Type application/octet-stream, Content-Length, cabecera
//         "X-Lemo-Path" (ruta absoluta resuelta, urlencoded). Solo archivos (carpeta → 400 is_a_directory).
//   PUT /v1/tools/upload?path=<ruta urlencoded>&overwrite=0|1
//       cuerpo: bytes crudos (Content-Length obligatorio, ≤ TRANSFER_MAX_BYTES) → 200 FsResponse de write.
//       Escribe en un temporal junto al destino y lo renombra al terminar; si la conexión se corta, borra el temporal.
// Mismas reglas de rutas, auth y «tools on» que /v1/tools/fs. Errores como ErrorResponse.
export const TRANSFER_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

// ======================================================================================
// Fase 3: pantalla del host (computer use remoto en X11).
//
//   GET  /v1/screen/info    → ScreenInfo (funciona aunque esté desactivada: enabled false)
//   POST /v1/screen/action  ScreenActionRequest → ScreenActionResponse
// 403 { error: "screen_disabled" } si no se activó con «lemo-host screen on»;
// 409 { error: "screen_unavailable" } si no hay sesión gráfica (DISPLAY) accesible;
// 400 { error: "bad_request" } para acciones o argumentos no válidos.
//
// Las acciones y sus argumentos son los del toolset de computer use (ver COMPUTER_ACTIONS en
// src/main/providers/shared.ts): screenshot, zoom, left_click, right_click, middle_click,
// double_click, triple_click, left_click_drag, mouse_move, left_mouse_down, left_mouse_up,
// cursor_position, scroll, type, key, hold_key, wait. Las coordenadas vienen en píxeles de la
// ÚLTIMA captura que devolvió el host (el host guarda esa geometría y escala a píxeles reales).
// Los nombres de teclas son los de xdotool.
// ======================================================================================

/** Lado largo máximo de las capturas (igual que en el PC). */
export const SCREEN_MAX_SHOT_SIDE = 1366;

export type ScreenErrorCode = "screen_disabled" | "screen_unavailable" | "bad_request";

export interface ScreenInfo {
  enabled: boolean;
  /** true si hay una sesión gráfica accesible (DISPLAY y XAUTHORITY válidos). */
  available: boolean;
  /** Motivo en español cuando no está disponible. */
  reason?: string;
  /** Tamaño real de la pantalla y de las capturas que devuelve. */
  width: number;
  height: number;
  shotWidth: number;
  shotHeight: number;
  display: string; // ":0"
}

export interface ScreenActionRequest {
  name: string;
  input: Record<string, unknown>;
}

export interface ScreenActionResponse {
  /** Texto de resultado ("OK", "X=10, Y=20"). */
  text?: string;
  /** Captura (screenshot) o recorte ampliado (zoom), JPEG en base64. */
  image?: { data: string; mediaType: "image/jpeg"; width: number; height: number };
}

// ======================================================================================
// Fase 4: cerebro en el host. Lemo Host ejecuta los mismos motores que la app de escritorio
// (src/main/providers, src/main/agent) para los clientes "ventana" (la app Android) y, más
// adelante, para las tareas programadas. La app de escritorio sigue con su propio cerebro y solo
// configura el del host (ajustes y credenciales) y genera códigos para emparejar el móvil.
//
// Conversaciones: el cerebro guarda cada conversación como un registro Session de la colección
// "sessions" (mismo formato que la app de escritorio; updatedAt = último turno), así que el PC y el
// móvil ven las mismas. Memoria: la colección "memories".
//
// Rutas (todas con Bearer):
//   GET    /v1/brain/status                         → BrainStatus
//   PUT    /v1/brain/settings     BrainSettingsPatch → BrainStatus  (ajustes del cerebro; sin secretos)
//   PUT    /v1/brain/credentials  BrainCredentials   → BrainStatus  (credenciales de la IA, cifradas en el host)
//   DELETE /v1/brain/credentials                     → BrainStatus  (olvida las credenciales; ChatGPT: revoca)
//   POST   /v1/pair/new                              → PairCodeResponse (un dispositivo emparejado pide un
//                                                       código para emparejar otro, p. ej. el móvil)
//   GET    /v1/agent/sessions                        → AgentSessionsResponse (resúmenes, más reciente primero)
//   POST   /v1/agent/send         AgentSendRequest   → AgentSendResponse (202; la respuesta llega por eventos)
//   POST   /v1/agent/stop         { sessionId }      → { ok: true }
//   POST   /v1/agent/approval     AgentApprovalRequest → { ok: true } (404 si ya no está pendiente)
//   GET    /v1/agent/events?after=<seq>              → text/event-stream (ver AgentEnvelope)
// Para leer una conversación completa: GET /v1/c/sessions/:id (fase 1). Para borrarla: DELETE.
// Para descargar un archivo compartido (file_shared): GET /v1/tools/download?path=… (fase 2).
//
// Errores: 409 { error: "brain_not_configured" } si no hay credenciales; si esa conversación ya está
// respondiendo, el mensaje va en cola ({ queued: true }) y solo es 409 { error: "busy" } si no se pudo; 404 { error: "not_found" } si sessionId no existe; 400 bad_request.
// ======================================================================================

export type BrainErrorCode = "brain_not_configured" | "busy" | "not_found" | "bad_request";

/**
 * Ajustes del cerebro del host. Son los de la app de escritorio (Settings de shared/types) que tienen
 * sentido en el host; la app los envía al conectar el cerebro y cada vez que cambian. El host los
 * fusiona sobre DEFAULT_SETTINGS. Ignora lo demás (voz, atajos, ventana…).
 */
export interface BrainSettingsPatch {
  quotaBackups?: string[];
  stepAccess?: string;
  providerRouting?: string;
  autoModel?: boolean;
  provider?: string; // ProviderId
  /** Solo model/baseUrl/vision de cada proveedor. */
  providers?: Record<string, { model?: string; baseUrl?: string; vision?: boolean }>;
  effort?: string; // Effort
  memory?: boolean;
  saveHistory?: boolean;
  webSearch?: boolean;
  handsTools?: boolean;
  handsApprovalHost?: string; // HandsApprovalHost
  requireApproval?: boolean;
  /** Tope de la ventana de contexto en tokens (0 = el máximo del modelo). */
  contextLimit?: number;
  /** Controlar el teléfono por ADB desde el portátil (cable USB o depuración inalámbrica). */
  phoneAdb?: boolean;
}

export type BrainCredentials =
  /** Una sesión de ChatGPT PROPIA del host (inicio de sesión aparte del de la app: los refresh
   * tokens rotan, así que no se puede compartir el del PC). Mismo formato que ChatGPTSession. */
  | {
      provider: "chatgpt";
      chatgpt: {
        clientId: string;
        accessToken: string;
        refreshToken: string;
        expiresAt: number;
        scope: string;
        account?: string;
      };
    }
  /** Clave de API de un proveedor (anthropic, openai, openrouter…). */
  | { provider: string; apiKey: string; baseUrl?: string };

export interface BrainModel {
  id: string;
  label: string;
  efforts: string[];
}
export interface BrainProvider extends BrainModel {
  effort?: string;
  model: string;
}
export interface BrainStatus {
  /** Proveedores con credenciales guardadas, sin incluir secretos. */
  connectedProviders?: string[];
  /** Selección del portátil. No expone las URL ni las credenciales. */
  ai?: {
    providers: BrainProvider[];
    effort: string;
    override: boolean;
    /** Tope de contexto (0 = el máximo del modelo) y ventana máxima del modelo activo. Ausentes en hosts antiguos. */
    contextLimit?: number;
    contextMax?: number;
  };
  /** true si hay credenciales para el proveedor de los ajustes. */
  configured: boolean;
  provider: string;
  model: string;
  /** Cuenta de ChatGPT (email) si se conoce. Nunca tokens ni claves. */
  account?: string;
  /** Motivo en español si no está listo ("Conecta el portátil a ChatGPT desde Lemo en tu PC."). */
  reason?: string;
  /** Conversaciones que están respondiendo ahora. */
  busy: string[];
  /**
   * Clases de adjunto que el modelo activo puede recibir ("image", "pdf", "audio", "video", "text";
   * ver attachmentSupport en shared/attachments.ts). Ausente en hosts antiguos.
   */
  attachments?: string[];
  /** Permisos pendientes (para mostrarlos al abrir la app). kind handoff: el usuario tiene que hacer algo en el host. */
  approvals: Array<{ id: string; sessionId: string; summary: string; at: number; kind?: "handoff"; choices?: string[] }>;
  /** Formularios seguros pendientes (solo la definición de los campos). */
  secureForms?: Array<SecureFormSpec & { id: string; sessionId: string; at: number; deadline: number }>;
}

export interface PairCodeResponse {
  /** Código de 8 caracteres (formato "XXXX-XXXX"), válido 10 minutos y un solo uso. */
  code: string;
  /** Caducidad según el reloj del HOST (puede no coincidir con el del cliente). */
  expiresAt: number;
  /**
   * Milisegundos que le quedan al código cuando el host responde. Los clientes deben usar esto
   * (Date.now() + expiresInMs) y no expiresAt, por si los relojes de los dos equipos no coinciden.
   * Ausente en hosts antiguos.
   */
  expiresInMs?: number;
  /** Direcciones IPv4 del host (LAN, Tailscale…), sin las internas. */
  addresses: string[];
  port: number;
  hostName: string;
  /** Huella SHA-256 del certificado ("AB:CD:…"): el móvil la compara antes de enviar el código. */
  fingerprint256: string;
}

// ---------- Servicios conectados (MCP) del cerebro del host ----------
//   GET    /v1/brain/mcp                       → BrainMcpStatus
//   PUT    /v1/brain/mcp     BrainMcpPut       → BrainMcpStatus (alta o cambio de un servidor)
//   DELETE /v1/brain/mcp     { id }            → BrainMcpStatus
// La app de escritorio copia aquí, a petición del usuario, los servicios que quiere usar también en
// las tareas y conversaciones del host. Se guardan cifrados en ~/.lemo-host/mcp.json. Los servicios
// con inicio de sesión OAuth llevan una sesión PROPIA del host (los refresh tokens rotan).

/** Servidor MCP (mismo formato que McpServerConfig de la app, sin campos propios de la app). */
export interface BrainMcpServer {
  id: string;
  name: string;
  transport: "http" | "stdio";
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  enabled: boolean;
  approval: "writes" | "always" | "never";
}

export interface BrainMcpPut {
  server: BrainMcpServer;
  /**
   * Sesión OAuth del host para este servidor (forma del SDK de MCP). Ausente: se conserva la guardada
   * (salvo que cambie la URL). null: se olvida.
   */
  oauth?: Record<string, unknown> | null;
}

export interface BrainMcpStatus {
  servers: Array<{
    id: string;
    name: string;
    status: "off" | "connecting" | "connected" | "needs_auth" | "authorizing" | "error";
    error?: string;
    signedIn: boolean;
    tools: number;
  }>;
}

export interface AgentSessionsResponse {
  items: Array<{
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    messageCount: number;
    provider: string;
    model: string;
  }>;
}

export interface AgentSendRequest {
  /** null o ausente = conversación nueva. */
  sessionId?: string | null;
  /** Puede ir vacío si hay adjuntos. */
  text: string;
  /** Archivos subidos antes con PUT /v1/agent/upload (como mucho ATTACHMENTS_MAX_COUNT). */
  attachments?: AgentAttachmentRef[];
  /**
   * El mensaje se dijo en una llamada de voz desde el móvil: el modelo responde breve y hablado, y
   * puede colgar con end_call (llega al móvil como el evento { type: "end_call" }).
   */
  voiceCall?: boolean;
  /**
   * Id que el cliente puso a su burbuja. Si la conversación está trabajando, el mensaje va en cola y
   * le llega al modelo en su siguiente paso; los eventos interjection_read / interjection_dropped
   * llevan este id para que el cliente quite o cambie la marca «en cola».
   */
  clientId?: string;
}

/**
 * Adjuntos del chat del móvil. Primero se sube cada archivo:
 *   PUT /v1/agent/upload?name=<nombre urlencoded>  cuerpo: bytes crudos (Content-Length obligatorio,
 *       ≤ ATTACHMENT_MAX_BYTES de shared/attachments.ts) → 200 AgentUploadResponse
 * El host lo guarda en AGENT_INBOX_DIR («foto (2).jpg» si el nombre ya existe) y devuelve su ruta.
 * Luego se manda el mensaje con attachments: [{ path }]. Solo se aceptan rutas de esa carpeta.
 * Los archivos se quedan guardados en el portátil; Lemo puede moverlos a donde pida el usuario.
 */
export const AGENT_INBOX_DIR = "~/Lemo/Recibidos";

export interface AgentUploadResponse {
  /** Ruta absoluta en el portátil. */
  path: string;
  /** Nombre final del archivo. */
  name: string;
  size: number;
}

export interface AgentAttachmentRef {
  path: string;
  /** Tipo MIME que dio el móvil (si no, se deduce de la extensión). */
  mime?: string;
}

export interface AgentSendResponse {
  sessionId: string;
  /** true: la conversación estaba trabajando y el mensaje quedó en cola (lo leerá en su siguiente paso). */
  queued?: boolean;
}

export interface AgentApprovalRequest {
  choice?: number;
  id: string;
  allow: boolean;
}

/**
 * Eventos del cerebro. Son los AssistantEvent de la app (shared/types: state, text_delta, progress,
 * action, message_done, approval_request, remote_screen, screen_target, file_shared,
 * conversation_reset, notice, error) más estos propios del host.
 */
export type AgentHostEvent =
  /** Se resolvió un permiso (aquí o en otro dispositivo): cerrar la tarjeta. */
  | { type: "approval_resolved"; id: string; allow: boolean }
  /** La conversación cambió (nuevo turno guardado o creada): actualizar la lista. */
  | { type: "session_updated"; session: AgentSessionsResponse["items"][number] }
  /** El cliente pidió un `after` que ya no está en el búfer: recargar el estado y seguir. */
  | { type: "resync" }
  /**
   * Aviso para el usuario (tareas programadas o herramienta notify_user). sessionId del sobre = la
   * conversación con el detalle. El móvil lo muestra como notificación del sistema.
   */
  | { type: "notification"; id: string; title: string; text: string; taskId?: string }
  /** Cambió la lista de tareas programadas (creada, editada, borrada o ejecutada): recargarla. sessionId "". */
  | { type: "tasks_changed" }
  /**
   * Herramienta phone: el cerebro pide al móvil una acción en su pantalla (ver PhoneResultRequest).
   * El móvil la ignora si su modo de control está apagado o si ya pasó `deadline` (reloj del host).
   */
  | { type: "phone_request"; id: string; request: PhoneAction; deadline: number }
  /** La acción se canceló (detenida o caducada): el móvil deja de ejecutarla si aún está en ella. */
  | { type: "phone_cancel"; id: string }
  /**
   * Encargo para el Lemo del PC (herramienta ask_pc del cerebro). El PC lo ignora si el usuario no
   * activó «Aceptar encargos del portátil» o si ya pasó `deadline`. Responde con POST /v1/agent/pc/result.
   */
  | { type: "pc_request"; id: string; task: string; screenshot: boolean; deadline: number }
  /** El encargo se canceló (Detener en el portátil o el móvil, o caducó): el PC deja de trabajar en él. */
  | { type: "pc_cancel"; id: string }
  /**
   * Formulario seguro (herramienta secure_form): mostrar la tarjeta de campos. El cliente responde con
   * POST /v1/agent/secure-form. Lleva solo la definición de los campos, nunca valores.
   */
  | ({ type: "secure_form_request"; id: string; deadline: number } & SecureFormSpec)
  /** El formulario se envió, se canceló o caducó (aquí o en otro dispositivo): cerrar la tarjeta. */
  | { type: "secure_form_resolved"; id: string; ok: boolean };

// ======================================================================================
// Formularios seguros (herramienta secure_form del cerebro)
//
//   POST /v1/agent/secure-form   SecureFormSubmit → { ok: true } (404 si ya no está pendiente)
//       values: lo que escribió el usuario (solo los campos del formulario); cancel: true para no
//       mandar nada. Los valores se quedan en la memoria del cerebro: el modelo solo recibe un
//       marcador {{secret:ID.campo}} por cada campo oculto, y Lemo lo sustituye al escribir.
//   POST /v1/agent/phone/secret  PhoneSecretRequest → PhoneSecretResponse (404 si no hay)
//       El móvil recoge, una sola vez, el texto de un phone_request con `secret`: así el valor no
//       viaja en el flujo de eventos (que ven todos los dispositivos).
// ======================================================================================

/** Lo que espera el cerebro a que el usuario rellene un formulario. */
export const SECURE_FORM_TIMEOUT_MS = 10 * 60_000;

export type SecureFormKind = "text" | "email" | "password" | "code";

export interface SecureFormField {
  name: string;
  label: string;
  kind: SecureFormKind;
  /** El modelo no ve el valor (password y code siempre). */
  secret: boolean;
}

export interface SecureFormSpec {
  title: string;
  reason?: string;
  /** Dónde se va a escribir (web, app o programa). */
  site?: string;
  fields: SecureFormField[];
}

export interface SecureFormSubmit {
  id: string;
  values?: Record<string, string>;
  cancel?: boolean;
}

export interface PhoneSecretRequest {
  id: string;
}

export interface PhoneSecretResponse {
  text: string;
  /** Es una contraseña: el móvil solo la escribe en un campo de contraseña. */
  password: boolean;
}

// ======================================================================================
// PC (herramienta ask_pc del cerebro: el Lemo de Windows hace encargos del portátil)
//
//   POST /v1/agent/pc/status    PcStatusRequest  → { ok: true }
//       El PC dice si acepta encargos. Lo repite cada PC_STATUS_INTERVAL_MS mientras está conectado;
//       pasado PC_STATUS_TTL_MS sin noticias, el cerebro lo da por desconectado.
//   POST /v1/agent/pc/result    PcResultRequest  → { ok: true } (404 si ese encargo ya no espera)
//   POST /v1/agent/pc/approval  PcApprovalRequest → PcApprovalResponse
//       Un permiso o una pregunta del Lemo del PC durante un encargo: sale en la conversación del portátil
//       (y en el móvil), y la respuesta vuelve al PC. Espera hasta que el usuario responda o caduque.
// ======================================================================================

export const PC_STATUS_INTERVAL_MS = 30_000;
export const PC_STATUS_TTL_MS = 75_000;
/** Lo que espera el cerebro a que el PC termine un encargo. */
export const PC_TASK_TIMEOUT_MS = 30 * 60_000;
/** Cuerpo máximo de un resultado (con la captura final en base64). */
export const PC_RESULT_MAX_BYTES = 8 * 1024 * 1024;
export const PC_TASK_MAX_CHARS = 8_000;

export interface PcStatusRequest {
  /** El usuario activó «Aceptar encargos del portátil» en el PC. */
  enabled: boolean;
  /** Nombre del equipo, p. ej. «DESKTOP-1234». */
  name?: string;
  /** Lemo del PC está trabajando en otra cosa. */
  busy?: boolean;
}

export interface PcResultRequest {
  id: string;
  ok: boolean;
  /** Respuesta final del Lemo del PC, o el error si ok es false. */
  text: string;
  /** Captura final de la pantalla, en base64 (sin prefijo data:). */
  image?: string;
  mediaType?: "image/png" | "image/jpeg";
  width?: number;
  height?: number;
}

export interface PcApprovalRequest {
  /** Id del encargo (pc_request). */
  id: string;
  summary: string;
  choices?: string[];
  kind?: "handoff";
}

export interface PcApprovalResponse {
  allow: boolean;
  choice?: number;
}

// ======================================================================================
// Teléfono (herramienta phone del cerebro)
//
//   POST /v1/agent/phone/status  PhoneStatusRequest → { ok: true }
//       El móvil dice qué ha encendido el usuario. Lo repite cada PHONE_STATUS_INTERVAL_MS mientras
//       el modo flotante está activo; pasado PHONE_STATUS_TTL_MS sin noticias, el cerebro lo da por apagado.
//   POST /v1/agent/phone/result  PhoneResultRequest → { ok: true } (404 si esa acción ya no espera)
// ======================================================================================

export const PHONE_STATUS_INTERVAL_MS = 30_000;
export const PHONE_STATUS_TTL_MS = 75_000;
/** Lo que espera el cerebro a que el móvil responda una acción. */
export const PHONE_RESULT_TIMEOUT_MS = 30_000;
/** Cuerpo máximo de un resultado (la captura en JPEG va en base64). */
export const PHONE_RESULT_MAX_BYTES = 6 * 1024 * 1024;

/** Acción validada que viaja al móvil (phone_request). Coordenadas en píxeles de sus capturas. */
export interface PhoneAction {
  action: "screenshot" | "ui_tree" | "tap" | "long_press" | "swipe" | "type" | "key" | "open_app" | "wait";
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  duration_ms?: number;
  text?: string;
  submit?: boolean;
  key?: "back" | "home" | "recents" | "notifications";
  app?: string;
  seconds?: number;
  /**
   * type con un valor de formulario seguro: `text` va vacío y el móvil lo recoge con
   * POST /v1/agent/phone/secret. "password": solo en un campo de contraseña.
   */
  secret?: "text" | "password";
}

export interface PhoneStatusRequest {
  /** Capturas de pantalla (MediaProjection) concedidas y activas. */
  see: boolean;
  /** Servicio de accesibilidad de Lemo activado y control encendido. */
  control: boolean;
  /** Tamaño de las capturas que manda el móvil (sistema de coordenadas). */
  width: number;
  height: number;
  /** Nombre del modelo del teléfono, p. ej. «Pixel 8». */
  device?: string;
}

//   GET  /v1/agent/phone/adb                   → PhoneAdbStatus
//   POST /v1/agent/phone/adb  PhoneAdbRequest  → PhoneAdbStatus
//       Control por ADB desde el portátil: encenderlo o apagarlo, vincular por depuración inalámbrica
//       (adb pair) y conectar (adb connect). Lo enciende el usuario desde el móvil.
export interface PhoneAdbRequest {
  enabled?: boolean;
  /** Depuración inalámbrica → «Vincular dispositivo con código». */
  pair?: { host: string; port: number; code: string };
  /** Depuración inalámbrica → «Dirección IP y puerto». */
  connect?: { host: string; port: number };
}

export interface PhoneAdbStatus {
  enabled: boolean;
  /** adb está instalado en el portátil. */
  installed: boolean;
  devices: Array<{ serial: string; state: string; model?: string }>;
  /** Lo que falta, en español. */
  message?: string;
  /** Resultado de pair/connect, en español. */
  result?: string;
}

export interface PhoneResultRequest {
  id: string;
  ok: boolean;
  /** Texto para el modelo (ui_tree, resultado de la acción) o el error si ok es false. */
  text: string;
  /** Captura tras la acción, JPEG en base64 (sin prefijo data:). */
  image?: string;
  width?: number;
  height?: number;
}

/**
 * Cada mensaje SSE: `id: <seq>\ndata: <AgentEnvelope JSON>\n\n`. `seq` crece de 1 en 1 desde que
 * arranca el servicio (si el host reinicia, empieza de nuevo: `epoch` cambia y el cliente recarga).
 * El host guarda los últimos AGENT_EVENT_BUFFER eventos para reconexiones (`after=<seq>`), excepto
 * remote_screen, del que solo guarda el último de cada conversación. Cada 20 s envía un comentario
 * SSE (`: ping`) para mantener viva la conexión.
 */
export interface AgentEnvelope {
  seq: number;
  /** Id aleatorio del arranque del servicio. */
  epoch: string;
  /** Conversación a la que pertenece ("" para eventos globales como resync). */
  sessionId: string;
  at: number;
  event: { type: string; [k: string]: unknown };
}

export const AGENT_EVENT_BUFFER = 500;
export const AGENT_SSE_PING_MS = 20_000;
/** Un permiso sin respuesta se rechaza solo pasado este tiempo. */
export const AGENT_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;
/** Conversaciones respondiendo a la vez como máximo (el portátil es modesto). */
export const AGENT_MAX_CONCURRENT = 2;

/**
 * Huella corta para comparar a simple vista entre la app de escritorio y el móvil al emparejar:
 * los 6 primeros bytes de la huella SHA-256 ("AB:CD:EF:01:23:45"). La app Android la calcula igual.
 */
export function fingerprintShort(fingerprint256: string): string {
  return fingerprint256.toUpperCase().split(":").slice(0, 6).join(":");
}

// ======================================================================================
// Escritorio remoto (VNC): «Tomar el control del portátil» abre TigerVNC en el PC contra el
// servidor VNC del host (x11vnc, solo en 127.0.0.1). El tráfico va por la conexión TLS fijada y
// autenticada de Lemo (no hace falta SSH ni abrir el puerto VNC a la red). La contraseña VNC la
// escribe el usuario en TigerVNC; Lemo nunca la ve.
//
//   GET /v1/vnc/info    → VncInfo
//   GET /v1/vnc/tunnel  con «Connection: Upgrade», «Upgrade: lemo-vnc» y Bearer
//                       → 101 Switching Protocols y, desde ahí, bytes en bruto en los dos sentidos
//                         con 127.0.0.1:<vncPort> del host (una conexión TCP por túnel).
// Requiere la pantalla activada («lemo-host screen on»): si no, 403 { error: "screen_disabled" }.
// 409 { error: "vnc_unavailable" } si no hay servidor VNC escuchando en ese puerto.
// ======================================================================================

export const VNC_UPGRADE_PROTOCOL = "lemo-vnc";
export const VNC_DEFAULT_PORT = 5900;

export interface VncInfo {
  /** true si la pantalla está activada y hay un servidor VNC escuchando en 127.0.0.1:port. */
  available: boolean;
  port: number;
  /** Motivo en español si no está disponible. */
  reason?: string;
}

// ======================================================================================
// Navegador del host: Lemo navega con un Firefox PROPIO del host (perfil aparte en
// ~/.lemo-host/browser/, aligerado: un solo proceso de contenido, sin telemetría ni extensiones),
// controlado por WebDriver BiDi en 127.0.0.1. La ventana está en la pantalla del host, así que el
// usuario la ve en el portátil, en TigerVNC y en la vista previa del chat. Firefox se abre al
// primer uso y se cierra tras BROWSER_IDLE_MS sin uso; si el usuario cierra la ventana, se vuelve
// a abrir en la siguiente acción. Una acción a la vez (las demás esperan su turno).
//
//   POST /v1/browser/action  BrowserActionRequest → BrowserActionResponse
//
// Errores ({ error, message? }, message en español):
//   403 screen_disabled     la pantalla del host está desactivada (lemo-host screen on).
//   503 browser_unavailable no hay Firefox o no arranca (sin sesión gráfica…).
//   400 bad_request         acción o argumentos no válidos.
//   409 ref_not_found       ese número de elemento ya no existe: hay que volver a leer la página.
//   409 password_field      type sobre un campo de contraseña: Lemo nunca escribe contraseñas (hay que usar handoff).
//   400 bad_request         también: no hay una pestaña con ese número, o ya hay 8 pestañas abiertas,
//                           o se intenta cerrar la última.
//   502 download_failed     la descarga directa (download) falló: el servidor respondió un error, demasiado
//                           grande, sin red, etc. El mensaje en español dice el motivo.
//
// Lectura de la página (texto para el modelo), p. ej.:
//   Página: Example Domain
//   URL: https://example.com/
//   (caracteres 0–12000 de 30512; para seguir: read con offset 12000)
//
//   # Example Domain
//   This domain is for use in documentation examples…
//   [1] enlace «Learn more» → https://iana.org/domains/example
//   [2] campo «Buscar» (vacío)          [3] campo «Correo» = "ana@x.co"
//   [4] botón «Enviar»                  [5] casilla «Recordarme» (marcada)
//   [6] lista «País» = "Colombia"       [7] campo de contraseña «Contraseña»
// Los números ([n]) valen hasta la siguiente lectura (cada lectura vuelve a numerar).
// ======================================================================================

export const BROWSER_ACTION_PATH = "/v1/browser/action";

export const BROWSER_ACTIONS = [
  "open", "read", "click", "type", "key", "scroll", "back", "forward",
  "download", "tabs", "new_tab", "switch_tab", "close_tab",
] as const;
export type BrowserActionName = (typeof BROWSER_ACTIONS)[number];

/** Teclas que acepta la acción key. */
export const BROWSER_KEYS = [
  "Enter", "Escape", "Tab", "Backspace", "Space",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "PageUp", "PageDown", "Home", "End",
] as const;
export type BrowserKey = (typeof BROWSER_KEYS)[number];

/** Caracteres de lectura por respuesta (read y las acciones que devuelven la página). */
export const BROWSER_MAX_TEXT = 12_000;
/** Firefox se cierra tras este tiempo sin acciones. */
export const BROWSER_IDLE_MS = 30 * 60_000;
/** Pestañas (de nivel superior) abiertas como máximo; new_tab por encima de esto da error. */
export const BROWSER_MAX_TABS = 8;
/** Lado mayor de la vista previa (JPEG). */
export const BROWSER_PREVIEW_MAX_SIDE = 1024;

export interface BrowserActionRequest {
  action: BrowserActionName;
  /** open, new_tab, download: dirección. Sin esquema se antepone https:// («example.com» → https://example.com). download solo acepta http y https. */
  url?: string;
  /** click / type / download: número del elemento en la última lectura ([12] → 12). download: el enlace (su dirección). */
  ref?: number;
  /** type: texto que REEMPLAZA el contenido del campo (máx. 5000 caracteres). */
  text?: string;
  /**
   * type: el texto es un valor de un formulario seguro. "password" solo se escribe en un campo de
   * contraseña (y solo así se escribe en uno); los dos hacen que el host no repita el texto.
   */
  secret?: "text" | "password";
  /** type: pulsar Enter al terminar de escribir. */
  submit?: boolean;
  /** key: una de BROWSER_KEYS. */
  key?: BrowserKey;
  /** scroll: "down" (por defecto) o "up"; una pantalla menos un poco de solape. */
  direction?: "up" | "down";
  /** read: carácter desde el que seguir en páginas largas (lo indica la lectura anterior). */
  offset?: number;
  /** switch_tab: número de pestaña de la última lista (tabs). close_tab: número; si falta, la pestaña actual. */
  tab?: number;
  /** true: la respuesta trae una captura de la página (vista previa para el usuario, no para el modelo). */
  preview?: boolean;
}

/**
 * Qué devuelve cada acción en `text`:
 * - open, back, forward: la lectura completa (desde 0) tras cargar la página.
 * - click, type con submit, key: espera a que la página se asiente (carga o 8 s como máximo). Si cambió
 *   la URL, la lectura completa; si no, «Hecho. Página: <título> (<url>). Usa read para ver los cambios.».
 * - type sin submit: «Escrito en [n].».
 * - scroll: «Bajé la página.» / «Subí la página.» y, si ya estaba al final/principio, lo dice.
 * - read: la lectura desde `offset`.
 * - download: «Descarga lista: <nombre>.» (no lee la página). El archivo va en `downloads`.
 *   click / type con submit / key: si además empezó una descarga, el texto es el de siempre y `downloads`
 *   trae el archivo (espera hasta 20 s, o más si sigue bajando, máximo 2 min).
 * - tabs: «[n] Título — url» por línea, con «(actual)» en la pestaña en uso. Numeración = orden de
 *   browsingContext.getTree (solo pestañas de nivel superior).
 * - new_tab: abre url en una pestaña nueva, la hace la actual y devuelve la lectura completa.
 * - switch_tab: pasa a la pestaña `tab` y devuelve su lectura completa.
 * - close_tab: cierra `tab` (o la actual; tras cerrar la actual pasa a la anterior y la lee). Nunca cierra la última.
 */
export interface BrowserActionResponse {
  text: string;
  /** URL y título de la pestaña al terminar. */
  url: string;
  title: string;
  /** Solo si preview: captura de la zona visible tal cual (JPEG, sin reescalar); width y height son su tamaño real en píxeles. */
  preview?: { data: string; mediaType: "image/jpeg"; width: number; height: number };
  /**
   * Archivos que se descargaron con esta acción: download, o click / type con submit / key que
   * empezaron una descarga (se detectan en la carpeta de descargas de Lemo). Rutas absolutas en el host.
   * El archivo ya está completo y no se borra: el engine lo comparte en el chat.
   */
  downloads?: Array<{ path: string; name: string; size: number }>;
}

// ======================================================================================
// Tareas programadas y avisos (fase 5)
// ======================================================================================
// Las tareas viven en el host (~/.lemo-host/tasks.json) y las ejecuta su cerebro aunque el PC esté
// apagado. Las horas son la hora local del host (TasksResponse.timeZone, p. ej. America/Bogota).
// Cada tarea guarda sus ejecuciones en UNA conversación propia (se crea en la primera ejecución,
// titulada «⏰ <título>»). El mensaje de cada ejecución es el prompt de la tarea precedido de una nota
// para el modelo (es una tarea programada, el usuario no está mirando, usa notify_user para avisar).
//
// Avisos: notify "auto" = solo avisa si la IA llama a notify_user (p. ej. «avísame si el precio
// baja»); "always" = al terminar se publica un aviso con el inicio de la respuesta si la IA no avisó
// ya. Si una ejecución falla o no se puede hacer (cerebro sin configurar), siempre se avisa.
//
// Rutas (todas con Bearer):
//   GET    /v1/tasks                      → TasksResponse
//   POST   /v1/tasks          TaskCreate  → ScheduledTask   (201)
//   PATCH  /v1/tasks/:id      TaskPatch   → ScheduledTask
//   DELETE /v1/tasks/:id                  → { ok: true }    (la conversación de la tarea se conserva)
//   POST   /v1/tasks/:id/run              → { sessionId }   (ejecutar ahora, sin cambiar el horario)
// Errores: 400 { error: "bad_request", message } (horario no válido…), 404 not_found, 409 busy.
// ======================================================================================

export const TASKS_PATH = "/v1/tasks";
/** Máximo de tareas guardadas. */
export const MAX_TASKS = 50;
/** Intervalo mínimo de las tareas periódicas. */
export const MIN_TASK_INTERVAL_MINUTES = 15;
export const MAX_TASK_PROMPT_CHARS = 4_000;
export const MAX_TASK_TITLE_CHARS = 80;

/**
 * Horario. Horas en formato 24 h "HH:MM" y fechas "YYYY-MM-DDTHH:MM", siempre en la hora local del host.
 * - once: una sola vez (al ejecutarse queda desactivada; nextRunAt null).
 * - daily: cada día a esa hora; con days, solo esos días (0 = domingo … 6 = sábado).
 * - interval: cada N minutos (mínimo MIN_TASK_INTERVAL_MINUTES) desde que se crea o activa.
 */
export type TaskSchedule =
  | { kind: "once"; at: string }
  | { kind: "daily"; time: string; days?: number[] }
  | { kind: "interval"; minutes: number };

export type TaskNotify = "auto" | "always";

export interface ScheduledTask {
  id: string;
  title: string;
  /** Lo que se le pide a Lemo en cada ejecución. */
  prompt: string;
  schedule: TaskSchedule;
  notify: TaskNotify;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** Próxima ejecución (epoch ms) o null si está desactivada o ya se hizo (once). */
  nextRunAt: number | null;
  lastRunAt: number | null;
  /** ok, error (falló), skipped (no se pudo: cerebro ocupado mucho rato o sin configurar). */
  lastStatus: "ok" | "error" | "skipped" | null;
  /** Motivo en español si lastStatus es error o skipped. */
  lastError?: string;
  /** Conversación de la tarea (null hasta la primera ejecución). */
  sessionId: string | null;
  /** true mientras se está ejecutando. */
  running: boolean;
}

export interface TasksResponse {
  items: ScheduledTask[];
  /** Zona horaria del host (IANA) y hora actual allí, para que clientes e IA calculen fechas. */
  timeZone: string;
  /** Hora local actual del host, "YYYY-MM-DDTHH:MM" (con el día de la semana aparte). */
  now: string;
  weekday: number;
}

export interface TaskCreate {
  title: string;
  prompt: string;
  schedule: TaskSchedule;
  /** Por defecto "auto". */
  notify?: TaskNotify;
  /** Por defecto true. */
  enabled?: boolean;
}

export type TaskPatch = Partial<TaskCreate>;

// ---------- Historial de ejecuciones (fase 6) ----------
// El host guarda las últimas MAX_TASK_RUNS ejecuciones de cada tarea (también las omitidas o que no
// pudieron empezar) en ~/.lemo-host/task-runs/<taskId>.json, y hasta MAX_RUN_SHOTS capturas por
// ejecución (JPEG de la vista previa remote_screen que emite el navegador o la pantalla durante esa
// ejecución) en ~/.lemo-host/task-runs/<taskId>/<runId>-<n>.jpg. Si hay más, se conservan la primera y
// las últimas. Borrar la tarea borra su historial. Cada cambio publica tasks_changed.
//   GET /v1/tasks/:id/runs                  → TaskRunsResponse (más reciente primero)
//   GET /v1/tasks/:id/runs/:runId/shots/:n  → 200 image/jpeg (n = TaskRunShot.n); 404 si no existe
export const MAX_TASK_RUNS = 20;
export const MAX_RUN_SHOTS = 8;

export interface TaskRunShot {
  /** Índice estable dentro de la ejecución (0, 1, 2…; puede tener huecos si se descartaron). */
  n: number;
  /** Epoch ms (reloj del host). */
  at: number;
  /** Lo que estaba haciendo Lemo (última etiqueta de acción antes de la captura), p. ej. «Abriendo example.com». */
  label: string;
  width: number;
  height: number;
}

export interface TaskRun {
  id: string;
  taskId: string;
  /** scheduled = por horario; manual = «Ejecutar ahora». */
  trigger: "scheduled" | "manual";
  startedAt: number;
  /** null mientras se ejecuta. */
  endedAt: number | null;
  status: "running" | "ok" | "error" | "skipped";
  /**
   * Resumen en español (máx. 400 caracteres): el inicio de la respuesta final si fue bien, o el
   * motivo si falló o se omitió.
   */
  summary: string;
  /** true si se envió un aviso al móvil en esta ejecución. */
  notified: boolean;
  /** Conversación donde quedó (null si no llegó a empezar). */
  sessionId: string | null;
  /** Acciones que hizo (etiquetas, en orden; máx. 30, se conservan las últimas). */
  actions: string[];
  shots: TaskRunShot[];
}

export interface TaskRunsResponse {
  items: TaskRun[];
}
