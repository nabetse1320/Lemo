import type { SttEngine, WhisperModel } from "../../shared/types";

/**
 * Reconocimiento de voz en el renderer: una interfaz común para los tres motores (Whisper local,
 * Windows y OpenAI). El dictado y el modo llamada solo usan esto; no saben qué motor hay debajo.
 */

/** En qué punto está una escucha (para la interfaz). */
export type ListenState =
  /** Micrófono abierto, esperando a que el usuario hable. */
  | "listening"
  /** Se oye voz. */
  | "speech"
  /** La frase terminó y se está convirtiendo en texto. */
  | "transcribing";

export interface ListenOptions {
  /** Silencio (ms) tras la voz que da por terminada la frase. */
  endSilenceMs: number;
  /** Tiempo máximo (ms) esperando a que el usuario empiece a hablar; al pasar, listenOnce resuelve "". */
  startTimeoutMs: number;
  /** Duración máxima de una frase (ms); al llegar se corta y se transcribe lo oído. */
  maxPhraseMs: number;
  /**
   * Escucha mientras Lemo habla (para interrumpirlo): exige más voz y más fuerte que el ruido y el eco
   * de fondo antes de dar la frase por empezada. Solo los motores con micrófono propio (no "windows").
   */
  bargeIn?: boolean;
  onState?(state: ListenState): void;
  /** Nivel del micrófono, de 0 a 1, unas 30 veces por segundo (si el motor lo conoce; Windows no). */
  onLevel?(level: number): void;
}

export interface Recognizer {
  readonly engine: SttEngine;
  /**
   * Escucha UNA frase y devuelve su texto, limpio y sin espacios sobrantes ("" si no se dijo nada o
   * se cortó antes de hablar). Rechaza con un SttError si el motor no puede escuchar.
   * Solo una escucha a la vez: llamar mientras otra sigue en curso rechaza con SttError("busy").
   */
  listenOnce(options: ListenOptions): Promise<string>;
  /**
   * Corta la escucha en curso. Si ya había voz, se transcribe lo oído y listenOnce resuelve con ello;
   * si no, resuelve "". No hace nada si no hay escucha.
   */
  stop(): void;
  /** Corta sin transcribir (listenOnce resuelve "") y libera el micrófono. */
  abort(): void;
  /** Libera todo (micrófono, worker, proceso). El reconocedor no se puede volver a usar. */
  dispose(): void;
}

/** Motivos de fallo que la interfaz trata de forma distinta. */
export type SttErrorCode =
  /** El usuario o Windows no dan permiso de micrófono. */
  | "microphone"
  /** Windows: falta activar "Reconocimiento de voz en línea". */
  | "privacy"
  /** OpenAI: no hay clave de OpenAI guardada. */
  | "no-key"
  /** El motor no está disponible en este equipo. */
  | "unavailable"
  /** Ya hay una escucha en curso. */
  | "busy"
  /** Cualquier otro fallo (red, modelo, cuota...). */
  | "other";

/** Error de reconocimiento con un mensaje en español listo para mostrar. */
export class SttError extends Error {
  constructor(
    readonly code: SttErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SttError";
  }
}

/** Estado del modelo de Whisper en este equipo. */
export interface WhisperModelStatus {
  /** El modelo ya está descargado (en la caché del navegador). */
  downloaded: boolean;
}

/** Progreso de la descarga o carga del modelo de Whisper. */
export interface WhisperProgress {
  /** "download": bajando archivos; "load": preparando el modelo en la GPU/CPU; "ready": listo. */
  phase: "download" | "load" | "ready";
  /** De 0 a 1 si se conoce (descarga). */
  fraction?: number;
  /** Bytes descargados y totales, si se conocen. */
  loaded?: number;
  total?: number;
}

/** Lo que exporta src/renderer/stt/index.ts. */
export interface SttModule {
  createRecognizer(engine: SttEngine, options: { whisperModel: WhisperModel }): Recognizer;
  whisperModelStatus(model: WhisperModel): Promise<WhisperModelStatus>;
  /** Descarga (si hace falta) y carga el modelo. Resuelve cuando está listo; rechaza con SttError. */
  prepareWhisper(model: WhisperModel, onProgress?: (p: WhisperProgress) => void): Promise<void>;
  /** ¿Funciona WebGPU aquí? (si no, Whisper usa la CPU y es bastante más lento). */
  hasWebGpu(): Promise<boolean>;
}
