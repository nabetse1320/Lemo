import { WHISPER_MODELS, type SttEngine, type WhisperModel } from "../../shared/types";
import { startMic, type MicSession } from "./mic";
import {
  SttError,
  type ListenOptions,
  type Recognizer,
  type WhisperModelStatus,
  type WhisperProgress,
} from "./types";
import type { WhisperWorkerIn, WhisperWorkerOut } from "./whisper-protocol";

/** Menos de esta voz (ms) no se transcribe. */
const MIN_SPEECH_MS = 300;

/** Caché que usa transformers.js (su valor por defecto, env.cacheKey). */
const CACHE_NAME = "transformers-cache";

/**
 * Frases que Whisper inventa sobre silencio o ruido (sobre todo en español). Se comparan normalizadas
 * (sin mayúsculas, puntuación ni espacios sobrantes). Mantener esta lista aquí, en un único sitio.
 */
const WHISPER_ARTIFACTS: readonly string[] = [
  "Subtítulos realizados por la comunidad de Amara.org",
  "Subtítulos por la comunidad de Amara.org",
  "Gracias por ver el video",
  "¡Suscríbete!",
  "Gracias.",
  "Música",
  "[Música]",
  "(música)",
  "...",
];
const ARTIFACT_KEYS = new Set(WHISPER_ARTIFACTS.map(normalizeForCompare));

/** Un único Worker para toda la app, creado la primera vez que hace falta. */
let worker: Worker | null = null;
let nextRequestId = 1;

interface PendingRequest {
  resolve(message: WhisperWorkerOut): void;
  reject(error: SttError): void;
  onProgress?(progress: WhisperProgress): void;
}
const pending = new Map<number, PendingRequest>();

/** Reconocedor de Whisper: captura con mic.ts y transcribe en el Worker de transformers.js. */
export class WhisperRecognizer implements Recognizer {
  readonly engine: SttEngine = "whisper";
  private busy = false;
  private session: MicSession | null = null;
  private aborted = false;
  private disposed = false;

  constructor(private readonly model: WhisperModel) {}

  async listenOnce(options: ListenOptions): Promise<string> {
    if (this.disposed) throw new SttError("other", "El reconocedor de voz ya está cerrado.");
    if (this.busy) throw new SttError("busy", "Ya estoy escuchando.");
    this.busy = true;
    this.aborted = false;
    try {
      const session = await startMic(options);
      this.session = session;
      if (this.aborted) session.abort();
      const utterance = await session.done;
      this.session = null;
      if (this.aborted || utterance.speechMs < MIN_SPEECH_MS) return "";

      options.onState?.("transcribing");
      const text = await transcribe(this.model, utterance.audio);
      if (this.aborted || isArtifact(text)) return "";
      return text;
    } finally {
      this.session = null;
      this.busy = false;
    }
  }

  stop(): void {
    this.session?.stop();
  }

  abort(): void {
    this.aborted = true;
    this.session?.abort();
  }

  dispose(): void {
    this.abort();
    this.disposed = true;
    releaseWhisperWorkerIfIdle();
  }
}

/** ¿Está el modelo descargado en la caché del navegador? */
export async function whisperModelStatus(model: WhisperModel): Promise<WhisperModelStatus> {
  if (typeof caches === "undefined") return { downloaded: false };
  const modelId = WHISPER_MODELS[model].id;
  try {
    const cache = await caches.open(CACHE_NAME);
    const requests = await cache.keys();
    const downloaded = requests.some((r) => r.url.includes(modelId) && r.url.includes("decoder_model_merged"));
    return { downloaded };
  } catch {
    return { downloaded: false };
  }
}

/** Descarga (si hace falta) y carga el modelo en el Worker. */
export async function prepareWhisper(
  model: WhisperModel,
  onProgress?: (progress: WhisperProgress) => void,
): Promise<void> {
  try {
    await call({ type: "load", id: newRequestId(), model }, onProgress);
  } catch (err) {
    throw new SttError("other", `No pude preparar Whisper: ${errorText(err)}`);
  }
}

/** ¿Funciona WebGPU aquí? Si no, Whisper usa la CPU (WASM) y es bastante más lento. */
export async function hasWebGpu(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu) return false;
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

/** Forma mínima de WebGPU que usamos (no se añaden los tipos @webgpu/types). */
interface GpuLike {
  requestAdapter(): Promise<unknown | null>;
}

async function transcribe(model: WhisperModel, audio: Float32Array): Promise<string> {
  const reply = await call({ type: "transcribe", id: newRequestId(), model, audio });
  if (reply.type !== "result" || reply.op !== "transcribe") {
    throw new SttError("other", "Respuesta inesperada de Whisper.");
  }
  return reply.text;
}

/** Envía una petición al Worker y espera su respuesta final (los progress se reenvían aparte). */
function call(message: WhisperWorkerIn, onProgress?: (progress: WhisperProgress) => void): Promise<WhisperWorkerOut> {
  const w = getWorker();
  return new Promise<WhisperWorkerOut>((resolve, reject) => {
    pending.set(message.id, { resolve, reject, onProgress });
    const transfer: Transferable[] = message.type === "transcribe" ? [message.audio.buffer] : [];
    w.postMessage(message, transfer);
  });
}

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker("stt-worker.js", { type: "module" });
  created.onmessage = (event: MessageEvent<WhisperWorkerOut>) => dispatch(event.data);
  created.onerror = (event: ErrorEvent) => {
    const error = new SttError("other", `El motor de Whisper falló: ${event.message || "error desconocido"}`);
    created.terminate();
    if (worker === created) worker = null;
    for (const [id, request] of pending) {
      pending.delete(id);
      request.reject(error);
    }
  };
  worker = created;
  return created;
}

function dispatch(message: WhisperWorkerOut): void {
  const request = pending.get(message.id);
  if (!request) return;
  if (message.type === "progress") {
    request.onProgress?.(message.progress);
    return;
  }
  pending.delete(message.id);
  if (message.type === "error") {
    request.reject(new SttError("other", message.message));
  } else {
    request.resolve(message);
  }
}

/** Cierra el Worker (y los modelos cargados en él) si ya no hay peticiones en curso. */
function releaseWhisperWorkerIfIdle(): void {
  if (!worker || pending.size > 0) return;
  worker.terminate();
  worker = null;
}

function newRequestId(): number {
  return nextRequestId++;
}

/** Normaliza para comparar: minúsculas, sin puntuación ni símbolos, espacios colapsados. */
function normalizeForCompare(text: string): string {
  return text
    .toLocaleLowerCase("es")
    .replace(/[\p{P}\p{S}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Vacío o una alucinación conocida de Whisper. */
function isArtifact(text: string): boolean {
  const key = normalizeForCompare(text);
  return key === "" || ARTIFACT_KEYS.has(key);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
