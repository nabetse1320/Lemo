// Pantalla del host casi en directo (GET /v1/screen/stream): un solo ffmpeg x11grab produce MJPEG y
// se reparte entre quienes miran. El contrato está en host-protocol.ts. Pensado para un portátil
// viejo: pocos fotogramas, sin repetidos (mpdecimate), un hilo y prioridad baja. ffmpeg se ejecuta
// con los argumentos en lista (sin shell) y se mata en cuanto deja de haber quien mire.
import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";
import type { Readable } from "node:stream";
import {
  SCREEN_STREAM_END,
  SCREEN_STREAM_FRAME,
  SCREEN_STREAM_MAX_FRAME_BYTES,
  SCREEN_STREAM_PING,
} from "../shared/host-protocol";
import { ScreenError, type Geometry } from "./screen";
import { log } from "./util";

/** Como mucho tantas peticiones de stream a la vez (todas comparten el mismo ffmpeg). */
const MAX_REQUESTS = 6;
const JPEG_QUALITY = "7";
/** Cada cuántos segundos se deja pasar un fotograma aunque la pantalla no cambie (señal de vida). */
const KEEP_EVERY_S = 2;
const STDERR_KEEP = 2000;
/** Plazo para que el equipo lea el motivo del cierre. */
const GOODBYE_MS = 5_000;

export interface StreamTimings {
  /** Cada cuánto se revisan los permisos y el estado de cada conexión. */
  checkMs: number;
  /** Sin nada que mandar durante este tiempo, se envía un latido. */
  pingMs: number;
  /** Plazo para el primer fotograma. */
  startMs: number;
  /** Sin datos de ffmpeg durante este tiempo, se da por colgado. */
  sourceStallMs: number;
  /** Un equipo que no lee durante este tiempo se desconecta. */
  viewerStallMs: number;
  wakeMs: number;
  resizeMs: number;
}

const TIMINGS: StreamTimings = {
  checkMs: 1_000,
  pingMs: 2_000,
  startMs: 10_000,
  sourceStallMs: 12_000,
  viewerStallMs: 20_000,
  wakeMs: 20_000,
  resizeMs: 15_000,
};

export interface StreamSetup {
  display: string;
  env: NodeJS.ProcessEnv;
  geometry: Geometry;
}

/** Lo que el stream necesita de la pantalla (ScreenController lo cumple). */
export interface StreamScreen {
  /** Comprueba que está activada y accesible, la despierta y fija la geometría de los toques. */
  prepareStream(): Promise<StreamSetup>;
  keepStreamAwake(): Promise<void>;
  streamResized(geometry: Geometry): Promise<boolean>;
}

/** Lo que se usa de un ChildProcess (las pruebas lo simulan). */
export interface StreamProcess {
  readonly pid?: number;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
}

export type SpawnStream = (args: string[], env: NodeJS.ProcessEnv) => StreamProcess;

/** Lo que se usa de la respuesta HTTP. */
export interface StreamSink {
  write(chunk: Buffer): boolean;
  once(event: "drain", listener: () => void): unknown;
  end(chunk?: Buffer): unknown;
  destroy(): unknown;
}

/** Motivo del cierre (registro SCREEN_STREAM_END). */
export interface StreamEnd {
  error: string;
  message: string;
}

export interface StreamLease {
  width: number;
  height: number;
  fps: number;
  /**
   * Empieza a mandar a `sink`. `viewer` identifica al equipo (una conexión nueva sustituye a la
   * anterior). `check` se consulta todo el rato: si devuelve un motivo, se corta. Devuelve el cierre.
   */
  start(viewer: string, sink: StreamSink, check: () => StreamEnd | null): () => void;
  /** Para quien pidió el stream y se fue antes de empezar. */
  cancel(): void;
}

/** Cabecera de un registro: tipo (1 byte) y longitud (4 bytes, big-endian). */
export function recordHeader(type: number, length: number): Buffer {
  const out = Buffer.allocUnsafe(5);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(length, 1);
  return out;
}

function endRecord(reason: StreamEnd): Buffer {
  const body = Buffer.from(JSON.stringify(reason), "utf8");
  return Buffer.concat([recordHeader(SCREEN_STREAM_END, body.length), body]);
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * Separa los JPEG de la salida de ffmpeg, cortada por donde sea. Dentro de los datos comprimidos un
 * 0xFF va siempre seguido de 0x00 (o de un marcador de reinicio), así que FF D9 solo cierra la imagen.
 */
export class JpegSplitter {
  private pending = Buffer.alloc(0);
  /** Hasta dónde ya se buscó el final. */
  private scanned = 0;

  constructor(private readonly maxBytes = SCREEN_STREAM_MAX_FRAME_BYTES) {}

  push(chunk: Buffer): Buffer[] {
    let data = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: Buffer[] = [];
    for (;;) {
      const start = data.indexOf(SOI);
      if (start < 0) {
        // Basura: solo puede quedar un FF a medias al final.
        data = data.subarray(data.length > 0 && data[data.length - 1] === 0xff ? data.length - 1 : data.length);
        this.scanned = 0;
        break;
      }
      if (start > 0) {
        data = data.subarray(start);
        this.scanned = 0;
      }
      const end = data.indexOf(EOI, Math.max(2, this.scanned));
      if (end < 0) {
        this.scanned = Math.max(2, data.length - 1);
        break;
      }
      if (end + 2 <= this.maxBytes) frames.push(Buffer.from(data.subarray(0, end + 2)));
      data = data.subarray(end + 2);
      this.scanned = 0;
    }
    if (data.length > this.maxBytes) {
      data = data.subarray(data.length);
      this.scanned = 0;
    }
    // Copia: no retener el trozo entero por unos pocos bytes.
    this.pending = Buffer.from(data);
    return frames;
  }

  get buffered(): number {
    return this.pending.length;
  }
}

/** «-fps_mode» es de ffmpeg 5.1; los anteriores usan «-vsync». */
export type RateOption = "fps_mode" | "vsync";

export function screenStreamArgs(g: Geometry, display: string, fps: number, rate: RateOption): string[] {
  const scaled = g.shotW !== g.physW || g.shotH !== g.physH;
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-filter_threads", "1",
    "-f", "x11grab", "-framerate", String(fps), "-video_size", `${g.physW}x${g.physH}`, "-i", display,
    // Sin repetidos: se descarta lo que no cambia, salvo uno cada KEEP_EVERY_S como señal de vida.
    "-vf",
    `${scaled ? `scale=${g.shotW}:${g.shotH},` : ""}format=yuvj420p,` +
      `mpdecimate=max=${fps * KEEP_EVERY_S}:hi=128:lo=64:frac=0.001`,
    ...(rate === "fps_mode" ? ["-fps_mode", "passthrough"] : ["-vsync", "0"]),
    "-an", "-c:v", "mjpeg", "-q:v", JPEG_QUALITY, "-threads", "1",
    // Cada fotograma sale en cuanto está: sin esperar a llenar un búfer.
    "-flush_packets", "1", "-f", "mjpeg", "pipe:1",
  ];
}

const spawnFfmpeg: SpawnStream = (args, env) =>
  spawn("ffmpeg", args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

/** Una conexión que mira. Guarda como mucho el último fotograma sin mandar: un móvil lento pierde los demás. */
class Viewer {
  private latest: Buffer | undefined;
  private sent: Buffer | undefined;
  private busySince = 0;
  private lastWrite = 0;
  closed = false;

  constructor(
    readonly key: string,
    private readonly sink: StreamSink,
    readonly check: () => StreamEnd | null,
  ) {}

  offer(frame: Buffer): void {
    this.latest = frame;
    this.flush();
  }

  private flush(): void {
    const frame = this.latest;
    if (this.closed || this.busySince !== 0 || !frame) return;
    this.latest = undefined;
    // Idéntico al anterior: el móvil ya lo tiene.
    if (this.sent?.equals(frame)) return;
    this.sent = frame;
    this.write(recordHeader(SCREEN_STREAM_FRAME, frame.length), frame);
  }

  private write(header: Buffer, body?: Buffer): void {
    this.lastWrite = Date.now();
    let ok = this.sink.write(header);
    if (body) ok = this.sink.write(body);
    if (ok) return;
    this.busySince = this.lastWrite;
    this.sink.once("drain", () => {
      this.busySince = 0;
      this.flush();
    });
  }

  tick(now: number, timings: StreamTimings): void {
    if (this.closed) return;
    const reason = this.check();
    if (reason) return this.close(reason);
    if (this.busySince !== 0) {
      if (now - this.busySince >= timings.viewerStallMs) this.close();
    } else if (now - this.lastWrite >= timings.pingMs) {
      this.write(recordHeader(SCREEN_STREAM_PING, 0));
    }
  }

  /** Sin motivo (o si no está leyendo) se corta en seco. */
  close(reason?: StreamEnd): void {
    if (this.closed) return;
    this.closed = true;
    this.latest = this.sent = undefined;
    if (reason && this.busySince === 0) {
      this.sink.end(endRecord(reason));
      // Si no lee la despedida, no puede quedarse con la conexión (ni con ffmpeg) para siempre.
      setTimeout(() => this.sink.destroy(), GOODBYE_MS).unref();
    } else this.sink.destroy();
  }
}

/** Un ffmpeg en marcha y quienes lo miran. */
class Feed {
  private proc: StreamProcess | undefined;
  private frame: Buffer | undefined;
  private timer: NodeJS.Timeout | undefined;
  private startTimer: NodeJS.Timeout | undefined;
  private readonly viewers = new Set<Viewer>();
  private setup!: StreamSetup;
  private lastData = 0;
  private lastWake = 0;
  private lastResize = 0;
  private resolveReady!: () => void;
  private rejectReady!: (err: Error) => void;
  /** Peticiones que lo usan (mirando o esperando el primer fotograma). */
  refs = 0;
  dead = false;
  readonly ready: Promise<void>;

  constructor(
    private readonly owner: ScreenStreamer,
    readonly fps: number,
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Quien espera recibe el error; si ya no espera nadie, no es un fallo del proceso.
    this.ready.catch(() => undefined);
  }

  get geometry(): Geometry {
    return this.setup.geometry;
  }

  async start(): Promise<void> {
    try {
      const setup = await this.owner.screen.prepareStream();
      if (this.dead) return;
      this.setup = setup;
      this.startTimer = setTimeout(
        () => this.stop({ error: "screen_unavailable", message: "La pantalla no respondió a tiempo." }),
        this.owner.timings.startMs,
      );
      this.run();
    } catch (err) {
      this.rejectReady(err as Error);
      this.stop({ error: "screen_unavailable", message: (err as Error).message });
    }
  }

  private run(): void {
    const rate = this.owner.rate;
    const splitter = new JpegSplitter();
    let stderr = "";
    let failed: NodeJS.ErrnoException | undefined;
    let proc: StreamProcess;
    try {
      proc = this.owner.spawn(screenStreamArgs(this.setup.geometry, this.setup.display, this.fps, rate), this.setup.env);
    } catch {
      return this.stop({ error: "screen_unavailable", message: "No pude arrancar ffmpeg en el portátil." });
    }
    this.proc = proc;
    // En Linux es «nice 10». En Windows (solo pruebas) esa clase puede dejarlo sin CPU del todo.
    if (proc.pid && process.platform !== "win32") {
      try {
        setPriority(proc.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Sin permiso o ya terminado: sigue con la prioridad normal.
      }
    }
    proc.stdout.on("data", (chunk: Buffer) => {
      if (this.dead) return;
      this.lastData = Date.now();
      for (const frame of splitter.push(chunk)) this.publish(frame);
    });
    // Se lee siempre (si no, ffmpeg se bloquearía) y no se registra.
    proc.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEEP)));
    proc.on("error", (err) => (failed = err));
    proc.on("close", () => {
      if (this.dead || this.proc !== proc) return;
      if (!this.frame && rate === "fps_mode" && /fps_mode/.test(stderr)) {
        this.owner.rate = "vsync";
        return this.run();
      }
      const message =
        failed?.code === "ENOENT"
          ? "No se encuentra «ffmpeg» en el portátil. Instálalo (p. ej. «sudo apt install ffmpeg»)."
          : "Se cortó la imagen de la pantalla del portátil.";
      this.stop({ error: "screen_unavailable", message });
    });
  }

  private publish(frame: Buffer): void {
    const first = !this.frame;
    this.frame = frame;
    if (first) {
      clearTimeout(this.startTimer);
      this.lastWake = this.lastResize = Date.now();
      this.timer = setInterval(() => this.tick(), this.owner.timings.checkMs);
      this.resolveReady();
    }
    for (const viewer of this.viewers) viewer.offer(frame);
  }

  private tick(): void {
    const now = Date.now();
    const { timings, screen } = this.owner;
    if (now - this.lastData >= timings.sourceStallMs) {
      return this.stop({ error: "screen_unavailable", message: "La pantalla del portátil dejó de responder." });
    }
    for (const viewer of this.viewers) viewer.tick(now, timings);
    if (now - this.lastWake >= timings.wakeMs) {
      this.lastWake = now;
      screen.keepStreamAwake().catch(() => undefined);
    }
    if (now - this.lastResize >= timings.resizeMs) {
      this.lastResize = now;
      screen
        .streamResized(this.setup.geometry)
        .then((resized) => {
          // El móvil vuelve a conectar y recibe el tamaño nuevo.
          if (resized) this.stop({ error: "screen_resized", message: "Cambió el tamaño de la pantalla." });
        })
        .catch(() => undefined);
    }
  }

  add(viewer: Viewer): void {
    for (const other of this.viewers) {
      if (other.key === viewer.key) other.close({ error: "replaced", message: "Se abrió otra vista en ese equipo." });
    }
    this.viewers.add(viewer);
    const reason = viewer.check();
    if (reason) viewer.close(reason);
    else if (this.frame) viewer.offer(this.frame);
  }

  remove(viewer: Viewer): void {
    viewer.close();
    this.viewers.delete(viewer);
  }

  release(): void {
    if (--this.refs <= 0) this.stop();
  }

  /** Mata ffmpeg y cierra todo. */
  stop(reason?: StreamEnd): void {
    if (this.dead) return;
    this.dead = true;
    clearTimeout(this.startTimer);
    clearInterval(this.timer);
    this.proc?.kill("SIGKILL");
    this.frame = undefined;
    this.rejectReady(new ScreenError("screen_unavailable", reason?.message ?? "Se cerró la vista de la pantalla."));
    for (const viewer of this.viewers) viewer.close(reason);
    this.viewers.clear();
    this.owner.forget(this);
  }
}

export interface ScreenStreamerOptions {
  /** Para pruebas: en lugar de ffmpeg. */
  spawn?: SpawnStream;
  timings?: Partial<StreamTimings>;
}

export class ScreenStreamer {
  private feed: Feed | undefined;
  private disposed = false;
  readonly spawn: SpawnStream;
  readonly timings: StreamTimings;
  rate: RateOption = "fps_mode";

  constructor(
    readonly screen: StreamScreen,
    options: ScreenStreamerOptions = {},
  ) {
    this.spawn = options.spawn ?? spawnFfmpeg;
    this.timings = { ...TIMINGS, ...options.timings };
  }

  /**
   * Arranca ffmpeg (o se suma al que ya hay, con sus fotogramas por segundo) y espera al primer
   * fotograma. Lanza ScreenError si no se puede ver la pantalla: aún no se ha respondido nada.
   */
  async open(fps: number): Promise<StreamLease> {
    if (this.disposed) throw new ScreenError("screen_unavailable", "Lemo Host se está parando.");
    let feed = this.feed;
    if (!feed) {
      feed = this.feed = new Feed(this, fps);
      void feed.start();
    }
    if (feed.refs >= MAX_REQUESTS) {
      throw new ScreenError("screen_unavailable", "Hay demasiadas vistas de la pantalla abiertas.");
    }
    feed.refs++;
    try {
      await feed.ready;
    } catch (err) {
      feed.release();
      throw err;
    }
    let used = false;
    const current = feed;
    return {
      width: current.geometry.shotW,
      height: current.geometry.shotH,
      fps: current.fps,
      start: (key, sink, check) => {
        const viewer = new Viewer(key, sink, check);
        if (used || current.dead) {
          viewer.close({ error: "screen_unavailable", message: "Se cortó la imagen de la pantalla del portátil." });
          return () => undefined;
        }
        used = true;
        current.add(viewer);
        let closed = false;
        return () => {
          if (closed) return;
          closed = true;
          current.remove(viewer);
          current.release();
        };
      },
      cancel: () => {
        if (used) return;
        used = true;
        current.release();
      },
    };
  }

  forget(feed: Feed): void {
    if (this.feed === feed) {
      this.feed = undefined;
      log("Pantalla en directo: ffmpeg detenido.");
    }
  }

  dispose(): void {
    this.disposed = true;
    this.feed?.stop({ error: "screen_unavailable", message: "Lemo Host se está parando." });
  }
}
