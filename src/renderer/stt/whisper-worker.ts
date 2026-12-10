// Worker de Whisper (se compila a dist/stt-worker.js). Carga el modelo con transformers.js y
// transcribe. No importa nada de la página: solo el protocolo de whisper-protocol.ts.
import { env, pipeline, type ProgressInfo } from "@huggingface/transformers";
import { WHISPER_MODELS, type WhisperModel } from "../../shared/types";
import type { WhisperProgress } from "./types";
import type { WhisperDevice, WhisperWorkerIn, WhisperWorkerOut } from "./whisper-protocol";

// Configuración del entorno: debe quedar antes de crear el primer pipeline.
env.allowLocalModels = false; // los modelos vienen de Hugging Face, no de disco
env.useBrowserCache = true; // se guardan en la Cache API ("transformers-cache")
// Se modifica el objeto que ya existe (lo crea onnxruntime-web al importarse): reasignarlo rompería el enlace.
const onnxWasm = env.backends.onnx.wasm;
if (onnxWasm) {
  // Los .mjs/.wasm de ONNX Runtime se copian a dist/ort/ junto al worker.
  onnxWasm.wasmPaths = new URL("./ort/", self.location.href).href;
  // La página se carga con file://: no es "cross-origin isolated", así que no hay SharedArrayBuffer.
  onnxWasm.numThreads = 1;
  onnxWasm.proxy = false;
}

/** Pipeline de reconocimiento; la forma real es la de transformers.js, aquí solo lo que usamos. */
interface AsrOutput {
  text: string;
}
interface Transcriber {
  (audio: Float32Array, options: Record<string, unknown>): Promise<AsrOutput | AsrOutput[]>;
  dispose?: () => Promise<void>;
}

interface WorkerScope {
  postMessage(message: WhisperWorkerOut): void;
  onmessage: ((event: MessageEvent<WhisperWorkerIn>) => void) | null;
}
const scope = self as unknown as WorkerScope;

/** Modelo cargado (uno a la vez: al cambiar de modelo se libera el anterior). */
let current: { model: WhisperModel; transcriber: Transcriber } | null = null;
/** Dispositivo elegido la primera vez (WebGPU si hay adaptador, si no WASM). */
let device: WhisperDevice | null = null;
/** Las peticiones se atienden una a una, en orden. */
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event: MessageEvent<WhisperWorkerIn>) => {
  queue = queue.then(() => handle(event.data));
};

async function handle(msg: WhisperWorkerIn): Promise<void> {
  try {
    switch (msg.type) {
      case "status":
        post({ type: "status", id: msg.id, model: current?.model ?? null, device });
        return;
      case "load":
        await ensureLoaded(msg.model, msg.id);
        post({ type: "result", id: msg.id, op: "load" });
        return;
      case "transcribe": {
        const transcriber = await ensureLoaded(msg.model, msg.id);
        const output = await transcriber(msg.audio, {
          language: "spanish",
          task: "transcribe",
          chunk_length_s: 30,
          return_timestamps: false,
        });
        const first = Array.isArray(output) ? output[0] : output;
        post({ type: "result", id: msg.id, op: "transcribe", text: (first?.text ?? "").trim() });
        return;
      }
    }
  } catch (err) {
    post({ type: "error", id: msg.id, message: errorText(err) });
  }
}

async function ensureLoaded(model: WhisperModel, id: number): Promise<Transcriber> {
  if (current?.model === model) return current.transcriber;
  if (current) {
    const old = current.transcriber;
    current = null;
    await old.dispose?.().catch(() => undefined);
  }

  if (device === null) device = await detectDevice();
  const tracker = new ProgressTracker((progress) => post({ type: "progress", id, progress }));
  let transcriber: Transcriber;
  try {
    transcriber = await createPipeline(model, device, tracker);
  } catch (err) {
    // WebGPU puede fallar (driver, memoria de la GPU): se reintenta en CPU y se recuerda.
    if (device !== "webgpu") throw err;
    device = "wasm";
    transcriber = await createPipeline(model, device, tracker);
  }

  current = { model, transcriber };
  post({ type: "progress", id, progress: { phase: "ready" } });
  return transcriber;
}

async function createPipeline(
  model: WhisperModel,
  dev: WhisperDevice,
  tracker: ProgressTracker,
): Promise<Transcriber> {
  const dtype =
    dev === "webgpu"
      ? { encoder_model: model === "base" ? ("fp32" as const) : ("fp16" as const), decoder_model_merged: "q4" as const }
      : ("q8" as const);
  const pipe = await pipeline("automatic-speech-recognition", WHISPER_MODELS[model].id, {
    device: dev,
    dtype,
    progress_callback: (info: ProgressInfo) => tracker.feed(info),
  });
  return pipe as unknown as Transcriber;
}

async function detectDevice(): Promise<WhisperDevice> {
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown | null> } }).gpu;
  if (!gpu) return "wasm";
  try {
    return (await gpu.requestAdapter()) ? "webgpu" : "wasm";
  } catch {
    return "wasm";
  }
}

/**
 * Convierte los eventos de progreso de transformers.js (uno por archivo) en un WhisperProgress
 * agregado. Si llega el evento "progress_total" (bytes de todos los archivos), se usa ese.
 */
class ProgressTracker {
  private files = new Map<string, { loaded: number; total: number; done: boolean }>();
  private fromTotal = false;

  constructor(private readonly emit: (progress: WhisperProgress) => void) {}

  feed(info: ProgressInfo): void {
    switch (info.status) {
      case "initiate":
      case "download":
        this.entry(info.file);
        break;
      case "progress": {
        const e = this.entry(info.file);
        e.loaded = info.loaded;
        e.total = info.total;
        this.reportPerFile();
        break;
      }
      case "done": {
        this.entry(info.file).done = true;
        this.reportPerFile();
        break;
      }
      case "progress_total": {
        this.fromTotal = true;
        if (info.progress >= 100) {
          this.emit({ phase: "load" });
        } else {
          this.emit({ phase: "download", fraction: info.progress / 100, loaded: info.loaded, total: info.total });
        }
        break;
      }
      default:
        // "ready" lo emite ensureLoaded al terminar.
        break;
    }
  }

  private entry(file: string): { loaded: number; total: number; done: boolean } {
    let e = this.files.get(file);
    if (!e) {
      e = { loaded: 0, total: 0, done: false };
      this.files.set(file, e);
    }
    return e;
  }

  private reportPerFile(): void {
    if (this.fromTotal) return;
    let loaded = 0;
    let total = 0;
    let allDone = this.files.size > 0;
    for (const f of this.files.values()) {
      loaded += f.done ? f.total : f.loaded;
      total += f.total;
      if (!f.done) allDone = false;
    }
    if (allDone) {
      this.emit({ phase: "load" });
    } else {
      this.emit({
        phase: "download",
        fraction: total > 0 ? loaded / total : undefined,
        loaded,
        total: total > 0 ? total : undefined,
      });
    }
  }
}

function post(message: WhisperWorkerOut): void {
  scope.postMessage(message);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
