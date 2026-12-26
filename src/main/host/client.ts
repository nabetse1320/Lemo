// Cliente HTTPS de Lemo Host (main process). Fija el certificado del host al emparejarse y solo
// acepta ese. Nunca registra tokens ni cuerpos de respuesta.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tls, { type TLSSocket } from "node:tls";
import { StringDecoder } from "node:string_decoder";
import {
  AGENT_SSE_PING_MS,
  EXEC_DEFAULT_TIMEOUT_MS,
  type AgentApprovalRequest,
  type SecureFormSubmit,
  type AgentEnvelope,
  type AgentSessionsResponse,
  type AgentSessionFilesResponse,
  HOST_DEFAULT_PORT,
  type BrainCredentials,
  type BrainMcpPut,
  type BrainMcpStatus,
  type BrainSettingsPatch,
  type BrainModel,
  type BrainStatus,
  type PairCodeResponse,
  HOST_MAX_BODY_BYTES,
  HOST_PROTOCOL_VERSION,
  TRANSFER_MAX_BYTES,
  normalizePairCode,
  BROWSER_ACTION_PATH,
  type BrowserActionRequest,
  type BrowserActionResponse,
  type DeleteRequest,
  type ExecRequest,
  type ExecResponse,
  type FsRequest,
  type FsResponse,
  type HostCollection,
  type IndexEntry,
  type IndexResponse,
  type PairResponse,
  type PingResponse,
  type PutResponse,
  type PcApprovalRequest,
  type PcApprovalResponse,
  type PcResultRequest,
  type PcStatusRequest,
  type ScreenActionRequest,
  type ScreenActionResponse,
  type ScreenBatchRequest,
  type ScreenBatchResponse,
  type ScreenInfo,
  type ScheduledTask,
  TASKS_PATH,
  type TaskCreate,
  type TaskPatch,
  type TaskRunsResponse,
  type TasksResponse,
  type ToolsInfo,
  type VncInfo,
  VNC_UPGRADE_PROTOCOL,
} from "../../shared/host-protocol";
import type { HostPairing } from "../auth/types";
import { SseParser, type SseBlock, parseAgentEnvelope, parseHttpDate } from "./event-stream";

const TIMEOUT_MS = 8_000;
const UNPAIR_TIMEOUT_MS = 2_000;
const TOOLS_INFO_TIMEOUT_MS = 3_000;
const FS_TIMEOUT_MS = 60_000;
/** Margen sobre el tiempo del comando, para que el host responda antes de que cortemos nosotros. */
const EXEC_EXTRA_TIMEOUT_MS = 15_000;
/** Transferencias en streaming: sin tope total, pero se corta si pasan 30 s sin datos. */
const STREAM_IDLE_MS = 30_000;
const ERROR_BODY_MAX_BYTES = 64 * 1024;
const TOOLS_INFO_PATH = "/v1/tools/info";
const SCREEN_INFO_PATH = "/v1/screen/info";
const SCREEN_ACTION_PATH = "/v1/screen/action";
const SCREEN_BATCH_PATH = "/v1/screen/batch";
const SCREEN_INFO_TIMEOUT_MS = 3_000;
const SCREEN_ACTION_TIMEOUT_MS = 30_000;
/** Margen sobre la duración de hold_key/wait para que el host responda antes de que cortemos nosotros. */
const SCREEN_HOLD_EXTRA_MS = 15_000;
const SCREEN_OLD_MESSAGE = "Tu Lemo Host no controla pantallas: actualízalo.";
const BRAIN_TIMEOUT_MS = 10_000;
/** Crear o reactivar una vigilancia mira ya la página o la carpeta. */
const TASK_WRITE_TIMEOUT_MS = 30_000;
const BRAIN_OLD_MESSAGE = "Tu Lemo Host no tiene cerebro: actualízalo.";
const MCP_OLD_MESSAGE = "Tu Lemo Host no admite servicios conectados: actualízalo.";
const TASKS_OLD_MESSAGE = "Tu Lemo Host no tiene tareas programadas: actualízalo.";
const BRAIN_STATUS_PATH = "/v1/brain/status";
const AGENT_EVENTS_PATH = "/v1/agent/events";
const AGENT_APPROVAL_PATH = "/v1/agent/approval";
const AGENT_SECURE_FORM_PATH = "/v1/agent/secure-form";
const AGENT_SESSIONS_PATH = "/v1/agent/sessions";
const PC_STATUS_PATH = "/v1/agent/pc/status";
const PC_RESULT_PATH = "/v1/agent/pc/result";
const PC_APPROVAL_PATH = "/v1/agent/pc/approval";
/** Un permiso del PC espera a que el usuario responda en el portátil o el móvil (el host lo caduca antes). */
const PC_APPROVAL_TIMEOUT_MS = 31 * 60_000;
const PC_RESULT_TIMEOUT_MS = 60_000;
/** Sin datos durante más tiempo que esto se da la conexión por muerta (el host envía un ping cada 20 s). */
const AGENT_STREAM_IDLE_MS = AGENT_SSE_PING_MS * 2 + 5_000;
const BRAIN_SETTINGS_PATH = "/v1/brain/settings";
const BRAIN_CREDENTIALS_PATH = "/v1/brain/credentials";
const BRAIN_MCP_PATH = "/v1/brain/mcp";
const PAIR_NEW_PATH = "/v1/pair/new";
const VNC_INFO_PATH = "/v1/vnc/info";
const VNC_TUNNEL_PATH = "/v1/vnc/tunnel";
const VNC_INFO_TIMEOUT_MS = 5_000;
const VNC_TUNNEL_TIMEOUT_MS = 10_000;
/** Tamaño máximo de las cabeceras de la respuesta del túnel (antes de la línea vacía). */
const VNC_HEADER_MAX_BYTES = 8 * 1024;
const VNC_OLD_MESSAGE = "Tu Lemo Host no tiene escritorio remoto: actualízalo.";
/**
 * Una acción del navegador puede esperar una descarga (hasta 2 min tras el asentamiento) y una descarga
 * directa puede tardar bastante más.
 */
const BROWSER_ACTION_TIMEOUT_MS = 180_000;
const BROWSER_DOWNLOAD_TIMEOUT_MS = 31 * 60_000;
const BROWSER_OLD_MESSAGE = "Tu Lemo Host no tiene navegador: actualízalo.";

const CERT_MISMATCH_MESSAGE =
  "El certificado del host no coincide con el que se emparejó. Si reinstalaste el host, olvídalo y vuelve a emparejar.";
const REVOKED_MESSAGE = "El host ya no reconoce este equipo. Vuelve a emparejar.";
const TOO_MANY_MESSAGE = "Demasiados intentos; espera unos minutos.";
const ABORTED_MESSAGE = "Detenido por el usuario.";
const TOOLS_OLD_MESSAGE = "Tu Lemo Host no tiene archivos ni comandos: actualízalo.";

/** Códigos de error de TLS (y nuestro propio) que significan que el certificado no es el fijado. */
const CERT_CODES = new Set([
  "CERT_MISMATCH",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_SIGNATURE_FAILURE",
]);

/** Errores de la conexión con el host. Los mensajes ya están en español. */
export class HostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
/** No hay conexión (apagado, otra red, tiempo agotado). */
export class HostNetworkError extends HostError {}
/** Responde, pero el certificado no es el emparejado. */
export class HostCertError extends HostError {}
/** El token ya no vale (revocado o el host se reinstaló). */
export class HostAuthError extends HostError {}
/** El host respondió con un error (status HTTP). `code` es el ToolErrorCode o error de ErrorResponse. */
export class HostApiError extends HostError {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}
/** La petición se canceló con su AbortSignal (la conexión se cierra y el host mata el proceso). */
export class HostAbortedError extends HostError {
  readonly code = "ABORTED";
}

interface RawResponse {
  status: number;
  body: string;
  /** Cuerpo tal cual (para las capturas JPEG). */
  bytes?: Buffer;
  /** Certificado del host (DER), capturado al recibir la respuesta. Solo en el primer contacto. */
  peerRaw: Buffer | undefined;
}

interface SendOptions {
  host: string;
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  /** Huella SHA-256 normalizada que debe tener el host, o null solo en el primer contacto. */
  pin: string | null;
  signal?: AbortSignal;
}

interface StreamOptions {
  host: string;
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  /** Tiempo máximo sin datos (no total). */
  idleMs: number;
  pin: string | null;
  signal?: AbortSignal;
  body?: Readable;
}

// ---------- Direcciones ----------

function isValidHost(host: string): boolean {
  if (/^[A-Za-z0-9.-]{1,253}$/.test(host)) return true;
  return host.includes(":") && /^[0-9A-Fa-f:.]+$/.test(host);
}

/**
 * Lee "192.168.1.176", "portatil.local:47821" o "[fe80::1]:47821". Sin puerto usa HOST_DEFAULT_PORT.
 * Lanza Error en español si no es válida.
 */
export function parseHostAddress(input: string): { host: string; port: number } {
  const text = input.trim();
  if (text === "") throw new Error("Escribe la dirección del host, por ejemplo 192.168.1.176.");

  let host = text;
  let port = HOST_DEFAULT_PORT;
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text);
  const named = /^([^:]+):(\d{1,5})$/.exec(text);
  if (bracketed) {
    host = bracketed[1];
    if (bracketed[2] !== undefined) port = Number(bracketed[2]);
  } else if (named) {
    host = named[1];
    port = Number(named[2]);
  }
  // Sin corchetes, varios ":" seguidos son una IPv6 sin puerto.

  if (!isValidHost(host)) throw new Error("La dirección del host no es válida.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("El puerto no es válido.");
  return { host, port };
}

/** Dirección para mostrar: "192.168.1.176:47821" o "[fe80::1]:47821". */
export function displayAddress(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

/** Huella en hexadecimal mayúscula sin separadores, para comparar. */
function normalizeFingerprint(value: string): string {
  return value.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
}

// ---------- Transporte ----------

/**
 * Abre la conexión TLS y comprueba la huella del certificado ANTES de enviar nada.
 * No delegamos en la validación de cadena: el TLS de Electron (BoringSSL) no acepta un
 * certificado autofirmado sin CA como autoridad. La huella exacta es un fijado más estricto.
 */
function openTls(opts: SendOptions): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect({
      host: opts.host,
      port: opts.port,
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
    });
    const onAbort = (): void => fail(new HostAbortedError(ABORTED_MESSAGE));
    const fail = (err: Error): void => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      reject(err);
    };
    const timer = setTimeout(
      () => fail(Object.assign(new Error("tiempo agotado"), { code: "ETIMEDOUT" })),
      opts.timeoutMs,
    );
    socket.once("error", fail);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      socket.removeListener("error", fail);
      opts.signal?.removeEventListener("abort", onAbort);
      const got = normalizeFingerprint(socket.getPeerCertificate().fingerprint256 ?? "");
      if (opts.pin !== null && got !== opts.pin) {
        socket.destroy();
        reject(Object.assign(new Error(CERT_MISMATCH_MESSAGE), { code: "CERT_MISMATCH" }));
        return;
      }
      resolve(socket);
    });
  });
}

/** Una petición HTTPS sobre un socket TLS nuevo y verificado (nunca se reutiliza). */
async function send(opts: SendOptions): Promise<RawResponse> {
  if (opts.signal?.aborted) throw new HostAbortedError(ABORTED_MESSAGE);
  const socket = await openTls(opts);
  const peerRaw = socket.getPeerCertificate().raw;
  if (opts.signal?.aborted) {
    socket.destroy();
    throw new HostAbortedError(ABORTED_MESSAGE);
  }
  return new Promise<RawResponse>((resolve, reject) => {
    const headers = { ...opts.headers };
    if (opts.body !== undefined) headers["content-length"] = String(Buffer.byteLength(opts.body));
    let settled = false;
    const finish = (err: Error | null, value?: RawResponse): void => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value as RawResponse);
    };
    const onAbort = (): void => {
      req.destroy(new HostAbortedError(ABORTED_MESSAGE));
    };
    const req = https.request(
      {
        host: opts.host,
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers,
        // Sin agente: así Node usa nuestro socket ya verificado (con agent: false lo ignoraría).
        createConnection: () => socket,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > HOST_MAX_BODY_BYTES) {
            finish(Object.assign(new Error("respuesta demasiado grande"), { code: "RESPONSE_TOO_LARGE" }));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          finish(null, {
            status: res.statusCode ?? 0,
            body: bytes.toString("utf8"),
            bytes,
            peerRaw,
          });
        });
        res.on("error", (err) => finish(err));
        res.on("close", () =>
          finish(
            opts.signal?.aborted
              ? new HostAbortedError(ABORTED_MESSAGE)
              : Object.assign(new Error("conexión cerrada"), { code: "ECONNRESET" }),
          ),
        );
      },
    );
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(opts.timeoutMs, () => {
      req.destroy(Object.assign(new Error("tiempo agotado"), { code: "ETIMEDOUT" }));
    });
    req.on("error", (err) => finish(err));
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

/**
 * Petición en streaming (descarga o subida). Resuelve con la respuesta en cuanto llegan las
 * cabeceras; el cuerpo se lee después. La cancelación destruye la petición y su socket.
 */
async function streamSend(opts: StreamOptions): Promise<IncomingMessage> {
  if (opts.signal?.aborted) throw new HostAbortedError(ABORTED_MESSAGE);
  const socket = await openTls({
    host: opts.host,
    port: opts.port,
    method: opts.method,
    path: opts.path,
    headers: opts.headers,
    timeoutMs: opts.idleMs,
    pin: opts.pin,
    signal: opts.signal,
  });
  if (opts.signal?.aborted) {
    socket.destroy();
    throw new HostAbortedError(ABORTED_MESSAGE);
  }
  return new Promise<IncomingMessage>((resolve, reject) => {
    const onAbort = (): void => {
      req.destroy(new HostAbortedError(ABORTED_MESSAGE));
    };
    const req = https.request(
      {
        host: opts.host,
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
        createConnection: () => socket,
      },
      (res) => {
        // El listener de cancelación sigue activo mientras se lee el cuerpo.
        res.once("close", () => opts.signal?.removeEventListener("abort", onAbort));
        resolve(res);
      },
    );
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(opts.idleMs, () => {
      req.destroy(Object.assign(new Error("tiempo agotado"), { code: "ETIMEDOUT" }));
    });
    req.once("error", (err) => {
      opts.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    if (opts.body) {
      opts.body.on("error", (err) => req.destroy(err));
      opts.body.pipe(req);
    } else {
      req.end();
    }
  });
}

/** Lee un cuerpo de texto con tope de tamaño. */
function readText(stream: Readable, maxBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("respuesta demasiado grande"), { code: "RESPONSE_TOO_LARGE" }));
        stream.destroy();
        return;
      }
      chunks.push(chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
    stream.on("close", () => reject(Object.assign(new Error("conexión cerrada"), { code: "ECONNRESET" })));
  });
}

/** Traduce un error de Node o de TLS a un HostError con mensaje en español. */
function toHostError(err: unknown, address: string): Error {
  if (err instanceof HostError) return err;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && CERT_CODES.has(code)) return new HostCertError(CERT_MISMATCH_MESSAGE);
  if (code === "RESPONSE_TOO_LARGE") return new HostApiError("La respuesta del host es demasiado grande.", 0);
  return new HostNetworkError(`No encuentro Lemo Host en ${address}. ¿Está encendido y en la misma red?`);
}

/** Error de las rutas de pantalla. Un 404 significa que el host es anterior a la pantalla remota. */
function screenFailure(err: unknown, address: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new HostAbortedError(ABORTED_MESSAGE);
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404) return new HostApiError(SCREEN_OLD_MESSAGE, 404);
  return e;
}

/**
 * Error de una herramienta (archivos, comandos, transferencias). Un 404 de una ruta de herramientas
 * que no trae código de herramienta (o de /v1/tools/info) significa que el host es anterior.
 */
function toolFailure(err: unknown, path: string, address: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new HostAbortedError(ABORTED_MESSAGE);
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404 && (path === TOOLS_INFO_PATH || e.code !== "not_found")) {
    return new HostApiError(TOOLS_OLD_MESSAGE, 404);
  }
  return e;
}

/** Error de las rutas del cerebro y de emparejar un móvil. Un 404 significa que el host es anterior al cerebro. */
function brainFailure(err: unknown, address: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new HostAbortedError(ABORTED_MESSAGE);
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404) return new HostApiError(BRAIN_OLD_MESSAGE, 404);
  return e;
}

/** Error de las rutas de servicios conectados: un 404 significa que el host es anterior a ellas. */
function mcpFailure(err: unknown, address: string): Error {
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404) return new HostApiError(MCP_OLD_MESSAGE, 404);
  return e;
}

/** Tamaño máximo de una captura de ejecución que acepta el cliente (2 MB). */
const TASK_SHOT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Error de las rutas de tareas programadas. Un 404 sin código «not_found» (una tarea que no existe) significa
 * que el host es anterior a las tareas.
 */
function tasksFailure(err: unknown, address: string): Error {
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404 && e.code !== "not_found") return new HostApiError(TASKS_OLD_MESSAGE, 404);
  return e;
}

/** Error del navegador del host. Un 404 de /v1/browser/action significa que el host es anterior al navegador. */
function browserFailure(err: unknown, address: string, signal?: AbortSignal): Error {
  if (signal?.aborted) return new HostAbortedError(ABORTED_MESSAGE);
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404) {
    return new HostApiError(BROWSER_OLD_MESSAGE, 404);
  }
  return e;
}

/** Error del escritorio remoto. Un 404 de /v1/vnc/* significa que el host es anterior a VNC. */
function vncFailure(err: unknown, address: string): Error {
  const e = toHostError(err, address);
  if (e instanceof HostApiError && e.status === 404) return new HostApiError(VNC_OLD_MESSAGE, 404);
  return e;
}

/** Cuerpo de una respuesta HTTP (Content-Length o chunked). complete = ya llegó entero. */
function httpBody(headers: string, rest: Buffer): { body: Buffer; complete: boolean } {
  const length = /^content-length:\s*(\d+)/im.exec(headers);
  if (length) {
    const n = Number(length[1]);
    return { body: rest.subarray(0, n), complete: rest.length >= n };
  }
  if (/^transfer-encoding:\s*chunked/im.test(headers)) return dechunk(rest);
  return { body: rest, complete: false };
}

function dechunk(data: Buffer): { body: Buffer; complete: boolean } {
  const parts: Buffer[] = [];
  let pos = 0;
  for (;;) {
    const lineEnd = data.indexOf("\r\n", pos, "latin1");
    if (lineEnd === -1) return { body: Buffer.concat(parts), complete: false };
    const size = Number.parseInt(data.subarray(pos, lineEnd).toString("latin1").split(";")[0].trim(), 16);
    // Tamaño no válido: se da por terminado y el JSON fallará con un mensaje genérico.
    if (!Number.isFinite(size) || size < 0) return { body: Buffer.concat(parts), complete: true };
    pos = lineEnd + 2;
    if (size === 0) return { body: Buffer.concat(parts), complete: true };
    if (data.length < pos + size + 2) return { body: Buffer.concat(parts), complete: false };
    parts.push(data.subarray(pos, pos + size));
    pos += size + 2;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Interpreta una respuesta: JSON 2xx, o ErrorResponse con el mensaje del host. */
function parseResponse<T>(res: RawResponse, address: string): T {
  let data: unknown;
  if (res.body !== "") {
    try {
      data = JSON.parse(res.body);
    } catch {
      data = undefined;
    }
  }
  if (res.status >= 200 && res.status < 300) {
    if (data === undefined) throw new HostApiError("Respuesta no válida del host.", res.status);
    return data as T;
  }
  if (res.status === 401) throw new HostAuthError(REVOKED_MESSAGE);
  if (res.status === 429) throw new HostApiError(TOO_MANY_MESSAGE, res.status);
  const fromHost = isRecord(data) ? data.message : undefined;
  const code = isRecord(data) && typeof data.error === "string" ? data.error : undefined;
  const message = typeof fromHost === "string" && fromHost !== ""
    ? fromHost
    : `El host respondió con un error (${res.status}) en ${address}.`;
  throw new HostApiError(message, res.status, code);
}

// ---------- Cliente ----------

export class HostClient {
  private readonly address: string;
  private readonly pinned: string;

  constructor(private readonly pairing: HostPairing) {
    this.address = displayAddress(pairing.address, pairing.port);
    this.pinned = normalizeFingerprint(pairing.fingerprint256);
  }

  /** Estado del escritorio remoto del host (funciona aunque la pantalla esté desactivada). 5 s como máximo. */
  async vncInfo(): Promise<VncInfo> {
    let data: unknown;
    try {
      data = await this.call<unknown>("GET", VNC_INFO_PATH, undefined, VNC_INFO_TIMEOUT_MS);
    } catch (err) {
      throw vncFailure(err, this.address);
    }
    if (!isRecord(data) || typeof data.available !== "boolean" || typeof data.port !== "number") {
      throw new HostApiError("Respuesta no válida del host.", 200);
    }
    return data as unknown as VncInfo;
  }

  /**
   * Túnel hacia el servidor VNC del host: TLS con la huella fijada y petición de cambio de protocolo
   * «lemo-vnc». Resuelve con el socket en modo bruto (bytes VNC en los dos sentidos). Timeout 10 s.
   * El socket llega en pausa: quien lo use lo reanuda (pipe() o resume()) y escucha 'error'.
   * Nunca registra el contenido del túnel.
   */
  async openVncTunnel(): Promise<Socket> {
    let socket: TLSSocket;
    try {
      socket = await openTls({
        host: this.pairing.address,
        port: this.pairing.port,
        method: "GET",
        path: VNC_TUNNEL_PATH,
        headers: {},
        timeoutMs: VNC_TUNNEL_TIMEOUT_MS,
        pin: this.pinned,
      });
    } catch (err) {
      throw vncFailure(err, this.address);
    }

    const lines = [`GET ${VNC_TUNNEL_PATH} HTTP/1.1`, `Host: ${this.address}`];
    if (this.pairing.token !== "") lines.push(`Authorization: Bearer ${this.pairing.token}`);
    lines.push("Connection: Upgrade", `Upgrade: ${VNC_UPGRADE_PROTOCOL}`);
    const request = `${lines.join("\r\n")}\r\n\r\n`;

    return new Promise<Socket>((resolve, reject) => {
      let buf: Buffer = Buffer.alloc(0);
      let headEnd = -1;
      let headers = "";
      let status = 0;
      let done = false;

      const cleanup = (): void => {
        clearTimeout(timer);
        socket.removeListener("data", onData);
        socket.removeListener("end", onEnd);
        socket.removeListener("error", onError);
        socket.removeListener("close", onClose);
      };
      const fail = (err: unknown): void => {
        if (done) return;
        done = true;
        cleanup();
        socket.destroy();
        reject(vncFailure(err, this.address));
      };
      // Respuesta que no es 101: se interpreta con el mismo criterio que el resto de rutas.
      const finish = (atEnd: boolean): void => {
        const { body, complete } = httpBody(headers, buf.subarray(headEnd + 4));
        if (!complete && !atEnd) return;
        let error: unknown = new HostApiError("Respuesta no válida del host.", status);
        try {
          parseResponse<unknown>({ status, body: body.toString("utf8"), peerRaw: undefined }, this.address);
        } catch (err) {
          error = err;
        }
        fail(error);
      };
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        if (headEnd === -1) {
          headEnd = buf.indexOf("\r\n\r\n");
          if (headEnd === -1) {
            if (buf.length > VNC_HEADER_MAX_BYTES) fail(new HostApiError("Respuesta no válida del host.", 0));
            return;
          }
          headers = buf.subarray(0, headEnd).toString("latin1");
          status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(headers)?.[1] ?? 0);
          if (status === 101) {
            done = true;
            clearTimeout(timer);
            socket.removeListener("data", onData);
            socket.removeListener("end", onEnd);
            socket.removeListener("close", onClose);
            // onError se queda: un error entre este punto y el primer listener del quien lo usa no debe
            // tumbar el proceso (fail ya no hace nada tras done). Quien usa el túnel escucha 'error'.
            // Los bytes que llegaron tras la cabecera ya son del túnel: vuelven al socket.
            socket.pause();
            const rest = buf.subarray(headEnd + 4);
            if (rest.length > 0) socket.unshift(rest);
            resolve(socket);
            return;
          }
          if (status === 0) {
            fail(new HostApiError("Respuesta no válida del host.", 0));
            return;
          }
        }
        if (buf.length - headEnd - 4 > ERROR_BODY_MAX_BYTES) {
          fail(Object.assign(new Error("respuesta demasiado grande"), { code: "RESPONSE_TOO_LARGE" }));
          return;
        }
        finish(false);
      };
      const onEnd = (): void => {
        if (headEnd === -1) fail(Object.assign(new Error("conexión cerrada"), { code: "ECONNRESET" }));
        else finish(true);
      };
      const onError = (err: Error): void => fail(err);
      const onClose = (): void => fail(Object.assign(new Error("conexión cerrada"), { code: "ECONNRESET" }));
      const timer = setTimeout(
        () => fail(Object.assign(new Error("tiempo agotado"), { code: "ETIMEDOUT" })),
        VNC_TUNNEL_TIMEOUT_MS,
      );

      socket.on("data", onData);
      socket.on("end", onEnd);
      socket.on("error", onError);
      socket.on("close", onClose);
      socket.write(request);
    });
  }

  /** Índice de una colección (registros vivos y lápidas). */
  async index(collection: HostCollection): Promise<IndexEntry[]> {
    const data = await this.call<IndexResponse>("GET", `/v1/c/${collection}/index`);
    if (!isRecord(data) || !Array.isArray(data.entries)) {
      throw new HostApiError("Respuesta no válida del host.", 200);
    }
    const entries: unknown[] = data.entries;
    return entries.filter((e): e is IndexEntry => {
      if (!isRecord(e) || typeof e.id !== "string") return false;
      return typeof e.updatedAt === "number" || typeof e.deletedAt === "number";
    });
  }

  /** Un registro, o undefined si no existe o es una lápida. */
  async get<T>(collection: HostCollection, id: string): Promise<T | undefined> {
    try {
      return await this.call<T>("GET", `/v1/c/${collection}/${encodeURIComponent(id)}`);
    } catch (err) {
      if (err instanceof HostApiError && err.status === 404) return undefined;
      throw err;
    }
  }

  /** Sube un registro. applied = false si el host ya tenía una versión más reciente. */
  async put<T extends { id: string }>(collection: HostCollection, record: T): Promise<PutResponse> {
    return this.call<PutResponse>("PUT", `/v1/c/${collection}/${encodeURIComponent(record.id)}`, record);
  }

  /** Borra un registro en el host (deja lápida). applied = false si había algo más reciente. */
  async del(collection: HostCollection, id: string, deletedAt: number): Promise<boolean> {
    const body: DeleteRequest = { deletedAt };
    const data = await this.call<PutResponse>("DELETE", `/v1/c/${collection}/${encodeURIComponent(id)}`, body);
    return data.applied === true;
  }

  /** Revoca este equipo en el host. Lanza error si no responde (quien llama decide si lo ignora). */
  async unpair(): Promise<void> {
    await this.call<unknown>("POST", "/v1/unpair", undefined, UNPAIR_TIMEOUT_MS);
  }

  /** Información de las herramientas del host (archivos y comandos). Como máximo 3 s. */
  async toolsInfo(): Promise<ToolsInfo> {
    try {
      return await this.call<ToolsInfo>("GET", TOOLS_INFO_PATH, undefined, TOOLS_INFO_TIMEOUT_MS);
    } catch (err) {
      throw toolFailure(err, TOOLS_INFO_PATH, this.address);
    }
  }

  /** Estado de la pantalla del host (funciona aunque esté desactivada). Como máximo 3 s. */
  async screenInfo(): Promise<ScreenInfo> {
    try {
      return await this.call<ScreenInfo>("GET", SCREEN_INFO_PATH, undefined, SCREEN_INFO_TIMEOUT_MS);
    } catch (err) {
      throw screenFailure(err, this.address);
    }
  }

  /** Un paso de un lote de acciones (solo si ScreenInfo.batch). */
  async screenBatch(req: ScreenBatchRequest, signal?: AbortSignal): Promise<ScreenBatchResponse> {
    try {
      return await this.call<ScreenBatchResponse>("POST", SCREEN_BATCH_PATH, req, SCREEN_ACTION_TIMEOUT_MS, signal);
    } catch (err) {
      throw screenFailure(err, this.address, signal);
    }
  }

  /**
   * Una acción de computer use sobre la pantalla del host. Timeout de 30 s, o la duración de
   * hold_key/wait más 15 s. Si se cancela, el host corta la acción al cerrarse la conexión.
   */
  async screenAction(req: ScreenActionRequest, signal?: AbortSignal): Promise<ScreenActionResponse> {
    const seconds = req.name === "hold_key" || req.name === "wait" ? Number(req.input.duration) : NaN;
    const timeoutMs = Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000 + SCREEN_HOLD_EXTRA_MS
      : SCREEN_ACTION_TIMEOUT_MS;
    try {
      return await this.call<ScreenActionResponse>("POST", SCREEN_ACTION_PATH, req, timeoutMs, signal);
    } catch (err) {
      throw screenFailure(err, this.address, signal);
    }
  }

  /**
   * Una acción del navegador del host (Firefox propio del host). 60 s: una carga de página puede
   * tardar. Si se cancela, el host corta la acción al cerrarse la conexión.
   */
  async browserAction(req: BrowserActionRequest, signal?: AbortSignal): Promise<BrowserActionResponse> {
    try {
      const timeout = req.action === "download" ? BROWSER_DOWNLOAD_TIMEOUT_MS : BROWSER_ACTION_TIMEOUT_MS;
      return await this.call<BrowserActionResponse>("POST", BROWSER_ACTION_PATH, req, timeout, signal);
    } catch (err) {
      throw browserFailure(err, this.address, signal);
    }
  }

  /** Estado del cerebro del host (conexión con la IA, modelo, permisos pendientes). 10 s como máximo. */
  async brainStatus(): Promise<BrainStatus> {
    try {
      return await this.call<BrainStatus>("GET", BRAIN_STATUS_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Envía los ajustes del cerebro (sin secretos). Devuelve el estado resultante. */
  async putBrainSettings(patch: BrainSettingsPatch): Promise<BrainStatus> {
    try {
      return await this.call<BrainStatus>("PUT", BRAIN_SETTINGS_PATH, patch, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Guarda las credenciales de la IA del cerebro (cifradas en el host). Devuelve el estado. */
  async putBrainCredentials(credentials: BrainCredentials): Promise<BrainStatus> {
    try {
      return await this.call<BrainStatus>("PUT", BRAIN_CREDENTIALS_PATH, credentials, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Olvida las credenciales del cerebro (con ChatGPT, el host revoca su sesión). Devuelve el estado. */
  async deleteBrainCredentials(provider?: string): Promise<BrainStatus> {
    try {
      if (provider) return await this.call<BrainStatus>("POST", "/v1/brain/disconnect", { provider }, BRAIN_TIMEOUT_MS);
      return await this.call<BrainStatus>("DELETE", BRAIN_CREDENTIALS_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Catálogo de modelos de un proveedor conectado en el portátil (lo consulta el portátil con su clave). */
  async brainModels(provider: string): Promise<{ models: BrainModel[] }> {
    try {
      return await this.call<{ models: BrainModel[] }>("POST", "/v1/brain/models", { provider }, 30_000);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Elige proveedor, modelo y razonamiento del portátil; null vuelve a seguir los ajustes del PC. */
  async selectBrain(choice: { provider: string; model: string; effort: string } | null): Promise<BrainStatus> {
    try {
      return await this.call<BrainStatus>("PUT", "/v1/brain/selection", choice ?? { reset: true }, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Servicios conectados (MCP) del cerebro del host y su estado. */
  async brainMcp(): Promise<BrainMcpStatus> {
    try {
      return await this.call<BrainMcpStatus>("GET", BRAIN_MCP_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw mcpFailure(err, this.address);
    }
  }

  /** Copia (o actualiza) un servicio conectado en el host, cifrado allí. */
  async putBrainMcp(req: BrainMcpPut): Promise<BrainMcpStatus> {
    try {
      return await this.call<BrainMcpStatus>("PUT", BRAIN_MCP_PATH, req, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw mcpFailure(err, this.address);
    }
  }

  /** Quita un servicio conectado del host (y su sesión allí). */
  async deleteBrainMcp(id: string): Promise<BrainMcpStatus> {
    try {
      return await this.call<BrainMcpStatus>("DELETE", BRAIN_MCP_PATH, { id }, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw mcpFailure(err, this.address);
    }
  }

  /** Conversaciones del cerebro del host (resúmenes, la más reciente primero). 10 s como máximo. */
  async agentSessions(): Promise<AgentSessionsResponse> {
    try {
      return await this.call<AgentSessionsResponse>("GET", AGENT_SESSIONS_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Archivos compartidos en una conversación del cerebro. Hosts antiguos: 404. */
  async agentSessionFiles(sessionId: string): Promise<AgentSessionFilesResponse> {
    try {
      return await this.call<AgentSessionFilesResponse>(
        "GET", `${AGENT_SESSIONS_PATH}/${encodeURIComponent(sessionId)}/files`, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Dice al cerebro si este PC acepta encargos (herramienta ask_pc). Hosts antiguos: 404. */
  async pcStatus(req: PcStatusRequest): Promise<void> {
    try {
      await this.call<unknown>("POST", PC_STATUS_PATH, req, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  /** Respuesta de un encargo del portátil. HostApiError 404 si ya no espera (detenido o caducado). */
  async pcResult(req: PcResultRequest): Promise<void> {
    try {
      await this.call<unknown>("POST", PC_RESULT_PATH, req, PC_RESULT_TIMEOUT_MS);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  /**
   * Permiso o pregunta durante un encargo del portátil: sale en el portátil y el móvil, y espera la respuesta.
   * Cancelar con `signal` lo retira de allí.
   */
  async pcApproval(req: PcApprovalRequest, signal: AbortSignal): Promise<PcApprovalResponse> {
    try {
      return await this.call<PcApprovalResponse>("POST", PC_APPROVAL_PATH, req, PC_APPROVAL_TIMEOUT_MS, signal);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  /**
   * Responde un permiso pendiente del cerebro del host. HostApiError con status 404 si ya no estaba
   * pendiente (lo respondieron en otro dispositivo o caducó).
   */
  /** Valores (o cancelación) de un formulario seguro del portátil. 404 (HostApiError) si ya no está pendiente. */
  async submitSecureForm(req: SecureFormSubmit): Promise<void> {
    try {
      await this.call<unknown>("POST", AGENT_SECURE_FORM_PATH, req, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  async stopAgent(sessionId: string): Promise<void> {
    try {
      await this.call<unknown>("POST", "/v1/agent/stop", { sessionId }, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  async respondAgentApproval(req: AgentApprovalRequest): Promise<void> {
    try {
      await this.call<unknown>("POST", AGENT_APPROVAL_PATH, req, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  /**
   * Flujo de eventos del cerebro (SSE, GET /v1/agent/events). Sin cursor, el host solo envía lo que pase
   * desde que se conecta; con `after` hay que mandar también `epoch` (si no, responde resync). onOpen recibe
   * la hora del host (cabecera Date, en ms, o undefined). Cada sobre válido va a onEnvelope. Resuelve cuando
   * el host cierra el flujo; rechaza si falla, si no llega nada en AGENT_STREAM_IDLE_MS o si se cancela con
   * signal. Nunca registra el contenido de los eventos.
   */
  async streamAgentEvents(
    cursor: { after?: number; epoch?: string },
    handlers: { onOpen: (hostNow: number | undefined) => void; onEnvelope: (envelope: AgentEnvelope) => void },
    signal: AbortSignal,
  ): Promise<void> {
    const query = cursor.after !== undefined && cursor.epoch !== undefined
      ? `?after=${cursor.after}&epoch=${encodeURIComponent(cursor.epoch)}`
      : "";
    const headers: Record<string, string> = { accept: "text/event-stream" };
    if (this.pairing.token !== "") headers.authorization = `Bearer ${this.pairing.token}`;

    let res: IncomingMessage;
    try {
      res = await streamSend({
        host: this.pairing.address,
        port: this.pairing.port,
        method: "GET",
        path: `${AGENT_EVENTS_PATH}${query}`,
        headers,
        idleMs: AGENT_STREAM_IDLE_MS,
        pin: this.pinned,
        signal,
      });
    } catch (err) {
      throw brainFailure(err, this.address, signal);
    }
    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      res.resume();
      let body = "";
      try {
        body = await readText(res, ERROR_BODY_MAX_BYTES);
      } catch (err) {
        throw brainFailure(err, this.address, signal);
      }
      try {
        parseResponse<unknown>({ status, body, peerRaw: undefined }, this.address);
      } catch (err) {
        throw brainFailure(err, this.address, signal);
      }
      throw new HostApiError("Respuesta no válida del host.", status);
    }

    handlers.onOpen(parseHttpDate(res.headers.date));
    const decoder = new StringDecoder("utf8");
    const parser = new SseParser();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        res.destroy();
        if (err) reject(err);
        else resolve();
      };
      const onAbort = (): void => finish(new HostAbortedError(ABORTED_MESSAGE));
      signal.addEventListener("abort", onAbort, { once: true });
      res.on("data", (chunk: Buffer) => {
        let blocks: SseBlock[];
        try {
          blocks = parser.push(decoder.write(chunk));
        } catch {
          finish(new HostApiError("Respuesta no válida del host.", status));
          return;
        }
        for (const block of blocks) {
          const envelope = parseAgentEnvelope(block.data);
          if (!envelope) continue;
          try {
            handlers.onEnvelope(envelope);
          } catch {
            // Un aviso que falla no corta el flujo de los demás.
          }
        }
      });
      res.on("end", () => finish());
      res.on("error", (err) => finish(signal.aborted ? new HostAbortedError(ABORTED_MESSAGE) : toHostError(err, this.address) as Error));
      res.on("close", () =>
        finish(signal.aborted ? new HostAbortedError(ABORTED_MESSAGE) : new HostNetworkError(`Se cerró la conexión con ${this.address}.`)),
      );
    });
  }

  /** Pide un código para emparejar otro dispositivo (el móvil). Válido 10 minutos, un solo uso. */
  async newPairCode(): Promise<PairCodeResponse> {
    try {
      return await this.call<PairCodeResponse>("POST", PAIR_NEW_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw brainFailure(err, this.address);
    }
  }

  /** Tareas programadas del host, con su hora actual (para la pantalla de ajustes). */
  async listTasks(): Promise<TasksResponse> {
    try {
      return await this.call<TasksResponse>("GET", TASKS_PATH, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Crea una tarea programada en el host (el host valida el horario y los textos). */
  async createTask(req: TaskCreate): Promise<ScheduledTask> {
    try {
      return await this.call<ScheduledTask>("POST", TASKS_PATH, req, TASK_WRITE_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Cambia una tarea programada (solo los campos del parche). */
  async updateTask(id: string, patch: TaskPatch): Promise<ScheduledTask> {
    try {
      return await this.call<ScheduledTask>("PATCH", `${TASKS_PATH}/${encodeURIComponent(id)}`, patch, TASK_WRITE_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Borra una tarea programada (su conversación se conserva). */
  async deleteTask(id: string): Promise<void> {
    try {
      await this.call<{ ok: boolean }>("DELETE", `${TASKS_PATH}/${encodeURIComponent(id)}`, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Ejecuta una tarea ahora, sin cambiar su horario. Devuelve la conversación donde corre. */
  async runTask(id: string): Promise<{ sessionId: string }> {
    try {
      return await this.call<{ sessionId: string }>("POST", `${TASKS_PATH}/${encodeURIComponent(id)}/run`, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Historial de ejecuciones de una tarea (más reciente primero). */
  async taskRuns(id: string): Promise<TaskRunsResponse> {
    try {
      return await this.call<TaskRunsResponse>("GET", `${TASKS_PATH}/${encodeURIComponent(id)}/runs`, undefined, BRAIN_TIMEOUT_MS);
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Captura JPEG de una ejecución, como data URL (máx. 2 MB). */
  async taskShot(id: string, runId: string, n: number): Promise<string> {
    if (!Number.isInteger(n) || n < 0 || n > 9999) throw new Error("Captura no válida.");
    const path = `${TASKS_PATH}/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/shots/${n}`;
    try {
      const headers: Record<string, string> = { accept: "image/jpeg" };
      if (this.pairing.token !== "") headers.authorization = `Bearer ${this.pairing.token}`;
      const res = await send({
        host: this.pairing.address,
        port: this.pairing.port,
        method: "GET",
        path,
        headers,
        timeoutMs: BRAIN_TIMEOUT_MS,
        pin: this.pinned,
      });
      if (res.status < 200 || res.status >= 300) parseResponse<unknown>(res, this.address);
      const bytes = res.bytes ?? Buffer.alloc(0);
      if (bytes.length === 0 || bytes.length > TASK_SHOT_MAX_BYTES) throw new HostApiError("Captura no válida.", res.status);
      return `data:image/jpeg;base64,${bytes.toString("base64")}`;
    } catch (err) {
      throw tasksFailure(err, this.address);
    }
  }

  /** Operación sobre archivos (list, read, write, edit, mkdir, move, delete, stat). */
  async checkedFs(req: FsRequest, signal:AbortSignal, previous?:string) {
    try {
      return await this.call<import("../../shared/host-protocol").CheckedFsResponse>(
        "POST","/v1/tools/fs",req,FS_TIMEOUT_MS,signal,previous ?? "new");
    } catch (err) {
      throw toolFailure(err,"/v1/tools/fs",this.address,signal);
    }
  }

  async fs(req: FsRequest, signal?: AbortSignal): Promise<FsResponse> {
    try {
      return await this.call<FsResponse>("POST", "/v1/tools/fs", req, FS_TIMEOUT_MS, signal);
    } catch (err) {
      throw toolFailure(err, "/v1/tools/fs", this.address, signal);
    }
  }

  /** Ejecuta un comando en el host. Si se cancela, el host mata el proceso al cerrarse la conexión. */
  async exec(req: ExecRequest, signal?: AbortSignal): Promise<ExecResponse> {
    const timeoutMs = (req.timeoutMs ?? EXEC_DEFAULT_TIMEOUT_MS) + EXEC_EXTRA_TIMEOUT_MS;
    try {
      return await this.call<ExecResponse>("POST", "/v1/tools/exec", req, timeoutMs, signal);
    } catch (err) {
      throw toolFailure(err, "/v1/tools/exec", this.address, signal);
    }
  }

  /**
   * Descarga un archivo del host a `destFile` (en streaming, sin tope de tamaño). Escribe primero en
   * un temporal junto al destino y lo renombra al final; si falla o se cancela, borra el temporal.
   */
  async download(filePath: string, destFile: string, signal?: AbortSignal): Promise<{ path: string; size: number }> {
    const tmp = `${destFile}.${crypto.randomBytes(6).toString("hex")}.part`;
    const route = "/v1/tools/download";
    let res: IncomingMessage;
    try {
      res = await this.openStream("GET", `${route}?path=${encodeURIComponent(filePath)}`, {}, signal);
    } catch (err) {
      throw toolFailure(err, route, this.address, signal);
    }
    if (res.statusCode === undefined || res.statusCode < 200 || res.statusCode >= 300) {
      try {
        const body = await readText(res, ERROR_BODY_MAX_BYTES);
        parseResponse<unknown>({ status: res.statusCode ?? 0, body, peerRaw: undefined }, this.address);
      } catch (err) {
        throw toolFailure(err, route, this.address, signal);
      }
    }
    const shown = res.headers["x-lemo-path"];
    const box: { size: number; localErr?: Error } = { size: 0 };
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        box.size += chunk.length;
        cb(null, chunk);
      },
    });
    const out = fs.createWriteStream(tmp);
    out.on("error", (err) => {
      box.localErr = err;
    });
    try {
      await pipeline(res, counter, out);
      await fsp.rename(tmp, destFile);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      if (box.localErr) throw new Error(`No pude guardar el archivo: ${box.localErr.message}`);
      throw toolFailure(err, route, this.address, signal);
    }
    let path = filePath;
    if (typeof shown === "string") {
      try {
        path = decodeURIComponent(shown);
      } catch {
        path = shown;
      }
    }
    return { path, size: box.size };
  }

  /**
   * Sube un archivo local a `path` del host (en streaming). Rechaza archivos de más de
   * TRANSFER_MAX_BYTES. overwrite decide si reemplaza un destino existente.
   */
  async upload(srcFile: string, filePath: string, overwrite: boolean, signal?: AbortSignal): Promise<FsResponse> {
    const size = (await fsp.stat(srcFile)).size;
    if (size > TRANSFER_MAX_BYTES) {
      throw new HostApiError("El archivo es demasiado grande para copiarlo (máximo 2 GB).", 413, "too_large");
    }
    const route = "/v1/tools/upload";
    const query = `path=${encodeURIComponent(filePath)}&overwrite=${overwrite ? 1 : 0}`;
    try {
      const res = await this.openStream(
        "PUT",
        `${route}?${query}`,
        { "content-type": "application/octet-stream", "content-length": String(size) },
        signal,
        fs.createReadStream(srcFile),
      );
      const body = await readText(res, HOST_MAX_BODY_BYTES);
      return parseResponse<FsResponse>({ status: res.statusCode ?? 0, body, peerRaw: undefined }, this.address);
    } catch (err) {
      throw toolFailure(err, route, this.address, signal);
    }
  }

  private async openStream(
    method: string,
    path: string,
    extraHeaders: Record<string, string>,
    signal?: AbortSignal,
    body?: Readable,
  ): Promise<IncomingMessage> {
    const headers: Record<string, string> = { accept: "application/json, application/octet-stream", ...extraHeaders };
    if (this.pairing.token !== "") headers.authorization = `Bearer ${this.pairing.token}`;
    try {
      return await streamSend({
        host: this.pairing.address,
        port: this.pairing.port,
        method,
        path,
        headers,
        idleMs: STREAM_IDLE_MS,
        pin: this.pinned,
        signal,
        body,
      });
    } catch (err) {
      throw toHostError(err, this.address);
    }
  }

  /** Petición JSON con token y huella fijada. */
  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = TIMEOUT_MS,
    signal?: AbortSignal,
    fsVersion?: string,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (fsVersion) headers["x-lemo-fs-version"] = fsVersion;
    // /v1/pair se llama antes de tener token: entonces no se envía cabecera de autorización.
    if (this.pairing.token !== "") headers.authorization = `Bearer ${this.pairing.token}`;
    let payload: string | undefined;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["content-type"] = "application/json; charset=utf-8";
    }
    let res: RawResponse;
    try {
      res = await send({
        host: this.pairing.address,
        port: this.pairing.port,
        method,
        path,
        headers,
        body: payload,
        timeoutMs,
        pin: this.pinned,
        signal,
      });
    } catch (err) {
      throw toHostError(err, this.address);
    }
    return parseResponse<T>(res, this.address);
  }

  /**
   * Empareja con un Lemo Host. (a) Primer contacto sin verificar el certificado, solo para leerlo y
   * comprobar que es Lemo Host; (b) emparejamiento fijado a ese certificado con el código de un solo uso.
   */
  static async pair(address: string, code: string, deviceName: string): Promise<HostPairing> {
    const { host, port } = parseHostAddress(address);
    const shown = displayAddress(host, port);
    const normalized = normalizePairCode(code);
    if (normalized.length !== 8) throw new Error("El código de emparejamiento tiene 8 caracteres (letras y números).");

    // (a) Primer contacto: el certificado se lee, no se verifica todavía.
    let ping: RawResponse;
    try {
      ping = await send({
        host,
        port,
        method: "GET",
        path: "/v1/ping",
        headers: { accept: "application/json" },
        timeoutMs: TIMEOUT_MS,
        pin: null,
      });
    } catch (err) {
      throw toHostError(err, shown);
    }
    const noHost = new Error(`En ${shown} no hay un Lemo Host.`);
    let info: unknown;
    try {
      info = parseResponse<PingResponse>(ping, shown);
    } catch {
      throw noHost;
    }
    if (!isRecord(info) || info.app !== "lemo-host") throw noHost;
    if (typeof info.protocol !== "number" || info.protocol > HOST_PROTOCOL_VERSION) {
      throw new Error("Este Lemo Host es más nuevo que esta versión de Lemo. Actualiza Lemo.");
    }
    if (!ping.peerRaw) throw new HostNetworkError("No pude leer el certificado del host.");
    const cert = new crypto.X509Certificate(ping.peerRaw);
    const certPem = cert.toString();
    const fingerprint256 = cert.fingerprint256;

    // (b) Emparejamiento: solo con el certificado recién leído.
    const client = new HostClient({
      address: host,
      port,
      hostId: "",
      hostName: "",
      deviceId: "",
      token: "",
      certPem,
      fingerprint256,
    });
    const data = await client.call<PairResponse>("POST", "/v1/pair", { code: normalized, deviceName });
    if (
      !isRecord(data) ||
      typeof data.token !== "string" ||
      typeof data.deviceId !== "string" ||
      typeof data.hostId !== "string" ||
      typeof data.hostName !== "string" ||
      data.token === ""
    ) {
      throw new HostApiError("Respuesta de emparejamiento no válida.", 200);
    }
    return {
      address: host,
      port,
      hostId: data.hostId,
      hostName: data.hostName,
      deviceId: data.deviceId,
      token: data.token,
      certPem,
      fingerprint256,
    };
  }
}
