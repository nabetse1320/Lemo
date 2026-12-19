import { SttError, type ListenOptions } from "./types";

/**
 * Captura de micrófono compartida por los motores "whisper" y "openai": abre el micrófono, detecta
 * voz con un VAD de energía y entrega una frase en Float32 mono a 16 kHz. El motor "windows" no la usa.
 */

const SAMPLE_RATE = 16000;
/** Tamaño del bloque de análisis: 512 muestras = 32 ms. */
const FRAME_SAMPLES = 512;
const FRAME_MS = (FRAME_SAMPLES * 1000) / SAMPLE_RATE;
/** Audio previo a la voz que se conserva (≈300 ms, en bloques de 32 ms). */
const PRE_ROLL_FRAMES = 10;
/** Bloques de voz seguidos necesarios para considerar que la voz ha empezado. */
const SPEECH_START_FRAMES = 3;
/** Umbral mínimo de energía, por si el suelo de ruido es casi cero. */
const MIN_THRESHOLD = 0.012;
/** El umbral es el suelo de ruido por este factor (como mínimo MIN_THRESHOLD). */
const NOISE_FACTOR = 3;
/** Velocidad de adaptación del suelo de ruido (EMA) mientras no hay voz. */
const NOISE_ALPHA = 0.02;
/** Con bargeIn (Lemo hablando): umbral mínimo, factor sobre el fondo y bloques seguidos (~190 ms) para empezar. */
const BARGE_MIN_THRESHOLD = 0.02;
const BARGE_NOISE_FACTOR = 4;
const BARGE_START_FRAMES = 6;
/** Silencio que se deja al final de la frase para no cortar la última sílaba (3200 muestras = 200 ms). */
const TAIL_PAD_SAMPLES = 200 * (SAMPLE_RATE / 1000);

const MIC_MESSAGE =
  "No tengo acceso al micrófono. Revisa que Windows permita usar el micrófono a las aplicaciones de escritorio.";

/** Audio de una frase. `audio` está vacío si no hubo voz. */
export interface Utterance {
  /** Float32 mono a 16 kHz, desde un poco antes de la voz hasta un poco después. */
  audio: Float32Array;
  /** Milisegundos de bloques con voz (para descartar ruidos cortos). */
  speechMs: number;
}

/** Una escucha de micrófono en curso. */
export interface MicSession {
  /** Resuelve al terminar la frase (por silencio, tiempo máximo, stop o abort). Nunca rechaza. */
  readonly done: Promise<Utterance>;
  /** Termina la frase ya: devuelve la voz oída, o vacío si aún no había voz. */
  stop(): void;
  /** Termina sin audio (done resuelve con un Utterance vacío). */
  abort(): void;
}

const EMPTY: Utterance = { audio: new Float32Array(0), speechMs: 0 };

/**
 * Abre el micrófono y empieza a escuchar una frase. Lanza SttError("microphone") si no hay permiso
 * o no hay micrófono. Cada escucha abre y libera el micrófono; es barato y evita que quede abierto.
 */
export async function startMic(options: ListenOptions): Promise<MicSession> {
  const stream = await openStream();

  let ctx: AudioContext;
  let source: MediaStreamAudioSourceNode;
  let processor: ScriptProcessorNode;
  try {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    source = ctx.createMediaStreamSource(stream);
    // ScriptProcessor (no AudioWorklet): la CSP de Lemo no permite cargar workers desde Blob.
    processor = ctx.createScriptProcessor(1024, 1, 1);
  } catch (err) {
    stopStream(stream);
    throw new SttError("other", `No pude iniciar el audio: ${errorText(err)}`);
  }

  let resolveDone!: (u: Utterance) => void;
  const done = new Promise<Utterance>((resolve) => (resolveDone = resolve));
  const vad = new Vad(options);
  let pending = new Float32Array(0);
  let closed = false;

  const close = (): void => {
    if (closed) return;
    closed = true;
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      processor.disconnect();
    } catch {
      // ya desconectado
    }
    stopStream(stream);
    ctx.close().catch(() => undefined);
  };

  const end = (u: Utterance): void => {
    if (closed) return;
    close();
    resolveDone(u);
  };

  processor.onaudioprocess = (event: AudioProcessingEvent): void => {
    if (closed) return;
    const input = event.inputBuffer.getChannelData(0);
    const merged = new Float32Array(pending.length + input.length);
    merged.set(pending);
    merged.set(input, pending.length);

    let offset = 0;
    while (merged.length - offset >= FRAME_SAMPLES) {
      const frame = merged.slice(offset, offset + FRAME_SAMPLES);
      offset += FRAME_SAMPLES;
      const result = vad.push(frame);
      if (result) {
        end(result);
        return;
      }
    }
    pending = merged.slice(offset);
  };

  source.connect(processor);
  // El nodo debe llegar al destino para que el navegador procese; no escribe nada en la salida.
  processor.connect(ctx.destination);
  // Devuelve la sesión enseguida para poder soltar durante la reanudación del audio.
  void ctx.resume().catch(() => end(EMPTY));
  options.onState?.("listening");

  return {
    done,
    stop: () => {
      if (closed) return;
      end(vad.finish());
    },
    abort: () => {
      end(EMPTY);
    },
  };
}

/** VAD por energía: decide cuándo empieza y termina la voz en bloques de 32 ms. */
class Vad {
  private noise: number | null = null;
  private candidate = 0;
  private speaking = false;
  private preRoll: Float32Array[] = [];
  private chunks: Float32Array[] = [];
  private total = 0;
  private lastVoicedEnd = 0;
  private silentSamples = 0;
  private voicedFrames = 0;
  private elapsedSamples = 0;

  constructor(private readonly options: ListenOptions) {}

  /** Procesa un bloque. Devuelve la frase cuando termina; null mientras sigue. */
  push(frame: Float32Array): Utterance | null {
    this.elapsedSamples += frame.length;
    const rms = rmsOf(frame);
    this.options.onLevel?.(Math.min(1, rms * 8));

    const barge = this.options.bargeIn === true;
    const threshold = Math.max((this.noise ?? rms) * (barge ? BARGE_NOISE_FACTOR : NOISE_FACTOR), barge ? BARGE_MIN_THRESHOLD : MIN_THRESHOLD);
    const voiced = rms > threshold;

    if (!this.speaking) {
      // El suelo de ruido solo aprende de bloques sin voz.
      if (!voiced) this.noise = this.noise === null ? rms : this.noise + (rms - this.noise) * NOISE_ALPHA;
      this.candidate = voiced ? this.candidate + 1 : 0;
      this.preRoll.push(frame);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();

      if (this.candidate >= (barge ? BARGE_START_FRAMES : SPEECH_START_FRAMES)) {
        this.speaking = true;
        this.chunks = [...this.preRoll];
        this.total = this.chunks.reduce((n, c) => n + c.length, 0);
        this.lastVoicedEnd = this.total;
        this.voicedFrames = this.candidate;
        this.silentSamples = 0;
        this.preRoll = [];
        this.options.onState?.("speech");
        return null;
      }
      if ((this.elapsedSamples * 1000) / SAMPLE_RATE >= this.options.startTimeoutMs) {
        return EMPTY;
      }
      return null;
    }

    this.chunks.push(frame);
    this.total += frame.length;
    if (voiced) {
      this.voicedFrames++;
      this.lastVoicedEnd = this.total;
      this.silentSamples = 0;
    } else {
      this.silentSamples += frame.length;
    }

    const silenceMs = (this.silentSamples * 1000) / SAMPLE_RATE;
    const lengthMs = (this.total * 1000) / SAMPLE_RATE;
    if (silenceMs >= this.options.endSilenceMs || lengthMs >= this.options.maxPhraseMs) {
      return this.utterance();
    }
    return null;
  }

  /** Termina la frase a petición: con voz devuelve lo oído; sin voz, vacío. */
  finish(): Utterance {
    return this.speaking ? this.utterance() : EMPTY;
  }

  private utterance(): Utterance {
    const all = new Float32Array(this.total);
    let offset = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, offset);
      offset += chunk.length;
    }
    const end = Math.min(this.total, this.lastVoicedEnd + TAIL_PAD_SAMPLES);
    return { audio: all.slice(0, end), speechMs: this.voicedFrames * FRAME_MS };
  }
}

function rmsOf(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

async function openStream(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" || name === "NotFoundError") throw new SttError("microphone", MIC_MESSAGE);
    throw new SttError("other", `No pude abrir el micrófono: ${errorText(err)}`);
  }
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
