import type { SpokenAudio } from "../shared/local-voice";

/**
 * Lectura con las voces de Lemo: main convierte cada frase en audio (sherpa-onnx) y aquí se encadenan
 * con Web Audio. Mientras suena una frase ya se prepara la siguiente, así que solo se espera la primera.
 */

/** Una frase más larga se parte: cuanto más corta, antes empieza a sonar. Solo la primera hace esperar. */
const MAX_FIRST = 140;
const MAX_UNIT = 260;
/** Frases más cortas («¡Hola!», «Sr.») se leen junto con la siguiente. */
const MIN_UNIT = 16;
/** Segundos de audio que se tienen preparados por delante. */
const LOOKAHEAD_S = 12;
/** Silencio entre frases y dentro de una frase partida, a velocidad normal. */
const GAP_S = 0.36;
const SHORT_GAP_S = 0.12;
/** Volumen medio al que se iguala cada voz (cada modelo sale con el suyo) y tope para no saturar. */
const TARGET_RMS = 0.11;
const MAX_PEAK = 0.95;
const TICK_MS = 30;
/** Si la salida de sonido no arranca en este tiempo, se da la voz por fallida (nadie se queda esperando). */
const STALL_MS = 6000;

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u{200D}\u{FE0F}\u{20E3}]/gu;

/** Un punto tras esto no acaba la frase: «Sr. Pérez», «p. ej.», «8:30 a. m.», «J. García». */
const ABBREVIATION = /(?:^|[\s(¿¡«"])(?:\p{L}|srt?a?s?|sres|dra?|lic|ing|prof|uds?|vs|aprox|máx|mín|págs?|núm|tel|av|art|cap|ee|uu)\.\s+$/iu;

/** Parte el texto en frases cortas. Unidas dan exactamente el texto original. */
export function splitUnits(text: string): string[] {
  const units: string[] = [];
  let carry = "";
  for (const sentence of text.split(/(?<=[.!?…;:]["»”’)\]]*\s+)/)) {
    carry += sentence;
    if (carry.trim().length < MIN_UNIT || ABBREVIATION.test(carry)) continue;
    units.push(...shorten(carry, units.length === 0 ? MAX_FIRST : MAX_UNIT));
    carry = "";
  }
  if (carry) {
    if (carry.trim() === "" && units.length > 0) units[units.length - 1] += carry;
    else units.push(carry);
  }
  return units;
}

/** Parte una frase larga por la coma (o, si no hay, el espacio) más cercana a su mitad. */
function shorten(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const middle = text.length / 2;
  const nearest = (re: RegExp): number =>
    [...text.matchAll(re)]
      .map((m) => m.index + m[0].length)
      .filter((i) => i >= MIN_UNIT && i <= text.length - MIN_UNIT)
      .reduce((best, i) => (best < 0 || Math.abs(i - middle) < Math.abs(best - middle) ? i : best), -1);
  const comma = nearest(/,\s+/g);
  const at = comma > 0 ? comma : nearest(/\s+/g);
  return at > 0 ? [...shorten(text.slice(0, at), max), ...shorten(text.slice(at), max)] : [text];
}

/** Lo que se le da a la voz: sin emojis (los leería por su nombre). "" si no queda nada que decir. */
export function speakable(unit: string): string {
  const clean = unit.replace(EMOJI, " ").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(clean) ? clean : "";
}

/** Mensaje de un error de main, que llega como «Error invoking remote method '…': Error: mensaje». */
export function remoteErrorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");
}

export interface WordTime {
  /** Posición de la palabra en la frase. */
  start: number;
  end: number;
  /** Segundos desde que empieza a hablar. */
  at: number;
}

/**
 * Cuándo suena cada palabra. El motor no lo dice: se reparte la duración según lo que se tarda en decir
 * cada una (las cifras se leen con muchas letras y la puntuación deja una pausa).
 */
export function wordTimes(unit: string, seconds: number): WordTime[] {
  const words: (WordTime & { weight: number })[] = [];
  let total = 0;
  for (const m of unit.matchAll(/\S+/g)) {
    if (!/[\p{L}\p{N}]/u.test(m[0])) continue;
    const digits = m[0].match(/\p{N}/gu)?.length ?? 0;
    const letters = m[0].match(/\p{L}/gu)?.length ?? 0;
    const pause = /[,;:.!?…]\W*$/.test(m[0]) ? 3 : 0;
    words.push({ start: m.index, end: m.index + m[0].length, at: total, weight: letters + digits * 4 + 0.6 });
    total += words.at(-1)!.weight + pause;
  }
  if (words.length === 0) return [];
  // La pausa tras la última palabra no cuenta: el audio llega recortado hasta donde termina de hablar.
  const spoken = words.at(-1)!.at + words.at(-1)!.weight;
  return words.map(({ start, end, at }) => ({ start, end, at: (at / spoken) * seconds }));
}

/** Principio y fin de lo que se oye (sin el silencio de los extremos), y su volumen. */
export function measure(samples: Float32Array, sampleRate: number): { from: number; to: number; rms: number; peak: number } {
  const size = Math.max(1, Math.round(sampleRate * 0.01));
  let from = -1;
  let to = 0;
  let energy = 0;
  let counted = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += size) {
    const end = Math.min(samples.length, i + size);
    let sum = 0;
    for (let j = i; j < end; j++) {
      const v = samples[j]!;
      sum += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    if (Math.sqrt(sum / (end - i)) < 0.008) continue;
    if (from < 0) from = i;
    to = end;
    energy += sum;
    counted += end - i;
  }
  if (from < 0) return { from: 0, to: 0, rms: 0, peak: 0 };
  // Un poco de margen: las consonantes suaves del principio y el final quedan por debajo del umbral.
  const margin = Math.round(sampleRate * 0.03);
  return { from: Math.max(0, from - margin), to: Math.min(samples.length, to + margin), rms: Math.sqrt(energy / counted), peak };
}

export interface LocalOptions {
  voiceName: string;
  rate: number;
  pitch: number;
}

export interface LocalHandlers {
  onStart(): void;
  onWord(word: string): void;
  onText(text: string): void;
  onEnd(): void;
  /** La voz falló: `rest` es lo que quedó sin leer. */
  onFail(rest: string, message: string): void;
}

interface Cue {
  at: number;
  text: string;
  word: string;
}

let context: AudioContext | null = null;
let sleep: ReturnType<typeof setTimeout> | undefined;

/** Despierta la salida de audio (una lectura nueva nunca empieza en pausa). */
function wake(): AudioContext {
  clearTimeout(sleep);
  context ??= new AudioContext();
  if (context.state !== "running") void context.resume();
  return context;
}

/** Sin nada que leer se duerme, para no tener la tarjeta de sonido ocupada. */
function rest(): void {
  clearTimeout(sleep);
  sleep = setTimeout(() => void context?.suspend(), 3000);
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/** Una lectura en marcha. */
export class LocalPlayback {
  private readonly ctx = wake();
  private readonly units: string[];
  private readonly sources = new Set<AudioBufferSourceNode>();
  private cues: Cue[] = [];
  /** Siguiente frase que hay que preparar. */
  private next = 0;
  private busy = false;
  private stopped = false;
  private started = false;
  private startsAt = 0;
  /** Momento en que termina lo ya preparado. */
  private endsAt = 0;
  private gain = 0;
  /** Silencio que pide la frase anterior. */
  private gap = 0;
  private failure: string | null = null;
  private paused = false;
  /** Desde cuándo está parada la salida de sonido sin que nadie la haya pausado. */
  private stalledAt = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(text: string, private readonly opts: LocalOptions, private readonly handlers: LocalHandlers) {
    this.units = splitUnits(text);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    void this.fill();
  }

  pause(): void {
    this.paused = true;
    void this.ctx.suspend();
  }

  resume(): void {
    this.paused = false;
    void this.ctx.resume();
  }

  stop(): void {
    if (this.stopped) return;
    this.finish();
    window.lemo.cancelLocalVoice();
  }

  private finish(): void {
    this.stopped = true;
    clearInterval(this.timer);
    for (const s of this.sources) s.stop();
    this.sources.clear();
    rest();
  }

  /** Prepara frases hasta tener LOOKAHEAD_S por delante. */
  private async fill(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    while (!this.stopped && this.failure === null && this.next < this.units.length && this.endsAt - this.ctx.currentTime < LOOKAHEAD_S) {
      const unit = this.units[this.next]!;
      const spoken = speakable(unit);
      let audio: SpokenAudio | null = null;
      if (spoken) {
        try {
          // El tono se cambia al reproducir (más rápido suena más agudo): la voz lo compensa hablando a otro ritmo.
          audio = await window.lemo.speakLocalVoice(this.opts.voiceName, spoken, clamp(this.opts.rate / this.opts.pitch, 0.25, 4));
          if (!audio) throw new Error("La lectura se interrumpió.");
        } catch (err) {
          if (!this.stopped) this.failure = remoteErrorText(err);
          break;
        }
      }
      if (this.stopped) return;
      this.schedule(unit, audio);
      this.next++;
    }
    this.busy = false;
  }

  private schedule(unit: string, audio: SpokenAudio | null): void {
    const earliest = this.ctx.currentTime + 0.03;
    let at = Math.max(earliest, this.endsAt + this.gap);
    if (audio) {
      const samples = new Float32Array(audio.samples);
      const m = measure(samples, audio.sampleRate);
      if (m.to > m.from) {
        const buffer = this.ctx.createBuffer(1, m.to - m.from, audio.sampleRate);
        buffer.copyToChannel(samples.subarray(m.from, m.to), 0);
        this.gain ||= clamp(TARGET_RMS / m.rms, 0.25, 4);
        const volume = this.ctx.createGain();
        volume.gain.value = Math.min(this.gain, MAX_PEAK / m.peak);
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = this.opts.pitch;
        source.connect(volume).connect(this.ctx.destination);
        source.onended = () => {
          this.sources.delete(source);
          volume.disconnect();
        };
        source.start(at);
        this.sources.add(source);
        const seconds = buffer.duration / this.opts.pitch;
        let from = 0;
        for (const w of wordTimes(unit, seconds)) {
          this.cues.push({ at: at + w.at, text: unit.slice(from, w.end), word: unit.slice(w.start, w.end) });
          from = w.end;
        }
        this.startsAt ||= at;
        at += seconds;
        if (from < unit.length) this.cues.push({ at, text: unit.slice(from), word: "" });
        this.endsAt = at;
        this.gap = (/[.!?…:;]["»”’)\]]*\s*$/.test(unit) ? GAP_S : SHORT_GAP_S) / this.opts.rate;
        return;
      }
    }
    // Solo emojis o símbolos: no suena, pero la cara sí los ve.
    this.cues.push({ at, text: unit, word: "" });
    this.startsAt ||= at;
    this.endsAt = Math.max(this.endsAt, at);
  }

  private tick(): void {
    if (this.stopped) return;
    if (this.ctx.state !== "running") {
      if (this.paused) this.stalledAt = 0;
      else if (this.stalledAt === 0) this.stalledAt = Date.now();
      else if (Date.now() - this.stalledAt > STALL_MS) this.fail("No hay salida de sonido.");
      return;
    }
    this.stalledAt = 0;
    const now = this.ctx.currentTime;
    if (!this.started && this.startsAt > 0 && now >= this.startsAt) {
      this.started = true;
      this.handlers.onStart();
    }
    while (!this.stopped && this.cues.length > 0 && this.cues[0]!.at <= now) {
      const cue = this.cues.shift()!;
      this.handlers.onText(cue.text);
      // Si la ventana iba con retraso, la boca solo sigue la palabra actual.
      if (cue.word && !(this.cues[0] && this.cues[0].at <= now)) this.handlers.onWord(cue.word);
    }
    if (this.stopped) return;
    if (this.next < this.units.length && this.failure === null) {
      void this.fill();
      return;
    }
    if (this.busy || this.cues.length > 0 || now < this.endsAt) return;
    if (this.failure !== null) {
      this.fail(this.failure);
      return;
    }
    this.finish();
    this.handlers.onEnd();
  }

  private fail(message: string): void {
    const rest = this.cues.map((c) => c.text).join("") + this.units.slice(this.next).join("");
    this.finish();
    this.handlers.onFail(rest, message);
  }
}
