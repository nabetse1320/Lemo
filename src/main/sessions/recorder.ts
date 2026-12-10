// Graba la conversación en curso y la guarda (cifrada) en el SessionStore. Nunca loguea el texto.
import type { AssistantEvent, Session, SessionTurn, Settings } from "../../shared/types";
import { MAX_SESSION_MESSAGES, newSessionId, type SessionStore } from "./store";
import { sessionTitle } from "./turns";

export class SessionRecorder {
  private session: Session | null = null;

  constructor(
    private readonly store: SessionStore,
    private readonly getSettings: () => Settings,
  ) {}

  /** Id de la conversación en curso, o null si todavía no hay ninguna. */
  get currentId(): string | null {
    return this.session?.id ?? null;
  }

  current(): Session | null {
    return this.session ? structuredClone(this.session) : null;
  }

  /** Mensajes de la conversación en curso (o [] si no hay). */
  turns(): SessionTurn[] {
    return this.session ? structuredClone(this.session.messages) : [];
  }

  /** Se llama al enviar un mensaje del usuario, antes de pasarlo al asistente. */
  onUserMessage(text: string): void {
    const settings = this.getSettings();
    if (!this.session) {
      const now = Date.now();
      this.session = {
        id: newSessionId(),
        title: sessionTitle(text),
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        provider: settings.provider,
        model: settings.providers[settings.provider].model,
        messages: [],
      };
    }
    this.pushTurn({ role: "user", text, at: Date.now() }, settings);
  }

  /** Se llama con cada evento del asistente. Solo guarda las respuestas completas y el reinicio. */
  onAssistantEvent(e: AssistantEvent): void {
    if (e.type === "conversation_reset") {
      this.session = null;
      return;
    }
    if (e.type !== "message_done") return;
    const text = e.text.trim();
    if (text === "" || !this.session) return;
    this.pushTurn({ role: "assistant", text, at: Date.now() }, this.getSettings());
  }

  /** Convierte en la conversación en curso una guardada. Lanza Error si no existe. */
  open(id: string): Session {
    const s = this.store.get(id);
    if (!s) throw new Error("No encontré esa conversación.");
    this.session = s;
    return structuredClone(s);
  }

  /** Si la conversación borrada es la que está en curso, deja de grabarla. */
  forget(id: string): void {
    if (this.session?.id === id) this.session = null;
  }

  private pushTurn(turn: SessionTurn, settings: Settings): void {
    const s = this.session;
    if (!s) return;
    s.messages.push(turn);
    if (s.messages.length > MAX_SESSION_MESSAGES) {
      s.messages.splice(0, s.messages.length - MAX_SESSION_MESSAGES);
    }
    s.updatedAt = turn.at;
    s.messageCount = s.messages.length;
    s.provider = settings.provider;
    s.model = settings.providers[settings.provider].model;
    this.persist(settings);
  }

  /** Guarda la conversación en curso solo si el usuario tiene activado el historial. */
  private persist(settings: Settings): void {
    if (!this.session || !settings.saveHistory) return;
    this.store.save(this.session).catch(() => {
      console.error("No pude guardar la conversación; sigue abierta en memoria.");
    });
  }
}
