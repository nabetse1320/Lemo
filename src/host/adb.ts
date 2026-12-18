// Control del teléfono por ADB desde el portátil (como con el cable USB): capturas con screencap,
// toques y teclas con `input`, árbol de la pantalla con uiautomator y apps con monkey. Sirve con el
// teléfono conectado por cable al portátil o por depuración inalámbrica (adb pair / adb connect).
// Lo usa HostPhone cuando el usuario lo enciende (BrainSettingsPatch.phoneAdb). Siempre execFile/spawn
// con arrays de argumentos; nunca registra el texto tecleado ni las capturas.
import { spawn } from "node:child_process";
import type { PhoneAction } from "../shared/host-protocol";

const MAX_SIDE = 1280;
const JPEG_Q = "5";
const SHOT_TIMEOUT_MS = 15_000;
const CMD_TIMEOUT_MS = 15_000;
const UI_TIMEOUT_MS = 20_000;
const STATUS_TTL_MS = 4_000;
const MAX_NODES = 250;
const MAX_CHARS = 15_000;
const UI_FILE = "/data/local/tmp/lemo-ui.xml";

export interface AdbDevice {
  serial: string;
  /** device, unauthorized, offline… */
  state: string;
  model?: string;
}

export interface AdbStatus {
  /** El programa adb está instalado en el portátil. */
  installed: boolean;
  devices: AdbDevice[];
  /** Mensaje en español si algo falta (no instalado, sin autorizar…). */
  message?: string;
}

export interface AdbResult {
  ok: boolean;
  text: string;
  image?: string;
  width?: number;
  height?: number;
  /** El texto tiene caracteres que `input text` no sabe escribir (tildes, ñ, emojis): hace falta la app. */
  needsApp?: boolean;
}

type RunFn = (file: string, args: string[], timeoutMs: number, input?: Buffer) => Promise<Buffer>;

/** Ejecuta un programa y devuelve su salida estándar. Rechaza con el error estándar si falla. */
const runProcess: RunFn = (file, args, timeoutMs, input) =>
  new Promise<Buffer>((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("tardó demasiado"));
    }, timeoutMs);
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > 40 * 1024 * 1024) {
        child.kill("SIGKILL");
        return;
      }
      out.push(b);
    });
    child.stderr.on("data", (b: Buffer) => {
      if (err.length < 50) err.push(b);
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(e.code === "ENOENT" ? Object.assign(new Error("no instalado"), { code: "ENOENT" }) : e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(Buffer.concat(err).toString("utf8").trim().slice(0, 300) || `código ${code}`));
    });
    child.stdin.on("error", () => undefined);
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });

/** Quita tildes y pasa a minúsculas (para buscar apps). */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Nombres frecuentes en español → paquete (o parte de él). */
const APP_ALIASES: Record<string, string> = {
  ajustes: "com.android.settings",
  configuracion: "com.android.settings",
  telefono: "dialer",
  llamadas: "dialer",
  mensajes: "messaging",
  contactos: "contacts",
  camara: "camera",
  fotos: "photos",
  galeria: "gallery",
  calculadora: "calculator",
  reloj: "clock",
  calendario: "calendar",
  correo: "com.google.android.gm",
  gmail: "com.google.android.gm",
  mapas: "maps",
  playstore: "com.android.vending",
  tienda: "com.android.vending",
  archivos: "files",
  musica: "music",
  notas: "notes",
};

/** Ancho y alto de un PNG (cabecera IHDR), o null. */
function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function roleOf(cls: string, clickable: boolean): string {
  const name = cls.split(".").pop() ?? "";
  if (/EditText|AutoComplete/.test(name)) return "campo";
  if (/Switch/.test(name)) return "interruptor";
  if (/CheckBox|RadioButton|ToggleButton/.test(name)) return "casilla";
  if (/Button/.test(name)) return "botón";
  if (/Image/.test(name)) return clickable ? "botón" : "imagen";
  if (/TextView/.test(name)) return clickable ? "botón" : "texto";
  return clickable ? "botón" : "elemento";
}

/** Texto apto para `input text`: solo ASCII imprimible. */
function asciiOnly(text: string): boolean {
  return /^[\x20-\x7e\n]*$/.test(text);
}

/** Argumento de `input text` para el shell del teléfono (espacios como %s y comillas simples). */
function shellText(text: string): string {
  return "'" + text.replace(/%/g, "\\%").replace(/ /g, "%s").replace(/'/g, "'\\''") + "'";
}

export interface AdbBridgeOptions {
  adb?: string;
  ffmpeg?: string;
  /** Solo pruebas. */
  run?: RunFn;
  sleep?: (ms: number) => Promise<void>;
}

export class AdbBridge {
  private readonly adb: string;
  private readonly ffmpeg: string;
  private readonly run: RunFn;
  private readonly sleep: (ms: number) => Promise<void>;
  private cached: { at: number; value: AdbStatus } | null = null;
  /** Tamaño real de la pantalla según la última captura (incluye la rotación). */
  private screen: { serial: string; width: number; height: number } | null = null;

  constructor(opts: AdbBridgeOptions = {}) {
    this.adb = opts.adb ?? "adb";
    this.ffmpeg = opts.ffmpeg ?? "ffmpeg";
    this.run = opts.run ?? runProcess;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Dispositivos que ve adb (se guarda unos segundos). Nunca lanza. */
  async status(fresh = false): Promise<AdbStatus> {
    if (!fresh && this.cached && Date.now() - this.cached.at < STATUS_TTL_MS) return this.cached.value;
    let value: AdbStatus;
    try {
      const out = (await this.run(this.adb, ["devices", "-l"], CMD_TIMEOUT_MS)).toString("utf8");
      const devices: AdbDevice[] = [];
      for (const line of out.split("\n").slice(1)) {
        const m = /^(\S+)\s+(\S+)(.*)$/.exec(line.trim());
        if (!m) continue;
        const model = /model:(\S+)/.exec(m[3])?.[1]?.replace(/_/g, " ");
        devices.push({ serial: m[1], state: m[2], ...(model ? { model } : {}) });
      }
      const ready = devices.some((d) => d.state === "device");
      const unauthorized = devices.some((d) => d.state === "unauthorized");
      value = {
        installed: true,
        devices,
        ...(ready
          ? {}
          : unauthorized
            ? { message: "El teléfono no ha autorizado al portátil: acepta «¿Permitir depuración USB?» en su pantalla." }
            : { message: "No hay ningún teléfono conectado por ADB (cable USB o depuración inalámbrica)." }),
      };
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
      value = {
        installed: !missing,
        devices: [],
        message: missing
          ? "adb no está instalado en el portátil (sudo apt install adb)."
          : `adb no respondió (${err instanceof Error ? err.message : "error"}).`,
      };
    }
    this.cached = { at: Date.now(), value };
    return value;
  }

  /** Serie del teléfono listo, o null. */
  async ready(): Promise<string | null> {
    const s = await this.status();
    return s.devices.find((d) => d.state === "device")?.serial ?? null;
  }

  /** `adb pair host:port code` (depuración inalámbrica, Android 11+). Devuelve el mensaje de adb. */
  async pair(host: string, port: number, code: string): Promise<string> {
    const out = await this.run(this.adb, ["pair", `${host}:${port}`, code], 30_000);
    this.cached = null;
    return out.toString("utf8").trim().slice(0, 300);
  }

  /** `adb connect host:port`. Devuelve el mensaje de adb (o lanza si no conecta). */
  async connect(host: string, port: number): Promise<string> {
    const text = (await this.run(this.adb, ["connect", `${host}:${port}`], 20_000)).toString("utf8").trim();
    this.cached = null;
    if (/failed|cannot|unable|refused/i.test(text)) throw new Error(text.slice(0, 300));
    return text.slice(0, 300);
  }

  private shell(serial: string, args: string[], timeoutMs = CMD_TIMEOUT_MS): Promise<Buffer> {
    return this.run(this.adb, ["-s", serial, "shell", ...args], timeoutMs);
  }

  /** Factor captura → pantalla real. */
  private scale(width: number, height: number): { factor: number; shotW: number; shotH: number } {
    const factor = Math.min(1, MAX_SIDE / Math.max(1, width, height));
    return { factor, shotW: Math.max(1, Math.round(width * factor)), shotH: Math.max(1, Math.round(height * factor)) };
  }

  private async screenSize(serial: string): Promise<{ width: number; height: number }> {
    if (this.screen?.serial === serial) return this.screen;
    const out = (await this.shell(serial, ["wm", "size"])).toString("utf8");
    const m = /Override size:\s*(\d+)x(\d+)/.exec(out) ?? /Physical size:\s*(\d+)x(\d+)/.exec(out);
    if (!m) throw new Error("No pude saber el tamaño de la pantalla del teléfono.");
    return { width: Number(m[1]), height: Number(m[2]) };
  }

  /** Captura en JPEG escalada (lado mayor 1280 px). Sin ffmpeg, PNG a tamaño real. */
  async screenshot(serial: string): Promise<{ data: string; width: number; height: number }> {
    const png = await this.run(this.adb, ["-s", serial, "exec-out", "screencap", "-p"], SHOT_TIMEOUT_MS);
    const size = pngSize(png);
    if (!size) throw new Error("La captura del teléfono no es válida (¿pantalla bloqueada o protegida?).");
    this.screen = { serial, ...size };
    const { shotW, shotH } = this.scale(size.width, size.height);
    try {
      const jpg = await this.run(
        this.ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-f", "png_pipe", "-i", "pipe:0", "-vf", `scale=${shotW}:${shotH}`,
          "-frames:v", "1", "-q:v", JPEG_Q, "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"],
        SHOT_TIMEOUT_MS,
        png,
      );
      if (jpg.length > 0) return { data: jpg.toString("base64"), width: shotW, height: shotH };
    } catch {
      // Sin ffmpeg: va la captura tal cual (y las coordenadas, a tamaño real).
    }
    this.screen = { serial, width: shotW, height: shotH };
    return { data: png.toString("base64"), width: size.width, height: size.height };
  }

  /** Punto de la captura → píxel real. */
  private async toScreen(serial: string, x: number, y: number): Promise<[number, number]> {
    const s = await this.screenSize(serial);
    const { factor } = this.scale(s.width, s.height);
    return [
      Math.round(Math.min(s.width - 1, Math.max(0, x / factor))),
      Math.round(Math.min(s.height - 1, Math.max(0, y / factor))),
    ];
  }

  /** Árbol de la pantalla con coordenadas de la captura. */
  async uiTree(serial: string): Promise<string> {
    const xml = (await this.shell(serial, ["uiautomator dump " + UI_FILE + " >/dev/null && cat " + UI_FILE], UI_TIMEOUT_MS)).toString("utf8");
    const s = await this.screenSize(serial);
    const { factor, shotW, shotH } = this.scale(s.width, s.height);
    const lines: string[] = [];
    let app = "";
    let total = 0;
    for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
      const attrs: Record<string, string> = {};
      for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
      if (!app && attrs.package) app = attrs.package;
      const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attrs.bounds ?? "");
      if (!b) continue;
      const [l, t, r, bt] = [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])];
      if (r <= l || bt <= t) continue;
      const clickable = attrs.clickable === "true" || attrs["long-clickable"] === "true";
      const editable = /EditText|AutoComplete/.test(attrs.class ?? "");
      const password = attrs.password === "true";
      const text = password ? "(contraseña)" : (attrs.text || attrs["content-desc"] || "").trim();
      if (!text && !clickable && !editable) continue;
      total++;
      if (lines.length >= MAX_NODES || lines.join("\n").length >= MAX_CHARS) continue;
      const cx = Math.round(((l + r) / 2) * factor);
      const cy = Math.round(((t + bt) / 2) * factor);
      const w = Math.round((r - l) * factor);
      const h = Math.round((bt - t) * factor);
      const flags: string[] = [];
      if (clickable) flags.push("tocable");
      if (editable) flags.push("editable");
      if (attrs.focused === "true") flags.push("con foco");
      if (attrs.checkable === "true") flags.push(attrs.checked === "true" ? "marcado" : "sin marcar");
      let line = `- ${roleOf(attrs.class ?? "", clickable)}`;
      if (text) line += ` «${text.replace(/\s+/g, " ").slice(0, 120)}»`;
      line += ` en (${cx},${cy}) ${w}×${h}`;
      if (flags.length) line += ` [${flags.join(", ")}]`;
      lines.push(line);
    }
    let out = `App en pantalla: ${app || "desconocida"}. Captura de ${shotW}×${shotH} px.\n`;
    out += lines.length ? lines.join("\n") : "No hay elementos legibles (puede ser un juego, un vídeo o una pantalla protegida).";
    if (total > lines.length) out += `\n… (${total - lines.length} elementos más)`;
    return out;
  }

  /** Busca el paquete de una app por nombre o paquete. */
  private async findPackage(serial: string, query: string): Promise<string | null> {
    const out = (await this.shell(serial, [
      "cmd", "package", "query-activities", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
    ])).toString("utf8");
    const packages = [...new Set(out.split("\n").map((l) => l.trim().split("/")[0]).filter((p) => /^[\w.]+$/.test(p) && p.includes(".")))];
    const q = query.trim();
    if (packages.includes(q)) return q;
    const f = fold(q);
    if (!f) return null;
    const alias = APP_ALIASES[f];
    const wanted = alias ? [alias, f] : [f];
    for (const w of wanted) {
      const wf = w.includes(".") ? w : fold(w);
      const exact = packages.find((p) => p === w);
      if (exact) return exact;
      const hit = packages.find((p) => p.split(".").some((part) => fold(part) === wf)) ?? packages.find((p) => fold(p).includes(wf));
      if (hit) return hit;
    }
    return null;
  }

  /** Ejecuta una acción. `attach`: captura después (si la acción cambia algo). Nunca lanza. */
  async exec(serial: string, action: PhoneAction, attach: boolean): Promise<AdbResult> {
    try {
      let text = "Hecho.";
      let waitMs = 700;
      switch (action.action) {
        case "screenshot": {
          const shot = await this.screenshot(serial);
          return { ok: true, text: `Captura del teléfono (${shot.width}×${shot.height} px).`, image: shot.data, width: shot.width, height: shot.height };
        }
        case "ui_tree":
          return { ok: true, text: await this.uiTree(serial) };
        case "wait":
          await this.sleep(Math.round((action.seconds ?? 1) * 1000));
          text = "Esperé.";
          waitMs = 0;
          break;
        case "tap": {
          const [x, y] = await this.toScreen(serial, action.x ?? 0, action.y ?? 0);
          await this.shell(serial, ["input", "tap", String(x), String(y)]);
          text = "Toqué la pantalla.";
          break;
        }
        case "long_press": {
          const [x, y] = await this.toScreen(serial, action.x ?? 0, action.y ?? 0);
          const ms = String(Math.round(action.duration_ms ?? 800));
          await this.shell(serial, ["input", "swipe", String(x), String(y), String(x), String(y), ms]);
          text = "Mantuve pulsado.";
          break;
        }
        case "swipe": {
          const [x1, y1] = await this.toScreen(serial, action.x ?? 0, action.y ?? 0);
          const [x2, y2] = await this.toScreen(serial, action.x2 ?? 0, action.y2 ?? 0);
          const ms = String(Math.round(action.duration_ms ?? 350));
          await this.shell(serial, ["input", "swipe", String(x1), String(y1), String(x2), String(y2), ms]);
          text = "Deslicé.";
          break;
        }
        case "type": {
          const value = action.text ?? "";
          if (!asciiOnly(value)) {
            return { ok: false, needsApp: true, text: "Por ADB solo puedo escribir texto sin tildes, ñ ni emojis." };
          }
          const parts = value.split("\n");
          for (let i = 0; i < parts.length; i++) {
            if (parts[i]) await this.shell(serial, ["input", "text", shellText(parts[i])]);
            if (i < parts.length - 1) await this.shell(serial, ["input", "keyevent", "66"]);
          }
          if (action.submit) await this.shell(serial, ["input", "keyevent", "66"]);
          text = action.submit ? "Escribí el texto y lo envié." : "Escribí el texto.";
          break;
        }
        case "key": {
          if (action.key === "notifications") await this.shell(serial, ["cmd", "statusbar", "expand-notifications"]);
          else {
            const code = action.key === "home" ? "3" : action.key === "recents" ? "187" : "4";
            await this.shell(serial, ["input", "keyevent", code]);
          }
          text = "Pulsé la tecla.";
          break;
        }
        case "open_app": {
          const pkg = await this.findPackage(serial, action.app ?? "");
          if (!pkg) return { ok: false, needsApp: true, text: `No encontré la app «${action.app ?? ""}» en el teléfono.` };
          await this.shell(serial, ["monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"]);
          text = `Abrí ${pkg}.`;
          waitMs = 1500;
          break;
        }
      }
      if (!attach || action.action === "wait") return { ok: true, text };
      await this.sleep(waitMs);
      try {
        const shot = await this.screenshot(serial);
        return { ok: true, text, image: shot.data, width: shot.width, height: shot.height };
      } catch {
        return { ok: true, text: `${text} (No pude tomar la captura de después.)` };
      }
    } catch (err) {
      this.cached = null;
      return { ok: false, text: `ADB falló: ${err instanceof Error ? err.message : "error"}.` };
    }
  }
}
