// Graba la conversación en curso y la guarda (cifrada) en el SessionStore. Nunca loguea el texto.
import type { AssistantEvent, ProviderId, Session, SessionTokenUsage, SessionTurn, Settings } from "../../shared/types";
import { newSessionId, type SessionStore, type SessionView } from "./store";
import { sessionTitle } from "./turns";
import type { Checkpoint, HistoryRange } from "../context/history";

export class SessionRecorder {
  private session: Session | null = null;
  private view?: SessionView;
  private checkpoint?: Checkpoint;
  private goal?: SessionTurn;
  private taskStart = 0;

  constructor(
    private readonly store: SessionStore,
    private readonly getSettings: () => Settings,
  ) {}

  /** Id de la conversación en curso, o null si todavía no hay ninguna. */
  recoverySlot() {
    const id=this.session?.id;
    const at=this.session?.messages.slice().reverse().find(t=>t.role==="user")?.at;
    return id && at ? {id,at,store:this.store.recovery()} : undefined;
  }

  get currentId(): string | null {
    return this.session?.id ?? null;
  }

  /** Al enviar ya se grabó la petición nueva. El motor la añade con sus adjuntos. */
  modelTurns(): SessionTurn[] {
    const s = this.session;
    const view = this.view;
    if (!s || !view) return [];
    const start = this.checkpoint?.through ?? 0;
    const end = this.goal && s.messages.at(-1) === this.goal ? s.messages.length - 1 : s.messages.length;
    return [
      ...(this.checkpoint?.retained ?? []),
      ...this.store.readPrefix(view, start, view.offset),
      ...s.messages.slice(Math.max(0, start - view.offset), end),
    ];
  }

  /** Incluye lo que todavía no se ha guardado. Una búsqueda reciente puede terminar sin tocar SQLite. */
  history(): HistoryRange {
    const s = this.session;
    const store = this.store;
    const view = this.view;
    return {
      length: s?.messageCount ?? 0,
      *backwards(end) {
        if (!s || !view) return;
        for (let i = end - view.offset - 1; i >= 0; i--) yield s.messages[i];
        yield* store.readPrefix(view, 0, Math.min(end, view.offset), true);
      },
    };
  }

  lastCheckpoint(): Checkpoint | undefined {
    return this.checkpoint;
  }

  saveCheckpoint(summary: string, previous?: SessionTurn[]): void {
    const s = this.session;
    if (!s || !this.goal || !summary) return;
    if (previous?.length) {
      // Solo se resumió el prefijo antiguo. La petición actual sigue después del cursor.
      const through = s.messageCount - s.messages.length + this.taskStart;
      this.checkpoint = { v: 1, summary, through, retained: previous };
      this.persist(this.getSettings());
      return;
    }
    let correction: SessionTurn | undefined;
    for (let i = s.messages.length - 1; i >= this.taskStart; i--) {
      if (s.messages[i].role === "user") {
        correction = s.messages[i];
        break;
      }
    }
    const recent = s.messages.slice(Math.max(this.taskStart, s.messages.length - 3));
    if (correction && !recent.includes(correction)) recent.unshift(correction);
    // Conserva el encargo incluso si la tarea dura más que el historial visible.
    const retained = [this.goal, ...recent.filter(t => t !== this.goal)]
      .map(t => ({ ...t, text: t.text.length > 16_384 ? t.text.slice(0, 16_350) + "… [recortado]" : t.text }));
    this.checkpoint = { v: 1, summary, through: s.messageCount, retained };
    this.persist(this.getSettings());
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
      this.view = this.store.track(this.session);
    }
    this.taskStart = this.session.messages.length;
    this.goal = { role: "user", text, at: Date.now() };
    this.pushTurn(this.goal, settings);
  }

  /**
   * Se llama con cada evento del asistente. Guarda cada mensaje de Lemo al cerrarse (message_part y lo
   * que faltaba en message_done), los mensajes que el usuario escribió mientras trabajaba en el
   * momento en que le llegan (para que queden en orden) y el reinicio.
   */
  onAssistantEvent(e: AssistantEvent): void {
    if (e.type === "token_usage") {
      this.addTokenUsage(e.provider, e.model, e.cache, e.input, e.output);
      return;
    }
    if (e.type === "conversation_reset") {
      this.session = null;
      this.view = undefined;
      this.checkpoint = this.goal = undefined;
      return;
    }
    if (e.type === "interjection_read") {
      if (this.session && e.text.trim() !== "") {
        if (!this.goal) this.onUserMessage(e.text.trim());
        else this.pushTurn({ role: "user", text: e.text.trim(), at: Date.now() }, this.getSettings());
      }
      return;
    }
    let text: string;
    if (e.type === "message_part" || e.type==="notice" && e.verification) text = e.text;
    else if (e.type === "message_done") {
      this.goal = undefined;
      text = e.rest ?? e.text;
    } else return;
    text = text.trim();
    if (text === "" || !this.session) return;
    this.pushTurn({ role: "assistant", text, at: Date.now() }, this.getSettings());
  }

  /** Convierte en la conversación en curso una guardada. Lanza Error si no existe. */
  open(id: string): Session {
    const s = this.store.preview(id);
    if (!s) throw new Error("No encontré esa conversación.");
    const checkpoint = this.store.checkpoint(id);
    this.session = s;
    this.view = this.store.track(s);
    this.goal = undefined;
    this.checkpoint = checkpoint;
    return structuredClone(s);
  }

  /** Si la conversación borrada es la que está en curso, deja de grabarla. */
  forget(id: string): void {
    if (this.session?.id === id) {
      this.session = null;
      this.view = undefined;
      this.checkpoint = this.goal = undefined;
    }
  }

  /** Acumula el gasto de tokens de una tarea en su proveedor (uno por proveedor usado). */
  private addTokenUsage(
    provider: ProviderId,
    model: string,
    cache: number,
    input: number,
    output: number,
  ): void {
    const s = this.session;
    if (!s || (cache <= 0 && input <= 0 && output <= 0)) return;
    const list: SessionTokenUsage[] = (s.tokenUsage ??= []);
    let entry = list.find((u) => u.provider === provider);
    if (!entry) {
      entry = { provider, model, cache: 0, input: 0, output: 0 };
      list.push(entry);
    }
    entry.cache += cache;
    entry.input += input;
    entry.output += output;
    if (model) entry.model = model;
    s.updatedAt = Math.max(Date.now(), s.updatedAt + 1);
    this.persist(this.getSettings());
  }

  private pushTurn(turn: SessionTurn, settings: Settings): void {
    const s = this.session;
    if (!s) return;
    s.messages.push(turn);
    s.updatedAt = Math.max(turn.at, s.updatedAt + 1);
    s.messageCount++;
    s.provider = settings.provider;
    s.model = settings.providers[settings.provider].model;
    this.persist(settings);
  }

  /** Guarda la conversación en curso solo si el usuario tiene activado el historial. */
  private persist(settings: Settings): void {
    if (!this.session || !settings.saveHistory) return;
    this.store.save(this.session, this.checkpoint, this.view).catch(() => {
      console.error("No pude guardar la conversación; sigue abierta en memoria.");
    });
  }
}
