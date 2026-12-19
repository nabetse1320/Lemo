// Whisper nativo: whisper.cpp con Vulkan (native/whisper, lemo-whisper.exe) en un proceso de larga duración.
// Mucho más rápido que transformers.js en la página (con la GPU, ~150 ms frente a ~1,1 s por frase de 12 s).
// El modelo ggml se descarga de Hugging Face a <userData>/whisper la primera vez. Si el exe no está, no hay GPU
// con Vulkan o algo falla, la página sigue con transformers.js (src/renderer/stt/whisper.ts).
// LEMO_WHISPER=web fuerza transformers.js.

import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { WhisperModel, WhisperNativeProgress } from "../../shared/types";

/** Archivos ggml de cada modelo (repositorio oficial de whisper.cpp en Hugging Face). */
const MODEL_FILES: Readonly<Record<WhisperModel, { file: string; bytes: number }>> = {
  base: { file: "ggml-base.bin", bytes: 147_951_465 },
  small: { file: "ggml-small.bin", bytes: 487_601_967 },
  "large-v3-turbo": { file: "ggml-large-v3-turbo-q5_0.bin", bytes: 574_041_195 },
};
const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const READY_TIMEOUT_MS = 120_000; // la primera vez Vulkan compila sus shaders (unos 12 s en una RTX)
const TRANSCRIBE_TIMEOUT_MS = 120_000;
const IDLE_MS = 3 * 60_000;

function exePath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "lemo-whisper.exe")
    : path.join(app.getAppPath(), "native", "whisper", "build", "lemo-whisper.exe");
}

function modelPath(model: WhisperModel): string {
  return path.join(app.getPath("userData"), "whisper", MODEL_FILES[model].file);
}

/** ¿Se puede usar whisper.cpp en este equipo? (Windows, exe presente y no desactivado.) */
export function whisperNativeAvailable(): boolean {
  return process.platform === "win32" && process.env.LEMO_WHISPER !== "web" && existsSync(exePath());
}

export async function whisperNativeDownloaded(model: WhisperModel): Promise<boolean> {
  try {
    return (await stat(modelPath(model))).size === MODEL_FILES[model].bytes;
  } catch {
    return false;
  }
}

type Progress = (p: WhisperNativeProgress) => void;

/** Descarga el modelo a un .part y lo renombra al terminar (una descarga cortada no deja un modelo roto). */
async function download(model: WhisperModel, onProgress: Progress): Promise<void> {
  const target = modelPath(model);
  const { file, bytes } = MODEL_FILES[model];
  await mkdir(path.dirname(target), { recursive: true });
  const part = target + ".part";
  const res = await fetch(MODEL_URL + file);
  if (!res.ok || !res.body) throw new Error(`No pude descargar el modelo de Whisper (HTTP ${res.status}).`);
  let loaded = 0;
  let last = 0;
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  body.on("data", (chunk: Buffer) => {
    loaded += chunk.length;
    const now = Date.now();
    if (now - last > 200) {
      last = now;
      onProgress({ phase: "download", fraction: loaded / bytes, loaded, total: bytes });
    }
  });
  try {
    await pipeline(body, createWriteStream(part));
    if ((await stat(part)).size !== bytes) throw new Error("El modelo de Whisper se descargó incompleto.");
    await rename(part, target);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
}

interface Ready {
  device: string;
  gpu: boolean;
}

/** Un proceso lemo-whisper con un modelo cargado. */
class Engine {
  readonly model: WhisperModel;
  readonly ready: Promise<Ready>;
  alive = true;
  private readonly proc: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(text: string): void; reject(e: Error): void }>();
  private readyDone = false;
  private resolveReady!: (r: Ready) => void;
  private rejectReady!: (e: Error) => void;

  constructor(model: WhisperModel) {
    this.model = model;
    this.ready = new Promise<Ready>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => undefined);
    this.proc = spawn(exePath(), ["--model", modelPath(model)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.proc.stderr.on("data", () => undefined); // registro de whisper.cpp: solo se vacía
    this.proc.stdin.on("error", () => undefined);
    this.proc.on("error", () => this.die(new Error("No pude arrancar whisper.cpp.")));
    this.proc.on("exit", () => this.die(new Error("whisper.cpp se cerró inesperadamente.")));
    const timer = setTimeout(() => {
      if (!this.readyDone) {
        this.kill();
        this.die(new Error("whisper.cpp tardó demasiado en cargar el modelo."));
      }
    }, READY_TIMEOUT_MS);
    this.ready.finally(() => clearTimeout(timer)).catch(() => undefined);
  }

  transcribe(audio: Float32Array): Promise<string> {
    if (!this.alive) return Promise.reject(new Error("whisper.cpp no está activo."));
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.kill();
        reject(new Error("whisper.cpp no respondió."));
      }, TRANSCRIBE_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (t) => { clearTimeout(timer); resolve(t); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, samples: audio.length, language: "es" }) + "\n");
      this.proc.stdin.write(Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength));
    });
  }

  kill(): void {
    try { this.proc.kill(); } catch { /* ya terminado */ }
  }

  private die(err: Error): void {
    if (!this.alive) return;
    this.alive = false;
    if (!this.readyDone) {
      this.readyDone = true;
      this.rejectReady(err);
    }
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let msg: { type?: string; id?: number; text?: string; error?: string; message?: string; device?: string; gpu?: boolean };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "ready") {
      this.readyDone = true;
      this.resolveReady({ device: msg.device ?? "", gpu: msg.gpu === true });
    } else if (msg.type === "fatal") {
      this.kill();
      this.die(new Error(msg.message ?? "whisper.cpp no pudo cargar el modelo."));
    } else if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error !== undefined) p?.reject(new Error(msg.error));
      else p?.resolve((msg.text ?? "").trim());
    }
  }
}

/** Whisper nativo para toda la app: un modelo cargado a la vez, que se libera tras unos minutos sin uso. */
export class WhisperNative {
  private engine: Engine | null = null;
  private downloads = new Map<WhisperModel, Promise<void>>();
  private idleTimer?: NodeJS.Timeout;

  /** Descarga (si hace falta) el modelo y lo carga. Rechaza con un Error en español. */
  async prepare(model: WhisperModel, onProgress: Progress): Promise<Ready> {
    this.touch();
    if (!whisperNativeAvailable()) throw new Error("whisper.cpp no está disponible en este equipo.");
    if (!(await whisperNativeDownloaded(model))) {
      let job = this.downloads.get(model);
      if (!job) {
        job = download(model, onProgress).finally(() => this.downloads.delete(model));
        this.downloads.set(model, job);
      }
      await job;
    }
    if (!this.engine || !this.engine.alive || this.engine.model !== model) {
      this.engine?.kill();
      onProgress({ phase: "load" });
      this.engine = new Engine(model);
    }
    const ready = await this.engine.ready;
    onProgress({ phase: "ready" });
    this.touch();
    return ready;
  }

  /** Transcribe audio Float32 mono a 16 kHz en español. */
  async transcribe(model: WhisperModel, audio: Float32Array): Promise<string> {
    await this.prepare(model, () => undefined);
    const engine = this.engine!;
    try {
      return await engine.transcribe(audio);
    } finally {
      this.touch();
    }
  }

  dispose(): void {
    clearTimeout(this.idleTimer);
    this.engine?.kill();
    this.engine = null;
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), IDLE_MS);
    this.idleTimer.unref();
  }
}
