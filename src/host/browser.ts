// Navegador del host: un Firefox propio controlado por WebDriver BiDi (WebSocket en 127.0.0.1).
// Lemo navega como un agente: la ventana está en la pantalla del host, así que el usuario la ve.
// Las acciones se serializan (una a la vez). Firefox se abre al primer uso y se cierra tras
// BROWSER_IDLE_MS sin acciones; si el usuario cierra la ventana, se abre de nuevo en la siguiente.
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import {
  BROWSER_ACTIONS,
  BROWSER_IDLE_MS,
  BROWSER_KEYS,
  BROWSER_MAX_TABS,
  BROWSER_MAX_TEXT,
  type BrowserActionName,
  type BrowserActionRequest,
  type BrowserActionResponse,
  type BrowserKey,
} from "../shared/host-protocol";
import {
  browserDownloadDir,
  collectNewDownloads,
  cookiesFromBidi,
  DownloadError,
  downloadToFolder,
  snapshotFolder,
  type BrowserCookie,
  type DownloadedFile,
} from "./browser-downloads";
import { x11Env } from "./screen";
import { readScreenSettings, type HostPaths, type ScreenSettings } from "./setup";
import { ensureDir, isRecord, SerialQueue, writeFileAtomic } from "./util";

// ---------------------------------------------------------------------------
// Errores

export type BrowserErrorCode =
  | "screen_disabled"
  | "browser_unavailable"
  | "bad_request"
  | "ref_not_found"
  | "password_field"
  | "download_failed";

/** Error del navegador con código del protocolo, estado HTTP y mensaje en español. */
export class BrowserError extends Error {
  constructor(
    readonly code: BrowserErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BrowserError";
  }
}

function badRequest(message: string): BrowserError {
  return new BrowserError("bad_request", 400, message);
}

function unavailable(message: string): BrowserError {
  return new BrowserError("browser_unavailable", 503, message);
}

/** Firefox respondió con type "error" (p. ej. un elemento que ya no existe). */
class BidiProtocolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BidiProtocolError";
  }
}

/** Un comando no recibió respuesta a tiempo. */
class BidiTimeout extends Error {
  constructor(method: string) {
    super(`Sin respuesta a ${method}.`);
    this.name = "BidiTimeout";
  }
}

/** Firefox no anunció su dirección de control a tiempo. */
class LaunchTimeout extends Error {
  constructor() {
    super("Firefox no anunció su dirección de control a tiempo.");
    this.name = "LaunchTimeout";
  }
}

const LAUNCH_FAILED = "Firefox no arrancó (¿hay sesión gráfica?).";
const CLOSED_MESSAGE = "Firefox se ha cerrado.";

// ---------------------------------------------------------------------------
// Tiempos y límites

const MAX_URL_CHARS = 2048;
const MAX_TYPE_CHARS = 5000;
const LAUNCH_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;
const CMD_TIMEOUT_MS = 30_000;
const NAVIGATE_TIMEOUT_MS = 30_000;
/** Tras SIGTERM, Firefox tiene este tiempo para cerrarse antes del SIGKILL. */
const KILL_GRACE_MS = 5_000;
/** Asentamiento tras click/tecla/envío: espera inicial y sondeo hasta SETTLE_MAX_MS. */
const SETTLE_START_MS = 400;
const SETTLE_POLL_MS = 250;
const SETTLE_MAX_MS = 8_000;
/** Caracteres por performActions al escribir: una sola llamada larga se atasca en Firefox. */
const TYPE_CHUNK_CHARS = 200;
const LISTENING_RE = /WebDriver BiDi listening on (ws:\/\/\S+)/;

/** Preferencias de user.js: perfil ligero y silencioso (sin telemetría, asistentes ni extensiones). */
const USER_PREFS: Readonly<Record<string, string | number | boolean>> = {
  "browser.shell.checkDefaultBrowser": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "startup.homepage_welcome_url": "",
  "browser.aboutwelcome.enabled": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "datareporting.healthreport.uploadEnabled": false,
  "toolkit.telemetry.enabled": false,
  "toolkit.telemetry.reportingpolicy.firstRun": false,
  "app.shield.optoutstudies.enabled": false,
  "app.normandy.enabled": false,
  "extensions.pocket.enabled": false,
  "extensions.update.enabled": false,
  "app.update.auto": false,
  "browser.newtabpage.enabled": false,
  "browser.newtabpage.activity-stream.feeds.topsites": false,
  "browser.newtabpage.activity-stream.feeds.section.topstories": false,
  "browser.sessionstore.resume_from_crash": false,
  "browser.tabs.warnOnClose": false,
  "dom.ipc.processCount": 1,
  "dom.ipc.processCount.webIsolated": 1,
  "fission.autostart": false,
  "browser.cache.disk.capacity": 262144,
  "media.autoplay.default": 5,
  "toolkit.cosmeticAnimations.enabled": false,
  "browser.translations.automaticallyPopup": false,
  "signon.rememberSignons": true,
};

/** Fallback del agente de usuario si la página no lo da (Firefox ESR, Linux). */
const FALLBACK_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

/**
 * user.js: USER_PREFS más las descargas silenciosas a la carpeta de Lemo. El visor de PDF de Firefox
 * se mantiene (no se toca pdfjs.disabled): leer PDFs en la página es útil.
 */
function userJs(downloadDir: string): string {
  const prefs: Record<string, string | number | boolean> = {
    ...USER_PREFS,
    "browser.download.folderList": 2,
    "browser.download.dir": downloadDir,
    "browser.download.useDownloadDir": true,
    "browser.download.always_ask_before_handling_new_types": false,
    "browser.download.manager.showWhenStarting": false,
    "browser.download.alwaysOpenPanel": false,
    "browser.download.start_downloads_in_tmp_dir": false,
  };
  return (
    Object.entries(prefs)
      .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
      .join("\n") + "\n"
  );
}

/** Valores WebDriver de las teclas de BROWSER_KEYS (los caracteres de uso privado de la norma). */
const KEY_VALUES: Record<BrowserKey, string> = {
  Enter: "",
  Escape: "",
  Tab: "",
  Backspace: "",
  Space: " ",
  ArrowLeft: "",
  ArrowUp: "",
  ArrowRight: "",
  ArrowDown: "",
  PageUp: "",
  PageDown: "",
  End: "",
  Home: "",
};

const CTRL_KEY = "";

// ---------------------------------------------------------------------------
// Validación (función pura)

function isBrowserAction(v: unknown): v is BrowserActionName {
  return typeof v === "string" && (BROWSER_ACTIONS as readonly string[]).includes(v);
}

function isBrowserKey(v: unknown): v is BrowserKey {
  return typeof v === "string" && (BROWSER_KEYS as readonly string[]).includes(v);
}

function parseUrl(v: unknown, missing = "Falta la dirección («url») que abrir."): string {
  if (typeof v !== "string" || v.trim() === "") throw badRequest(missing);
  const s = v.trim();
  if (s.length > MAX_URL_CHARS) throw badRequest("La dirección es demasiado larga (máximo 2048 caracteres).");
  // Sin esquema se antepone https://; «localhost:8080» también cae aquí y se valida igual.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    // No se repite la dirección en el mensaje: puede ser larga o sensible.
    throw badRequest("No es una dirección válida.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw badRequest("Solo se pueden abrir direcciones http o https.");
  }
  return url.href;
}

function parseRef(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) {
    throw badRequest("Falta el número del elemento («ref»): es el [n] de la última lectura.");
  }
  return v;
}

function parseBool(v: unknown, name: string): boolean {
  if (typeof v !== "boolean") throw badRequest(`«${name}» debe ser verdadero o falso.`);
  return v;
}

function parseTab(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) {
    throw badRequest("«tab» es el número de la pestaña en la última lista (acción tabs).");
  }
  return v;
}

function parseOffset(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw badRequest("«offset» debe ser un número entero mayor o igual que 0.");
  }
  return v;
}

/** Cuerpo de POST /v1/browser/action. Lanza BrowserError bad_request si algo no encaja. */
export function parseBrowserRequest(raw: unknown): BrowserActionRequest {
  if (!isRecord(raw)) throw badRequest("Falta el cuerpo de la acción del navegador (se espera «action»).");
  const action = raw.action;
  if (!isBrowserAction(action)) {
    const shown = typeof action === "string" ? action.slice(0, 40) : "(sin nombre)";
    throw badRequest(`Acción de navegador no soportada: ${shown}.`);
  }
  const req: BrowserActionRequest = { action };
  switch (action) {
    case "open":
      req.url = parseUrl(raw.url);
      break;
    case "new_tab":
      req.url = parseUrl(raw.url, "Falta la dirección («url») de la pestaña nueva.");
      break;
    case "download":
      if (raw.ref !== undefined) req.ref = parseRef(raw.ref);
      else if (raw.url !== undefined) req.url = parseUrl(raw.url, "Falta la dirección («url») del archivo.");
      else throw badRequest("Falta «ref» (el enlace) o «url» (la dirección) del archivo que descargar.");
      break;
    case "switch_tab":
      req.tab = parseTab(raw.tab);
      break;
    case "close_tab":
      if (raw.tab !== undefined) req.tab = parseTab(raw.tab);
      break;
    case "click":
      req.ref = parseRef(raw.ref);
      break;
    case "type":
      req.ref = parseRef(raw.ref);
      if (typeof raw.text !== "string" || raw.text.length > MAX_TYPE_CHARS) {
        throw badRequest(`Falta «text» o no es texto: debe tener máximo ${MAX_TYPE_CHARS} caracteres.`);
      }
      req.text = raw.text;
      if (raw.submit !== undefined) req.submit = parseBool(raw.submit, "submit");
      if (raw.secret === "text" || raw.secret === "password") req.secret = raw.secret;
      break;
    case "key":
      if (!isBrowserKey(raw.key)) throw badRequest(`Tecla no soportada. Usa una de: ${BROWSER_KEYS.join(", ")}.`);
      req.key = raw.key;
      break;
    case "scroll":
      if (raw.direction !== undefined) {
        if (raw.direction !== "up" && raw.direction !== "down") {
          throw badRequest('«direction» debe ser "up" o "down".');
        }
        req.direction = raw.direction;
      }
      break;
    case "read":
      if (raw.offset !== undefined) req.offset = parseOffset(raw.offset);
      break;
    default:
      break;
  }
  if (raw.preview !== undefined) req.preview = parseBool(raw.preview, "preview");
  return req;
}

// ---------------------------------------------------------------------------
// Valores remotos de BiDi (se desenvuelven con cuidado: nunca se confía en la forma)

type LocalArg = Record<string, unknown>;
type KeyAction = { type: "keyDown" | "keyUp"; value: string };

function remoteString(v: unknown): string | undefined {
  return isRecord(v) && v.type === "string" && typeof v.value === "string" ? v.value : undefined;
}

function remoteArray(v: unknown): unknown[] {
  return isRecord(v) && v.type === "array" && Array.isArray(v.value) ? v.value : [];
}

function remoteSharedId(v: unknown): string | undefined {
  return isRecord(v) && v.type === "node" && typeof v.sharedId === "string" ? v.sharedId : undefined;
}

function remoteStrings(v: unknown): string[] {
  return remoteArray(v).map((x) => remoteString(x) ?? "");
}

function remoteNumbers(v: unknown): number[] {
  return remoteArray(v).map((x) => (isRecord(x) && typeof x.value === "number" ? x.value : 0));
}

// ---------------------------------------------------------------------------
// Scripts que corren DENTRO de Firefox (strings: no se transforman al compilar)

/** Numera los elementos interactivos y devuelve las líneas de la página (ver «Navegador del host» en host-protocol.ts). */
const READ_FN = String.raw`() => {
  if (!document.body) return "";
  for (const old of document.querySelectorAll("[data-lemo-ref]")) old.removeAttribute("data-lemo-ref");
  const SKIP = { script: 1, style: 1, noscript: 1, template: 1, svg: 1, canvas: 1, iframe: 1, head: 1 };
  const BLOCK_DISPLAY = { block: 1, "list-item": 1, table: 1, "table-row": 1, "table-cell": 1, flex: 1, grid: 1 };
  const BLOCK_TAGS = { br: 1, hr: 1, li: 1, p: 1, div: 1, section: 1, article: 1, tr: 1 };
  const ROLE_INTERACTIVE = { button: 1, link: 1, tab: 1, menuitem: 1, checkbox: 1, radio: 1, switch: 1, option: 1, combobox: 1, textbox: 1, searchbox: 1 };
  const NON_TEXT_INPUT = { range: 1, color: 1, file: 1 };
  const clip = (s, max) => (s.length > max ? s.slice(0, max) + "…" : s);
  const collapse = (s) => s.replace(/\s+/g, " ").trim();
  const roleOf = (el) => (el.getAttribute("role") || "").trim().toLowerCase();
  const typeOf = (el) => (el.getAttribute("type") || "text").trim().toLowerCase();
  const isEditable = (el) => { const c = el.getAttribute("contenteditable"); return c === "true" || c === ""; };
  const isLink = (el) => el.localName === "a" && el.hasAttribute("href") && !/^\s*javascript:/i.test(el.getAttribute("href"));
  const isInteractive = (el, tag, role) => {
    if (isLink(el)) return true;
    if (tag === "button" || tag === "summary" || tag === "select" || tag === "textarea") return true;
    if (tag === "input") return typeOf(el) !== "hidden";
    return isEditable(el) || ROLE_INTERACTIVE[role] === 1;
  };
  const nameOf = (el) => {
    let s = el.getAttribute("aria-label");
    if (!s && el.getAttribute("aria-labelledby")) {
      s = el.getAttribute("aria-labelledby").split(/\s+/).map((id) => {
        const t = document.getElementById(id);
        return t ? t.textContent : "";
      }).join(" ");
    }
    if (!s && el.labels && el.labels.length) s = el.labels[0].innerText;
    if (!s) s = el.getAttribute("placeholder");
    if (!s) s = el.getAttribute("title");
    if (!s) {
      const img = el.querySelector("img[alt]");
      if (img) s = img.getAttribute("alt");
    }
    if (!s) s = el.innerText;
    if (!s) s = el.getAttribute("name");
    return clip(collapse(s || ""), 80);
  };
  const describe = (el, tag, role, n) => {
    const pre = "[" + n + "] ";
    const name = nameOf(el);
    const t = tag === "input" ? typeOf(el) : "";
    if (role === "button" || role === "menuitem" || role === "tab" || tag === "button" || tag === "summary" ||
        t === "submit" || t === "button" || t === "reset" || t === "image") {
      return pre + "botón «" + name + "»";
    }
    // La contraseña nunca lleva valor: solo el nombre del campo.
    if (t === "password") return pre + "campo de contraseña «" + name + "»";
    const checked = el.checked === true || el.getAttribute("aria-checked") === "true";
    const mark = checked ? " (marcada)" : "";
    if (t === "checkbox" || role === "checkbox" || role === "switch") return pre + "casilla «" + name + "»" + mark;
    if (t === "radio" || role === "radio") return pre + "opción «" + name + "»" + mark;
    if (tag === "select") {
      const sel = el.selectedOptions[0];
      return pre + "lista «" + name + "» = \"" + clip(collapse(sel ? sel.text : ""), 80) + "\"";
    }
    if (tag === "a") {
      const href = isLink(el) ? el.href : "";
      return pre + "enlace «" + name + "»" + (href ? " → " + clip(href, 120) : "");
    }
    const campo = tag === "textarea" || (tag === "input" && NON_TEXT_INPUT[t] !== 1) || isEditable(el) ||
      role === "textbox" || role === "searchbox" || role === "combobox";
    if (campo) {
      const v = typeof el.value === "string" ? el.value : (el.innerText || "");
      const val = clip(collapse(v), 80);
      return pre + "campo «" + name + "» " + (val ? "= \"" + val + "\"" : "(vacío)");
    }
    return pre + (role || tag) + " «" + name + "»";
  };
  const visible = (el, cs) => {
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    // display: contents no tiene cajas, pero sus hijos sí se ven: no se descarta su subárbol.
    return cs.display === "contents" || el.getClientRects().length > 0;
  };
  const lines = [];
  let buf = "";
  let n = 0;
  let lastHref = "";
  let headingDepth = 0;
  const flush = () => {
    const t = collapse(buf);
    buf = "";
    // «-» solo es el prefijo de un li vacío: no se muestra.
    if (t && t !== "-") lines.push(t);
  };
  const walk = (node) => {
    if (node.nodeType === 3) {
      if (headingDepth === 0) buf += " " + node.nodeValue;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    const tag = el.localName;
    if (SKIP[tag] === 1 || tag === "option") return;
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) return;
    const role = roleOf(el);
    if (isInteractive(el, tag, role)) {
      // Varios enlaces seguidos al mismo sitio (imagen, título, URL): solo se numera el primero.
      if (isLink(el)) {
        if (el.href === lastHref) return;
        lastHref = el.href;
      } else {
        lastHref = "";
      }
      flush();
      n += 1;
      el.setAttribute("data-lemo-ref", String(n));
      lines.push(describe(el, tag, role, n));
      return;
    }
    const block = BLOCK_DISPLAY[cs.display] === 1 || BLOCK_TAGS[tag] === 1;
    const heading = /^h[1-6]$/.test(tag);
    if (block) flush();
    if (heading) {
      flush();
      const txt = collapse(el.innerText || "");
      if (txt) lines.push("#".repeat(Number(tag[1])) + " " + txt);
      // El texto del título ya está en su línea: sus hijos solo aportan los enlaces numerados.
      headingDepth += 1;
    }
    if (tag === "li") {
      flush();
      buf = "- ";
    }
    for (const child of el.childNodes) walk(child);
    if (heading) headingDepth -= 1;
    if (block) flush();
  };
  walk(document.body);
  flush();
  const out = [];
  for (const l of lines) if (l && l !== out[out.length - 1]) out.push(l);
  return out.join("\n");
}`;

/** Numera de nuevo: el elemento con ese número, centrado en pantalla. null si ya no existe. */
const LOCATE_FN = String.raw`(n) => {
  const el = document.querySelector('[data-lemo-ref="' + n + '"]');
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  return el;
}`;

/** Respaldo del click cuando el puntero no llega al elemento: foco y click por DOM. */
const CLICK_FN = String.raw`(el) => {
  el.focus();
  el.click();
  return true;
}`;

/** Tipo de campo y, para un select, la opción que contiene el texto (se elige aquí mismo). Devuelve JSON. */
const INSPECT_FN = String.raw`(el, wanted) => {
  const tag = el.localName;
  if (tag === "input" && (el.getAttribute("type") || "").trim().toLowerCase() === "password") {
    return JSON.stringify({ kind: "password" });
  }
  if (tag === "select") {
    const want = wanted.trim().toLowerCase();
    const texts = Array.from(el.options, (o) => o.text.trim());
    const idx = texts.findIndex((t) => t.toLowerCase().includes(want));
    if (idx < 0) return JSON.stringify({ kind: "select", options: texts.filter((t) => t !== "").slice(0, 10) });
    el.options[idx].selected = true;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return JSON.stringify({ kind: "select", chosen: texts[idx] });
  }
  const editable = el.getAttribute("contenteditable");
  return JSON.stringify({ kind: "other", multiline: tag === "textarea" || editable === "" || editable === "true" });
}`;

const PAGE_INFO_FN = "() => [location.href, document.title, document.readyState]";

/** Dirección absoluta de un enlace (su href resuelto), o "" si el elemento no es un enlace. */
const HREF_FN = "(el) => (el.localName === 'a' && typeof el.href === 'string' ? el.href : '')";

const USER_AGENT_FN = "() => navigator.userAgent";

const VIEWPORT_FN = "() => [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)]";

/** Desplaza una pantalla (menos un poco de solape) y devuelve [antes, después]. */
const SCROLL_FN =
  // behavior "instant": con scroll-behavior: smooth, scrollY aún no habría cambiado al leerlo.
  "(down) => { const b = scrollY; scrollBy({ top: (down ? 1 : -1) * Math.round(innerHeight * 0.85), behavior: \"instant\" }); return [b, scrollY]; }";

// ---------------------------------------------------------------------------
// Cliente BiDi

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Conexión WebSocket con BiDi: comandos con id, respuestas y eventos. */
class BidiConnection {
  private nextId = 1;
  private open = true;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly ws: WebSocket,
    private readonly onEvent: (method: string, params: unknown) => void,
    private readonly onClose: () => void,
  ) {
    ws.addEventListener("message", (ev) => this.receive(ev.data));
    ws.addEventListener("close", () => this.shutdown());
    ws.addEventListener("error", () => this.shutdown());
  }

  get isOpen(): boolean {
    return this.open;
  }

  command(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.open) return Promise.reject(unavailable(CLOSED_MESSAGE));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BidiTimeout(method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(unavailable(CLOSED_MESSAGE));
      }
    });
  }

  close(): void {
    this.shutdown();
    try {
      this.ws.close();
    } catch {
      // Ya estaba cerrado.
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(msg)) return;
    if (msg.type === "event") {
      if (typeof msg.method === "string") this.onEvent(msg.method, msg.params);
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.type === "error") {
      const code = typeof msg.error === "string" ? msg.error : "error";
      const message = typeof msg.message === "string" && msg.message !== "" ? msg.message : code;
      p.reject(new BidiProtocolError(code, message));
    } else {
      p.resolve(msg.result);
    }
  }

  private shutdown(): void {
    if (!this.open) return;
    this.open = false;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(unavailable(CLOSED_MESSAGE));
    }
    this.pending.clear();
    this.onClose();
  }
}

/** Una instancia de Firefox con su conexión BiDi. Se marca muerta una sola vez. */
class FirefoxProcess {
  /** Pestaña principal (contexto BiDi); null si hay que buscarla otra vez. */
  context: string | null = null;
  /** Navegaciones empezadas y cargas terminadas en la pestaña principal (para esperar tras un clic). */
  navigations = 0;
  loads = 0;
  /** Última pestaña nueva abierta (p. ej. un enlace con target=_blank), o null. */
  newTab: string | null = null;
  private dead = false;
  private readonly bidi: BidiConnection;

  constructor(
    private readonly child: ChildProcess,
    ws: WebSocket,
    private readonly onDied: () => void,
  ) {
    this.bidi = new BidiConnection(
      ws,
      (method, params) => this.onEvent(method, params),
      () => this.markDead(),
    );
    child.on("exit", () => this.markDead());
    child.on("error", () => this.markDead());
  }

  get alive(): boolean {
    return !this.dead;
  }

  command(method: string, params: Record<string, unknown>, timeoutMs: number = CMD_TIMEOUT_MS): Promise<unknown> {
    if (this.dead) return Promise.reject(unavailable(CLOSED_MESSAGE));
    return this.bidi.command(method, params, timeoutMs);
  }

  /** Cierre pedido desde HostBrowser (inactividad, dispose...): no avisa a onDied. */
  kill(): void {
    this.dead = true;
    this.bidi.close();
    this.signal();
  }

  /** Se cayó el proceso o el socket (p. ej. el usuario cerró la ventana). */
  private markDead(): void {
    if (this.dead) return;
    this.dead = true;
    this.bidi.close();
    this.signal();
    this.onDied();
  }

  private signal(): void {
    const c = this.child;
    if (c.exitCode !== null || c.signalCode !== null) return;
    c.kill("SIGTERM");
    setTimeout(() => {
      if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    }, KILL_GRACE_MS).unref();
  }

  private onEvent(method: string, params: unknown): void {
    if (!isRecord(params)) return;
    if (method === "browsingContext.contextDestroyed") {
      if (params.context === this.context) this.context = null;
      if (params.context === this.newTab) this.newTab = null;
    } else if (method === "browsingContext.contextCreated") {
      // Solo pestañas (sin padre), no los iframes.
      if (typeof params.context === "string" && params.parent == null) this.newTab = params.context;
    } else if (params.context === this.context) {
      if (method === "browsingContext.navigationStarted") this.navigations++;
      else if (method === "browsingContext.load") this.loads++;
    }
  }
}

/** Ventana de trabajo: la instancia de Firefox y la pestaña sobre la que actuar. */
interface Target {
  proc: FirefoxProcess;
  context: string;
}

// ---------------------------------------------------------------------------
// Arranque de Firefox

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** firefox-esr antes que firefox, buscando en el PATH. */
function findFirefox(): string | undefined {
  // Bajo runit el PATH puede venir recortado: se miran también las carpetas habituales.
  const dirs = [...(process.env.PATH ?? "").split(delimiter), "/usr/bin", "/usr/local/bin", "/bin"].filter((d) => d !== "");
  for (const name of ["firefox-esr", "firefox"]) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

function firefoxArgs(profile: string, port: number): string[] {
  return [
    "--no-remote",
    "--new-instance",
    "--profile",
    profile,
    "--remote-debugging-port",
    String(port),
    "about:blank",
  ];
}

/** Lanza Firefox y espera la línea «WebDriver BiDi listening on ws://…» en stderr. */
function spawnAndWait(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ child: ChildProcess; wsUrl: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    let settled = false;
    const settle = (wsUrl: string | undefined, err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (wsUrl !== undefined) resolve({ child, wsUrl });
      else reject(err ?? new Error("Firefox terminó antes de anunciarse."));
    };
    const timer = setTimeout(() => {
      settle(undefined, new LaunchTimeout());
      child.kill("SIGKILL");
    }, LAUNCH_TIMEOUT_MS);
    child.stderr?.on("data", (chunk: Buffer) => {
      // Se sigue leyendo después de anunciarse: si nadie consume stderr, Firefox se bloquea al escribir.
      // El contenido no se registra (puede traer datos de páginas).
      if (settled) return;
      tail = (tail + chunk.toString("utf8")).slice(-8192);
      const m = LISTENING_RE.exec(tail);
      if (m) settle(m[1]);
    });
    child.once("error", (err) => settle(undefined, err));
    child.once("exit", () => settle(undefined, new Error("Firefox terminó antes de anunciarse.")));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr !== null && typeof addr === "object") resolve(addr.port);
        else reject(new Error("Sin puerto libre."));
      });
    });
  });
}

/**
 * Arranca Firefox con el puerto 0 (Firefox elige uno y lo anuncia). Si no arranca sin anunciarse,
 * se reintenta con un puerto libre elegido aquí: algunas versiones no aceptan el 0.
 */
async function startFirefox(
  bin: string,
  profile: string,
  env: NodeJS.ProcessEnv,
): Promise<{ child: ChildProcess; wsUrl: string }> {
  try {
    return await spawnAndWait(bin, firefoxArgs(profile, 0), env);
  } catch (err) {
    if (err instanceof LaunchTimeout) throw unavailable(LAUNCH_FAILED);
  }
  let port: number;
  try {
    port = await freePort();
  } catch {
    throw unavailable(LAUNCH_FAILED);
  }
  try {
    return await spawnAndWait(bin, firefoxArgs(profile, port), env);
  } catch {
    throw unavailable(LAUNCH_FAILED);
  }
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("La conexión con Firefox tardó demasiado."));
    }, CONNECT_TIMEOUT_MS);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true },
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("No se pudo conectar con Firefox."));
      },
      { once: true },
    );
  });
}

// ---------------------------------------------------------------------------
// Ayudas de la página

interface PageInfo {
  url: string;
  title: string;
  state: string;
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

async function evaluate(t: Target, fn: string, args: LocalArg[], ownership?: "root"): Promise<unknown> {
  const reply = await t.proc.command("script.callFunction", {
    functionDeclaration: fn,
    target: { context: t.context },
    awaitPromise: false,
    arguments: args,
    ...(ownership ? { resultOwnership: ownership } : {}),
  });
  if (isRecord(reply) && reply.type === "exception") {
    throw new BidiProtocolError("script", "La página no se pudo leer.");
  }
  return isRecord(reply) ? reply.result : undefined;
}

async function pageInfo(t: Target): Promise<PageInfo> {
  const v = remoteStrings(await evaluate(t, PAGE_INFO_FN, []));
  return { url: v[0] ?? "", title: collapse(v[1] ?? ""), state: v[2] ?? "" };
}

async function contextOf(proc: FirefoxProcess): Promise<string> {
  if (proc.context) return proc.context;
  const tree = await proc.command("browsingContext.getTree", { maxDepth: 0 });
  const list: unknown = isRecord(tree) ? tree.contexts : undefined;
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  let id = isRecord(first) && typeof first.context === "string" ? first.context : undefined;
  if (!id) {
    const created = await proc.command("browsingContext.create", { type: "tab" });
    id = isRecord(created) && typeof created.context === "string" ? created.context : undefined;
  }
  if (!id) throw unavailable(LAUNCH_FAILED);
  proc.context = id;
  return id;
}

/** Espera a que la página se asiente: carga completa y URL estable entre dos sondeos (8 s como máximo). */
async function settle(t: Target): Promise<void> {
  const deadline = Date.now() + SETTLE_MAX_MS;
  await sleep(SETTLE_START_MS);
  let previous: string | undefined;
  while (Date.now() < deadline) {
    await sleep(SETTLE_POLL_MS);
    try {
      const page = await pageInfo(t);
      if (page.state === "complete" && page.url === previous) return;
      previous = page.url;
    } catch (err) {
      // Durante una navegación la página puede no responder: se reintenta hasta el límite.
      if (!t.proc.alive) throw err;
      previous = undefined;
    }
  }
}

/** Texto de una lectura: cabecera, ventana de BROWSER_MAX_TEXT caracteres desde offset y, si falta, cómo seguir. */
function readoutText(page: PageInfo, body: string, offset: number): string {
  const total = body.length;
  if (offset >= total) return "No hay más texto en esta página.";
  let end = Math.min(total, offset + BROWSER_MAX_TEXT);
  if (end < total) {
    // Cortar en un salto de línea si cae en el último 20% de la ventana (no partir frases).
    const nl = body.lastIndexOf("\n", end);
    if (nl > offset + BROWSER_MAX_TEXT * 0.8) end = nl;
    // No partir un par sustituto (emoji).
    if (end > offset && body.charCodeAt(end - 1) >= 0xd800 && body.charCodeAt(end - 1) <= 0xdbff) end -= 1;
  }
  const head = `Página: ${page.title}\nURL: ${page.url}\n`;
  const note =
    end < total ? `(caracteres ${offset}–${end} de ${total}; para seguir: read con offset ${end})\n` : "";
  return head + note + "\n" + body.slice(offset, end);
}

async function capturePreview(t: Target): Promise<BrowserActionResponse["preview"] | undefined> {
  try {
    const [width, height] = remoteNumbers(await evaluate(t, VIEWPORT_FN, []));
    const shot = await t.proc.command("browsingContext.captureScreenshot", {
      context: t.context,
      format: { type: "image/jpeg", quality: 0.6 },
    });
    const data = isRecord(shot) && typeof shot.data === "string" ? shot.data : undefined;
    if (!data || !width || !height) return undefined;
    return { data, mediaType: "image/jpeg", width, height };
  } catch {
    // Una vista previa que falla no debe fallar la acción.
    return undefined;
  }
}

async function finish(
  t: Target,
  text: string,
  preview: boolean | undefined,
  known?: PageInfo,
): Promise<BrowserActionResponse> {
  const page = known ?? (await pageInfo(t));
  const out: BrowserActionResponse = { text, url: page.url, title: page.title };
  if (preview) {
    const shot = await capturePreview(t);
    if (shot) out.preview = shot;
  }
  return out;
}

async function readOut(t: Target, offset: number, preview: boolean | undefined): Promise<BrowserActionResponse> {
  const page = await pageInfo(t);
  const body = remoteString(await evaluate(t, READ_FN, [])) ?? "";
  return finish(t, readoutText(page, body, offset), preview, page);
}

/** Estado de la página justo antes de un click, Enter o tecla. */
interface Before {
  /** Archivos de la carpeta de descargas antes de la acción (para detectar las nuevas). */
  files: Map<string, number>;
  url: string;
  /** Marca puesta en window: si desaparece, se cargó otro documento (aunque la URL sea la misma, p. ej. un POST). */
  mark: string;
  navigations: number;
  loads: number;
}

const MARK_FN = "(m) => { window.__lemoDoc = m; return true; }";
const MARK_CHECK_FN = "(m) => window.__lemoDoc === m";
/** Cuánto se espera a que un click empiece una navegación (el portátil es lento). */
const NAV_START_WAIT_MS = 1_500;
/** Máximo para que termine de cargar una navegación ya empezada. */
const NAV_LOAD_MAX_MS = 20_000;

async function before(t: Target): Promise<Before> {
  const mark = Math.random().toString(36).slice(2);
  const page = await pageInfo(t);
  await evaluate(t, MARK_FN, [{ type: "string", value: mark }]);
  t.proc.newTab = null;
  return { url: page.url, mark, navigations: t.proc.navigations, loads: t.proc.loads, files: snapshotFolder(browserDownloadDir()) };
}

/**
 * Tras click, Enter o tecla: si empieza una navegación se espera a que cargue; si se abrió una pestaña
 * nueva se pasa a ella. Si cambió el documento (URL o marca), lectura completa; si no, «Hecho».
 */
/**
 * Tras click, Enter o tecla: lo de siempre (afterPage) y, además, los archivos que la acción empezó a
 * bajar (downloads). Esperar la descarga no cambia el texto de la página.
 */
async function afterInteraction(t: Target, b: Before, preview: boolean | undefined): Promise<BrowserActionResponse> {
  const out = await afterPage(t, b, preview);
  const downloads = await collectNewDownloads(browserDownloadDir(), b.files).catch(() => [] as DownloadedFile[]);
  if (downloads.length > 0) out.downloads = downloads;
  return out;
}

async function afterPage(t: Target, b: Before, preview: boolean | undefined): Promise<BrowserActionResponse> {
  const startDeadline = Date.now() + NAV_START_WAIT_MS;
  while (Date.now() < startDeadline && t.proc.navigations === b.navigations && !t.proc.newTab) await sleep(100);
  if (t.proc.newTab) {
    // Enlace a otra pestaña: Lemo sigue en ella (y la pone delante para que el usuario la vea).
    t.proc.context = t.proc.newTab;
    t.context = t.proc.newTab;
    t.proc.newTab = null;
    await t.proc.command("browsingContext.activate", { context: t.context }).catch(() => undefined);
    await settle(t);
    return readOut(t, 0, preview);
  }
  if (t.proc.navigations !== b.navigations) {
    const loadDeadline = Date.now() + NAV_LOAD_MAX_MS;
    while (Date.now() < loadDeadline && t.proc.loads === b.loads && t.proc.alive) await sleep(150);
  }
  await settle(t);
  const page = await pageInfo(t);
  let sameDoc = page.url === b.url;
  if (sameDoc) {
    try {
      const v = await evaluate(t, MARK_CHECK_FN, [{ type: "string", value: b.mark }]);
      sameDoc = isRecord(v) && v.type === "boolean" && v.value === true;
    } catch {
      sameDoc = false;
    }
  }
  if (!sameDoc) return readOut(t, 0, preview);
  return finish(t, `Hecho. Página: ${page.title} (${page.url}). Usa read para ver los cambios.`, preview, page);
}

/** Numera la página y devuelve el sharedId del elemento [ref]. */
async function locate(t: Target, ref: number): Promise<string> {
  const v = await evaluate(t, LOCATE_FN, [{ type: "number", value: ref }], "root");
  const id = remoteSharedId(v);
  if (!id) {
    throw new BrowserError("ref_not_found", 409, `El elemento [${ref}] ya no existe: vuelve a leer la página con read.`);
  }
  return id;
}

async function pressKeys(t: Target, actions: KeyAction[]): Promise<void> {
  await t.proc.command("input.performActions", {
    context: t.context,
    actions: [{ type: "key", id: "keyboard", actions }],
  });
}

function keyPress(value: string): KeyAction[] {
  return [
    { type: "keyDown", value },
    { type: "keyUp", value },
  ];
}

/** Click con el puntero en el centro del elemento; si el puntero no llega, click por DOM. */
async function clickElement(t: Target, sharedId: string): Promise<void> {
  try {
    await t.proc.command("input.performActions", {
      context: t.context,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", x: 0, y: 0, origin: { type: "element", element: { sharedId } } },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ],
    });
  } catch (err) {
    if (!(err instanceof BidiProtocolError)) throw err;
    await evaluate(t, CLICK_FN, [{ sharedId }]);
  }
}

/** Escribe el texto reemplazando el contenido del campo (Ctrl+A, Retroceso y luego las teclas). */
async function replaceText(t: Target, text: string, multiline: boolean): Promise<void> {
  await pressKeys(t, [
    { type: "keyDown", value: CTRL_KEY },
    { type: "keyDown", value: "a" },
    { type: "keyUp", value: "a" },
    { type: "keyUp", value: CTRL_KEY },
  ]);
  await pressKeys(t, keyPress(KEY_VALUES.Backspace));
  // Los saltos de línea solo son Intro en campos de varias líneas; en uno de una línea serían un espacio.
  const chars = Array.from(text.replace(/\r\n?/g, "\n"), (c) =>
    c === "\n" ? (multiline ? KEY_VALUES.Enter : " ") : c,
  );
  for (let i = 0; i < chars.length; i += TYPE_CHUNK_CHARS) {
    const actions: KeyAction[] = [];
    for (const c of chars.slice(i, i + TYPE_CHUNK_CHARS)) {
      actions.push({ type: "keyDown", value: c }, { type: "keyUp", value: c });
    }
    await pressKeys(t, actions);
  }
}

type Probe =
  | { kind: "password" }
  | { kind: "select"; chosen?: string; options: string[] }
  | { kind: "other"; multiline: boolean };

function parseProbe(v: unknown): Probe {
  let obj: unknown;
  try {
    obj = JSON.parse(remoteString(v) ?? "");
  } catch {
    obj = undefined;
  }
  if (!isRecord(obj)) throw new BidiProtocolError("sonda", "Respuesta no válida de la página.");
  if (obj.kind === "password") return { kind: "password" };
  if (obj.kind === "select") {
    const options = Array.isArray(obj.options) ? obj.options.filter((o): o is string => typeof o === "string") : [];
    return { kind: "select", chosen: typeof obj.chosen === "string" ? obj.chosen : undefined, options };
  }
  return { kind: "other", multiline: obj.multiline === true };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Acciones

async function openUrl(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const url = req.url ?? "";
  try {
    await t.proc.command(
      "browsingContext.navigate",
      { context: t.context, url, wait: "complete" },
      NAVIGATE_TIMEOUT_MS,
    );
  } catch (err) {
    if (err instanceof BidiProtocolError) {
      const reason = clip(err.message || err.code, 200);
      return finish(t, `No pude abrir ${url}: ${reason}.`, req.preview);
    }
    // Tiempo agotado: se lee lo que haya cargado.
    if (!(err instanceof BidiTimeout)) throw err;
  }
  return readOut(t, 0, req.preview);
}

async function clickRef(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const ref = req.ref ?? 0;
  const sharedId = await locate(t, ref);
  const b = await before(t);
  await clickElement(t, sharedId);
  return afterInteraction(t, b, req.preview);
}

async function typeInto(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const ref = req.ref ?? 0;
  const text = req.text ?? "";
  const sharedId = await locate(t, ref);
  const probe = parseProbe(await evaluate(t, INSPECT_FN, [{ sharedId }, { type: "string", value: text }]));
  if (probe.kind === "password" && req.secret !== "password") {
    throw new BrowserError(
      "password_field",
      409,
      "Es un campo de contraseña: Lemo no escribe aquí contraseñas que conozca el modelo. Pide los datos al usuario con " +
        "secure_form y escribe aquí el marcador de la contraseña, o usa handoff para que inicie sesión él.",
    );
  }
  if (req.secret === "password" && probe.kind !== "password") {
    throw badRequest(`Ese marcador es una contraseña y [${ref}] no es un campo de contraseña: busca el campo de contraseña de la página.`);
  }
  if (probe.kind === "select") {
    if (probe.chosen === undefined) {
      const list = probe.options.length > 0 ? probe.options.join(" | ") : "(ninguna)";
      const what = req.secret ? "ese valor" : `«${clip(text, 80)}»`;
      throw badRequest(`No hay ninguna opción que contenga ${what}. Opciones: ${list}.`);
    }
    return finish(t, `Elegí «${probe.chosen}» en [${ref}].`, req.preview);
  }
  await clickElement(t, sharedId);
  await replaceText(t, text, probe.kind === "other" && probe.multiline);
  if (!req.submit) return finish(t, `Escrito en [${ref}].`, req.preview);
  const b = await before(t);
  await pressKeys(t, keyPress(KEY_VALUES.Enter));
  return afterInteraction(t, b, req.preview);
}

async function pressKey(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const key = req.key;
  if (!key) throw badRequest("Falta la tecla («key»).");
  const b = await before(t);
  await pressKeys(t, keyPress(KEY_VALUES[key]));
  return afterInteraction(t, b, req.preview);
}

async function scrollPage(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const down = req.direction !== "up";
  const [before, after] = remoteNumbers(await evaluate(t, SCROLL_FN, [{ type: "boolean", value: down }]));
  let text: string;
  if (before === after) {
    text = down ? "Ya estaba al final de la página." : "Ya estaba al principio de la página.";
  } else {
    text = down ? "Bajé la página." : "Subí la página.";
  }
  return finish(t, text, req.preview);
}

async function travel(t: Target, delta: -1 | 1, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  try {
    await t.proc.command("browsingContext.traverseHistory", { context: t.context, delta }, NAVIGATE_TIMEOUT_MS);
  } catch (err) {
    // Sin historial en esa dirección, Firefox responde con error: es una respuesta normal para el modelo.
    if (!(err instanceof BidiProtocolError)) throw err;
    return finish(t, delta < 0 ? "No hay página anterior." : "No hay página siguiente.", req.preview);
  }
  await settle(t);
  return readOut(t, 0, req.preview);
}

/** Pestañas de nivel superior, en el orden de browsingContext.getTree (ese orden es la numeración). */
async function topLevelTabs(proc: FirefoxProcess): Promise<string[]> {
  const tree = await proc.command("browsingContext.getTree", { maxDepth: 0 });
  const list: unknown = isRecord(tree) ? tree.contexts : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((c) =>
    isRecord(c) && typeof c.context === "string" && c.parent == null ? [c.context] : [],
  );
}

/** Pone una pestaña delante y la hace la actual de Lemo. */
async function focusTab(t: Target, id: string): Promise<void> {
  t.proc.context = id;
  t.context = id;
  await t.proc.command("browsingContext.activate", { context: id }).catch(() => undefined);
}

async function listTabs(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const ids = await topLevelTabs(t.proc);
  const lines: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] ?? "";
    let url = "";
    let title = "";
    try {
      const v = remoteStrings(await evaluate({ proc: t.proc, context: id }, PAGE_INFO_FN, []));
      url = v[0] ?? "";
      title = collapse(v[1] ?? "");
    } catch {
      // Una pestaña que no responde se lista sin datos.
    }
    const mark = id === t.context ? " (actual)" : "";
    lines.push(`[${i + 1}] ${title || "(sin título)"} — ${url}${mark}`);
  }
  if (lines.length === 0) return finish(t, "No hay pestañas abiertas.", req.preview);
  return finish(t, lines.join("\n"), req.preview);
}

async function newTab(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const count = (await topLevelTabs(t.proc)).length;
  if (count >= BROWSER_MAX_TABS) {
    throw badRequest(`Ya hay ${BROWSER_MAX_TABS} pestañas abiertas: cierra una con close_tab antes de abrir otra.`);
  }
  const created = await t.proc.command("browsingContext.create", { type: "tab" }, CMD_TIMEOUT_MS);
  const id = isRecord(created) && typeof created.context === "string" ? created.context : undefined;
  if (!id) throw unavailable("Firefox no pudo abrir una pestaña nueva.");
  // La pestaña es nuestra: su evento de creación no es un enlace que haya que seguir.
  t.proc.newTab = null;
  await focusTab(t, id);
  return openUrl(t, req);
}

async function switchTab(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const n = req.tab ?? 0;
  const id = (await topLevelTabs(t.proc))[n - 1];
  if (!id) throw badRequest(`No hay una pestaña [${n}]. Mira la lista con tabs.`);
  await focusTab(t, id);
  return readOut(t, 0, req.preview);
}

async function closeTab(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  const ids = await topLevelTabs(t.proc);
  if (ids.length <= 1) throw badRequest("No cierro la última pestaña: Firefox debe quedarse con una.");
  const current = ids.indexOf(t.context);
  const idx = req.tab !== undefined ? req.tab - 1 : current >= 0 ? current : 0;
  const target = ids[idx];
  if (target === undefined) throw badRequest(`No hay una pestaña [${req.tab ?? 0}]. Mira la lista con tabs.`);
  await t.proc.command("browsingContext.close", { context: target, promptUnload: false }, CMD_TIMEOUT_MS);
  if (target !== t.context) return finish(t, `Cerré la pestaña [${idx + 1}].`, req.preview);
  // Se cerró la actual: pasa a la anterior (o a la siguiente si era la primera) y se lee.
  const next = idx > 0 ? ids[idx - 1] : ids[idx + 1];
  if (next === undefined) throw unavailable(CLOSED_MESSAGE);
  await focusTab(t, next);
  return readOut(t, 0, req.preview);
}

/** Cookies del navegador para la descarga: las de la pestaña; si Firefox no las da, ninguna. */
async function readCookies(t: Target): Promise<BrowserCookie[]> {
  try {
    return cookiesFromBidi(await t.proc.command("storage.getCookies", { partition: { type: "context", context: t.context } }));
  } catch {
    try {
      return cookiesFromBidi(await t.proc.command("storage.getCookies", {}));
    } catch {
      return [];
    }
  }
}

/**
 * Descarga el archivo de un enlace (ref) o de una dirección (url) con Node, como lo haría el navegador:
 * mismas cookies (de la pestaña), agente de usuario de Firefox y Referer la página actual.
 */
async function downloadFile(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  let href = req.url ?? "";
  if (req.ref !== undefined) {
    const sharedId = await locate(t, req.ref);
    href = remoteString(await evaluate(t, HREF_FN, [{ sharedId }])) ?? "";
    if (!href) throw badRequest(`El elemento [${req.ref}] no es un enlace: indícalo con su dirección («url»).`);
  }
  const source = new URL(parseUrl(href, "Falta la dirección («url») del archivo."));
  const page = await pageInfo(t);
  const userAgent = remoteString(await evaluate(t, USER_AGENT_FN, [])) ?? FALLBACK_USER_AGENT;
  const cookies = await readCookies(t);
  let file: DownloadedFile;
  try {
    file = await downloadToFolder({
      url: source,
      referer: /^https?:\/\//i.test(page.url) ? page.url : undefined,
      userAgent,
      cookies,
      dir: browserDownloadDir(),
    });
  } catch (err) {
    if (err instanceof DownloadError) throw new BrowserError("download_failed", 502, err.message);
    throw err;
  }
  const out = await finish(t, `Descarga lista: ${file.name}.`, req.preview, page);
  out.downloads = [file];
  return out;
}

async function perform(t: Target, req: BrowserActionRequest): Promise<BrowserActionResponse> {
  switch (req.action) {
    case "download":
      return downloadFile(t, req);
    case "tabs":
      return listTabs(t, req);
    case "new_tab":
      return newTab(t, req);
    case "switch_tab":
      return switchTab(t, req);
    case "close_tab":
      return closeTab(t, req);
    case "open":
      return openUrl(t, req);
    case "read":
      return readOut(t, req.offset ?? 0, req.preview);
    case "click":
      return clickRef(t, req);
    case "type":
      return typeInto(t, req);
    case "key":
      return pressKey(t, req);
    case "scroll":
      return scrollPage(t, req);
    case "back":
      return travel(t, -1, req);
    case "forward":
      return travel(t, 1, req);
  }
}

// ---------------------------------------------------------------------------
// Controlador

export interface HostBrowserOptions {
  paths: HostPaths;
  log: (msg: string) => void;
}

/** Dueño del Firefox del host: abre, reutiliza, cierra por inactividad y serializa las acciones. */
export class HostBrowser {
  private readonly queue = new SerialQueue();
  private proc: FirefoxProcess | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Acciones en curso o esperando turno: mientras haya, no se cierra por inactividad. */
  private pending = 0;
  private disposed = false;

  constructor(private readonly opts: HostBrowserOptions) {}

  /** Lanza screen_disabled si la pantalla no está activada en config.json. */
  assertEnabled(): ScreenSettings {
    const settings = readScreenSettings(this.opts.paths);
    if (!settings.enabled) {
      throw new BrowserError(
        "screen_disabled",
        403,
        "La pantalla del host está desactivada: actívala con «lemo-host screen on».",
      );
    }
    return settings;
  }

  action(req: BrowserActionRequest): Promise<BrowserActionResponse> {
    this.pending += 1;
    this.clearIdle();
    return this.queue
      .run(async () => {
        if (this.disposed) throw unavailable("El navegador del host se ha parado.");
        const settings = this.assertEnabled();
        return this.run(settings, req);
      })
      .finally(() => {
        this.pending -= 1;
        this.armIdle();
      });
  }

  dispose(): void {
    this.disposed = true;
    this.clearIdle();
    this.retire("Navegador: Firefox cerrado.");
  }

  private async run(settings: ScreenSettings, req: BrowserActionRequest): Promise<BrowserActionResponse> {
    try {
      const proc = await this.ensure(settings);
      const t: Target = { proc, context: await contextOf(proc) };
      return await perform(t, req);
    } catch (err) {
      if (err instanceof BidiTimeout) {
        // Firefox no contesta: se cierra para que la siguiente acción lo abra de nuevo.
        this.retire("Navegador: Firefox no responde; lo cierro.");
        throw unavailable("Firefox no responde.");
      }
      if (err instanceof BidiProtocolError) {
        this.opts.log(`Navegador: error de Firefox (${err.code}).`);
        throw unavailable("Firefox no pudo completar la acción.");
      }
      throw err;
    }
  }

  private async ensure(settings: ScreenSettings): Promise<FirefoxProcess> {
    if (this.proc) return this.proc;
    const proc = await this.launch(settings);
    this.proc = proc;
    this.opts.log("Navegador: Firefox abierto.");
    return proc;
  }

  private async launch(settings: ScreenSettings): Promise<FirefoxProcess> {
    const bin = findFirefox();
    if (!bin) throw unavailable("No encuentro Firefox en el host (instala firefox-esr).");
    const profile = join(this.opts.paths.home, "browser", "profile");
    ensureDir(profile);
    await writeFileAtomic(join(profile, "user.js"), userJs(browserDownloadDir()));
    const started = await startFirefox(bin, profile, x11Env(settings));
    let ws: WebSocket;
    try {
      ws = await openSocket(`${started.wsUrl.replace(/\/+$/, "")}/session`);
    } catch {
      started.child.kill("SIGKILL");
      throw unavailable(LAUNCH_FAILED);
    }
    const proc: FirefoxProcess = new FirefoxProcess(started.child, ws, () => this.onProcessDied(proc));
    try {
      await proc.command("session.new", { capabilities: {} }, CMD_TIMEOUT_MS);
      await proc.command(
        "session.subscribe",
        {
          events: [
            "browsingContext.contextDestroyed",
            "browsingContext.contextCreated",
            "browsingContext.navigationStarted",
            "browsingContext.load",
          ],
        },
        CMD_TIMEOUT_MS,
      );
    } catch {
      proc.kill();
      throw unavailable(LAUNCH_FAILED);
    }
    return proc;
  }

  /** La ventana se cerró (o Firefox murió): la siguiente acción lo abrirá de nuevo. */
  private onProcessDied(proc: FirefoxProcess): void {
    if (this.proc !== proc) return;
    this.proc = null;
    this.clearIdle();
    this.opts.log("Navegador: Firefox cerrado.");
  }

  /** Quita la instancia actual y la cierra. Si estaba abierta, deja el mensaje en el registro. */
  private retire(message: string): void {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    proc.kill();
    this.opts.log(message);
  }

  private armIdle(): void {
    this.clearIdle();
    if (this.disposed || !this.proc) return;
    this.idleTimer = setTimeout(() => this.onIdle(), BROWSER_IDLE_MS);
  }

  private onIdle(): void {
    this.idleTimer = null;
    if (this.pending > 0) return;
    this.retire("Navegador: Firefox cerrado por inactividad.");
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
