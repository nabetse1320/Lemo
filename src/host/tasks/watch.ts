// Comprobaciones de las vigilancias (tareas que se activan cuando pasa algo): páginas web, carpetas,
// archivos y procesos del host. Aquí solo se mira y se compara con lo guardado; quién mira, cuándo y qué
// se hace después está en watcher.ts. No usa la IA. Nunca registra direcciones, rutas ni contenidos.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { connect } from "node:net";
import { basename, join } from "node:path";
import type { WatchSchedule } from "../../shared/host-protocol";

/** No se pudo mirar (red, permisos, no existe…). El mensaje se le enseña al usuario. */
export class WatchError extends Error {}

/** Lo que pasó: una frase para el aviso y, si hay, detalles para la IA. */
export interface WatchEvent {
  headline: string;
  detail?: string;
}

/** Lo que se recuerda de una vigilancia para compararlo la próxima vez. */
export type WatchState =
  | { kind: "web"; lines: string[]; noise: string[]; present: boolean; up: boolean; etag?: string; modified?: string }
  | { kind: "folder"; mtime: number; known: Record<string, string>; pending: Record<string, string> }
  | { kind: "file"; exists: boolean; sig: string; hash: string; size: number; node: string }
  | { kind: "process"; ids: string[]; seen: boolean; since: number };

export interface WatchProbe {
  state: WatchState;
  /** true si hay que guardar el estado. */
  changed: boolean;
  event?: WatchEvent;
}

export interface WatchDeps {
  fetch: typeof fetch;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  /** Hay internet (para no confundir «mi web se ha caído» con «el portátil no tiene red»). */
  online: () => Promise<boolean>;
}

const FETCH_TIMEOUT_MS = 8_000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 3_000;
const MAX_LINE_CHARS = 400;
const MAX_NOISE = 300;
/** Entre la primera mirada y la que confirma el cambio. */
const CONFIRM_MS = 4_000;
/** Un archivo que sigue creciendo aún se está copiando o descargando. */
const SETTLE_MS = 2_500;
/** Con text, líneas que se miran a cada lado de la que lo contiene. */
const NEAR_LINES = 2;
const MAX_FOLDER_FILES = 5_000;
const FRESH_FOLDER_MS = 10_000;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_TAIL_BYTES = 1024 * 1024;
const LISTED = 30;
/** Descargas a medias y temporales de Office: no son archivos que «lleguen». */
const PARTIAL_RE = /^(\.|~\$)|\.(crdownload|part|partial|tmp|temp|download|opdownload|aria2|!ut)$/i;
const USER_AGENT = "Mozilla/5.0 (compatible; LemoHost)";

export function defaultWatchDeps(): WatchDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    online,
  };
}

/** Abre y cierra una conexión con un servidor de DNS público; no envía nada. */
function online(): Promise<boolean> {
  const reach = (host: string) =>
    new Promise<boolean>((resolve) => {
      const socket = connect({ host, port: 443, timeout: 4_000 });
      const end = (ok: boolean) => {
        socket.destroy();
        resolve(ok);
      };
      socket.once("connect", () => end(true));
      socket.once("timeout", () => end(false));
      socket.once("error", () => end(false));
    });
  return Promise.all([reach("1.1.1.1"), reach("8.8.8.8")]).then((r) => r.includes(true));
}

/** Para comparar textos: sin mayúsculas, acentos ni espacios de más. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

function codeOf(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

function diskError(err: unknown, what: string): WatchError {
  if (err instanceof WatchError) return err;
  const code = codeOf(err);
  if (code === "ENOENT") return new WatchError(`No encuentro ${what}.`);
  if (code === "EACCES" || code === "EPERM") return new WatchError(`No tengo permiso para mirar ${what}.`);
  return new WatchError(`No pude mirar ${what}.`);
}

// ---------- Texto de una página ----------

/** Lo que hay dentro de estas etiquetas no se ve en la página. */
const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "iframe"]);
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "cite", "code", "data", "em", "font", "i", "ins", "del", "label", "mark", "q", "s", "small", "span",
  "strong", "sub", "sup", "time", "u", "wbr", "img",
]);
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", pound: "£", copy: "©", reg: "®", trade: "™",
  hellip: "…", ndash: "–", mdash: "—", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·",
  bull: "•", deg: "°", iexcl: "¡", iquest: "¿", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", uuml: "ü",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** Quita las etiquetas recorriendo el texto una sola vez (una página rota no puede bloquear el servicio). */
function stripMarkup(html: string): string {
  const lower = html.toLowerCase();
  const name = /<\/?([a-z][a-z0-9:-]*)/y;
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) return out + html.slice(i);
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) return out;
      i = end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      if (end < 0) return out;
      out += html.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    name.lastIndex = lt;
    const tag = name.exec(lower)?.[1];
    if (!tag && lower[lt + 1] !== "!" && lower[lt + 1] !== "?") {
      out += "<";
      i = lt + 1;
      continue;
    }
    const gt = html.indexOf(">", lt);
    if (gt < 0) return out;
    i = gt + 1;
    if (!tag) continue;
    if (HIDDEN.has(tag) && lower[lt + 1] !== "/" && html[gt - 1] !== "/") {
      const end = lower.indexOf(`</${tag}`, i);
      if (end < 0) return out;
      i = end;
      continue;
    }
    if (tag === "td" || tag === "th") out += " ";
    else if (!INLINE.has(tag)) out += "\n";
  }
  return out;
}

/** Líneas de texto visibles de una respuesta (HTML, feed, JSON o texto). */
export function pageLines(body: string, type: string): string[] {
  let text = body;
  if (/json/i.test(type)) {
    try {
      text = JSON.stringify(JSON.parse(body), null, 1);
    } catch {
      // Se compara tal cual.
    }
  } else if (/html|xml|rss|atom/i.test(type) || /^\s*<(!doctype|html|\?xml|rss|feed)/i.test(body)) {
    text = decodeEntities(stripMarkup(body));
  }
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line === "") continue;
    lines.push(line.slice(0, MAX_LINE_CHARS));
    if (lines.length >= MAX_LINES) break;
  }
  return lines;
}

/** Solo las líneas alrededor de las que contienen el texto. */
function near(lines: string[], text: string): string[] {
  const wanted = plain(text);
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (!plain(line).includes(wanted)) return;
    for (let j = Math.max(0, i - NEAR_LINES); j <= Math.min(lines.length - 1, i + NEAR_LINES); j++) keep.add(j);
  });
  return lines.filter((_, i) => keep.has(i));
}

/** La forma de una línea sin sus números ni códigos: «Visitas: 1.234» y «Visitas: 1.240» son la misma. */
function shape(line: string): string {
  return plain(line).replace(/[a-z0-9_-]*\d[a-z0-9_-]*/g, "#").replace(/#([.,:/ ]*#)+/g, "#");
}

/** Líneas de `a` que no están en `b`, sin contar las que cambian solas. */
function missing(a: string[], b: string[], noise: Set<string>): string[] {
  const other = new Set(b);
  return a.filter((line) => !other.has(line) && !noise.has(shape(line)));
}

interface Page {
  status: number;
  lines: string[];
  type: string;
  /** Sin apenas texto y con programas: se dibuja con JavaScript. */
  scripted: boolean;
  etag?: string;
  modified?: string;
  /** 304: igual que la última vez. */
  same: boolean;
}

async function readPage(url: string, deps: WatchDeps, previous?: { etag?: string; modified?: string }): Promise<Page> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "es,en;q=0.7" };
  if (previous?.etag) headers["if-none-match"] = previous.etag;
  if (previous?.modified) headers["if-modified-since"] = previous.modified;
  const res = await deps.fetch(url, { headers, signal, redirect: "follow" });
  const type = res.headers.get("content-type") ?? "";
  const base = { status: res.status, type, etag: res.headers.get("etag") ?? undefined, modified: res.headers.get("last-modified") ?? undefined };
  if (res.status === 304) {
    await res.body?.cancel().catch(() => undefined);
    return { ...base, lines: [], scripted: false, same: true };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, MAX_PAGE_BYTES - total));
      total += value.byteLength;
      if (total < MAX_PAGE_BYTES) continue;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const bytes = Buffer.concat(chunks);
  const charset = /charset=["']?([\w-]+)/i.exec(`${type} ${bytes.subarray(0, 2_048).toString("latin1")}`)?.[1] ?? "utf-8";
  let body: string;
  try {
    body = new TextDecoder(charset).decode(bytes);
  } catch {
    body = bytes.toString("utf8");
  }
  const lines = pageLines(body, type);
  const scripted = lines.join(" ").length < 200 && /<script/i.test(body);
  return { ...base, lines, scripted, same: false };
}

/** Por qué no responde una dirección, o null si responde. */
async function trouble(url: string, deps: WatchDeps): Promise<string | null> {
  try {
    const { status } = await readPage(url, deps);
    return status >= 500 || status === 404 || status === 410 ? `responde con el error ${status}` : null;
  } catch (err) {
    if ((err as Error)?.name === "TimeoutError") return "no contesta a tiempo";
    const code = codeOf((err as { cause?: unknown })?.cause);
    if (code && /CERT|TLS|SSL|SELF_SIGNED/.test(code)) return "su certificado de seguridad no es válido";
    return "no se puede conectar";
  }
}

async function goodPage(url: string, deps: WatchDeps, previous?: { etag?: string; modified?: string }): Promise<Page> {
  let page: Page;
  try {
    page = await readPage(url, deps, previous);
  } catch (err) {
    throw new WatchError((err as Error)?.name === "TimeoutError" ? "La página no contesta a tiempo." : "No puedo conectar con la página.");
  }
  if (page.status >= 400) throw new WatchError(`La página responde con el error ${page.status}.`);
  return page;
}

function where(url: string): string {
  try {
    const u = new URL(url);
    return clip(`${u.hostname}${u.pathname === "/" ? "" : u.pathname}`, 90);
  } catch {
    return "la página";
  }
}

async function startWeb(s: WatchSchedule, deps: WatchDeps): Promise<WatchState> {
  const base = { kind: "web" as const, lines: [], noise: [], present: false, up: true };
  if (s.when === "down" || s.when === "up") {
    const why = await trouble(s.target, deps);
    if (why && s.when === "down") throw new WatchError(`Ahora mismo la página ya falla: ${why}.`);
    if (!why && s.when === "up") throw new WatchError("La página ya responde ahora mismo.");
    return { ...base, up: !why };
  }
  const page = await goodPage(s.target, deps);
  if (page.scripted) {
    throw new WatchError(
      "Esa página se dibuja con JavaScript y así no veo su texto. Mejor una tarea cada cierto tiempo (interval) que la abra con el navegador.",
    );
  }
  const marks = { etag: page.etag, modified: page.modified };
  if (s.when === "changes") {
    const lines = s.text ? near(page.lines, s.text) : page.lines;
    if (lines.length === 0) throw new WatchError(s.text ? `No encuentro «${s.text}» en la página.` : "La página no tiene texto que comparar.");
    return { ...base, lines, ...marks };
  }
  const present = plain(page.lines.join(" ")).includes(plain(s.text ?? ""));
  if (present && s.when === "appears") throw new WatchError(`«${s.text}» ya está en la página ahora mismo.`);
  if (!present && s.when === "disappears") throw new WatchError(`No encuentro «${s.text}» en la página.`);
  return { ...base, present, ...marks };
}

async function checkWeb(s: WatchSchedule, state: Extract<WatchState, { kind: "web" }>, deps: WatchDeps): Promise<WatchProbe> {
  const site = where(s.target);
  if (s.when === "down" || s.when === "up") {
    let why = await trouble(s.target, deps);
    // Un tropiezo suelto no es una caída: se mira otra vez.
    if (why && state.up) {
      await deps.wait(CONFIRM_MS * 2);
      why = await trouble(s.target, deps);
      if (why && !(await deps.online())) throw new WatchError("El portátil no tiene internet.");
    }
    const up = !why;
    if (up === state.up) return { state, changed: false };
    const next = { ...state, up };
    if (up !== (s.when === "up")) return { state: next, changed: true };
    return { state: next, changed: true, event: { headline: up ? `${site} ya responde.` : `${site} ha dejado de funcionar: ${why}.` } };
  }

  const page = await goodPage(s.target, deps, state);
  if (page.same) return { state, changed: false };
  const marks = { etag: page.etag, modified: page.modified };

  if (s.when !== "changes") {
    const wanted = plain(s.text ?? "");
    const has = (p: Page) => plain(p.lines.join(" ")).includes(wanted);
    let present = has(page);
    if (present !== state.present) {
      await deps.wait(CONFIRM_MS);
      present = has(await goodPage(s.target, deps));
    }
    if (present === state.present) return { state: { ...state, ...marks }, changed: false };
    const next = { ...state, ...marks, present };
    if (present !== (s.when === "appears")) return { state: next, changed: true };
    const context = present ? near(page.lines, s.text ?? "").join("\n") : undefined;
    return {
      state: next,
      changed: true,
      event: { headline: present ? `En ${site} ya aparece «${s.text}».` : `En ${site} ya no está «${s.text}».`, ...(context ? { detail: clip(context, 1_500) } : {}) },
    };
  }

  const pick = (p: Page) => (s.text ? near(p.lines, s.text) : p.lines);
  let noise = new Set(state.noise);
  const now = pick(page);
  if (missing(now, state.lines, noise).length === 0 && missing(state.lines, now, noise).length === 0) {
    return { state: { ...state, ...marks }, changed: false };
  }
  // Segunda mirada: lo que cambia entre dos visitas seguidas (contadores, anuncios) no es una novedad.
  await deps.wait(CONFIRM_MS);
  const again = pick(await goodPage(s.target, deps));
  if (!s.text) {
    for (const line of [...missing(now, again, noise), ...missing(again, now, noise)]) noise.add(shape(line));
    noise = new Set([...noise].slice(-MAX_NOISE));
  }
  const added = missing(again, state.lines, noise);
  const removed = missing(state.lines, again, noise);
  const next: WatchState = { ...state, lines: again, noise: [...noise], ...marks };
  if (added.length === 0 && removed.length === 0) return { state: next, changed: true };
  const part = (title: string, lines: string[]) =>
    lines.length === 0 ? [] : [`${title}:`, ...lines.slice(0, LISTED).map((l) => `- ${clip(l, 240)}`), ...(lines.length > LISTED ? [`… y ${lines.length - LISTED} líneas más`] : [])];
  return {
    state: next,
    changed: true,
    event: {
      headline: `Ha cambiado ${site}${added[0] ? `: ${clip(added[0], 140)}` : "."}`,
      detail: [...part("Nuevo", added), ...part("Ya no está", removed)].join("\n"),
    },
  };
}

// ---------- Carpeta ----------

/** «*.pdf» como en la consola; sin comodines, basta con que el nombre lo contenga. */
export function nameFilter(filter: string | undefined): (name: string) => boolean {
  const wanted = filter ? plain(filter) : "";
  if (wanted === "") return () => true;
  if (!/[*?]/.test(wanted)) return (name) => plain(name).includes(wanted);
  const parts = wanted.split(/[,;]\s*|\s+/).filter(Boolean);
  const source = parts.map((p) => p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^]*").replace(/\?/g, "[^]")).join("|");
  const re = new RegExp(`^(?:${source})$`);
  return (name) => re.test(plain(name));
}

interface Listed {
  name: string;
  id: string;
  sig: string;
  size: number;
}

async function fileInfo(dir: string, name: string): Promise<Listed | null> {
  try {
    const st = await stat(join(dir, name));
    if (!st.isFile()) return null;
    // El número interno y la fecha de creación no cambian al renombrar: renombrar no es «llegar».
    const id = st.birthtimeMs > 0 ? `${st.ino}:${Math.round(st.birthtimeMs)}` : name;
    return { name, id, sig: `${st.size}:${Math.round(st.mtimeMs)}`, size: st.size };
  } catch {
    return null;
  }
}

async function folderNames(s: WatchSchedule): Promise<string[]> {
  const wanted = nameFilter(s.text);
  let names: string[];
  try {
    names = (await readdir(s.target, { withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if (codeOf(err) === "ENOTDIR") throw new WatchError("Eso es un archivo, no una carpeta.");
    throw diskError(err, "esa carpeta");
  }
  names = names.filter((n) => !PARTIAL_RE.test(n) && wanted(n));
  if (names.length > MAX_FOLDER_FILES) throw new WatchError(`Esa carpeta tiene demasiados archivos (más de ${MAX_FOLDER_FILES}).`);
  return names;
}

/**
 * Fecha de la carpeta, o -1 si es tan reciente que otro archivo podría llegar en el mismo instante sin
 * cambiarla: entonces no sirve para saltarse la lectura siguiente.
 */
async function folderTime(dir: string): Promise<number> {
  try {
    const { mtimeMs } = await stat(dir);
    return Date.now() - mtimeMs > FRESH_FOLDER_MS ? mtimeMs : -1;
  } catch (err) {
    throw diskError(err, "esa carpeta");
  }
}

async function startFolder(s: WatchSchedule): Promise<WatchState> {
  const mtime = await folderTime(s.target);
  const known: Record<string, string> = {};
  for (const name of await folderNames(s)) {
    const info = await fileInfo(s.target, name);
    if (info) known[name] = info.id;
  }
  return { kind: "folder", mtime, known, pending: {} };
}

async function checkFolder(s: WatchSchedule, state: Extract<WatchState, { kind: "folder" }>, deps: WatchDeps): Promise<WatchProbe> {
  const mtime = await folderTime(s.target);
  // Llegar, irse o renombrar cambia la fecha de la carpeta: si es la misma, no hace falta leerla.
  if (mtime !== -1 && mtime === state.mtime && Object.keys(state.pending).length === 0) return { state, changed: false };
  const names = await folderNames(s);
  const ids = new Set(Object.values(state.known));
  const known: Record<string, string> = {};
  const fresh: Listed[] = [];
  for (const name of names) {
    if (state.known[name] !== undefined) {
      known[name] = state.known[name];
      continue;
    }
    const info = await fileInfo(s.target, name);
    if (!info) continue;
    if (ids.has(info.id)) known[name] = info.id;
    else fresh.push(info);
  }
  const ready: Listed[] = [];
  const pending: Record<string, string> = {};
  if (fresh.length > 0) {
    await deps.wait(SETTLE_MS);
    for (const file of fresh) {
      const again = await fileInfo(s.target, file.name);
      if (!again) continue;
      // Un archivo vacío puede ser el hueco de una descarga: se espera a la siguiente vuelta.
      const settled = again.sig === file.sig && (again.size > 0 || state.pending[file.name] === again.sig);
      if (!settled) {
        pending[file.name] = again.sig;
        continue;
      }
      ready.push(again);
      known[file.name] = again.id;
    }
  }
  const next: WatchState = { kind: "folder", mtime, known, pending };
  if (ready.length === 0) return { state: next, changed: true };
  const label = basename(s.target) || s.target;
  const list = ready.slice(0, LISTED).map((f) => `- ${f.name} (${size(f.size)})`);
  if (ready.length > LISTED) list.push(`… y ${ready.length - LISTED} más`);
  return {
    state: next,
    changed: true,
    event: {
      headline: ready.length === 1 ? `Ha llegado «${clip(ready[0].name, 120)}» a ${label}.` : `Han llegado ${ready.length} archivos a ${label}.`,
      detail: [`Carpeta: ${s.target}`, ...list].join("\n"),
    },
  };
}

// ---------- Archivo ----------

interface FileNow {
  exists: boolean;
  size: number;
  sig: string;
  node: string;
}

async function fileNow(path: string): Promise<FileNow> {
  try {
    const st = await stat(path);
    if (st.isDirectory()) throw new WatchError("Eso es una carpeta, no un archivo.");
    return { exists: true, size: st.size, sig: `${st.size}:${Math.round(st.mtimeMs)}`, node: String(st.ino) };
  } catch (err) {
    if (codeOf(err) === "ENOENT") return { exists: false, size: 0, sig: "", node: "" };
    throw diskError(err, "ese archivo");
  }
}

/** Huella del contenido; en archivos enormes, el tamaño y la fecha. */
async function contentHash(path: string, now: FileNow): Promise<string> {
  if (now.size > MAX_HASH_BYTES) return now.sig;
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  } catch (err) {
    throw diskError(err, "ese archivo");
  }
  return hash.digest("hex");
}

/** Texto que hay a partir de una posición (como mucho, el último mega). */
async function textFrom(path: string, from: number, to: number): Promise<string> {
  const start = Math.max(from, to - MAX_TAIL_BYTES);
  const buf = Buffer.alloc(Math.max(0, to - start));
  if (buf.length === 0) return "";
  try {
    const file = await open(path, "r");
    try {
      const { bytesRead } = await file.read(buf, 0, buf.length, start);
      return buf.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (err) {
    throw diskError(err, "ese archivo");
  }
}

async function startFile(s: WatchSchedule): Promise<WatchState> {
  const now = await fileNow(s.target);
  // Un registro (log) con text puede no existir todavía.
  if (!now.exists && s.when !== "appears") throw new WatchError("No encuentro ese archivo.");
  if (now.exists && s.when === "appears" && !s.text) throw new WatchError("Ese archivo ya existe ahora mismo.");
  return { kind: "file", ...now, hash: s.when === "changes" ? await contentHash(s.target, now) : "" };
}

async function checkFile(s: WatchSchedule, state: Extract<WatchState, { kind: "file" }>, deps: WatchDeps): Promise<WatchProbe> {
  let now = await fileNow(s.target);
  const name = clip(basename(s.target), 120);
  const next = (more: Partial<typeof state> = {}): WatchState => ({ ...state, ...now, ...more });
  if (s.when === "disappears") {
    if (now.exists === state.exists) return { state, changed: false };
    return { state: next(), changed: true, ...(now.exists ? {} : { event: { headline: `«${name}» ya no está.` } }) };
  }
  if (now.sig === state.sig && now.node === state.node) return { state, changed: false };
  if (s.when === "appears" && s.text) {
    // Solo lo que se ha añadido; si el archivo es otro o se vació, desde el principio.
    const from = now.node === state.node && now.size >= state.size ? state.size : 0;
    const wanted = plain(s.text);
    const added = now.exists ? await textFrom(s.target, from, now.size) : "";
    // La última línea puede estar a medias: se deja para la próxima vez salvo que ya tenga el texto.
    const cut = added.lastIndexOf("\n") + 1;
    const rest = added.slice(cut);
    const complete = rest === "" || plain(rest).includes(wanted);
    const hits = added.split("\n").filter((line) => plain(line).includes(wanted));
    const done = complete ? now.size : now.size - Buffer.byteLength(rest);
    const state2 = next({ size: done, ...(complete ? {} : { sig: "" }) });
    if (hits.length === 0) return { state: state2, changed: true };
    return {
      state: state2,
      changed: true,
      event: { headline: `En «${name}» ha salido «${s.text}».`, detail: hits.slice(-10).map((l) => `- ${clip(l.trim(), 300)}`).join("\n") },
    };
  }
  // Se espera a que quien lo escribe acabe.
  if (now.exists) {
    await deps.wait(SETTLE_MS);
    const again = await fileNow(s.target);
    if (again.sig !== now.sig) return { state, changed: false };
    now = again;
  }
  if (s.when === "appears") {
    if (now.exists === state.exists) return { state: next(), changed: true };
    return { state: next(), changed: true, ...(now.exists ? { event: { headline: `Ya existe «${name}» (${size(now.size)}).`, detail: `Archivo: ${s.target}` } } : {}) };
  }
  if (!now.exists) {
    // Algunos programas lo borran y lo vuelven a crear al guardar: se confirma en la siguiente vuelta.
    if (state.exists) return { state: { ...state, exists: false }, changed: true };
    if (state.hash === "") return { state, changed: false };
    return { state: { ...state, exists: false, hash: "" }, changed: true, event: { headline: `«${name}» ya no está.` } };
  }
  const hash = await contentHash(s.target, now);
  if (hash === state.hash) return { state: next(), changed: true };
  return {
    state: next({ hash }),
    changed: true,
    event: { headline: `Ha cambiado «${name}» (${size(now.size)}).`, detail: `Archivo: ${s.target}` },
  };
}

// ---------- Proceso ----------

/** «pid:inicio» de un proceso en marcha (el inicio distingue a otro que reutilice el número), o null. */
async function processId(pid: number): Promise<string | null> {
  if (process.platform === "linux") {
    try {
      const line = await readFile(`/proc/${pid}/stat`, "utf8");
      const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
      return fields[0] === "Z" || fields[0] === "X" ? null : `${pid}:${fields[19]}`;
    } catch {
      return null;
    }
  }
  try {
    process.kill(pid, 0);
    return `${pid}:`;
  } catch (err) {
    return codeOf(err) === "EPERM" ? `${pid}:` : null;
  }
}

async function findProcesses(target: string): Promise<string[]> {
  if (/^\d+$/.test(target)) {
    const id = await processId(Number(target));
    return id ? [id] : [];
  }
  if (process.platform !== "linux") throw new WatchError("En este equipo solo puedo vigilar procesos por su número (PID).");
  const wanted = plain(target);
  const found: string[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const command = (await readFile(`/proc/${entry}/cmdline`, "utf8")).replace(/\0/g, " ");
      if (!plain(command).includes(wanted)) continue;
    } catch {
      continue;
    }
    const id = await processId(Number(entry));
    if (id) found.push(id);
  }
  return found;
}

function lasted(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "menos de un minuto";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

async function startProcess(s: WatchSchedule, deps: WatchDeps): Promise<WatchState> {
  const ids = await findProcesses(s.target);
  if (ids.length === 0) throw new WatchError("No encuentro ese proceso en marcha en el portátil.");
  return { kind: "process", ids, seen: true, since: deps.now() };
}

async function checkProcess(s: WatchSchedule, state: Extract<WatchState, { kind: "process" }>, deps: WatchDeps): Promise<WatchProbe> {
  const ids = await findProcesses(s.target);
  // Por número, solo cuenta el mismo proceso; por nombre, cualquiera que siga con ese comando.
  const alive = /^\d+$/.test(s.target) ? ids.filter((id) => state.ids.includes(id)) : ids;
  if (alive.length > 0) {
    if (state.seen) return { state, changed: false };
    return { state: { kind: "process", ids: alive, seen: true, since: deps.now() }, changed: true };
  }
  if (!state.seen) return { state, changed: false };
  const name = /^\d+$/.test(s.target) ? `el proceso ${s.target}` : `«${clip(s.target, 100)}»`;
  return {
    state: { ...state, ids: [], seen: false },
    changed: true,
    event: { headline: `Ha terminado ${name}.`, detail: `Lo vigilaba desde hace ${lasted(deps.now() - state.since)}.` },
  };
}

// ---------- Entrada común ----------

/** Primera mirada: lo que hay ahora es el punto de partida. Lanza WatchError si no se puede vigilar. */
export function startWatch(s: WatchSchedule, deps: WatchDeps): Promise<WatchState> {
  switch (s.watch) {
    case "web":
      return startWeb(s, deps);
    case "folder":
      return startFolder(s);
    case "file":
      return startFile(s);
    case "process":
      return startProcess(s, deps);
  }
}

/** Mira otra vez y compara. Lanza WatchError si no se pudo mirar (el estado guardado sigue valiendo). */
export async function checkWatch(s: WatchSchedule, state: WatchState, deps: WatchDeps): Promise<WatchProbe> {
  switch (state.kind) {
    case "web":
      return checkWeb(s, state, deps);
    case "folder":
      return checkFolder(s, state, deps);
    case "file":
      return checkFile(s, state, deps);
    case "process":
      return checkProcess(s, state, deps);
  }
}
