import { stableFrame } from "./live";
// Computer use: screen capture and mouse/keyboard input. Input is delegated to a helper that
// speaks a line-based JSON protocol: native/input-host (Rust, lemo-input.exe) when it is built,
// otherwise resources/input-host.ps1 (PowerShell + SendInput).

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { app, desktopCapturer, nativeImage, screen, type NativeImage } from "electron";
import { parseCombo, type KeyCode } from "./keys";
import {
  READ_ONLY_ACTIONS,
  type AfterInputShot,
  type BatchProbe,
  type BatchStart,
  type BatchWait,
  type ComputerHooks,
  type ExecuteOptions,
  type IComputer,
  type ToolOutput,
  type ToolOutputBlock,
} from "./types";

/** Long side of the screenshots returned to the model, in pixels. */
const MAX_SHOT_SIDE = 1366;
const JPEG_QUALITY = 80;
const HOST_TIMEOUT_MS = 15_000;
/** Pause after each input action so the UI can settle, unless the caller waits by itself (ExecuteOptions.noPause). */
const SETTLE_MS = 120;
/**
 * Espera nativa tras una acción: al menos SETTLE_MIN_MS, por si la app tarda en reaccionar, y como mucho
 * SETTLE_MAX_MS si la pantalla sigue cambiando (animaciones, juegos).
 */
const SETTLE_MIN_MS = 250;
const SETTLE_MAX_MS = 1500;
const CLICK_GAP_MS = 60;
const KEY_REPEAT_GAP_MS = 30;
const DRAG_STEPS = 12;
const DRAG_STEP_MS = 15;
const WHEEL_DELTA = 120;
const DEFAULT_SCROLL_AMOUNT = 3;
const MAX_SCROLL_AMOUNT = 100;
const MAX_REPEAT = 100;
const MAX_HOLD_OR_WAIT_S = 300;
const TYPE_CHUNK_CHARS = 50;
/** Desde esta longitud, `type` pega el texto desde el portapapeles en vez de escribirlo letra a letra. */
const PASTE_MIN_CHARS = 40;
const LABEL_MAX_CHARS = 30;

const ACTIONS: ReadonlySet<string> = new Set([
  "screenshot",
  "zoom",
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "mouse_move",
  "left_mouse_down",
  "left_mouse_up",
  "cursor_position",
  "scroll",
  "type",
  "key",
  "hold_key",
  "wait",
]);

const SHIFT_VKS = [0x10, 0xa0, 0xa1];
const CTRL_VKS = [0x11, 0xa2, 0xa3];
const ALT_VKS = [0x12, 0xa4, 0xa5];

const SCROLL_LABELS = new Map<string, string>([
  ["up", "arriba"],
  ["down", "abajo"],
  ["left", "la izquierda"],
  ["right", "la derecha"],
]);

type Button = "left" | "right" | "middle";

/** Screen geometry: physical pixels of the primary display and the screenshot size derived from them. */
interface Geometry {
  physW: number;
  physH: number;
  shotW: number;
  shotH: number;
}

interface HostReply {
  id: number;
  ok: boolean;
  error?: string;
  [field: string]: unknown;
}

interface PendingRequest {
  resolve: (reply: HostReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, max: number): number {
  return Math.min(Math.max(Math.round(v), 0), max);
}

function currentGeometry(): Geometry {
  const display = screen.getPrimaryDisplay();
  const physW = Math.round(display.bounds.width * display.scaleFactor);
  const physH = Math.round(display.bounds.height * display.scaleFactor);
  const scale = Math.min(1, MAX_SHOT_SIDE / Math.max(physW, physH));
  return {
    physW,
    physH,
    shotW: Math.round(physW * scale),
    shotH: Math.round(physH * scale),
  };
}

function imageBlock(data: string): ToolOutputBlock {
  return { type: "image", source: { type: "base64", media_type: "image/jpeg", data } };
}

function coordField(input: Record<string, unknown>, key: string): [number, number] | undefined {
  const v = input[key];
  if (Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1])) {
    return [v[0], v[1]];
  }
  return undefined;
}

function requireCoord(input: Record<string, unknown>, key: string): [number, number] {
  const c = coordField(input, key);
  if (!c) {
    throw new Error(`Coordenadas inválidas en "${key}": se esperan [x, y]`);
  }
  return c;
}

function numField(input: Record<string, unknown>, key: string): number | undefined {
  const v = input[key];
  return isNum(v) ? v : undefined;
}

function textField(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === "string" ? v : undefined;
}

/** Optional modifier/combo text; blank means "no keys". */
function comboField(input: Record<string, unknown>): string | undefined {
  const t = textField(input, "text");
  return t && t.trim() ? t : undefined;
}

function requireText(input: Record<string, unknown>, key: string): string {
  const t = textField(input, key);
  if (t === undefined) {
    throw new Error(`Falta el parámetro "${key}"`);
  }
  return t;
}

function seconds(input: Record<string, unknown>, key: string): number {
  const v = numField(input, key);
  if (v === undefined || v < 0) {
    throw new Error(`Duración inválida en "${key}": se esperan segundos >= 0`);
  }
  return Math.min(v, MAX_HOLD_OR_WAIT_S);
}

function intField(
  input: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const v = numField(input, key);
  if (v === undefined) {
    return fallback;
  }
  return Math.min(Math.max(Math.round(v), min), max);
}

/** Human-readable combo for the UI: "ctrl+s" -> "Ctrl+S". */
function prettyCombo(text: string): string {
  const label = text
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("+");
  return label || "tecla";
}

function truncateLabel(text: string): string {
  return text.length > LABEL_MAX_CHARS ? `${text.slice(0, LABEL_MAX_CHARS)}…` : text;
}

interface HostCommand {
  file: string;
  args: string[];
  /** true = lemo-input.exe (Rust), que además acepta `frame` con región para el zoom. */
  native: boolean;
}

/**
 * Helper de entrada: el nativo en Rust (lemo-input.exe) si está, si no input-host.ps1.
 * Mismo protocolo en ambos. LEMO_INPUT_HOST=ps fuerza PowerShell.
 */
function resolveHostCommand(): HostCommand {
  const base = app.isPackaged ? process.resourcesPath : app.getAppPath();
  const exe = app.isPackaged
    ? path.join(base, "lemo-input.exe")
    : path.join(base, "native", "input-host", "target", "release", "lemo-input.exe");
  if (process.env.LEMO_INPUT_HOST !== "ps" && existsSync(exe)) {
    return { file: exe, args: [], native: true };
  }
  const script = app.isPackaged ? path.join(base, "input-host.ps1") : path.join(base, "resources", "input-host.ps1");
  return {
    file: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    native: false,
  };
}

/** Owns the input helper process: lazy start, JSON line protocol, per-request timeout. */
class InputHost {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private readonly command: HostCommand) {}

  get native(): boolean {
    return this.command.native;
  }

  request(cmd: Record<string, unknown>): Promise<HostReply> {
    const proc = this.ensureStarted();
    const id = this.nextId++;
    return new Promise<HostReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settle(id)?.reject(new Error("El asistente de entrada no respondió a tiempo"));
        // A hung helper may still process queued input later; restart it on the next command.
        proc.kill();
      }, HOST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`, (err) => {
        if (err) {
          this.settle(id)?.reject(err);
        }
      });
    });
  }

  dispose(): void {
    const proc = this.proc;
    if (!proc) {
      return;
    }
    this.onExit(proc, new Error("El asistente de entrada se cerró"));
    proc.kill();
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.proc) {
      return this.proc;
    }
    const proc = spawn(this.command.file, this.command.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.proc = proc;
    this.buffer = "";

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => this.onData(proc, chunk));
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => console.error("[input-host]", chunk.trimEnd()));
    proc.stdin.on("error", (err: Error) => console.error("[input-host] stdin:", err.message));
    proc.on("error", (err: Error) => this.onExit(proc, err));
    proc.on("exit", (code: number | null) =>
      this.onExit(proc, new Error(`El asistente de entrada se cerró (código ${code ?? "desconocido"})`)),
    );
    return proc;
  }

  private onExit(proc: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.proc !== proc) {
      return;
    }
    this.proc = null;
    this.buffer = "";
    const waiting = [...this.pending.keys()];
    for (const id of waiting) {
      this.settle(id)?.reject(error);
    }
  }

  private onData(proc: ChildProcessWithoutNullStreams, chunk: string): void {
    if (this.proc !== proc) {
      return;
    }
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        this.handleLine(line);
      }
      newline = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      console.error("[input-host] salida no válida");
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const reply = parsed as HostReply;
    const pending = this.settle(reply.id);
    if (!pending) {
      return;
    }
    if (reply.ok === true) {
      pending.resolve(reply);
    } else {
      pending.reject(new Error(typeof reply.error === "string" ? reply.error : "Error del asistente de entrada"));
    }
  }

  /** Removes a pending request and clears its timer; returns it, or undefined if already settled. */
  private settle(id: number): PendingRequest | undefined {
    const pending = this.pending.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
    }
    return pending;
  }
}

export class Computer implements IComputer {
  private readonly hooks: ComputerHooks;
  private readonly host: InputHost;
  /** Geometry of the last screenshot; used to map screenshot coordinates to physical pixels. */
  private geom: Geometry | null = null;

  constructor(hooks: ComputerHooks = {}) {
    this.hooks = hooks;
    this.host = new InputHost(resolveHostCommand());
  }

  async afterInput(signal: AbortSignal): Promise<AfterInputShot> {
    const g = currentGeometry();
    const display = screen.getPrimaryDisplay().id;
    if (this.host.native) {
      // El helper compara huellas pequeñas hasta que la pantalla se queda quieta y solo codifica la captura final.
      try {
        const reply = await this.host.request({
          cmd: "settle", w: g.physW, h: g.physH, width: g.shotW, height: g.shotH,
          min_ms: SETTLE_MIN_MS, max_ms: SETTLE_MAX_MS,
        });
        signal.throwIfAborted();
        if (typeof reply.jpeg === "string" && screen.getPrimaryDisplay().id === display) {
          this.geom = g;
          return {
            data: reply.jpeg, mediaType: "image/jpeg", width: g.shotW, height: g.shotH,
            still: reply.stable === false, unchanged: reply.unchanged === true,
          };
        }
      } catch (err) {
        signal.throwIfAborted();
        console.error("[computer] settle nativo falló, uso la espera anterior:", err);
      }
    }
    let data = "";
    try {
      await stableFrame(async () => {
        const reply = await this.host.request({ cmd: "frame", w: g.physW, h: g.physH, width: g.shotW, height: g.shotH });
        if (typeof reply.jpeg !== "string") throw Error("Sin imagen");
        data = reply.jpeg;
        const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
        if (image.isEmpty()) throw Error("Imagen vacía");
        return image;
      }, signal);
    } catch {
      signal.throwIfAborted();
      return this.screenshot();
    }
    signal.throwIfAborted();
    if (screen.getPrimaryDisplay().id !== display) return this.screenshot();
    this.geom = g;
    return { data, mediaType: "image/jpeg" as const, width: g.shotW, height: g.shotH };
  }

  async screenshot(): Promise<{ data: string; mediaType: "image/jpeg" | "image/png"; width: number; height: number }> {
    const g = currentGeometry();
    if (this.host.native) {
      // El helper nativo captura y escala en GDI (~40 ms frente a ~600 ms de desktopCapturer).
      try {
        const reply = await this.host.request({ cmd: "frame", w: g.physW, h: g.physH, width: g.shotW, height: g.shotH });
        if (typeof reply.jpeg === "string") {
          this.geom = g;
          return { data: reply.jpeg, mediaType: "image/jpeg", width: g.shotW, height: g.shotH };
        }
      } catch (err) {
        console.error("[computer] captura nativa falló, uso desktopCapturer:", err);
      }
    }
    const image = await this.capture(g.shotW, g.shotH);
    this.geom = g;
    return {
      data: image.toJPEG(JPEG_QUALITY).toString("base64"),
      mediaType: "image/jpeg",
      width: g.shotW,
      height: g.shotH,
    };
  }

  async beginBatch(points: Array<[number, number]>, signal: AbortSignal): Promise<BatchStart | undefined> {
    if (!this.host.native) return undefined;
    // La ventana de Lemo se aparta antes: si no, podría ser ella la que está bajo el destino.
    await this.hooks.beforeAction?.();
    try {
      const g = this.geometry();
      const reply = await this.host.request({ cmd: "begin", w: g.physW, h: g.physH, width: g.shotW, height: g.shotH, points });
      signal.throwIfAborted();
      if (typeof reply.front !== "string" || !Array.isArray(reply.under)) return undefined;
      return { front: reply.front, under: reply.under.map(String) };
    } catch (err) {
      signal.throwIfAborted();
      console.error("[computer] no se pudo vigilar el lote de acciones:", err);
      return undefined;
    } finally {
      await this.hooks.afterAction?.();
    }
  }

  async probe(point: [number, number] | undefined, wait: BatchWait, signal: AbortSignal): Promise<BatchProbe> {
    await this.hooks.beforeAction?.();
    try {
      const reply = await this.host.request({
        cmd: "probe", min_ms: wait.min, quiet_ms: wait.quiet, max_ms: wait.max,
        ...(point ? { x: point[0], y: point[1] } : {}),
      });
      signal.throwIfAborted();
      return {
        front: String(reply.front ?? ""),
        screen: Number(reply.screen ?? 1),
        ...(point ? { under: String(reply.under ?? ""), target: Number(reply.target ?? 1) } : {}),
      };
    } finally {
      await this.hooks.afterAction?.();
    }
  }

  async execute(name: string, input: Record<string, unknown>, options: ExecuteOptions = {}): Promise<ToolOutput> {
    if (!ACTIONS.has(name)) {
      throw new Error(`Acción no soportada: ${name}`);
    }
    if (READ_ONLY_ACTIONS.has(name)) {
      return this.dispatch(name, input);
    }
    await this.hooks.beforeAction?.();
    try {
      if (!options.batched) await this.markBefore(name);
      const output = await this.dispatch(name, input);
      // El helper nativo espera midiendo la pantalla (afterInput y probe); el de PowerShell necesita la pausa fija.
      if (!options.noPause || !this.host.native) await sleep(SETTLE_MS);
      return output;
    } finally {
      await this.hooks.afterAction?.();
    }
  }

  describe(name: string, input: Record<string, unknown>): string {
    const at = (c: [number, number] | undefined, fallback: string): string =>
      c ? `(${Math.round(c[0])}, ${Math.round(c[1])})` : fallback;
    const text = textField(input, "text") ?? "";
    const repeat = numField(input, "repeat") ?? 1;
    const repeatSuffix = repeat > 1 ? ` ${Math.round(repeat)} veces` : "";
    const duration = Math.min(numField(input, "duration") ?? 0, MAX_HOLD_OR_WAIT_S);

    switch (name) {
      case "screenshot":
        return "Mirando la pantalla";
      case "zoom":
        return "Haciendo zoom";
      case "left_click":
        return `Clic en ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "right_click":
        return `Clic derecho en ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "middle_click":
        return `Clic central en ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "double_click":
        return `Doble clic en ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "triple_click":
        return `Triple clic en ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "left_click_drag": {
        const start = coordField(input, "start_coordinate");
        const end = coordField(input, "coordinate");
        return start && end ? `Arrastrando de ${at(start, "?")} a ${at(end, "?")}` : "Arrastrando el mouse";
      }
      case "mouse_move":
        return `Moviendo el mouse a ${at(coordField(input, "coordinate"), "la posición actual")}`;
      case "left_mouse_down":
        return "Manteniendo presionado el botón izquierdo";
      case "left_mouse_up":
        return "Soltando el botón izquierdo";
      case "cursor_position":
        return "Consultando la posición del cursor";
      case "scroll": {
        const direction = textField(input, "scroll_direction") ?? "";
        return `Desplazando hacia ${SCROLL_LABELS.get(direction) ?? direction}`;
      }
      case "type":
        return `Escribiendo: “${truncateLabel(text.replace(/\s+/g, " "))}”`;
      case "key":
        return `Pulsando ${prettyCombo(text)}${repeatSuffix}`;
      case "hold_key":
        return `Manteniendo ${prettyCombo(text)} durante ${duration} s`;
      case "wait":
        return `Esperando ${duration} s`;
      default:
        return `Acción: ${name}`;
    }
  }

  dispose(): void {
    this.host.dispose();
  }

  /**
   * Huella de la pantalla antes de una acción, para que afterInput sepa si la acción cambió algo y cuánto
   * se mueve la pantalla sola. Mover el mouse no tiene por qué cambiar nada: borra la huella.
   */
  private async markBefore(name: string): Promise<void> {
    if (!this.host.native) {
      return;
    }
    try {
      await this.host.request(name === "mouse_move" ? { cmd: "mark", clear: true } : { cmd: "mark" });
    } catch (err) {
      console.error("[computer] no se pudo marcar la pantalla antes de actuar:", err);
    }
  }

  private async dispatch(name: string, input: Record<string, unknown>): Promise<ToolOutput> {
    switch (name) {
      case "screenshot": {
        const shot = await this.screenshot();
        return [imageBlock(shot.data)];
      }
      case "zoom":
        return [await this.zoom(input)];
      case "cursor_position":
        return this.cursorPosition();
      case "wait":
        await sleep(seconds(input, "duration") * 1000);
        return "OK";
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click":
        await this.click(name, input);
        return "OK";
      case "left_click_drag":
        await this.drag(input);
        return "OK";
      case "mouse_move": {
        const [x, y] = requireCoord(input, "coordinate");
        await this.moveTo(x, y);
        return "OK";
      }
      case "left_mouse_down":
        await this.button("left", "down");
        return "OK";
      case "left_mouse_up":
        await this.button("left", "up");
        return "OK";
      case "scroll":
        await this.scroll(input);
        return "OK";
      case "type":
        await this.typeText(requireText(input, "text"));
        return "OK";
      case "key":
        await this.key(input);
        return "OK";
      case "hold_key": {
        const keys = await this.resolveCombo(requireText(input, "text"));
        const duration = seconds(input, "duration");
        await this.holdKeys(keys, () => sleep(duration * 1000));
        return "OK";
      }
      default:
        throw new Error(`Acción no soportada: ${name}`);
    }
  }

  /** Last screenshot geometry, or the current display geometry if no screenshot was taken yet. */
  private geometry(): Geometry {
    return this.geom ?? currentGeometry();
  }

  /** Captures the primary display at the given size, returning the image resized to exactly that size. */
  private async capture(width: number, height: number): Promise<NativeImage> {
    const display = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width, height },
    });
    if (sources.length === 0) {
      throw new Error("No se pudo capturar la pantalla");
    }
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    let image = source.thumbnail;
    const size = image.getSize();
    if (size.width !== width || size.height !== height) {
      image = image.resize({ width, height });
    }
    return image;
  }

  private async zoom(input: Record<string, unknown>): Promise<ToolOutputBlock> {
    const region = input.region;
    if (!Array.isArray(region) || region.length !== 4 || !region.every(isNum)) {
      throw new Error("Región de zoom inválida: se esperan 4 números [x0, y0, x1, y1]");
    }
    const [x0, y0, x1, y1] = region as number[];
    const g = this.geometry();

    const sx0 = clamp(x0, g.shotW);
    const sy0 = clamp(y0, g.shotH);
    const sx1 = clamp(x1, g.shotW);
    const sy1 = clamp(y1, g.shotH);
    if (sx1 <= sx0 || sy1 <= sy0) {
      throw new Error("La región de zoom está fuera de la pantalla o está vacía");
    }

    const px0 = Math.round((sx0 * g.physW) / g.shotW);
    const py0 = Math.round((sy0 * g.physH) / g.shotH);
    const px1 = Math.round((sx1 * g.physW) / g.shotW);
    const py1 = Math.round((sy1 * g.physH) / g.shotH);

    const rw = Math.max(1, Math.min(px1 - px0, g.physW - px0));
    const rh = Math.max(1, Math.min(py1 - py0, g.physH - py0));

    if (this.host.native) {
      // El helper nativo recorta y escala en GDI: no hace falta capturar la pantalla entera a resolución física.
      const fit = Math.min(g.shotW / rw, g.shotH / rh);
      const width = Math.max(1, Math.round(rw * fit));
      const height = Math.max(1, Math.round(rh * fit));
      try {
        const reply = await this.host.request({ cmd: "frame", w: g.physW, h: g.physH, width, height, x: px0, y: py0, rw, rh });
        if (typeof reply.jpeg === "string") {
          return imageBlock(reply.jpeg);
        }
      } catch (err) {
        console.error("[computer] zoom nativo falló, uso desktopCapturer:", err);
      }
    }

    const full = await this.capture(g.physW, g.physH);
    const cropped = full.crop({ x: px0, y: py0, width: rw, height: rh });

    // Fit within the current screenshot size, keeping the aspect ratio.
    const size = cropped.getSize();
    const scale = Math.min(g.shotW / size.width, g.shotH / size.height);
    const out = cropped.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
    });
    return imageBlock(out.toJPEG(JPEG_QUALITY).toString("base64"));
  }

  private async cursorPosition(): Promise<string> {
    const reply = await this.host.request({ cmd: "cursor" });
    const g = this.geometry();
    const x = Math.round((Number(reply.x) * g.shotW) / g.physW);
    const y = Math.round((Number(reply.y) * g.shotH) / g.physH);
    return `X=${x}, Y=${y}`;
  }

  private async click(name: string, input: Record<string, unknown>): Promise<void> {
    const button: Button = name === "right_click" ? "right" : name === "middle_click" ? "middle" : "left";
    const count = name === "double_click" ? 2 : name === "triple_click" ? 3 : 1;
    const coord = coordField(input, "coordinate");
    if (coord) {
      await this.moveTo(coord[0], coord[1]);
    }
    await this.withKeys(comboField(input), async () => {
      for (let i = 0; i < count; i++) {
        if (i > 0) {
          await sleep(CLICK_GAP_MS);
        }
        await this.button(button, "down");
        await this.button(button, "up");
      }
    });
  }

  private async drag(input: Record<string, unknown>): Promise<void> {
    const [sx, sy] = requireCoord(input, "start_coordinate");
    const [ex, ey] = requireCoord(input, "coordinate");
    await this.withKeys(comboField(input), async () => {
      await this.moveTo(sx, sy);
      await this.button("left", "down");
      try {
        for (let i = 1; i <= DRAG_STEPS; i++) {
          const t = i / DRAG_STEPS;
          await this.moveTo(sx + (ex - sx) * t, sy + (ey - sy) * t);
          await sleep(DRAG_STEP_MS);
        }
      } finally {
        await this.button("left", "up");
      }
    });
  }

  private async scroll(input: Record<string, unknown>): Promise<void> {
    const direction = requireText(input, "scroll_direction");
    const amount = intField(input, "scroll_amount", 1, MAX_SCROLL_AMOUNT, DEFAULT_SCROLL_AMOUNT);
    const delta = amount * WHEEL_DELTA;
    let dx = 0;
    let dy = 0;
    switch (direction) {
      case "up":
        dy = delta;
        break;
      case "down":
        dy = -delta;
        break;
      case "right":
        dx = delta;
        break;
      case "left":
        dx = -delta;
        break;
      default:
        throw new Error(`Dirección de desplazamiento inválida: ${direction}`);
    }
    const coord = coordField(input, "coordinate");
    if (coord) {
      await this.moveTo(coord[0], coord[1]);
    }
    await this.withKeys(comboField(input), async () => {
      await this.host.request({ cmd: "wheel", dx, dy });
    });
  }

  private async key(input: Record<string, unknown>): Promise<void> {
    const keys = await this.resolveCombo(requireText(input, "text"));
    const repeat = intField(input, "repeat", 1, MAX_REPEAT, 1);
    for (let i = 0; i < repeat; i++) {
      if (i > 0) {
        await sleep(KEY_REPEAT_GAP_MS);
      }
      await this.holdKeys(keys, async () => undefined);
    }
  }

  private async typeText(text: string): Promise<void> {
    if (this.host.native && Array.from(text).length >= PASTE_MIN_CHARS) {
      // Texto largo: se pega desde el portapapeles (el helper guarda y restaura lo que había). Los saltos
      // de línea del final se pulsan como Enter, igual que al escribir, por si sirven para enviar.
      const body = text.replace(/[\r\n]+$/, "");
      const enters = (text.slice(body.length).match(/\n/g) ?? []).length;
      try {
        await this.host.request({ cmd: "paste", text: body });
        if (enters > 0) {
          await this.host.request({ cmd: "type", text: "\n".repeat(enters) });
        }
        return;
      } catch (err) {
        console.error("[computer] no se pudo pegar, escribo el texto:", err);
      }
    }
    // Chunk by code point so surrogate pairs are never split across requests.
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i += TYPE_CHUNK_CHARS) {
      await this.host.request({ cmd: "type", text: chars.slice(i, i + TYPE_CHUNK_CHARS).join("") });
    }
  }

  private async moveTo(x: number, y: number): Promise<void> {
    const p = this.toPhysical(x, y);
    await this.host.request({ cmd: "move", x: p.x, y: p.y });
  }

  /** Clamps a screenshot-space point and maps it to physical pixels. */
  private toPhysical(x: number, y: number): { x: number; y: number } {
    const g = this.geometry();
    const sx = clamp(x, g.shotW - 1);
    const sy = clamp(y, g.shotH - 1);
    return {
      x: Math.round((sx * g.physW) / g.shotW),
      y: Math.round((sy * g.physH) / g.shotH),
    };
  }

  private async button(button: Button, action: "down" | "up"): Promise<void> {
    await this.host.request({ cmd: "button", button, action });
  }

  /** Resolves a combo to virtual keys; characters that need Shift/Ctrl/Alt get those modifiers added. */
  private async resolveCombo(text: string): Promise<KeyCode[]> {
    const keys: KeyCode[] = [];
    const held = (group: number[]): boolean => keys.some((k) => group.includes(k.vk));
    for (const spec of parseCombo(text)) {
      if (!("char" in spec)) {
        keys.push({ vk: spec.vk, ext: spec.ext });
        continue;
      }
      const reply = await this.host.request({ cmd: "vkscan", char: spec.char });
      if (reply.shift === true && !held(SHIFT_VKS)) {
        keys.push({ vk: 0x10, ext: false });
      }
      if (reply.ctrl === true && !held(CTRL_VKS)) {
        keys.push({ vk: 0x11, ext: false });
      }
      if (reply.alt === true && !held(ALT_VKS)) {
        keys.push({ vk: 0x12, ext: false });
      }
      keys.push({ vk: Number(reply.vk), ext: false });
    }
    return keys;
  }

  /** Holds the modifiers of `text` (if any) while running `action`. */
  private async withKeys(text: string | undefined, action: () => Promise<void>): Promise<void> {
    if (text === undefined) {
      await action();
      return;
    }
    await this.holdKeys(await this.resolveCombo(text), action);
  }

  /** Presses keys in order, runs `action`, then releases them in reverse order. */
  private async holdKeys(keys: KeyCode[], action: () => Promise<void>): Promise<void> {
    const pressed: KeyCode[] = [];
    try {
      for (const key of keys) {
        await this.sendKey(key, "down");
        pressed.push(key);
      }
      await action();
    } finally {
      for (const key of pressed.reverse()) {
        await this.sendKey(key, "up").catch((err: unknown) => {
          console.error("[computer] no se pudo soltar la tecla:", err);
        });
      }
    }
  }

  private async sendKey(key: KeyCode, action: "down" | "up"): Promise<void> {
    await this.host.request({ cmd: "key", vk: key.vk, ext: key.ext, action });
  }
}
