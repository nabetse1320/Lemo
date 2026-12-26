// Graba la conversación en curso y la guarda (cifrada) en el SessionStore. Nunca loguea el texto.
import type { AssistantEvent, OpenedSession, ProviderId, Session, SessionSummary, SessionTokenUsage, SessionTurn, Settings } from "../../shared/types";
import { botIn } from "../../shared/bots";
import { dayOf, segmentId, segmentOf, segmentTitle, threadSummary, MAIN_ID, MAIN_TITLE } from "../../shared/main-thread";
import { chatForModel, readNotice, writeNotice, type Notice } from "../../shared/notices";
import { DiaryKeeper, threadDiary } from "./diary";
import { MainThread, type MainPage } from "./main-thread";
import { newSessionId, type SessionStore, type SessionView } from "./store";
import { retainedTurns, sessionTitle } from "./turns";
import type { Checkpoint, HistoryRange } from "../context/history";

export class SessionRecorder {
  private session: Session | null = null;
  private view?: SessionView;
  private checkpoint?: Checkpoint;
  private goal?: SessionTurn;
  private taskStart = 0;
  /** En un chat normal, lo que contestaron los bots y el motor aún no conoce. */
  private arrived: SessionTurn[] = [];
  /**
   * Está en su hilo sin fin: `session` es entonces el tramo de hoy de este PC (o ninguno, si aún no se ha
   * escrito) y el resto lo lee `thread`, que se conserva al ir y volver de otras conversaciones.
   */
  private inThread = false;
  private thread?: MainThread;
  /** Con el historial apagado, el hilo solo dura lo que Lemo esté abierto. */
  private unsaved: Session | null = null;

  /** Se escribe solo con la memoria y el historial activos. */
  readonly diary: DiaryKeeper;

  constructor(
    private readonly store: SessionStore,
    private readonly getSettings: () => Settings,
    /** El hilo sin fin que atiende: la principal, el de un bot o el de un grupo. */
    readonly threadId = MAIN_ID,
    private readonly threadTitle: () => string = () => MAIN_TITLE,
    /** En un grupo, cómo se guarda lo que dice el que habla. */
    private readonly signed: (text: string) => string = (text) => text,
  ) {
    const diary = store.diaryOf(threadId);
    this.diary = new DiaryKeeper(threadId === MAIN_ID ? diary : threadDiary(diary, threadId), () => this.ownThread(), () => {
      const s = getSettings();
      return s.memory && s.saveHistory;
    });
  }

  recoverySlot() {
    const id=this.currentId;
    const at=this.session?.messages.slice().reverse().find(t=>t.role==="user")?.at;
    return id && at ? {id,at,store:this.store.recovery()} : undefined;
  }

  /** Id de la conversación en curso, o null si todavía no hay ninguna. */
  get currentId(): string | null {
    return this.inThread ? this.threadId : this.session?.id ?? null;
  }

  /** Dónde se guarda lo que acompaña a la conversación (archivos, imágenes). */
  get storageId(): string | null {
    return this.session?.id ?? null;
  }

  /** Tiene abierto su hilo sin fin, no una conversación normal. */
  get onThread(): boolean {
    return this.inThread;
  }

  // ---------- El hilo sin fin ----------

  ownThread(): MainThread {
    return (this.thread ??= new MainThread(
      {
        segments: () => this.store.segments(this.threadId),
        read: (id, from, to) => this.store.readSegment(id, from, to),
        loadCheckpoint: () => this.store.threadCheckpoint(this.threadId),
        saveCheckpoint: (value) => {
          if (!this.getSettings().saveHistory) return;
          this.store.saveThreadCheckpoint(this.threadId, value).catch(() => console.error("No pude guardar el resumen de una conversación."));
        },
      },
      this.store.writer(),
      () => this.inThread && this.session
        ? { id: this.session.id, messages: this.session.messages, goal: this.goal, taskStart: this.taskStart }
        : undefined,
    ));
  }

  /** Abre el hilo. Antes hay que esperar a store.flush(): se lee lo guardado. */
  openThread(): OpenedSession {
    this.close();
    const thread = this.ownThread();
    this.inThread = true;
    this.session = this.unsaved ?? this.store.get(this.segmentOn(dayOf(Date.now()), thread.writer)) ?? null;
    this.unsaved = null;
    return this.threadView();
  }

  private segmentOn(day: string, writer: string): string {
    return segmentId(day, writer, this.threadId);
  }

  /** La conversación en curso, tal como está. */
  current(): OpenedSession | null {
    return this.inThread ? this.threadView() : structuredClone(this.session);
  }

  /** El hilo tal como está, sin abrirlo de nuevo ni parar lo que se esté haciendo. */
  threadView(): OpenedSession {
    const { messages, older } = this.ownThread().page();
    return { ...this.threadSummary(), messages, ...(older ? { older } : {}) };
  }

  /** El hilo como una sola conversación, para la lista. Sale también si aún no tiene mensajes. */
  threadSummary(items: readonly SessionSummary[] = this.store.list()): SessionSummary {
    const settings = this.getSettings();
    const now = Date.now();
    return threadSummary(items.filter((s) => segmentOf(s.id)?.thread === this.threadId), this.threadId, this.threadTitle()) ?? {
      id: this.threadId, title: this.threadTitle(), createdAt: now, updatedAt: now, messageCount: 0,
      provider: settings.provider, model: settings.providers[settings.provider].model,
    };
  }

  /** Texto para el motor (el historial guarda el original). */
  outgoing(text: string): string {
    return this.inThread ? this.ownThread().dated(text) : text;
  }

  /** ¿Lo escribió este PC? */
  ownsSegment(id: string): boolean {
    return segmentOf(id)?.writer === this.ownThread().writer;
  }

  threadPage(before?: string): MainPage {
    return this.ownThread().page(before);
  }

  /** Se borró un tramo del hilo: el resumen y lo que hubiera en memoria ya no valen. */
  forgetSegment(id: string): void {
    this.thread?.forgetSummary();
    if (this.unsaved?.id === id) this.unsaved = null;
    if (this.inThread && this.session?.id === id) {
      this.session = null;
      this.goal = undefined;
    }
  }

  /** Mensajes que decide si un motor apartado sigue valiendo (ver AssistantRouter). */
  turnCount(): number | undefined {
    return this.inThread ? this.ownThread().ownCount() : undefined;
  }

  /** El motor acaba de recibir modelTurns(). */
  seeded(): void {
    if (this.inThread) this.ownThread().markSeen();
    else this.arrived = [];
  }

  news(): SessionTurn[] {
    if (this.inThread) return this.ownThread().news();
    const { arrived } = this;
    this.arrived = [];
    return chatForModel(arrived);
  }

  /** Las conversaciones aparte, para buscar en ellas desde la principal. */
  *otherSessions(): Generator<Session> {
    for (const { id } of this.store.list()) {
      const s = segmentOf(id) || botIn(id) ? undefined : this.store.get(id);
      if (s) yield s;
    }
  }

  /** El tramo de hoy: se cambia al empezar una petición, nunca a mitad. */
  private useTodaySegment(now: number, settings: Settings): void {
    if (this.session && (this.session.id === this.segmentOn(dayOf(now), this.ownThread().writer) || !settings.saveHistory)) return;
    this.session = this.todaySegment(now, settings);
  }

  private todaySegment(now: number, settings: Settings): Session {
    const day = dayOf(now);
    const id = this.segmentOn(day, this.ownThread().writer);
    return this.store.get(id) ?? {
      id,
      title: segmentTitle(day, this.threadTitle()),
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      provider: settings.provider,
      model: settings.providers[settings.provider].model,
      messages: [],
    };
  }

  /**
   * Escribe en el hilo lo que terminó en otra conversación, también si ahora hay otra abierta. Antes hay que esperar a
   * store.flush(), y no puede haber una petición en curso en el hilo: se mezclaría con ella.
   */
  addNotice(notice: Notice, now = Date.now()): { segment: string; at: number } {
    const settings = this.getSettings();
    // El modelo es el del último mensaje de la conversación: un aviso no cambia con quién se habló (ver mayShareThread).
    const { provider, model } = this.threadSummary();
    const turn: SessionTurn = { role: "assistant", text: writeNotice(notice), at: now };
    if (this.inThread) this.useTodaySegment(now, settings);
    const s = this.inThread ? this.session! : this.unsaved ?? this.todaySegment(now, settings);
    s.messages.push(turn);
    s.messageCount++;
    s.updatedAt = Math.max(now, s.updatedAt + 1);
    Object.assign(s, { provider, model });
    this.ownThread().arrive(turn);
    if (this.inThread) this.persist(settings);
    else if (settings.saveHistory) this.store.save(s).catch(() => console.error("No pude guardar un aviso en una conversación."));
    else this.unsaved = s;
    return { segment: s.id, at: now };
  }

  /** Deja la conversación en curso; la siguiente petición empieza otra. */
  private close(): void {
    if (this.inThread && this.session && !this.getSettings().saveHistory) this.unsaved = this.session;
    this.inThread = false;
    this.session = null;
    this.view = undefined;
    this.checkpoint = this.goal = undefined;
    this.arrived = [];
  }

  // ---------- Contexto del modelo ----------

  /** Al enviar ya se grabó la petición nueva. El motor la añade con sus adjuntos. */
  modelTurns(): SessionTurn[] {
    if (this.inThread) return this.ownThread().modelTurns();
    const s = this.session;
    const view = this.view;
    if (!s || !view) return [];
    const start = this.checkpoint?.through ?? 0;
    const end = this.goal && s.messages.at(-1) === this.goal ? s.messages.length - 1 : s.messages.length;
    return chatForModel([
      ...(this.checkpoint?.retained ?? []),
      ...this.store.readPrefix(view, start, view.offset),
      ...s.messages.slice(Math.max(0, start - view.offset), end),
    ]);
  }

  /** Incluye lo que todavía no se ha guardado. Una búsqueda reciente puede terminar sin tocar SQLite. */
  history(): HistoryRange {
    if (this.inThread) return this.ownThread().history();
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

  /** Resumen de lo que ya no se le pasa entero al modelo. */
  summary(): string | undefined {
    return this.inThread ? this.ownThread().summary : this.checkpoint?.summary;
  }

  saveCheckpoint(summary: string, previous?: SessionTurn[]): void {
    if (this.inThread) return this.ownThread().saveCheckpoint(summary, previous);
    const s = this.session;
    if (!s || !this.goal || !summary) return;
    if (previous?.length) {
      // Solo se resumió el prefijo antiguo. La petición actual sigue después del cursor.
      const through = s.messageCount - s.messages.length + this.taskStart;
      this.checkpoint = { v: 1, summary, through, retained: previous };
      this.persist(this.getSettings());
      return;
    }
    const retained = retainedTurns(s.messages, this.taskStart, this.goal);
    this.checkpoint = { v: 1, summary, through: s.messageCount, retained };
    this.persist(this.getSettings());
  }

  /** Se llama al enviar un mensaje del usuario, antes de pasarlo al asistente. `as`: cómo se llama la conversación, si es nueva. */
  onUserMessage(text: string, as?: { id: string; title: string }): void {
    const settings = this.getSettings();
    if (this.inThread) this.useTodaySegment(Date.now(), settings);
    if (!this.session) {
      const now = Date.now();
      this.session = {
        id: as?.id ?? newSessionId(),
        title: as?.title ?? sessionTitle(text),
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
      this.close();
      return;
    }
    if (e.type === "bot_message") {
      // Lo que recibe entra como petición (onUserMessage).
      if (e.role !== "assistant" || !this.session) return;
      const turn: SessionTurn = { role: e.role, text: e.text, at: Date.now() };
      if (!this.inThread && readNotice(turn)?.kind === "message") this.arrived.push(turn);
      this.pushTurn(turn, this.getSettings());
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
    this.pushTurn({ role: "assistant", text: this.signed(text), at: Date.now() }, this.getSettings());
  }

  /** Convierte en la conversación en curso una guardada. Lanza Error si no existe. */
  open(id: string): Session {
    const s = this.store.preview(id);
    if (!s) throw new Error("No encontré esa conversación.");
    const checkpoint = this.store.checkpoint(id);
    this.inThread = false;
    this.session = s;
    this.view = this.store.track(s);
    this.goal = undefined;
    this.arrived = [];
    this.checkpoint = checkpoint;
    return structuredClone(s);
  }

  /** Se borraron todas: tampoco queda lo que no se había guardado. */
  forgetAll(): void {
    this.close();
    this.unsaved = null;
    this.thread?.forgetSummary();
  }

  /** Si la conversación borrada es la que está en curso, deja de grabarla. */
  forget(id: string): void {
    if (this.session?.id === id) this.close();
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
