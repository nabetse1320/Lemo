import { createRecognizer, prepareWhisper, SttError, whisperModelStatus, type ListenOptions, type Recognizer } from "./stt";
import { WHISPER_MODELS, type CharacterState, type PublicSettings } from "../shared/types";

/**
 * Dictado por voz: se habla y el texto se añade al campo de mensaje, sin enviarlo. También aquí vive
 * el reconocedor compartido (SttHolder) que usan el dictado y el modo llamada: solo uno a la vez.
 */

/** Acción opcional de una nota del chat (p. ej. "Abrir privacidad de voz"). */
export interface NoticeAction {
  label: string;
  run(): void;
}

/** Lo que el dictado y el modo llamada necesitan del chat. Lo implementa ChatPanel. */
export interface VoiceUi {
  getInputText(): string;
  /** Pone el texto en el campo, lo enfoca y deja el cursor al final. */
  setInputText(text: string): void;
  /** Texto del campo mientras se dicta (null = el normal). */
  setPlaceholder(text: string | null): void;
  setDictating(on: boolean): void;
  /** Nivel del micrófono, de 0 a 1. */
  setLevel(level: number): void;
  /** Línea de estado (null = limpiar). */
  setStatus(text: string | null): void;
  notice(text: string, action?: NoticeAction): void;
  openSettings(tab: "ia"): void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase("es-ES") + text.slice(1);
}

function percent(fraction: number | undefined): string {
  return fraction === undefined ? "" : ` ${Math.round(Math.min(1, Math.max(0, fraction)) * 100)} %`;
}

/** Muestra un fallo de reconocimiento con una acción útil cuando la hay. */
export function reportSttError(err: unknown, ui: VoiceUi): void {
  if (!(err instanceof SttError)) {
    ui.notice(`No pude escuchar: ${errorText(err)}`);
    return;
  }
  switch (err.code) {
    case "privacy":
      ui.notice(err.message, {
        label: "Abrir privacidad de voz",
        run: () => window.lemo.openWindowsSettings("privacy-speech"),
      });
      return;
    case "microphone":
      ui.notice(err.message, {
        label: "Permisos del micrófono",
        run: () => window.lemo.openWindowsSettings("privacy-microphone"),
      });
      return;
    case "no-key":
      ui.notice(err.message, { label: "Abrir Ajustes", run: () => ui.openSettings("ia") });
      return;
    default:
      ui.notice(err.message);
  }
}

/**
 * Un único reconocedor para toda la app. Se crea al primer uso según los ajustes y se recrea si
 * cambian el motor o el modelo. Whisper se carga (y, la primera vez, se descarga) antes de escuchar.
 */
export class SttHolder {
  private recognizer: Recognizer | null = null;
  private key = "";

  private static keyOf(s: PublicSettings): string {
    return `${s.sttEngine}|${s.whisperModel}`;
  }

  /** Reconocedor para los ajustes actuales. */
  get(s: PublicSettings): Recognizer {
    if (!this.recognizer || SttHolder.keyOf(s) !== this.key) {
      this.dispose();
      this.recognizer = createRecognizer(s.sttEngine, { whisperModel: s.whisperModel });
      this.key = SttHolder.keyOf(s);
    }
    return this.recognizer;
  }

  /** Llamar al guardar ajustes: libera el reconocedor si cambiaron el motor o el modelo. */
  sync(s: PublicSettings): void {
    if (this.recognizer && SttHolder.keyOf(s) !== this.key) this.dispose();
  }

  dispose(): void {
    this.recognizer?.dispose();
    this.recognizer = null;
    this.key = "";
  }

  /**
   * Prepara el motor antes de la primera escucha. En Whisper: si el modelo no está descargado, muestra
   * el progreso de la descarga; si lo está, "Preparando Whisper…" solo si tarda más de 400 ms.
   */
  async ready(s: PublicSettings, onStatus: (text: string | null) => void): Promise<Recognizer> {
    const rec = this.get(s);
    // El Worker puede haberse cerrado por inactividad. Si sigue caliente, ensureLoaded lo reutiliza.
    if (s.sttEngine === "whisper") {
      const model = s.whisperModel;
      const label = WHISPER_MODELS[model].label;
      const { downloaded } = await whisperModelStatus(model);
      let slow: number | undefined;
      if (downloaded) {
        slow = window.setTimeout(() => onStatus("Preparando Whisper…"), 400);
      } else {
        onStatus(`Descargando Whisper (${label})…`);
      }
      try {
        await prepareWhisper(model, (p) => {
          // Con el modelo ya en caché, transformers.js también emite "download"/"progress" mientras lo lee
          // de la caché: no es una descarga, así que basta con el "Preparando Whisper…" del temporizador.
          if (downloaded) return;
          if (p.phase === "download") onStatus(`Descargando Whisper (${label})…${percent(p.fraction)}`);
          else if (p.phase === "load") onStatus("Preparando Whisper…");
        });
      } finally {
        if (slow !== undefined) window.clearTimeout(slow);
        onStatus(null);
      }
    }
    return rec;
  }
}

export interface DictationDeps {
  ui: VoiceUi;
  holder: SttHolder;
  settings(): PublicSettings | null;
  setCharacter(state: CharacterState): void;
}

/** Silencio de este tiempo (ms) da por terminada cada frase del dictado. */
const DICTATION_LISTEN: Omit<ListenOptions, "onState" | "onLevel"> = {
  endSilenceMs: 1200,
  startTimeoutMs: 8000,
  maxPhraseMs: 30000,
};

/** Dictado: escucha frases y las añade al campo de texto hasta que se para, se envía o hay un fallo. */
export class Dictation {
  private active = false;
  private stopping = false;
  private emptyStreak = 0;
  private recognizer: Recognizer | null = null;
  /** Indica si la sesión fue iniciada por el pulsador externo. */
  private pushToTalkOwned = false;
  private holdTimeout?: number;
  renewHold(): void {
    if (!this.pushToTalkOwned) return;
    window.clearTimeout(this.holdTimeout);
    this.holdTimeout = window.setTimeout(() => this.pushToTalkStop(), 1800);
  }
  /** Sesión vigente: cambia al parar o abortar, para descartar resultados viejos. */
  private session = 0;

  constructor(private readonly deps: DictationDeps) {}

  isActive(): boolean {
    return this.active;
  }

  /** Botón del micrófono: empieza a dictar o, si ya dicta, para tras la frase en curso. */
  toggle(): void {
    if (this.active) this.requestStop();
    else void this.start();
  }

  /** Inicia el dictado solo si no hay otra sesión de dictado activa. */
  pushToTalkStart(): void {
    if (this.active || !this.deps.settings()) return;
    this.pushToTalkOwned = true;
    this.renewHold();
    void this.start();
  }

  /** Al soltar, detiene únicamente el dictado iniciado por el pulsador. */
  pushToTalkStop(): void {
    if (!this.pushToTalkOwned) return;
    this.pushToTalkOwned = false;
    if (this.active) this.requestStop();
  }

  /** Cierra el dictado: la frase en curso se transcribe y se añade. */
  private requestStop(): void {
    this.stopping = true;
    this.recognizer?.stop();
  }

  /** Descarta el dictado sin transcribir lo que se estaba diciendo (Escape, al enviar, al cerrar). */
  abort(): void {
    if (!this.active) return;
    this.recognizer?.abort();
    this.end();
  }

  private async start(): Promise<void> {
    const s = this.deps.settings();
    if (!s || this.active) return;
    const id = ++this.session;
    this.active = true;
    this.stopping = false;
    this.emptyStreak = 0;
    this.deps.ui.setDictating(true);
    this.deps.setCharacter("listening");

    let rec: Recognizer;
    try {
      rec = await this.deps.holder.ready(s, (text) => this.deps.ui.setStatus(text));
    } catch (err) {
      if (this.session === id) this.fail(err);
      return;
    }
    if (this.session !== id) return;
    this.recognizer = rec;
    if (this.stopping) {
      this.end();
      return;
    }
    await this.listenLoop(id, rec);
  }

  private async listenLoop(id: number, rec: Recognizer): Promise<void> {
    let busyRetries = 0;
    while (this.session === id && this.active && !this.stopping) {
      this.deps.ui.setPlaceholder("Te escucho…");
      let text: string;
      try {
        text = await rec.listenOnce({
          ...DICTATION_LISTEN,
          onState: (state) => {
            if (this.session === id) this.deps.ui.setPlaceholder(state === "transcribing" ? "Transcribiendo…" : "Te escucho…");
          },
          onLevel: (level) => {
            if (this.session === id) this.deps.ui.setLevel(level);
          },
        });
      } catch (err) {
        if (this.session !== id) return;
        // Una escucha anterior aún cerrándose: se reintenta en un momento.
        if (err instanceof SttError && err.code === "busy" && busyRetries < 20) {
          busyRetries++;
          await wait(150);
          continue;
        }
        this.fail(err);
        return;
      }
      if (this.session !== id) return;
      if (text === "") {
        // Dos silencios seguidos (o parar sin haber hablado) terminan el dictado.
        if (this.stopping || (!this.pushToTalkOwned && ++this.emptyStreak >= 2)) break;
        continue;
      }
      this.emptyStreak = 0;
      this.append(text);
      if (this.stopping) break;
    }
    if (this.session === id) this.end();
  }

  /** Añade una frase al final del texto: con espacio si hace falta; mayúscula si el campo estaba vacío. */
  private append(text: string): void {
    const piece = text.trim();
    if (!piece) return;
    const current = this.deps.ui.getInputText();
    if (current.trim() === "") {
      this.deps.ui.setInputText(capitalize(piece));
      return;
    }
    const separator = /\s$/.test(current) ? "" : " ";
    this.deps.ui.setInputText(current + separator + piece);
  }

  private fail(err: unknown): void {
    this.end();
    reportSttError(err, this.deps.ui);
  }

  private end(): void {
    window.clearTimeout(this.holdTimeout);
    this.pushToTalkOwned = false;
    this.session++;
    this.active = false;
    this.stopping = false;
    this.recognizer = null;
    this.deps.ui.setDictating(false);
    this.deps.ui.setPlaceholder(null);
    this.deps.ui.setLevel(0);
    this.deps.setCharacter("idle");
  }
}
