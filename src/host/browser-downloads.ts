// Descargas del navegador del host: carpeta de descargas de Lemo, detección de los archivos que una
// acción empezó y la descarga directa (acción download) con Node, con las cookies del navegador.
// Las funciones puras (nombres, cookies, cabeceras) no tocan el disco ni la red: las prueba
// scripts/test-browser-downloads.ts.
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { TRANSFER_MAX_BYTES } from "../shared/host-protocol";

/** Carpeta de Lemo dentro de la de descargas del usuario. */
export const BROWSER_DOWNLOADS_DIRNAME = "Lemo";
/** Longitud máxima del nombre de un archivo descargado (caracteres). */
export const DOWNLOAD_NAME_MAX = 120;
/** Redirecciones que se siguen en una descarga directa. */
export const DOWNLOAD_MAX_REDIRECTS = 5;
/** Tras una acción que puede bajar un archivo: espera mínima sin novedades. */
export const DOWNLOAD_WAIT_MS = 20_000;
/**
 * Si en este tiempo (tras asentarse la página) no aparece nada nuevo en la carpeta, no hubo descarga:
 * se vuelve enseguida. Firefox crea el .part en cuanto empieza a bajar.
 */
export const DOWNLOAD_START_MS = 2_500;
/** Lo que puede durar una descarga en curso (un .part que sigue creciendo) como máximo. */
export const DOWNLOAD_MAX_WAIT_MS = 120_000;
/** Intervalo de sondeo de la carpeta mientras se espera una descarga. */
const DOWNLOAD_POLL_MS = 500;
/** Tiempo máximo de una descarga directa (archivos grandes con poca red). */
export const DIRECT_DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
/** Mensaje por defecto si el nombre queda vacío tras sanear. */
const DEFAULT_NAME = "descarga";

/** Error de una descarga directa: el mensaje está en español y puede mostrarse al modelo. */
export class DownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DownloadError";
  }
}

export interface DownloadedFile {
  /** Ruta absoluta en el host. */
  path: string;
  name: string;
  size: number;
}

/** Cookie tal como la devuelve storage.getCookies (solo lo necesario para enviarla). */
export interface BrowserCookie {
  name: string;
  value: string;
  /** Con punto al principio: vale para subdominios. Sin punto: solo ese host. */
  domain: string;
  path: string;
  secure: boolean;
  /** Caducidad en epoch ms; undefined = cookie de sesión. */
  expiresMs?: number;
}

// ---------------------------------------------------------------------------
// Carpeta de descargas

let cachedDir: string | undefined;

/** xdg-user-dir DOWNLOAD si responde una ruta absoluta distinta del inicio; si no, null. */
function xdgDownloadDir(): string | undefined {
  try {
    const r = spawnSync("xdg-user-dir", ["DOWNLOAD"], { encoding: "utf8", timeout: 3_000, windowsHide: true });
    if (r.status !== 0 || typeof r.stdout !== "string") return undefined;
    const p = r.stdout.trim();
    // xdg-user-dir devuelve el inicio cuando no hay carpeta configurada: no cuenta como descargas.
    return p !== "" && isAbsolute(p) && p !== homedir() ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Carpeta de descargas del usuario: xdg, luego ~/Descargas si existe, luego ~/Downloads. */
function userDownloadsDir(): string {
  const xdg = xdgDownloadDir();
  if (xdg) return xdg;
  const descargas = join(homedir(), "Descargas");
  if (existsSync(descargas)) return descargas;
  return join(homedir(), "Downloads");
}

/**
 * Carpeta a la que Firefox guarda las descargas de Lemo (<descargas>/Lemo). Se calcula una vez por
 * proceso y se crea si falta. Lo usan user.js, la detección de descargas y la ruta /v1/tools/download.
 */
export function browserDownloadDir(): string {
  if (cachedDir === undefined) cachedDir = join(userDownloadsDir(), BROWSER_DOWNLOADS_DIRNAME);
  try {
    mkdirSync(cachedDir, { recursive: true });
  } catch {
    // Si no se puede crear, Firefox avisará al descargar; la ruta sigue siendo la de referencia.
  }
  return cachedDir;
}

// ---------------------------------------------------------------------------
// Nombres (funciones puras)

/** Nombre de una descarga temporal o en curso: no se ofrece al chat. */
export function isTransientName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    name.startsWith(".") ||
    lower.endsWith(".part") ||
    lower.endsWith(".tmp") ||
    lower.endsWith(".crdownload") ||
    lower.endsWith(".partial")
  );
}

/** Extensión con punto ("informe.pdf" → ".pdf"), o "" si no tiene una razonable. */
export function extensionOf(name: string): string {
  const m = /\.[A-Za-z0-9]{1,10}$/.exec(name);
  return m && m.index > 0 ? m[0] : "";
}

function codePoints(s: string): string[] {
  return Array.from(s);
}

/**
 * Nombre seguro para el disco: sin rutas (/ y \), sin caracteres de control ni los prohibidos en
 * Windows, sin puntos ni espacios al principio o al final, máximo DOWNLOAD_NAME_MAX caracteres
 * conservando la extensión.
 */
export function sanitizeFileName(raw: string): string {
  let name = raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/^[\s.]+/, "")
    .replace(/[\s.]+$/, "");
  if (name === "") return DEFAULT_NAME;
  if (codePoints(name).length > DOWNLOAD_NAME_MAX) {
    const ext = extensionOf(name);
    const room = DOWNLOAD_NAME_MAX - codePoints(ext).length;
    const base = codePoints(name.slice(0, name.length - ext.length)).slice(0, room).join("").replace(/[\s.]+$/, "");
    name = base + ext;
  }
  return name === "" ? DEFAULT_NAME : name;
}

/** Nombre de Content-Disposition (RFC 6266 y RFC 5987: filename*=UTF-8''…). undefined si no hay. */
export function filenameFromContentDisposition(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const star = /(?:^|;)\s*filename\*\s*=\s*([^;]+)/i.exec(header);
  if (star) {
    const v = star[1].trim().replace(/^"|"$/g, "");
    const m = /^([A-Za-z0-9-]+)'[^']*'(.*)$/.exec(v);
    const charset = m ? m[1].toLowerCase() : "utf-8";
    const encoded = m ? m[2] : v;
    const decoded = decodePercent(encoded, charset);
    if (decoded.trim() !== "") return decoded.trim();
  }
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
  if (plain) {
    const v = (plain[1] !== undefined ? plain[1].replace(/\\(.)/g, "$1") : plain[2] ?? "").trim();
    if (v !== "") return decodePercent(v, "utf-8").trim() || undefined;
  }
  return undefined;
}

function decodePercent(s: string, charset: string): string {
  if (charset === "utf-8" || charset === "utf8") {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  }
  // Otros juegos de caracteres (casi siempre latin1): cada %XX es un byte.
  return s.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Último segmento de la ruta de una dirección ("https://x.com/a/b%20c.pdf" → "b c.pdf"). */
export function filenameFromUrl(href: string): string | undefined {
  try {
    const last = new URL(href).pathname.split("/").filter((p) => p !== "").pop();
    if (!last) return undefined;
    return decodePercent(last, "utf-8");
  } catch {
    return undefined;
  }
}

/** Nombre libre: «informe.pdf», «informe (2).pdf», «informe (3).pdf»… `exists` dice si ya hay un archivo. */
export function uniqueFileName(name: string, exists: (candidate: string) => boolean): string {
  if (!exists(name)) return name;
  const ext = extensionOf(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!exists(candidate)) return candidate;
  }
  return `${base} (${randomBytes(3).toString("hex")})${ext}`;
}

// ---------------------------------------------------------------------------
// Cookies (funciones puras)

/** Cookies de storage.getCookies (formato BiDi) a BrowserCookie. Descarta lo que no se entiende. */
export function cookiesFromBidi(raw: unknown): BrowserCookie[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as { cookies?: unknown }).cookies;
  if (!Array.isArray(list)) return [];
  const out: BrowserCookie[] = [];
  for (const c of list) {
    if (typeof c !== "object" || c === null) continue;
    const o = c as Record<string, unknown>;
    const v = o.value as Record<string, unknown> | undefined;
    // Solo valores de texto; los binarios (base64) no se reenvían.
    if (typeof o.name !== "string" || o.name === "" || typeof v !== "object" || v === null) continue;
    if (v.type !== "string" || typeof v.value !== "string" || typeof o.domain !== "string") continue;
    const cookie: BrowserCookie = {
      name: o.name,
      value: v.value,
      domain: o.domain,
      path: typeof o.path === "string" && o.path !== "" ? o.path : "/",
      secure: o.secure === true,
    };
    if (typeof o.expiry === "number") cookie.expiresMs = o.expiry * 1000;
    out.push(cookie);
  }
  return out;
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath.charAt(cookiePath.length) === "/";
}

/**
 * Cabecera Cookie para una dirección: solo las cookies de ese host (o de su dominio), de esa ruta, sin
 * caducar y, si es https, las seguras. Vacía si no hay ninguna. Se calcula por cada salto de redirección.
 */
export function cookieHeaderFor(cookies: readonly BrowserCookie[], url: URL, nowMs: number = Date.now()): string {
  const host = url.hostname.toLowerCase();
  const parts: string[] = [];
  for (const c of cookies) {
    if (c.secure && url.protocol !== "https:") continue;
    if (c.expiresMs !== undefined && c.expiresMs <= nowMs) continue;
    const domain = c.domain.toLowerCase();
    const hostOk = domain.startsWith(".")
      ? host === domain.slice(1) || host.endsWith(domain)
      : host === domain;
    if (!hostOk) continue;
    if (!pathMatches(url.pathname || "/", c.path)) continue;
    parts.push(`${c.name}=${c.value}`);
  }
  return parts.join("; ");
}

// ---------------------------------------------------------------------------
// Carpeta: instantáneas y detección de descargas

/** Nombre → tamaño de los archivos de la carpeta (incluidos los temporales). */
export function snapshotFolder(dir: string): Map<string, number> {
  const out = new Map<string, number>();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    try {
      const st = statSync(join(dir, name));
      if (st.isFile()) out.set(name, st.size);
    } catch {
      // Un archivo que desaparece mientras se mira: se ignora.
    }
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Descarga parcial de Firefox («informe.pdf.part»). Los temporales ocultos no cuentan. */
function isPartial(name: string): boolean {
  return !name.startsWith(".") && name.toLowerCase().endsWith(".part");
}

/**
 * Tras una acción, espera a las descargas que empezó: archivos nuevos que ya no son temporales.
 * Mientras haya un .part nuevo o que siga creciendo, la espera se renueva (máximo DOWNLOAD_MAX_WAIT_MS).
 * Sin novedades, se rinde a los DOWNLOAD_WAIT_MS. Si ya hay archivos completos y ningún .part se mueve, termina.
 */
export async function collectNewDownloads(dir: string, before: Map<string, number>): Promise<DownloadedFile[]> {
  const started = Date.now();
  const hardDeadline = started + DOWNLOAD_MAX_WAIT_MS;
  // Sin señales de descarga, solo se espera DOWNLOAD_START_MS: un clic normal no se alarga.
  let deadline = started + DOWNLOAD_START_MS;
  let prev = new Map<string, number>(before);
  const found = new Map<string, number>();
  for (;;) {
    await sleep(DOWNLOAD_POLL_MS);
    const cur = snapshotFolder(dir);
    let active = false;
    for (const [name, size] of cur) {
      if (isPartial(name)) {
        // Nuevo, o con un tamaño distinto del último que se vio: sigue bajando.
        const last = prev.get(name);
        if (last !== size) active = true;
      } else if (!isTransientName(name) && !before.has(name)) {
        found.set(name, size);
      }
    }
    prev = cur;
    if (active) deadline = Math.min(hardDeadline, Date.now() + DOWNLOAD_WAIT_MS);
    else if (found.size > 0) deadline = Math.max(deadline, Math.min(hardDeadline, Date.now() + 1_000));
    if (found.size > 0 && !active) break;
    if (Date.now() >= deadline) break;
  }
  // Solo los que siguen en la carpeta (con su tamaño final).
  return [...found.keys()]
    .filter((name) => prev.has(name))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ path: join(dir, name), name, size: prev.get(name) ?? 0 }));
}

// ---------------------------------------------------------------------------
// Descarga directa (acción download)

/** Cabeceras y redirecciones: cada salto recalcula las cookies (no se envían a otro host). */
async function openFollowing(
  start: URL,
  opts: DirectOptions,
  signal: AbortSignal,
): Promise<{ res: Response; final: URL }> {
  let current = start;
  for (let hop = 0; ; hop++) {
    const headers: Record<string, string> = { "User-Agent": opts.userAgent, Accept: "*/*" };
    if (opts.referer) headers.Referer = opts.referer;
    const cookie = cookieHeaderFor(opts.cookies, current);
    if (cookie !== "") headers.Cookie = cookie;
    let res: Response;
    try {
      res = await fetch(current, { headers, redirect: "manual", signal });
    } catch {
      throw new DownloadError(
        signal.aborted ? "La descarga tardó demasiado." : "No se pudo conectar para descargar el archivo.",
      );
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => undefined);
      if (hop >= DOWNLOAD_MAX_REDIRECTS) throw new DownloadError("Demasiadas redirecciones al descargar.");
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new DownloadError("El servidor redirige a una dirección no válida.");
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        throw new DownloadError("La redirección lleva a una dirección que no es http o https.");
      }
      current = next;
      continue;
    }
    return { res, final: current };
  }
}

export interface DirectOptions {
  /** Dirección http o https ya validada. */
  url: URL;
  /** Página desde la que se descarga (Referer). */
  referer?: string;
  /** Cadena de agente de usuario del Firefox del host. */
  userAgent: string;
  /** Cookies del navegador (vacío si no se pudieron leer). */
  cookies: readonly BrowserCookie[];
  /** Carpeta de destino (ver browserDownloadDir). */
  dir: string;
}

/**
 * Descarga una dirección a la carpeta: sigue hasta DOWNLOAD_MAX_REDIRECTS redirecciones, nombre desde
 * Content-Disposition o la ruta, escritura a un temporal oculto y renombrado al final. Si falla, borra
 * el temporal. Lanza DownloadError con un mensaje en español.
 */
export async function downloadToFolder(opts: DirectOptions): Promise<DownloadedFile> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_DOWNLOAD_TIMEOUT_MS);
  let tmp: string | undefined;
  try {
    const { res, final } = await openFollowing(opts.url, opts, controller.signal);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new DownloadError(`El servidor respondió ${res.status} y no hay archivo que bajar.`);
    }
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > TRANSFER_MAX_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw new DownloadError("El archivo supera el máximo de 2 GB.");
    }
    const name = sanitizeFileName(
      filenameFromContentDisposition(res.headers.get("content-disposition")) ?? filenameFromUrl(final.href) ?? DEFAULT_NAME,
    );
    mkdirSync(opts.dir, { recursive: true });
    tmp = join(opts.dir, `.lemo-${randomBytes(6).toString("hex")}.part`);
    const body = res.body
      ? Readable.fromWeb(res.body as unknown as NodeWebStream<Uint8Array>)
      : Readable.from([]);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > TRANSFER_MAX_BYTES) done(new DownloadError("El archivo supera el máximo de 2 GB."));
        else done(null, chunk);
      },
    });
    await pipeline(body, limit, createWriteStream(tmp, { flags: "wx" }));
    const finalName = uniqueFileName(name, (candidate) => existsSync(join(opts.dir, candidate)));
    const dest = join(opts.dir, finalName);
    await rename(tmp, dest);
    tmp = undefined;
    return { path: dest, name: finalName, size };
  } catch (err) {
    if (err instanceof DownloadError) throw err;
    if (controller.signal.aborted) throw new DownloadError("La descarga tardó demasiado.");
    throw new DownloadError("No se pudo guardar el archivo descargado.");
  } finally {
    clearTimeout(timer);
    if (tmp !== undefined) await unlink(tmp).catch(() => undefined);
  }
}
