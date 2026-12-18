import { stripMarkdown } from "./markdown";
import { reportSttError, SttHolder, type VoiceUi } from "./dictation";
import { retainWhisper, SttError, type ListenOptions, type Recognizer } from "./stt";
import { cancelSpeech, speak, speakQueued, speechIdle } from "./voice";
import type { CharacterState, PublicSettings } from "../shared/types";

/**
 * Modo llamada: Lemo escucha, envía lo que oye y lee la respuesta en voz alta, en bucle. El micrófono
 * está cerrado mientras Lemo habla (así no se oye a sí mismo).
 */

/** Lo que el modo llamada necesita del chat además de VoiceUi. */
export interface CallUi extends VoiceUi {
  setCallActive(on: boolean): void;
  setCallStatus(text: string): void;
  /** Nivel del micrófono de la llamada, de 0 a 1. */
  setCallLevel(level: number): void;
  setCallInterruptVisible(on: boolean): void;
  /** Muestra el mensaje del usuario en la conversación y lo envía a Lemo como mensaje de llamada. */
  sendVoiceMessage(text: string): void;
}

export interface CallDeps {
  ui: CallUi;
  holder: SttHolder;
  settings(): PublicSettings | null;
  setCharacter(state: CharacterState): void;
}

const LISTEN: Omit<ListenOptions, "onState" | "onLevel"> = {
  endSilenceMs: 900,
  startTimeoutMs: 15000,
  maxPhraseMs: 30000,
};
/** Escuchas seguidas sin voz (15 s cada una) antes de colgar por inactividad: unos 60 s. */
const MAX_EMPTY_LISTENS = 4;
const APOLOGY = "Perdona, hubo un problema.";
const ENDED = "Llamada terminada.";
const INACTIVE = "Llamada terminada por inactividad.";

export class CallController {
  private active = false;
  private releaseWhisper?: () => void;
  /** Cargando el motor antes de la primera escucha. */
  private preparing = false;
  /** Lemo pide permiso para controlar el equipo: el micrófono se pausa hasta que el usuario responde. */
  private paused = false;
  /** Se envió un mensaje y aún no llegó la respuesta completa. */
  private awaitingReply = false;
  /** La respuesta de Lemo está en el reproductor del sistema (micrófono cerrado). */
  private speaking = false;
  private listening = false;
  private transcribing = false;
  private emptyStreak = 0;
  /** El usuario pulsó "Nueva conversación" mientras Lemo respondía: su respuesta cortada no cuelga la llamada. */
  private expectStopped = false;
  /** El usuario pulsó «Interrumpir» mientras Lemo seguía trabajando: no se leen más mensajes de esa respuesta. */
  private silenced = false;
  private recognizer: Recognizer | null = null;
  /** Escucha en curso; al cancelarla cambia, para ignorar su resultado. */
  private listenId = 0;
  /** Llamada en curso; cambia al colgar para descartar esperas pendientes. */
  private session = 0;
  /** Lectura en curso; cambia al interrumpirla o colgar, para ignorar su fin. */
  private speechId = 0;

  constructor(private readonly deps: CallDeps) {}

  isActive(): boolean {
    return this.active;
  }

  /** Estado del personaje según la llamada (index.ts lo aplica al recibir el estado del asistente). */
  characterState(): CharacterState {
    return this.describe().character;
  }

  async start(): Promise<void> {
    const s = this.deps.settings();
    if (!s || this.active) return;
    const id = ++this.session;
    this.active = true;
    if (s.sttEngine === "whisper") this.releaseWhisper = retainWhisper();
    this.preparing = true;
    this.paused = false;
    this.awaitingReply = false;
    this.speaking = false;
    this.listening = false;
    this.transcribing = false;
    this.expectStopped = false;
    this.emptyStreak = 0;
    this.deps.ui.setCallActive(true);
    this.render();

    let rec: Recognizer;
    try {
      rec = await this.deps.holder.ready(s, (text) => {
        if (text && this.session === id) this.deps.ui.setCallStatus(text);
      });
    } catch (err) {
      if (this.session !== id) return;
      this.preparing = false;
      reportSttError(err, this.deps.ui);
      this.hangUp();
      return;
    }
    if (this.session !== id || !this.active) return;
    this.preparing = false;
    this.recognizer = rec;
    this.goListen();
  }

  /** Cuelga: corta el micrófono y la voz, y oculta la barra. `message` es la nota que queda en el chat. */
  hangUp(message: string = ENDED): void {
    if (!this.active) return;
    const wasAwaiting = this.awaitingReply;
    this.session++;
    this.active = false;
    this.releaseWhisper?.();
    this.releaseWhisper = undefined;
    this.preparing = false;
    this.paused = false;
    this.awaitingReply = false;
    this.expectStopped = false;
    this.cancelListen();
    this.recognizer = null;
    this.speechId++;
    this.speaking = false;
    cancelSpeech();
    this.deps.ui.setCallActive(false);
    this.deps.ui.setCallLevel(0);
    if (!wasAwaiting) this.deps.setCharacter("idle");
    this.deps.ui.notice(message);
  }

  /** Botón "Interrumpir": calla a Lemo y vuelve a escuchar. */
  interrupt(): void {
    if (!this.speaking) return;
    // Si Lemo sigue trabajando, lo que escriba después de esta respuesta ya no se lee.
    if (this.awaitingReply) this.silenced = true;
    cancelSpeech();
  }

  /** Llega la respuesta completa: se lee en voz alta aunque la lectura esté desactivada en ajustes. */
  /** Un mensaje terminado mientras Lemo sigue trabajando («Reviso…»): se lee ya, en cola. */
  onMessagePart(text: string): void {
    if (!this.active || this.expectStopped || this.silenced) return;
    this.queueText(text);
  }

  /** Fin de la respuesta. `rest` es lo que no llegó antes como mensaje propio (lo que falta por leer). */
  onMessageDone(text: string, rest: string = text): void {
    if (!this.active) return;
    const silenced = this.silenced;
    this.silenced = false;
    if (this.expectStopped) {
      this.expectStopped = false;
      this.awaitingReply = false;
      this.goListen();
      return;
    }
    this.awaitingReply = false;
    // El botón de detener (o su atajo) corta la petición y la respuesta acaba en "(detenido)": se cuelga.
    if (/\(detenido\)\s*$/.test(text.trim())) {
      this.hangUp();
      return;
    }
    // Lo que falta suena detrás de los mensajes anteriores; al acabar todo, se vuelve a escuchar.
    if (!silenced && this.queueText(rest)) return;
    if (speechIdle()) {
      this.speaking = false;
      this.render();
      this.goListen();
    }
  }

  /** Encola un mensaje para leerlo tras los anteriores. false si no hay nada que leer. */
  private queueText(text: string): boolean {
    if (!("speechSynthesis" in window) || stripMarkdown(text).trim() === "") return false;
    const s = this.deps.settings();
    if (!s) return false;
    const id = this.speechId;
    this.speaking = true;
    this.render();
    speakQueued(
      text,
      { voiceName: s.voiceName, rate: s.voiceRate, pitch: s.voicePitch },
      {
        onEnd: () => {
          // Solo al vaciarse la cola: entre mensajes el micrófono sigue cerrado.
          if (id !== this.speechId || !speechIdle()) return;
          this.speaking = false;
          this.render();
          this.goListen();
        },
      },
    );
    return true;
  }

  /** Error del asistente: se avisa de palabra y se vuelve a escuchar. */
  onAssistantError(): void {
    if (!this.active) return;
    this.awaitingReply = false;
    if (!this.speakText(APOLOGY)) this.goListen();
  }

  /** Reinicio de la conversación. Si se reinicia mientras Lemo responde, la llamada sigue sin tocar el turno. */
  onConversationReset(): void {
    if (!this.active || this.awaitingReply) return;
    this.cancelListen();
    this.goListen();
  }

  /** El usuario pulsó "Nueva conversación": si Lemo estaba respondiendo, esa respuesta cortada no cuelga la llamada. */
  onUserNewConversation(): void {
    if (this.active && this.awaitingReply) this.expectStopped = true;
  }

  /** Lemo pide permiso para controlar el equipo: se pausa la escucha hasta que el usuario responde. */
  onApprovalRequested(): void {
    if (!this.active) return;
    this.paused = true;
    this.cancelListen();
    this.render();
  }

  onApprovalAnswered(): void {
    if (!this.active || !this.paused) return;
    this.paused = false;
    this.goListen();
  }

  /** Empieza a escuchar si la llamada está libre (no hay escucha, respuesta, aprobación ni lectura en curso). */
  private goListen(): void {
    const rec = this.recognizer;
    if (!this.active || !rec || this.preparing || this.listening || this.paused || this.awaitingReply || this.speaking) {
      this.render();
      return;
    }
    const id = ++this.listenId;
    this.listening = true;
    this.transcribing = false;
    this.render();
    rec
      .listenOnce({
        ...LISTEN,
        onState: (state) => {
          if (id !== this.listenId || state !== "transcribing") return;
          this.transcribing = true;
          this.render();
        },
        onLevel: (level) => {
          if (id === this.listenId) this.deps.ui.setCallLevel(level);
        },
      })
      .then(
        (text) => this.onHeard(id, text),
        (err: unknown) => this.onListenError(id, err),
      );
  }

  private onHeard(id: number, text: string): void {
    if (id !== this.listenId) return;
    this.listening = false;
    this.transcribing = false;
    if (!this.active) return;
    if (text === "") {
      if (++this.emptyStreak >= MAX_EMPTY_LISTENS) {
        this.hangUp(INACTIVE);
        return;
      }
      this.goListen();
      return;
    }
    this.emptyStreak = 0;
    this.awaitingReply = true;
    this.silenced = false;
    this.render();
    this.deps.ui.sendVoiceMessage(text);
  }

  private onListenError(id: number, err: unknown): void {
    if (id !== this.listenId) return;
    this.listening = false;
    this.transcribing = false;
    if (!this.active) return;
    if (err instanceof SttError && err.code === "busy") {
      // La escucha anterior aún se está cerrando: se reintenta en un momento.
      window.setTimeout(() => this.goListen(), 200);
      return;
    }
    reportSttError(err, this.deps.ui);
    this.hangUp();
  }

  /** Lee la respuesta. Devuelve false si no hay nada que leer o no hay voz (entonces no se espera el fin). */
  private speakText(text: string): boolean {
    if (!("speechSynthesis" in window) || stripMarkdown(text).trim() === "") return false;
    const s = this.deps.settings();
    if (!s) return false;
    const id = ++this.speechId;
    this.speaking = true;
    this.render();
    speak(
      text,
      { voiceName: s.voiceName, rate: s.voiceRate, pitch: s.voicePitch },
      {
        onEnd: () => {
          if (id !== this.speechId) return;
          this.speaking = false;
          this.goListen();
        },
      },
    );
    return true;
  }

  private cancelListen(): void {
    const wasListening = this.listening;
    this.listenId++;
    this.listening = false;
    this.transcribing = false;
    if (wasListening) this.recognizer?.abort();
  }

  private describe(): { text: string; character: CharacterState } {
    if (this.preparing) return { text: "Preparando…", character: "idle" };
    if (this.paused) return { text: "Esperando tu permiso…", character: "thinking" };
    if (this.speaking) return { text: "Hablando…", character: "talking" };
    if (this.listening) {
      return this.transcribing
        ? { text: "Transcribiendo…", character: "thinking" }
        : { text: "Te escucho…", character: "listening" };
    }
    if (this.awaitingReply) return { text: "Pensando…", character: "thinking" };
    return { text: "…", character: "idle" };
  }

  private render(): void {
    if (!this.active) return;
    const { text, character } = this.describe();
    this.deps.ui.setCallStatus(text);
    this.deps.ui.setCallInterruptVisible(this.speaking);
    this.deps.setCharacter(character);
  }
}
