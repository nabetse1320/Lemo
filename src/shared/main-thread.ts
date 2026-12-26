// Hilos que no se acaban, los mismos en el PC y en el móvil: la conversación principal, la de cada bot y la de
// cada grupo. Fuera del almacén se llaman por su id (MAIN_ID, el del bot o el del grupo). Dentro se guardan en tramos, uno por día y equipo
// («principal-20261224-host»), cada uno una conversación normal: así cada equipo escribe solo en los suyos y no se pisan.
import { isBotId } from "./bots";
import { isGroupId } from "./groups";
import type { SessionSummary, SessionTokenUsage } from "./types";

export const MAIN_ID = "principal";
/** Con quién se habla en ella, como en la de un bot. */
export const MAIN_TITLE = "Lemo";
/** Tope de contexto propio: un hilo sin fin no debe llenar una ventana de un millón. */
export const MAIN_CONTEXT_LIMIT = 128_000;
/** Quién escribe los tramos del portátil. Los de cada PC llevan un nombre propio. */
export const HOST_WRITER = "host";

/** El día cambia a las 4:00, para no partir una noche. */
const DAY_STARTS_AT = 4;
const SEGMENT = /^(principal|(?:bot|grupo)-[a-z0-9]{6})-(\d{8})-([a-z0-9]{1,12})$/;

export function dayOf(at: number): string {
  const d = new Date(at);
  d.setHours(d.getHours() - DAY_STARTS_AT);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{8}$/.test(value);
}

export function segmentId(day: string, writer: string, thread = MAIN_ID): string {
  return `${thread}-${day}-${writer}`;
}

export function segmentOf(id: string): { thread: string; day: string; writer: string } | undefined {
  const m = SEGMENT.exec(id);
  return m ? { thread: m[1], day: m[2], writer: m[3] } : undefined;
}

/** El hilo de un id: el suyo o, si es un tramo, el que lo contiene. undefined en una conversación normal. */
export function threadOf(id: string): string | undefined {
  return id === MAIN_ID || isBotId(id) || isGroupId(id) ? id : segmentOf(id)?.thread;
}

export function isSegment(id: string): boolean {
  return SEGMENT.test(id);
}

const LONG_DAY = new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" });
const LONG_DAY_YEAR = new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function dateOf(day: string): Date {
  return new Date(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6)), 12);
}

/** «jueves, 24 de diciembre», con el año si no es el actual. */
export function longDay(day: string, now = Date.now()): string {
  return (day.slice(0, 4) === dayOf(now).slice(0, 4) ? LONG_DAY : LONG_DAY_YEAR).format(dateOf(day));
}

/** Siempre con el año: es lo que lee el modelo, que no sabe en cuál está. */
export function fullDay(day: string): string {
  return LONG_DAY_YEAR.format(dateOf(day));
}

export function daysBefore(day: string, days: number): string {
  const d = dateOf(day);
  d.setDate(d.getDate() - days);
  return dayOf(d.getTime());
}

/** «Hoy», «Ayer» o la fecha. */
export function dayLabel(day: string, now = Date.now()): string {
  const today = dayOf(now);
  if (day === today) return "Hoy";
  if (day === daysBefore(today, 1)) return "Ayer";
  return longDay(day, now);
}

/** Título de un tramo: lo que ven las versiones que aún no conocen el hilo. */
export function segmentTitle(day: string, title = MAIN_TITLE): string {
  return `${title} · ${longDay(day)}`;
}

/** Un solo resumen para la lista, a partir de los de sus tramos. undefined si no hay ninguno. */
export function threadSummary(segments: readonly SessionSummary[], id = MAIN_ID, title = MAIN_TITLE): SessionSummary | undefined {
  if (segments.length === 0) return undefined;
  const last = segments.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const usage = new Map<string, SessionTokenUsage>();
  for (const u of segments.flatMap((s) => s.tokenUsage ?? [])) {
    const sum = usage.get(u.provider);
    if (!sum) usage.set(u.provider, { ...u });
    else {
      sum.cache += u.cache;
      sum.input += u.input;
      sum.output += u.output;
    }
  }
  return {
    id,
    title,
    createdAt: Math.min(...segments.map((s) => s.createdAt)),
    updatedAt: last.updatedAt,
    messageCount: segments.reduce((n, s) => n + s.messageCount, 0),
    provider: last.provider,
    model: last.model,
    ...(usage.size > 0 ? { tokenUsage: [...usage.values()] } : {}),
  };
}
