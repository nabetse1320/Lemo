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
  | { op: "write"; path: string; size: number; created: boolean }
  | { op: "edit"; path: string; size: number }
  | { op: "mkdir"; path: string; created: boolean }
  | { op: "move"; path: string; to: string }
  | { op: "delete"; path: string; trashedTo: string }
  | { op: "stat"; path: string; exists: boolean; type?: FsEntry["type"]; size?: number; mtime?: number };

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
