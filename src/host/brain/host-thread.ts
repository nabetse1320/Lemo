// Un hilo sin fin en el portátil (shared/main-thread.ts), la conversación principal, la de un bot o la de un grupo: de dónde salen sus
// tramos, dónde se guarda su resumen y cómo lo ven las apps, que solo conocen su id.
import { readFileSync } from "node:fs";
import { DiaryKeeper, threadDiary, type IDiary } from "../../main/sessions/diary";
import { MainThread, type MainPage, type MainSource } from "../../main/sessions/main-thread";
import { dayOf, HOST_WRITER, MAIN_ID, segmentId, segmentOf, threadSummary } from "../../shared/main-thread";
import { writeNotice, type Notice } from "../../shared/notices";
import type { OpenedSession, Session, SessionSummary, SessionTurn, Settings } from "../../shared/types";
import { openJson, sealJson, type HostStorage } from "../storage";
import { isNotFound, removeIfExists, SerialQueue, writeFileAtomic } from "../util";

/** El tramo en el que se escribe. `messages` es la misma lista que usa la conversación abierta. */
interface OpenSegment {
  id: string;
  messages: SessionTurn[];
  goal?: SessionTurn;
  taskStart: number;
}

export interface HostThreadOptions {
  storage: HostStorage;
  /** MAIN_ID, el del bot o el del grupo. */
  id: string;
  title: () => string;
  /** Dónde se guarda su resumen, cifrado. */
  file: string;
  key: Buffer;
  settings: () => Settings;
  log: (msg: string) => void;
}

export class HostThread {
  readonly id: string;
  readonly title: () => string;
  readonly thread: MainThread;
  /** Se escribe solo con la memoria y el historial activos. */
  readonly diary: DiaryKeeper;
  current?: OpenSegment;
  /** Se borró algo o cambió desde fuera: el motor recuerda lo que ya no hay. */
  stale = false;
  private readonly storage: HostStorage;
  private readonly writes = new SerialQueue();

  constructor(private readonly opts: HostThreadOptions) {
    const { storage, id, file, key, settings } = opts;
    this.id = id;
    this.title = opts.title;
    this.storage = storage;
    const source: MainSource = {
      segments: () => this.stored().map((s) => ({ id: s.id, count: s.messages.length })),
      read: (segment, from, to) => storage.sessions.get(segment)?.messages.slice(from, to) ?? [],
      loadCheckpoint: () => this.load(),
      saveCheckpoint: (value) => {
        if (this.saves()) this.write(() => writeFileAtomic(file, sealJson(key, value)));
      },
    };
    this.thread = new MainThread(source, HOST_WRITER, () => this.current);
    const col = storage.diaryOf(id);
    const diary: IDiary = {
      list: () => col.index(Date.now()).flatMap((e) => col.get(e.id) ?? []),
      deleted: (entry) => col.index(Date.now()).some((e) => e.id === entry && "deletedAt" in e),
      write: async (entry) => void (await col.put(entry, entry.id)),
    };
    this.diary = new DiaryKeeper(id === MAIN_ID ? diary : threadDiary(diary, id), () => this.thread, () => this.saves() && settings().memory);
  }

  private saves(): boolean {
    return this.opts.settings().saveHistory;
  }

  private write(task: () => Promise<void>): void {
    this.writes.run(task).catch(() => this.opts.log("No pude guardar el resumen de una conversación."));
  }

  private load(): unknown {
    try {
      return openJson(this.opts.key, readFileSync(this.opts.file, "utf8"));
    } catch (err) {
      // Es desechable: se rehace con los mensajes.
      if (!isNotFound(err)) this.opts.log("No pude leer el resumen de una conversación.");
      return undefined;
    }
  }

  private stored(): Session[] {
    const { sessions } = this.storage;
    return sessions.index(Date.now()).flatMap((e) => (segmentOf(e.id)?.thread === this.id ? (sessions.get(e.id) ?? []) : []));
  }

  /** Se borró uno de sus tramos o, sin `segment`, el hilo entero con su bot. */
  forget(segment?: string): void {
    this.stale = true;
    if (segment === undefined) this.diary.cancel();
    if (segment === undefined || this.current?.id === segment) this.current = undefined;
    this.thread.forgetSummary();
    this.write(() => removeIfExists(this.opts.file));
  }

  /** El tramo de ese día, listo para escribir. Con el historial apagado sigue el que hubiera en memoria. */
  open(now: number): OpenSegment {
    const id = segmentId(dayOf(now), HOST_WRITER, this.id);
    if (this.current && (this.current.id === id || !this.saves())) return this.current;
    this.current = { id, messages: this.storage.sessions.get(id)?.messages.slice() ?? [], taskStart: 0 };
    return this.current;
  }

  /** Escribe en el tramo de hoy lo que terminó en otra conversación. Solo sin una petición en curso. */
  addNotice(notice: Notice, now: number): SessionTurn {
    const turn: SessionTurn = { role: "assistant", text: writeNotice(notice), at: now };
    this.open(now).messages.push(turn);
    this.thread.arrive(turn);
    return turn;
  }

  /** El último tramo escrito aquí, para retomar una tarea que se quedó a medias. */
  reopenLast(): OpenSegment | undefined {
    const last = this.stored().filter((s) => segmentOf(s.id)?.writer === HOST_WRITER).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    if (last) this.current = { id: last.id, messages: last.messages.slice(), taskStart: 0 };
    return this.current;
  }

  summary(stored: readonly Session[] = this.stored()): SessionSummary | undefined {
    return threadSummary(stored, this.id, this.title());
  }

  /** Como una sola conversación, con los últimos días. undefined si aún no hay nada. */
  session(): OpenedSession | undefined {
    const summary = this.summary();
    if (!summary) return undefined;
    const { messages, older } = this.thread.page();
    return { ...summary, messages, ...(older ? { older } : {}) };
  }

  /** Todo el hilo, para buscar en él. */
  whole(): Session | undefined {
    const stored = this.stored().sort((a, b) => (a.id < b.id ? -1 : 1));
    const summary = this.summary(stored);
    return summary && { ...summary, messages: stored.flatMap((s) => s.messages) };
  }

  page(before?: string): MainPage {
    return this.thread.page(before);
  }

  /** Borra un día o, sin él, todo el hilo. */
  async remove(day?: string): Promise<void> {
    for (const { id } of this.stored()) {
      if (day === undefined || segmentOf(id)?.day === day) await this.storage.sessions.remove(id, Date.now());
    }
  }
}
