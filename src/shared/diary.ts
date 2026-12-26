// Diario de la conversación principal, de la de cada bot y de la de cada grupo: hasta tres líneas por día con lo que se hizo, lo que se decidió
// y lo que quedó pendiente. Una entrada por día para todos los equipos; se sincroniza como los recuerdos.
import { isSegment, MAIN_ID } from "./main-thread";

export interface DiaryEntry {
  /** El día, «20261224». En el de un bot o un grupo, con su id delante: «bot-abc123-20261224». */
  id: string;
  /** Una línea por frase. Vacío: no había nada que apuntar. */
  text: string;
  createdAt: number;
  updatedAt: number;
  /** Mensajes de cada tramo que se leyeron para escribirla. Si después aparecen más, se rehace. */
  through?: Record<string, number>;
  /** La corrigió el usuario: Lemo ya no la cambia. */
  edited?: true;
}

export const MAX_DIARY_TEXT = 1_000;
/** Solo evita que crezca sin fin: son más de trece años. */
export const MAX_DIARY_DAYS = 5_000;

const FIELDS = ["id", "text", "createdAt", "updatedAt", "through", "edited"];
const MAX_SEGMENTS = 20;

export function diaryId(thread: string, day: string): string {
  return thread === MAIN_ID ? day : `${thread}-${day}`;
}

/** De qué hilo y de qué día es una entrada. */
export function diaryOf(id: string): { thread: string; day: string } | undefined {
  const m = /^(?:((?:bot|grupo)-[a-z0-9]{6})-)?(\d{8})$/.exec(id);
  return m ? { thread: m[1] ?? MAIN_ID, day: m[2] } : undefined;
}

/** Copia solo lo válido. undefined si no es una entrada del diario. */
export function readDiaryEntry(raw: unknown, expectedId?: string): DiaryEntry | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const e = raw as Record<string, unknown>;
  if (Object.keys(e).some((k) => !FIELDS.includes(k))) return undefined;
  const { id, text, createdAt, updatedAt, through, edited } = e;
  if (typeof id !== "string" || !diaryOf(id) || (expectedId !== undefined && id !== expectedId)) return undefined;
  if (typeof text !== "string" || text.length > MAX_DIARY_TEXT) return undefined;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return undefined;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return undefined;
  const out: DiaryEntry = { id, text, createdAt, updatedAt };
  if (through !== undefined) {
    if (typeof through !== "object" || through === null || Array.isArray(through)) return undefined;
    const list = Object.entries(through);
    if (list.length > MAX_SEGMENTS || list.some(([k, n]) => !isSegment(k) || !Number.isSafeInteger(n) || n < 0)) return undefined;
    out.through = Object.fromEntries(list) as Record<string, number>;
  }
  if (edited === true) out.edited = true;
  return out;
}
