import type { WhisperModel } from "../../shared/types";
import type { WhisperProgress } from "./types";

/**
 * Protocolo entre la página y el Worker de Whisper. Cada petición lleva un `id` que las respuestas
 * repiten; los `progress` son intermedios (una carga puede emitir muchos).
 */

/** Dispositivo de inferencia: GPU con WebGPU o CPU con WASM. */
export type WhisperDevice = "webgpu" | "wasm";

export type WhisperWorkerIn =
  /** Descarga (si hace falta) y carga el modelo. */
  | { type: "load"; id: number; model: WhisperModel }
  /** Transcribe audio Float32 mono a 16 kHz (el buffer se transfiere, no se copia). */
  | { type: "transcribe"; id: number; model: WhisperModel; audio: Float32Array }
  /** Pregunta qué modelo y dispositivo hay cargados. */
  | { type: "status"; id: number };

export type WhisperWorkerOut =
  | { type: "progress"; id: number; progress: WhisperProgress }
  | { type: "result"; id: number; op: "load" }
  | { type: "result"; id: number; op: "transcribe"; text: string }
  | { type: "status"; id: number; model: WhisperModel | null; device: WhisperDevice | null }
  | { type: "error"; id: number; message: string };
