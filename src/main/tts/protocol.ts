export interface WorkerRequest {
  id: number;
  /** Voz ya cargada con la misma clave = no se vuelve a cargar. */
  key: string;
  engine: "piper" | "supertonic";
  /** Bloque `model` de la configuración de sherpa-onnx. */
  model: Record<string, unknown>;
  threads: number;
  /** "" solo carga la voz. */
  text: string;
  speaker: number;
  speed: number;
}

export interface WorkerReply {
  id: number;
  samples?: Float32Array;
  sampleRate?: number;
  error?: string;
}
