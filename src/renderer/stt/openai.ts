import { startMic, type MicSession } from "./mic";
import { encodeWav } from "./wav";
import { SttError, type ListenOptions, type Recognizer } from "./types";
import type { SttEngine } from "../../shared/types";

/** Menos de este voz (ms) no vale la pena enviarla: se descarta sin llamar a la API. */
const MIN_SPEECH_MS = 300;

/** Reconocedor con la API de transcripción de OpenAI (usa la clave guardada en el proceso principal). */
export class OpenAIRecognizer implements Recognizer {
  readonly engine: SttEngine = "openai";
  private busy = false;
  private session: MicSession | null = null;
  private aborted = false;
  private stopping = false;

  async listenOnce(options: ListenOptions): Promise<string> {
    if (this.busy) throw new SttError("busy", "Ya estoy escuchando.");
    this.busy = true;
    this.aborted = false;
    this.stopping = false;
    try {
      const session = await startMic(options);
      this.session = session;
      if (this.aborted || this.stopping) session.abort();
      const utterance = await session.done;
      this.session = null;
      if (this.aborted || utterance.speechMs < MIN_SPEECH_MS) return "";

      options.onState?.("transcribing");
      const wav = encodeWav(utterance.audio);
      try {
        const text = await window.lemo.transcribeOpenAI(wav);
        return text.trim();
      } catch (err) {
        throw mapOpenAIError(err);
      }
    } finally {
      this.session = null;
      this.busy = false;
    }
  }

  stop(): void {
    this.stopping = true;
    this.session?.stop();
  }

  abort(): void {
    this.aborted = true;
    this.session?.abort();
  }

  dispose(): void {
    this.abort();
  }
}

/** Quita el prefijo que Electron añade a los errores de invoke y clasifica el motivo. */
function mapOpenAIError(err: unknown): SttError {
  const raw = err instanceof Error ? err.message : String(err);
  const message = raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "").trim();
  if (/clave/i.test(message)) return new SttError("no-key", message);
  return new SttError("other", message);
}
