// Cliente HTTPS de Lemo Host (main process). Fija el certificado del host al emparejarse y solo
// acepta ese. Nunca registra tokens ni cuerpos de respuesta.
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tls from "node:tls";
import {
  EXEC_DEFAULT_TIMEOUT_MS,
  HOST_DEFAULT_PORT,
  HOST_MAX_BODY_BYTES,
  HOST_PROTOCOL_VERSION,
  TRANSFER_MAX_BYTES,
  normalizePairCode,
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
  type ScreenActionRequest,
  type ScreenActionResponse,
  type ScreenInfo,
  type ToolsInfo,
} from "../../shared/host-protocol";
import type { HostPairing } from "../auth/types";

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
const SCREEN_INFO_TIMEOUT_MS = 3_000;
const SCREEN_ACTION_TIMEOUT_MS = 30_000;
/** Margen sobre la duración de hold_key/wait para que el host responda antes de que cortemos nosotros. */
const SCREEN_HOLD_EXTRA_MS = 15_000;
const SCREEN_OLD_MESSAGE = "Tu Lemo Host no controla pantallas: actualízalo.";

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
          finish(null, {
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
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
  async put<T extends { id: string }>(collection: HostCollection, record: T): Promise<boolean> {
    const data = await this.call<PutResponse>("PUT", `/v1/c/${collection}/${encodeURIComponent(record.id)}`, record);
    return data.applied === true;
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

  /** Operación sobre archivos (list, read, write, edit, mkdir, move, delete, stat). */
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
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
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
