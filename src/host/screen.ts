// Pantalla del host (Fase 3): computer use sobre X11 con xdotool, scrot, xset y ffmpeg.
// Mismas acciones y argumentos que computer.ts (Windows). Nunca se usa un shell: todo son
// execFile con arrays de argumentos. Las acciones se serializan (una a la vez).
import { atspi } from "./atspi";
import { X11Watch, type ScreenWatch } from "./x11-watch";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  SCREEN_MAX_SHOT_SIDE,
  type ScreenActionResponse,
  type ScreenBatchRequest,
  type ScreenBatchResponse,
  type ScreenErrorCode,
  type ScreenInfo,
} from "../shared/host-protocol";
import { ensureDir, SerialQueue } from "./util";
import type { ScreenSettings } from "./setup";

/** Error de la pantalla con código del protocolo (403/409/400) y mensaje en español. */
export class ScreenError extends Error {
  constructor(
    readonly code: ScreenErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScreenError";
  }
}

export function screenErrorStatus(code: ScreenErrorCode): number {
  switch (code) {
    case "screen_disabled":
      return 403;
    case "screen_unavailable":
      return 409;
    default:
      return 400;
  }
}

/** Acciones aceptadas (las de COMPUTER_ACTIONS de computer.ts). */
export const SCREEN_ACTIONS: readonly string[] = [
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
];

/** Acciones que no tocan el mouse ni el teclado: no esperan la pausa posterior. */
const READ_ONLY_ACTIONS: ReadonlySet<string> = new Set(["screenshot", "zoom", "cursor_position", "wait"]);

const MAX_REPEAT = 100;
const MAX_SCROLL_AMOUNT = 100;
const DEFAULT_SCROLL_AMOUNT = 3;
const MAX_HOLD_OR_WAIT_S = 300;
const MAX_KEY_PARTS = 8;
const TYPE_CHUNK_CHARS = 200;
const TYPE_DELAY_MS = 12;
const CLICK_GAP_MS = 60;
const KEY_REPEAT_GAP_MS = 30;
const DRAG_STEPS = 12;
const DRAG_STEP_MS = 15;
const SETTLE_MS = 120;
/** Espera a que la pantalla se asiente tras actuar: como en el PC (computer.ts). SETTLE_BLIND_MS si no se puede medir. */
const SETTLE_MIN_MS = 250;
const SETTLE_QUIET_MS = 150;
const SETTLE_MAX_MS = 2500;
const SETTLE_REACT_MS = 600;
const SETTLE_BLIND_MS = 500;
/** Zona alrededor del destino que se compara, en píxeles de la captura (como native/input-host/src/batch.rs). */
const PROBE_HALF_W = 60;
const PROBE_HALF_H = 14;
/** Pausa tras mover el puntero. No se usa mousemove --sync: se queda esperando un movimiento si ya está en ese punto. */
const MOVE_SETTLE_MS = 20;
const JPEG_QUALITY_SCROT = "70";
const JPEG_QUALITY_FFMPEG = "5";
const X_TIMEOUT_MS = 10_000;
const CAPTURE_TIMEOUT_MS = 20_000;

const SCROLL_BUTTONS: Record<string, string> = { up: "4", down: "5", left: "6", right: "7" };
const CLICK_BUTTONS: Record<string, string> = { left: "1", middle: "2", right: "3" };

export type Point = [number, number];

/** Geometría de la pantalla física y del tamaño de las capturas que se devuelven al modelo. */
export interface Geometry {
  physW: number;
  physH: number;
  shotW: number;
  shotH: number;
}

/** Ejecuta un programa con argumentos (sin shell). Resuelve con stdout y rechaza con el error de Node. */
export type ExecFn = (file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<string>;

export const execFileOnce: ExecFn = (file, args, env, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env, timeout: timeoutMs, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout));
      },
    );
  });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function clamp(v: number, max: number): number {
  return Math.min(Math.max(Math.round(v), 0), max);
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

// ---------------------------------------------------------------------------
// Geometría (funciones puras)

/** Tamaño de las capturas: el lado largo se reduce a SCREEN_MAX_SHOT_SIDE si hace falta. */
export function shotGeometry(physW: number, physH: number, maxSide: number = SCREEN_MAX_SHOT_SIDE): Geometry {
  const scale = Math.min(1, maxSide / Math.max(physW, physH));
  return {
    physW,
    physH,
    shotW: Math.round(physW * scale),
    shotH: Math.round(physH * scale),
  };
}

/** Coordenadas de la captura → píxeles reales (igual que computer.ts: se limita a la captura). */
export function shotToPhysical(g: Geometry, x: number, y: number): Point {
  const sx = clamp(x, g.shotW - 1);
  const sy = clamp(y, g.shotH - 1);
  return [Math.round((sx * g.physW) / g.shotW), Math.round((sy * g.physH) / g.shotH)];
}

/** Píxeles reales → coordenadas de la captura. */
export function physicalToShot(g: Geometry, px: number, py: number): Point {
  return [Math.round((px * g.shotW) / g.physW), Math.round((py * g.shotH) / g.physH)];
}

/** Salida de `xdotool getdisplaygeometry`: "1366 768". */
export function parseDisplayGeometry(stdout: string): { w: number; h: number } | undefined {
  const m = /^\s*(\d+)\s+(\d+)/.exec(stdout);
  if (!m) return undefined;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? { w, h } : undefined;
}

/** Salida de `xdotool getmouselocation --shell`: líneas X=…, Y=…, SCREEN=…, WINDOW=… */
export function parseMouseLocation(stdout: string): Point | undefined {
  const x = /^X=(-?\d+)\s*$/m.exec(stdout);
  const y = /^Y=(-?\d+)\s*$/m.exec(stdout);
  return x && y ? [Number(x[1]), Number(y[1])] : undefined;
}

// ---------------------------------------------------------------------------
// Validación de argumentos (funciones puras)

export type ScrollDirection = "up" | "down" | "left" | "right";

/** Acción validada y normalizada: lo único que usa el ejecutor. */
export interface ScreenAction {
  name: string;
  coordinate?: Point;
  startCoordinate?: Point;
  region?: [number, number, number, number];
  /** Texto a escribir (type). */
  text?: string;
  /** Teclas de key/hold_key, ya separadas: ["ctrl", "s"]. */
  keys?: string[];
  /** Modificadores que se mantienen durante clics, scroll o arrastre. */
  modifiers?: string[];
  scrollDirection?: ScrollDirection;
  scrollAmount: number;
  /** Segundos (hold_key, wait), con tope. */
  duration: number;
  repeat: number;
}

function badRequest(message: string): ScreenError {
  return new ScreenError("bad_request", message);
}

function readPoint(input: Record<string, unknown>, key: string): Point | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1])) return [v[0], v[1]];
  throw badRequest(`Coordenadas inválidas en «${key}»: se esperan [x, y]`);
}

function requirePoint(input: Record<string, unknown>, key: string): Point {
  const p = readPoint(input, key);
  if (!p) throw badRequest(`Falta el parámetro «${key}»`);
  return p;
}

/** Combinación de teclas en formato xdotool ("ctrl+s", "Return", "alt+Tab") → partes. */
export function parseKeyCombo(text: string): string[] {
  const parts = text.split("+").map((p) => p.trim());
  if (parts.length > MAX_KEY_PARTS || parts.some((p) => !/^[A-Za-z0-9_]{1,32}$/.test(p))) {
    throw badRequest("Combinación de teclas no válida (nombres de xdotool separados por «+», p. ej. «ctrl+s»).");
  }
  return parts;
}

/** Modificadores opcionales de clics, scroll y arrastre: vacío = ninguno. */
function optionalModifiers(input: Record<string, unknown>): string[] | undefined {
  const t = input.text;
  if (typeof t !== "string" || t.trim() === "") return undefined;
  return parseKeyCombo(t);
}

function optionalNumber(input: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const v = input[key];
  if (!isNum(v)) return fallback;
  return Math.min(Math.max(Math.round(v), min), max);
}

function seconds(input: Record<string, unknown>): number {
  const v = input.duration;
  if (!isNum(v) || v < 0) throw badRequest("Duración inválida en «duration»: se esperan segundos >= 0");
  return Math.min(v, MAX_HOLD_OR_WAIT_S);
}

/** Valida el nombre y los argumentos de una acción. Lanza ScreenError bad_request si no son válidos. */
export function parseScreenAction(name: unknown, input: unknown): ScreenAction {
  if (typeof name !== "string" || !SCREEN_ACTIONS.includes(name)) {
    throw badRequest(`Acción no soportada: ${typeof name === "string" ? name.slice(0, 40) : "(sin nombre)"}`);
  }
  const args: Record<string, unknown> = typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  const base = {
    name,
    scrollAmount: optionalNumber(args, "scroll_amount", 1, MAX_SCROLL_AMOUNT, DEFAULT_SCROLL_AMOUNT),
    duration: 0,
    repeat: optionalNumber(args, "repeat", 1, MAX_REPEAT, 1),
  };
  const out: ScreenAction = base;

  switch (name) {
    case "zoom": {
      const r = args.region;
      if (!Array.isArray(r) || r.length !== 4 || !r.every(isNum)) {
        throw badRequest("Región de zoom inválida: se esperan 4 números [x0, y0, x1, y1]");
      }
      out.region = [r[0] as number, r[1] as number, r[2] as number, r[3] as number];
      break;
    }
    case "left_click":
    case "right_click":
    case "middle_click":
    case "double_click":
    case "triple_click":
      out.coordinate = readPoint(args, "coordinate");
      out.modifiers = optionalModifiers(args);
      break;
    case "left_click_drag":
      out.startCoordinate = requirePoint(args, "start_coordinate");
      out.coordinate = requirePoint(args, "coordinate");
      out.modifiers = optionalModifiers(args);
      break;
    case "mouse_move":
      out.coordinate = requirePoint(args, "coordinate");
      break;
    case "scroll": {
      const d = args.scroll_direction;
      if (d !== "up" && d !== "down" && d !== "left" && d !== "right") {
        throw badRequest(`Dirección de desplazamiento inválida: ${typeof d === "string" ? d.slice(0, 20) : "(vacía)"}`);
      }
      out.scrollDirection = d;
      out.coordinate = readPoint(args, "coordinate");
      out.modifiers = optionalModifiers(args);
      break;
    }
    case "type":
      if (typeof args.text !== "string") throw badRequest('Falta el parámetro "text"');
      out.text = args.text;
      break;
    case "key":
    case "hold_key": {
      if (typeof args.text !== "string" || args.text.trim() === "") throw badRequest('Falta el parámetro "text" (tecla)');
      out.keys = parseKeyCombo(args.text);
      if (name === "hold_key") out.duration = seconds(args);
      break;
    }
    case "wait":
      out.duration = seconds(args);
      break;
    default:
      break;
  }
  return out;
}

/** Cuerpo de POST /v1/screen/action: { name, input }. */
export function parseActionBody(raw: unknown): { name: unknown; input: unknown; fast: boolean; mark: boolean } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw badRequest("Falta el cuerpo de la acción (se esperan name e input).");
  }
  const obj = raw as Record<string, unknown>;
  return { name: obj.name, input: obj.input ?? {}, fast: obj.fast === true, mark: obj.mark === true };
}

const MAX_BATCH_POINTS = 24;
const isPoint = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 100_000);

export function parseBatchBody(raw: unknown): ScreenBatchRequest {
  const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (obj.step === "settle") return { step: "settle" };
  if (obj.step === "begin") {
    if (!Array.isArray(obj.points) || obj.points.length > MAX_BATCH_POINTS || !obj.points.every(isPoint)) throw badRequest("Puntos no válidos.");
    return { step: "begin", points: obj.points };
  }
  if (obj.step === "probe") {
    const ms = (v: unknown): number => {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 3000) throw badRequest("Tiempos no válidos.");
      return v;
    };
    if (obj.point !== undefined && !isPoint(obj.point)) throw badRequest("Punto no válido.");
    return { step: "probe", point: obj.point, min: ms(obj.min), quiet: ms(obj.quiet), max: ms(obj.max) };
  }
  throw badRequest("Paso no válido (begin, probe o settle).");
}

// ---------------------------------------------------------------------------
// Sonda de disponibilidad

export type ProbeResult = { available: true; width: number; height: number } | { available: false; reason: string };

function noSessionReason(display: string): string {
  return `No hay una sesión gráfica abierta en ${display} (¿nadie inició sesión?)`;
}

/** Explica un fallo de un programa X con un mensaje en español (sin incluir salida del programa). */
function failureReason(err: unknown, file: string, settings: ScreenSettings, probing: boolean): string {
  const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: unknown };
  if (e?.code === "ENOENT") return `No se encuentra «${file}» en este equipo. Instálalo (p. ej. «sudo apt install ${file}»).`;
  if (e?.killed) return `La pantalla ${settings.display} no respondió a tiempo.`;
  if (probing) {
    if (!existsSync(settings.xauthority)) {
      return `No se encuentra el archivo de autorización de X (${settings.xauthority}).`;
    }
    return noSessionReason(settings.display);
  }
  return `La pantalla ${settings.display} no pudo completar la acción (${file}, código ${String(e?.code ?? "desconocido")}).`;
}

/** Comprueba la pantalla: DISPLAY/XAUTHORITY válidos y tamaño con xdotool. Nunca lanza. */
export async function probeDisplay(settings: ScreenSettings, exec: ExecFn = execFileOnce): Promise<ProbeResult> {
  try {
    const out = await exec("xdotool", ["getdisplaygeometry"], x11Env(settings), X_TIMEOUT_MS);
    const geo = parseDisplayGeometry(out);
    if (!geo) return { available: false, reason: noSessionReason(settings.display) };
    return { available: true, width: geo.w, height: geo.h };
  } catch (err) {
    return { available: false, reason: failureReason(err, "xdotool", settings, true) };
  }
}

export function x11Env(settings: ScreenSettings): NodeJS.ProcessEnv {
  // Bajo runit el servicio arranca sin LANG: con locale C, xdotool type corta el texto en la
  // primera letra no ASCII (ñ, tildes). Forzamos UTF-8 si el entorno no lo trae.
  const utf8 = /utf-?8/i.test(process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "");
  return {
    ...process.env,
    ...(utf8 ? {} : { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }),
    DISPLAY: settings.display,
    XAUTHORITY: settings.xauthority,
  };
}

// ---------------------------------------------------------------------------
// Controlador

export interface ScreenControllerOptions {
  /** Carpeta de trabajo para las capturas temporales (~/.lemo-host/tmp, modo 0700). */
  tmpDir: string;
  /** Ajustes de la pantalla; se llama en cada petición. */
  readSettings: () => ScreenSettings;
  /** Para pruebas: ejecutor de programas. */
  exec?: ExecFn;
  /** Para pruebas: vigilancia de la pantalla. */
  watch?: ScreenWatch;
  /** Para pruebas: pausa entre acciones (mismo valor que computer.ts por defecto). */
  settleMs?: number;
}

export interface ScreenShot {
  data: string;
  width: number;
  height: number;
}

export class ScreenController {
  private readonly exec: ExecFn;
  private readonly queue = new SerialQueue();
  private readonly watch: ScreenWatch;
  /** Geometría de la última captura: las coordenadas del modelo se traducen con ella. */
  private geom: Geometry | null = null;

  constructor(private readonly opts: ScreenControllerOptions) {
    this.exec = opts.exec ?? execFileOnce;
    this.watch = opts.watch ?? new X11Watch();
  }

  /** Lanza screen_disabled si la pantalla no está activada en config.json. */
  assertEnabled(): ScreenSettings {
    const settings = this.opts.readSettings();
    if (!settings.enabled) {
      throw new ScreenError(
        "screen_disabled",
        "La pantalla está desactivada en este host. Un administrador debe ejecutar «lemo-host screen on».",
      );
    }
    return settings;
  }

  /** Estado de la pantalla. Funciona aunque esté desactivada. */
  async info(): Promise<ScreenInfo> {
    const settings = this.opts.readSettings();
    const probe = await probeDisplay(settings, this.exec);
    const known = this.geom;
    if (probe.available) {
      const g = shotGeometry(probe.width, probe.height);
      return {
        enabled: settings.enabled,
        available: true,
        width: g.physW,
        height: g.physH,
        shotWidth: g.shotW,
        shotHeight: g.shotH,
        display: settings.display,
        batch: true,
      };
    }
    return {
      enabled: settings.enabled,
      available: false,
      reason: probe.reason,
      width: known?.physW ?? 0,
      height: known?.physH ?? 0,
      shotWidth: known?.shotW ?? 0,
      shotHeight: known?.shotH ?? 0,
      display: settings.display,
    };
  }

  // ---------- Pantalla en directo (screen-stream.ts) ----------
  // Fuera de la cola: el stream no retrasa los toques ni las capturas, ni ellos a él.

  /** Mismas comprobaciones que una captura, despierta la pantalla y fija la geometría de los toques. */
  async prepareStream(): Promise<{ display: string; env: NodeJS.ProcessEnv; geometry: Geometry }> {
    const settings = this.assertEnabled();
    const size = await this.physicalSize(settings);
    await this.wake(settings);
    const geometry = shotGeometry(size.w, size.h);
    this.geom = geometry;
    return { display: settings.display, env: x11Env(settings), geometry };
  }

  async keepStreamAwake(): Promise<void> {
    await this.wake(this.assertEnabled());
  }

  async streamResized(geometry: Geometry): Promise<boolean> {
    const size = await this.physicalSize(this.assertEnabled());
    return size.w !== geometry.physW || size.h !== geometry.physH;
  }

  accessible(key: string | undefined, signal: AbortSignal) {
    return this.queue.run(async () => {
      signal.throwIfAborted();
      return atspi(x11Env(this.assertEnabled()), key, signal);
    });
  }

  /** Ejecuta una acción (una a la vez). Valida antes de encolar. */
  async action(name: unknown, input: unknown, { fast = false, mark = false } = {}): Promise<ScreenActionResponse> {
    this.assertEnabled();
    const action = parseScreenAction(name, input);
    return this.queue.run(async () => {
      const settings = this.assertEnabled();
      const acts = !READ_ONLY_ACTIONS.has(action.name);
      if (acts && fast && mark) await this.watch.ask(x11Env(settings), { cmd: "mark" }).catch(() => undefined);
      const out = await this.execute(settings, action);
      if (acts && !fast) await sleep(this.opts.settleMs ?? SETTLE_MS);
      return out;
    });
  }

  /** Un paso de un lote de acciones (ver ScreenBatchRequest). Si no se puede vigilar, begin responde sin `front`. */
  async batch(req: ScreenBatchRequest): Promise<ScreenBatchResponse> {
    this.assertEnabled();
    return this.queue.run(async () => {
      const settings = this.assertEnabled();
      const env = x11Env(settings);
      if (req.step === "begin") {
        const g = await this.geometry(settings);
        const points = req.points.map(([x, y]) => shotToPhysical(g, x, y));
        const r = await this.watch.ask(env, { cmd: "mark", points }).catch(() => null);
        if (!r || typeof r.front !== "string" || !Array.isArray(r.under)) return {};
        return { front: r.front, windows: r.under.map(String) };
      }
      if (req.step === "probe") {
        const g = await this.geometry(settings);
        const at = req.point ? shotToPhysical(g, req.point[0], req.point[1]) : undefined;
        const r = await this.watch.ask(env, {
          cmd: "probe", min: req.min, quiet: req.quiet, max: req.max,
          ...(at ? { x: at[0], y: at[1], rx: Math.round((PROBE_HALF_W * g.physW) / g.shotW), ry: Math.round((PROBE_HALF_H * g.physH) / g.shotH) } : {}),
        }).catch(() => null);
        if (!r) return {};
        return { front: String(r.front ?? ""), screen: Number(r.screen ?? 1), ...(at ? { under: String(r.under ?? ""), target: Number(r.target ?? 1) } : {}) };
      }
      const r = await this.watch.ask(env, { cmd: "settle", min: SETTLE_MIN_MS, quiet: SETTLE_QUIET_MS, max: SETTLE_MAX_MS, react: SETTLE_REACT_MS }).catch(() => null);
      if (!r) await sleep(SETTLE_BLIND_MS);
      const shot = await this.screenshot(settings);
      return {
        image: { data: shot.data, mediaType: "image/jpeg", width: shot.width, height: shot.height },
        ...(r?.still === true ? { still: true } : {}), ...(r?.unchanged === true ? { unchanged: true } : {}),
      };
    });
  }

  /** Cierra el proceso que vigila la pantalla, si está abierto. */
  dispose(): void {
    this.watch.stop();
  }

  // -------------------------------------------------------------------------

  /** Llamada a un programa X; cualquier fallo sale como screen_unavailable. */
  private async x(settings: ScreenSettings, file: string, args: string[], timeoutMs = X_TIMEOUT_MS): Promise<string> {
    try {
      return await this.exec(file, args, x11Env(settings), timeoutMs);
    } catch (err) {
      throw new ScreenError("screen_unavailable", failureReason(err, file, settings, false));
    }
  }

  /** Geometría de la pantalla física (sin tocar la de la última captura). */
  private async physicalSize(settings: ScreenSettings): Promise<{ w: number; h: number }> {
    const out = await this.x(settings, "xdotool", ["getdisplaygeometry"]);
    const geo = parseDisplayGeometry(out);
    if (!geo) throw new ScreenError("screen_unavailable", noSessionReason(settings.display));
    return { w: geo.w, h: geo.h };
  }

  /** Geometría para traducir coordenadas: la de la última captura o, si no hay, la de la pantalla ahora (se guarda). */
  private async geometry(settings: ScreenSettings): Promise<Geometry> {
    if (this.geom) return this.geom;
    const size = await this.physicalSize(settings);
    this.geom = shotGeometry(size.w, size.h);
    return this.geom;
  }

  private async execute(settings: ScreenSettings, a: ScreenAction): Promise<ScreenActionResponse> {
    switch (a.name) {
      case "screenshot": {
        const shot = await this.screenshot(settings);
        return { image: { data: shot.data, mediaType: "image/jpeg", width: shot.width, height: shot.height } };
      }
      case "zoom": {
        const shot = await this.zoom(settings, a.region as [number, number, number, number]);
        return { image: { data: shot.data, mediaType: "image/jpeg", width: shot.width, height: shot.height } };
      }
      case "cursor_position":
        return { text: await this.cursorPosition(settings) };
      case "wait":
        await sleep(a.duration * 1000);
        return { text: "OK" };
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click":
        await this.click(settings, a);
        return { text: "OK" };
      case "left_click_drag":
        await this.drag(settings, a);
        return { text: "OK" };
      case "mouse_move":
        await this.moveTo(settings, a.coordinate as Point);
        return { text: "OK" };
      case "left_mouse_down":
        await this.x(settings, "xdotool", ["mousedown", CLICK_BUTTONS.left]);
        return { text: "OK" };
      case "left_mouse_up":
        await this.x(settings, "xdotool", ["mouseup", CLICK_BUTTONS.left]);
        return { text: "OK" };
      case "scroll":
        await this.scroll(settings, a);
        return { text: "OK" };
      case "type":
        await this.typeText(settings, a.text ?? "");
        return { text: "OK" };
      case "key":
        await this.key(settings, a);
        return { text: "OK" };
      case "hold_key":
        await this.holdKeys(settings, a.keys ?? [], () => sleep(a.duration * 1000));
        return { text: "OK" };
      default:
        throw badRequest(`Acción no soportada: ${a.name}`);
    }
  }

  /** Despierta la pantalla (ignora errores: si no hay DPMS o xset, la captura sigue). */
  private async wake(settings: ScreenSettings): Promise<void> {
    for (const args of [["s", "reset"], ["dpms", "force", "on"]]) {
      await this.x(settings, "xset", args).catch(() => undefined);
    }
  }

  private tmpFile(tmpDir: string): string {
    return join(tmpDir, `shot-${randomBytes(8).toString("hex")}.jpg`);
  }

  private async readAndRemove(file: string): Promise<string> {
    try {
      return (await readFile(file)).toString("base64");
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  private async screenshot(settings: ScreenSettings): Promise<ScreenShot> {
    const size = await this.physicalSize(settings);
    const g = shotGeometry(size.w, size.h);
    const scaled = g.shotW !== g.physW || g.shotH !== g.physH;
    ensureDir(this.opts.tmpDir);
    const file = this.tmpFile(this.opts.tmpDir);
    await this.wake(settings);
    try {
      let done = false;
      if (!scaled) {
        // scrot con -p incluye el puntero. Si falla, se usa ffmpeg.
        try {
          await this.x(settings, "scrot", ["-o", "-p", "-q", JPEG_QUALITY_SCROT, file], CAPTURE_TIMEOUT_MS);
          done = true;
        } catch {
          done = false;
        }
      }
      if (!done) {
        const args = [
          "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
          "-f", "x11grab", "-video_size", `${g.physW}x${g.physH}`, "-i", settings.display,
          "-frames:v", "1",
          ...(scaled ? ["-vf", `scale=${g.shotW}:${g.shotH}`] : []),
          "-q:v", JPEG_QUALITY_FFMPEG, file,
        ];
        await this.x(settings, "ffmpeg", args, CAPTURE_TIMEOUT_MS);
      }
      const data = await this.readAndRemove(file);
      this.geom = g;
      return { data, width: g.shotW, height: g.shotH };
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  private async zoom(settings: ScreenSettings, region: [number, number, number, number]): Promise<ScreenShot> {
    const g = await this.geometry(settings);
    const sx0 = clamp(region[0], g.shotW);
    const sy0 = clamp(region[1], g.shotH);
    const sx1 = clamp(region[2], g.shotW);
    const sy1 = clamp(region[3], g.shotH);
    if (sx1 <= sx0 || sy1 <= sy0) {
      throw badRequest("La región de zoom está fuera de la pantalla o está vacía");
    }
    const [px0, py0] = shotToPhysical(g, sx0, sy0);
    const [px1, py1] = shotToPhysical(g, sx1, sy1);
    const cw = Math.max(1, Math.min(px1 - px0, g.physW - px0));
    const ch = Math.max(1, Math.min(py1 - py0, g.physH - py0));

    // Ajustar a la captura conservando la proporción.
    const scale = Math.min(g.shotW / cw, g.shotH / ch);
    const ow = Math.max(1, Math.round(cw * scale));
    const oh = Math.max(1, Math.round(ch * scale));

    ensureDir(this.opts.tmpDir);
    const file = this.tmpFile(this.opts.tmpDir);
    await this.wake(settings);
    try {
      const args = [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-f", "x11grab", "-video_size", `${cw}x${ch}`, "-i", `${settings.display}+${px0},${py0}`,
        "-frames:v", "1",
        ...(ow !== cw || oh !== ch ? ["-vf", `scale=${ow}:${oh}`] : []),
        "-q:v", JPEG_QUALITY_FFMPEG, file,
      ];
      await this.x(settings, "ffmpeg", args, CAPTURE_TIMEOUT_MS);
      const data = await this.readAndRemove(file);
      return { data, width: ow, height: oh };
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }

  private async cursorPosition(settings: ScreenSettings): Promise<string> {
    const out = await this.x(settings, "xdotool", ["getmouselocation", "--shell"]);
    const p = parseMouseLocation(out);
    if (!p) throw new ScreenError("screen_unavailable", "No se pudo leer la posición del cursor.");
    const g = await this.geometry(settings);
    const [x, y] = physicalToShot(g, p[0], p[1]);
    return `X=${x}, Y=${y}`;
  }

  private async moveTo(settings: ScreenSettings, point: Point): Promise<void> {
    const g = await this.geometry(settings);
    const [px, py] = shotToPhysical(g, point[0], point[1]);
    await this.x(settings, "xdotool", ["mousemove", String(px), String(py)]);
    await sleep(MOVE_SETTLE_MS);
  }

  private async click(settings: ScreenSettings, a: ScreenAction): Promise<void> {
    const button = a.name === "right_click" ? CLICK_BUTTONS.right : a.name === "middle_click" ? CLICK_BUTTONS.middle : CLICK_BUTTONS.left;
    const count = a.name === "double_click" ? 2 : a.name === "triple_click" ? 3 : 1;
    if (a.coordinate) await this.moveTo(settings, a.coordinate);
    await this.withKeys(settings, a.modifiers, async () => {
      const args = ["click"];
      if (count > 1) args.push("--repeat", String(count), "--delay", String(CLICK_GAP_MS));
      args.push(button);
      await this.x(settings, "xdotool", args);
    });
  }

  private async drag(settings: ScreenSettings, a: ScreenAction): Promise<void> {
    const [sx, sy] = a.startCoordinate as Point;
    const [ex, ey] = a.coordinate as Point;
    await this.withKeys(settings, a.modifiers, async () => {
      await this.moveTo(settings, [sx, sy]);
      await this.x(settings, "xdotool", ["mousedown", CLICK_BUTTONS.left]);
      try {
        for (let i = 1; i <= DRAG_STEPS; i++) {
          const t = i / DRAG_STEPS;
          await this.moveTo(settings, [sx + (ex - sx) * t, sy + (ey - sy) * t]);
          await sleep(DRAG_STEP_MS);
        }
      } finally {
        await this.x(settings, "xdotool", ["mouseup", CLICK_BUTTONS.left]);
      }
    });
  }

  private async scroll(settings: ScreenSettings, a: ScreenAction): Promise<void> {
    const button = SCROLL_BUTTONS[a.scrollDirection ?? "down"];
    if (a.coordinate) await this.moveTo(settings, a.coordinate);
    await this.withKeys(settings, a.modifiers, async () => {
      await this.x(settings, "xdotool", ["click", "--repeat", String(a.scrollAmount), button]);
    });
  }

  private async key(settings: ScreenSettings, a: ScreenAction): Promise<void> {
    const combo = (a.keys ?? []).join("+");
    for (let i = 0; i < a.repeat; i++) {
      if (i > 0) await sleep(KEY_REPEAT_GAP_MS);
      await this.x(settings, "xdotool", ["key", "--clearmodifiers", "--", combo]);
    }
  }

  /** Escribe en trozos; los saltos de línea se escriben como Return (xdotool no los garantiza). */
  private async typeText(settings: ScreenSettings, text: string): Promise<void> {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) await this.x(settings, "xdotool", ["key", "--clearmodifiers", "--", "Return"]);
      // Trozos por code point para no partir pares sustitutos.
      const chars = Array.from(lines[i]);
      for (let j = 0; j < chars.length; j += TYPE_CHUNK_CHARS) {
        const chunk = chars.slice(j, j + TYPE_CHUNK_CHARS).join("");
        await this.x(settings, "xdotool", ["type", "--delay", String(TYPE_DELAY_MS), "--", chunk]);
      }
    }
  }

  /** Mantiene pulsadas las teclas (en orden), ejecuta la acción y las suelta en orden inverso. */
  private async holdKeys(settings: ScreenSettings, keys: string[], action: () => Promise<void>): Promise<void> {
    const pressed: string[] = [];
    try {
      for (const k of keys) {
        await this.x(settings, "xdotool", ["keydown", "--", k]);
        pressed.push(k);
      }
      await action();
    } finally {
      for (const k of pressed.reverse()) {
        await this.x(settings, "xdotool", ["keyup", "--", k]).catch(() => undefined);
      }
    }
  }

  private async withKeys(settings: ScreenSettings, keys: string[] | undefined, action: () => Promise<void>): Promise<void> {
    if (!keys || keys.length === 0) {
      await action();
      return;
    }
    await this.holdKeys(settings, keys, action);
  }
}
