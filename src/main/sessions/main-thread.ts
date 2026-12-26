// Lectura de un hilo que no se acaba (shared/main-thread.ts), el de la principal o el de un bot: junta los tramos de los
// equipos, prepara lo que recibe el modelo y recuerda qué ha visto ya. Lo usan el PC y Lemo Host; no sabe de Electron.
import { mergeByTime } from "../../shared/merge-sessions";
import { fullDay, segmentOf, HOST_WRITER } from "../../shared/main-thread";
import { noticeForModel, readNotice } from "../../shared/notices";
import type { SessionTurn } from "../../shared/types";
import type { HistoryRange } from "../context/history";
import { retainedTurns } from "./turns";

/** Lo que se carga de una vez al abrir o al subir: días enteros hasta llegar a estos mensajes. */
const PAGE_MESSAGES = 60;
/** Sin un resumen guardado, letras de los últimos días que se le pasan al modelo. Lo demás se busca. */
const UNSUMMARIZED_CHARS = 200_000;

export interface MainCheckpoint {
  v: 1;
  summary: string;
  /** Mensajes de cada tramo que ya cubre el resumen. Los demás tramos no los cubre. */
  through: Record<string, number>;
  retained: SessionTurn[];
}

/** El almacén de cada equipo, con los tramos de este hilo. */
export interface MainSource {
  segments(): Array<{ id: string; count: number }>;
  read(id: string, from: number, to: number): SessionTurn[];
  loadCheckpoint(): unknown;
  saveCheckpoint(value: MainCheckpoint): void;
}

/** El tramo en el que se escribe ahora, tal como está en memoria (puede ir por delante del disco). */
export interface MainCurrent {
  id: string;
  messages: readonly SessionTurn[];
  /** La petición en curso y su posición; sin ella, no hay ninguna. */
  goal?: SessionTurn;
  taskStart: number;
}

export interface MainPage {
  messages: SessionTurn[];
  /** Tramos de los que salen (para sus archivos). */
  segments: string[];
  older?: string;
}

interface Range {
  id: string;
  from: number;
  to: number;
}

function readTurn(value: unknown): SessionTurn | undefined {
  const t = value as Partial<SessionTurn> | null;
  if (typeof t !== "object" || t === null || (t.role !== "user" && t.role !== "assistant")) return undefined;
  if (typeof t.text !== "string" || !t.text.trim() || t.text.length > 20_000) return undefined;
  return typeof t.at === "number" && Number.isFinite(t.at) ? { role: t.role, text: t.text, at: t.at } : undefined;
}

export function readMainCheckpoint(value: unknown): MainCheckpoint | undefined {
  const c = value as Partial<MainCheckpoint> | null;
  if (typeof c !== "object" || c === null || c.v !== 1) return undefined;
  if (typeof c.summary !== "string" || !c.summary.trim() || c.summary.length > 6500) return undefined;
  if (typeof c.through !== "object" || c.through === null || Array.isArray(c.through)) return undefined;
  const through = Object.entries(c.through).filter(([id, n]) => segmentOf(id) && Number.isSafeInteger(n) && n >= 0);
  if (!Array.isArray(c.retained) || c.retained.length > 7) return undefined;
  const retained = c.retained.map(readTurn);
  if (retained.includes(undefined) || (retained[0] && retained[0].role !== "user")) return undefined;
  return { v: 1, summary: c.summary, through: Object.fromEntries(through), retained: retained as SessionTurn[] };
}

export class MainThread {
  private checkpoint?: MainCheckpoint;
  /** De cada tramo de otro equipo, cuántos mensajes tiene ya el motor en su contexto. */
  private seen = new Map<string, number>();
  /** Avisos de encargos y tareas escritos en el tramo propio que el motor aún no conoce. */
  private arrived: SessionTurn[] = [];

  constructor(
    private readonly source: MainSource,
    /** Nombre con el que escribe este equipo. */
    readonly writer: string,
    private readonly current: () => MainCurrent | undefined,
  ) {
    this.checkpoint = readMainCheckpoint(source.loadCheckpoint());
  }

  get summary(): string | undefined {
    return this.checkpoint?.summary;
  }

  /** Tras borrar algo: el resumen podía hablar de ello, así que se rehará con lo que queda. */
  forgetSummary(): void {
    this.checkpoint = undefined;
  }

  private mine(id: string): boolean {
    return segmentOf(id)?.writer === this.writer;
  }

  /** Todos los tramos, por día. El actual, con lo que hay en memoria. */
  private counts(): Array<{ id: string; count: number }> {
    const now = this.current();
    const list = this.source.segments().filter((s) => segmentOf(s.id) && s.id !== now?.id);
    if (now) list.push({ id: now.id, count: now.messages.length });
    return list.filter((s) => s.count > 0).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** El tramo que acaba en una petición que el motor aún no ha recibido. */
  private pending(): string | undefined {
    const now = this.current();
    return now?.goal && now.messages.at(-1) === now.goal ? now.id : undefined;
  }

  private read(r: Range): SessionTurn[] {
    if (r.to <= r.from) return [];
    const now = this.current();
    return now?.id === r.id ? now.messages.slice(r.from, r.to) : this.source.read(r.id, r.from, r.to);
  }

  private byDay(ranges: readonly Range[]): Array<[string, Range[]]> {
    const days = new Map<string, Range[]>();
    for (const r of ranges) {
      const day = segmentOf(r.id)!.day;
      const list = days.get(day);
      if (list) list.push(r);
      else days.set(day, [r]);
    }
    return [...days].sort(([a], [b]) => (a < b ? -1 : 1));
  }

  /** Un día seguido: lo de cada equipo, intercalado por hora. */
  private compose(ranges: readonly Range[]): SessionTurn[] {
    return ranges.map((r) => this.read(r)).reduce((a, b) => mergeByTime(a, b), []);
  }

  /**
   * Un día tal como lo lee el modelo: el primer mensaje lleva la fecha, y los que se escribieron en otro
   * equipo, desde dónde (lo que Lemo hizo entonces fue allí). Los avisos van aparte de lo que se dijo. El
   * historial guardado no cambia.
   */
  private forModel(day: string, ranges: readonly Range[]): SessionTurn[] {
    const elsewhere = new Set<SessionTurn>();
    const notices = new Set<SessionTurn>();
    const from = this.writer === HOST_WRITER ? "desde el PC" : "desde el móvil";
    const turns = ranges
      .map((r) => {
        const mine = this.mine(r.id);
        return this.read(r).flatMap((t) => {
          const n = readNotice(t);
          const list = n ? noticeForModel(n, t.at, mine ? "" : this.writer === HOST_WRITER ? "en el PC" : "en el portátil", t.role) : [{ ...t }];
          for (const x of list) (n ? notices : mine ? undefined : elsewhere)?.add(x);
          return list;
        });
      })
      .reduce((a, b) => mergeByTime(a, b), []);
    let dated = false;
    for (const t of turns) {
      // Los avisos ya dicen su fecha.
      if (t.role !== "user" || notices.has(t)) continue;
      const notes = [dated ? "" : fullDay(day), elsewhere.has(t) ? from : ""].filter(Boolean);
      dated = true;
      if (notes.length > 0) t.text = `[${notes.join(" · ")}]\n${t.text}`;
    }
    return turns;
  }

  /** Para empezar un motor: lo que conservó el resumen y todo lo posterior, sin la petición en curso. */
  modelTurns(): SessionTurn[] {
    const pending = this.pending();
    const ranges = this.counts().map(({ id, count }) => ({
      id,
      from: this.checkpoint?.through[id] ?? 0,
      to: id === pending ? count - 1 : count,
    }));
    const days = this.byDay(ranges.filter((r) => r.to > r.from));
    if (this.checkpoint) return [...this.checkpoint.retained, ...days.flatMap(([day, r]) => this.forModel(day, r))];
    const out: SessionTurn[][] = [];
    let left = UNSUMMARIZED_CHARS;
    for (const [day, r] of days.reverse()) {
      const turns = this.forModel(day, r);
      left -= turns.reduce((n, t) => n + t.text.length, 0);
      if (left < 0 && out.length > 0) break;
      out.unshift(turns);
    }
    return out.flat();
  }

  /** El primer mensaje de cada día le dice la fecha a un motor que ya estaba en marcha. */
  dated(text: string): string {
    const now = this.current();
    const day = now?.messages.filter((t) => !readNotice(t)).length === 1 ? segmentOf(now.id)?.day : undefined;
    // Lo que se dijo hoy en otro equipo ya se la da.
    return day && this.counts().filter((s) => segmentOf(s.id)!.day === day).length === 1 ? `[${fullDay(day)}]\n${text}` : text;
  }

  /** El motor acaba de recibir modelTurns(). */
  markSeen(): void {
    this.arrived = [];
    this.seen = new Map(this.counts().filter((s) => !this.mine(s.id)).map((s) => [s.id, s.count]));
  }

  /** Se escribió un aviso en el tramo de este equipo, sin que el motor lo sepa todavía. */
  arrive(turn: SessionTurn): void {
    this.arrived.push(turn);
  }

  /**
   * Lo que se habló en el otro equipo desde la última vez y los avisos que llegaron, para añadirlo al
   * historial del motor antes de la petición. Empieza por el usuario y acaba en Lemo: algunos modelos
   * exigen que se alternen.
   */
  news(): SessionTurn[] {
    const ranges = this.counts()
      .filter((s) => !this.mine(s.id))
      .map(({ id, count }) => ({ id, from: this.seen.get(id) ?? 0, to: count }))
      .filter((r) => r.to > r.from);
    const arrived = this.arrived.flatMap((t) => noticeForModel(readNotice(t)!, t.at, "", t.role));
    if (ranges.length === 0 && arrived.length === 0) return [];
    this.markSeen();
    const turns = mergeByTime(this.byDay(ranges).flatMap(([day, r]) => this.forModel(day, r)), arrived);
    if (turns[0].role === "assistant") {
      const from = this.writer === HOST_WRITER ? "el PC" : "el móvil";
      turns.unshift({ role: "user", text: `[Lo siguiente lo contestaste en ${from}]`, at: turns[0].at });
    }
    const last = turns[turns.length - 1];
    if (last.role === "user") turns.push({ role: "assistant", text: "(Sin respuesta en ese momento.)", at: last.at });
    return turns;
  }

  /**
   * Mensajes de este equipo sin la petición recién hecha ni los avisos que el motor aún no conoce: si no cambian, el
   * contexto que tenía sigue valiendo.
   */
  ownCount(): number {
    return this.counts().reduce((n, s) => n + (this.mine(s.id) ? s.count : 0), (this.pending() ? -1 : 0) - this.arrived.length);
  }

  /** Qué mensajes hay de cada día, por tramo. */
  days(): Array<{ day: string; through: Record<string, number> }> {
    return this.byDay(this.counts().map(({ id, count }) => ({ id, from: 0, to: count })))
      .map(([day, ranges]) => ({ day, through: Object.fromEntries(ranges.map((r) => [r.id, r.to])) }));
  }

  /** Lo que se habló un día, en orden. */
  day(day: string): SessionTurn[] {
    return this.compose(this.counts().filter((s) => segmentOf(s.id)!.day === day).map(({ id, count }) => ({ id, from: 0, to: count })));
  }

  /** Todo el hilo, para buscar. Los días se leen según hacen falta. */
  history(): HistoryRange {
    const days = this.byDay(this.counts().map(({ id, count }) => ({ id, from: 0, to: count })));
    const size = (r: Range[]) => r.reduce((n, x) => n + x.to, 0);
    const length = days.reduce((n, [, r]) => n + size(r), 0);
    const compose = (r: Range[]) => this.compose(r);
    return {
      length,
      between(from, to) {
        const before = days.filter(([day]) => day < from).reduce((n, [, r]) => n + size(r), 0);
        return { start: before, end: before + days.filter(([day]) => day >= from && day <= to).reduce((n, [, r]) => n + size(r), 0) };
      },
      *backwards(end) {
        let top = length;
        for (let i = days.length - 1; i >= 0; i--) {
          const start = top - size(days[i][1]);
          if (start < end) {
            const turns = compose(days[i][1]);
            for (let n = Math.min(end, top) - start - 1; n >= 0; n--) yield turns[n];
          }
          top = start;
        }
      },
    };
  }

  /** Los últimos días, o los anteriores a `before`. Siempre días enteros. */
  page(before?: string): MainPage {
    const days = this.byDay(this.counts().map(({ id, count }) => ({ id, from: 0, to: count })))
      .filter(([day]) => before === undefined || day < before);
    const messages: SessionTurn[][] = [];
    const segments: string[] = [];
    let total = 0;
    let first: string | undefined;
    while (days.length > 0 && total < PAGE_MESSAGES) {
      const [day, ranges] = days.pop()!;
      const turns = this.compose(ranges);
      messages.unshift(turns);
      segments.push(...ranges.map((r) => r.id));
      total += turns.length;
      first = day;
    }
    return { messages: messages.flat(), segments, ...(days.length > 0 && first ? { older: first } : {}) };
  }

  /** Guarda el resumen que acaba de hacer el motor (mismas reglas que SessionRecorder.saveCheckpoint). */
  saveCheckpoint(summary: string, previous?: SessionTurn[]): void {
    const now = this.current();
    if (!now?.goal || !summary) return;
    const through: Record<string, number> = {};
    for (const { id, count } of this.counts()) {
      const n = this.mine(id) ? count : (this.seen.get(id) ?? 0);
      if (n > 0) through[id] = n;
    }
    // Solo se resumió lo anterior a la petición: esta sigue después del cursor.
    if (previous?.length) through[now.id] = now.taskStart;
    const retained = previous?.length ? previous : retainedTurns(now.messages, now.taskStart, now.goal);
    this.checkpoint = { v: 1, summary, through, retained };
    this.source.saveCheckpoint(this.checkpoint);
  }
}
