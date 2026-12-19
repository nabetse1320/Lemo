import { stripMarkdown } from "./markdown";

/**
 * Lectura en voz alta (speechSynthesis): lista de voces instaladas, elección de voz y reproducción
 * por trozos. Chromium/Windows puede cortar en silencio los textos muy largos, así que se reparten
 * en trozos cortos que se encolan uno detrás de otro.
 */

/** Longitud máxima de cada trozo, en caracteres. */
const MAX_CHUNK = 220;

export interface SpeakOptions {
  /** Nombre de la voz (SpeechSynthesisVoice.name). "" = automática (la primera en español). */
  voiceName: string;
  /** Velocidad: 1 = normal. */
  rate: number;
  /** Tono: 1 = normal. */
  pitch: number;
}

export interface SpeakEvents {
  /** Empieza a sonar el primer trozo. */
  onStart?(): void;
  /** La lectura termina: al acabar, por error o al cancelarla. */
  onEnd?(): void;
}

/**
 * Quien observa todas las lecturas (respuestas y pruebas de voz): el personaje, que habla mientras
 * suena y mueve la boca en cada palabra.
 */
export interface SpeechListener {
  onStart?(): void;
  /** Empieza a sonar una palabra (si la voz lo avisa). `rate` es la velocidad de lectura. */
  onWord?(word: string, rate: number): void;
  /**
   * Va sonando este trozo del texto (lo que hay hasta la palabra que empieza, con los emojis que la
   * preceden; al acabar cada trozo, el resto). Entre todos los avisos forman el texto completo.
   */
  onText?(text: string): void;
  onEnd?(): void;
}

let listener: SpeechListener | null = null;

export function setSpeechListener(next: SpeechListener | null): void {
  listener = next;
}

/** Una lectura en curso. Solo la lectura vigente puede disparar sus eventos. */
interface Playback {
  events: SpeakEvents | undefined;
}

let playback: Playback | null = null;

/** Lecturas en espera (speakQueued): suenan una detrás de otra al terminar la actual. */
interface QueuedSpeech {
  text: string;
  opts: SpeakOptions;
  events: SpeakEvents | undefined;
}

let queue: QueuedSpeech[] = [];

function hasSpeech(): boolean {
  return "speechSynthesis" in window;
}

/** ¿La voz es de español? */
export function isSpanishVoice(voice: SpeechSynthesisVoice): boolean {
  return voice.lang.toLowerCase().startsWith("es");
}

/** Voces instaladas: primero las españolas y luego el resto, cada grupo por nombre. */
export function listVoices(): SpeechSynthesisVoice[] {
  if (!hasSpeech()) return [];
  const byName = (a: SpeechSynthesisVoice, b: SpeechSynthesisVoice): number => a.name.localeCompare(b.name);
  const voices = speechSynthesis.getVoices();
  return [
    ...voices.filter(isSpanishVoice).sort(byName),
    ...voices.filter((v) => !isSpanishVoice(v)).sort(byName),
  ];
}

/** Se llama cuando el sistema termina de cargar las voces (es asíncrono). */
export function onVoicesChanged(cb: () => void): void {
  if (!hasSpeech()) return;
  speechSynthesis.addEventListener("voiceschanged", cb);
}

/** La voz pedida por nombre; si no existe o es "", la primera en español; si tampoco, null. */
export function resolveVoice(name: string): SpeechSynthesisVoice | null {
  const voices = listVoices();
  if (name) {
    const exact = voices.find((v) => v.name === name);
    if (exact) return exact;
  }
  return voices.find(isSpanishVoice) ?? null;
}

/** Quita el Markdown y parte el texto en trozos de como mucho MAX_CHUNK caracteres. */
function toChunks(text: string): string[] {
  const clean = stripMarkdown(text);
  const out: string[] = [];
  let current = "";
  // Frases: se corta después de . ! ? ; cuando hay un espacio detrás.
  for (const sentence of clean.split(/(?<=[.!?;])\s+/)) {
    for (const piece of wrapLong(sentence.trim())) {
      if (!piece) continue;
      if (current && current.length + 1 + piece.length > MAX_CHUNK) {
        out.push(current);
        current = piece;
      } else {
        current = current ? `${current} ${piece}` : piece;
      }
    }
  }
  if (current) out.push(current);
  return out;
}

/** Una frase de más de MAX_CHUNK caracteres se parte por espacios (y, si hace falta, a la fuerza). */
function wrapLong(sentence: string): string[] {
  if (sentence.length <= MAX_CHUNK) return [sentence];
  const parts: string[] = [];
  let line = "";
  for (const word of sentence.split(" ")) {
    if (word.length > MAX_CHUNK) {
      if (line) parts.push(line);
      line = "";
      for (let i = 0; i < word.length; i += MAX_CHUNK) parts.push(word.slice(i, i + MAX_CHUNK));
      continue;
    }
    if (line && line.length + 1 + word.length > MAX_CHUNK) {
      parts.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) parts.push(line);
  return parts;
}

/**
 * Lee el texto en voz alta. Cancela lo que estuviera sonando (y dispara su onEnd).
 * onStart se llama al empezar el primer trozo; onEnd, cuando termina el último, si hay error o si se cancela.
 */
export function speak(text: string, opts: SpeakOptions, events?: SpeakEvents): void {
  if (!hasSpeech()) return;
  cancelSpeech();
  play(text, opts, events);
}

/**
 * Lee el texto cuando termine lo que esté sonando (y lo que ya esperaba), sin cortarlo. Un texto que
 * no se puede leer (vacío) solo dispara su onEnd al llegarle el turno: sirve para saber cuándo acaba
 * la cola. Sin voz disponible, onEnd se llama enseguida.
 */
export function speakQueued(text: string, opts: SpeakOptions, events?: SpeakEvents): void {
  if (!hasSpeech()) {
    events?.onEnd?.();
    return;
  }
  if (playback === null && queue.length === 0) play(text, opts, events);
  else queue.push({ text, opts, events });
}

/** ¿No suena nada ni hay nada esperando? */
export function speechIdle(): boolean {
  return playback === null && queue.length === 0;
}

/** Empieza la siguiente lectura en espera, si hay. */
function playNext(): void {
  const next = queue.shift();
  if (next) play(next.text, next.opts, next.events);
}

function play(text: string, opts: SpeakOptions, events?: SpeakEvents): void {
  // Una lectura nueva nunca empieza en pausa (pauseSpeech es global en speechSynthesis).
  if (speechSynthesis.paused) speechSynthesis.resume();
  const chunks = toChunks(text);
  if (chunks.length === 0) {
    events?.onEnd?.();
    playNext();
    return;
  }

  const current: Playback = { events };
  playback = current;
  const voice = resolveVoice(opts.voiceName);

  const finish = (): void => {
    if (playback !== current) return;
    playback = null;
    current.events?.onEnd?.();
    listener?.onEnd?.();
    playNext();
  };

  chunks.forEach((chunk, index) => {
    const u = new SpeechSynthesisUtterance(chunk);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    } else {
      u.lang = "es-ES";
    }
    u.rate = opts.rate;
    u.pitch = opts.pitch;
    if (index === 0) {
      u.onstart = () => {
        if (playback !== current) return;
        current.events?.onStart?.();
        listener?.onStart?.();
      };
    }
    // Las voces de Windows avisan cuando empieza cada palabra: así la boca sigue lo que se dice.
    let spoken = 0;
    const reach = (end: number): void => {
      if (end <= spoken) return;
      listener?.onText?.(chunk.slice(spoken, end));
      spoken = end;
    };
    u.onboundary = (e) => {
      if (playback !== current || e.name !== "word") return;
      const length = e.charLength || chunk.slice(e.charIndex).search(/\s|$/);
      const word = chunk.substr(e.charIndex, length);
      reach(e.charIndex + length);
      if (word) listener?.onWord?.(word, opts.rate);
    };
    u.onend = () => {
      if (playback !== current) return;
      reach(chunk.length);
      if (index === chunks.length - 1) finish();
    };
    u.onerror = () => {
      // Un error corta también los trozos que quedan en la cola.
      if (playback !== current) return;
      speechSynthesis.cancel();
      finish();
    };
    speechSynthesis.speak(u);
  });
}

/** Detiene la lectura en curso (si hay) y dispara su onEnd. */
export function cancelSpeech(): void {
  if (!hasSpeech()) return;
  queue = [];
  const stopped = playback;
  if (!stopped && !speechSynthesis.speaking && !speechSynthesis.pending) return;
  playback = null;
  speechSynthesis.resume();
  speechSynthesis.cancel();
  stopped?.events?.onEnd?.();
  if (stopped) listener?.onEnd?.();
}

/**
 * Salta la lectura en curso y sigue con la siguiente en espera (si hay). Dispara el onEnd de la que
 * se salta.
 */
export function skipSpeech(): void {
  if (!hasSpeech()) return;
  const stopped = playback;
  if (!stopped) return;
  playback = null;
  speechSynthesis.cancel();
  stopped.events?.onEnd?.();
  listener?.onEnd?.();
  playNext();
}

/**
 * Pausa la lectura en curso (sigue en su sitio: resumeSpeech la continúa). Sirve en las llamadas para
 * callar a Lemo mientras se comprueba si quien habla es el usuario. Las voces de Windows dicen aún
 * 3 o 4 palabras (lo que ya tenían preparado) antes de callar.
 */
export function pauseSpeech(): void {
  if (hasSpeech() && playback !== null) speechSynthesis.pause();
}

export function resumeSpeech(): void {
  if (hasSpeech() && speechSynthesis.paused) speechSynthesis.resume();
}

/** Lecturas que esperan después de la actual. */
export function queuedSpeech(): number {
  return queue.length;
}

/** ¿Hay una lectura en curso? */
export function isSpeaking(): boolean {
  return playback !== null;
}
