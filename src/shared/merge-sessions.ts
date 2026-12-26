// Junta dos versiones de la misma conversación cuando se siguió en dos equipos antes de sincronizar.
// Lo usan el PC y Lemo Host. Las conversaciones solo crecen: un mensaje que falta en un lado es que
// ese equipo aún no lo tenía, nunca que se borrara (borrar es siempre la conversación entera).
import { readNotice } from "./notices";
import type { Session, SessionTokenUsage, SessionTurn } from "./types";

export function sameTurn(a: SessionTurn | undefined, b: SessionTurn | undefined): boolean {
  return !!a && !!b && a.at === b.at && a.role === b.role && a.text === b.text;
}

/** Clave de cada mensaje. Dos iguales en el mismo lado son dos mensajes: se numeran. */
function keysOf(turns: readonly SessionTurn[]): string[] {
  const seen = new Map<string, number>();
  return turns.map((t) => {
    const key = JSON.stringify([t.at, t.role, t.text]);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n + key;
  });
}

/** De cada mensaje de `other`, si le falta a `base`. */
function missing(base: readonly SessionTurn[], other: readonly SessionTurn[]): boolean[] {
  const known = new Set(keysOf(base));
  const keys = keysOf(other);
  return other.map((t, i) => {
    if (known.has(keys[i])) return false;
    // El mismo mensaje con otro texto, y detrás algo que tienen los dos, es una corrección: vale la de
    // `base`. Sin nada común detrás, son dos mensajes distintos que coincidieron en la hora.
    const b = base[i];
    return !(b && b.at === t.at && b.role === t.role && sameTurn(base[i + 1], other[i + 1]));
  });
}

/** ¿Hay en `other` algún mensaje que `base` no tiene? */
export function hasNewTurns(base: readonly SessionTurn[], other: readonly SessionTurn[]): boolean {
  return missing(base, other).includes(true);
}

/** Contesta al mensaje anterior o se hizo para contestarlo. El resultado de un encargo o de una tarea no contesta a nadie. */
function isReply(turn: SessionTurn): boolean {
  const notice = readNotice(turn);
  return turn.role === "assistant" && (!notice || notice.kind === "sent");
}

/** Parte en intercambios: cada mensaje del usuario, con lo que se le contestó, y cada aviso. */
function exchanges(run: readonly SessionTurn[]): SessionTurn[][] {
  const out: SessionTurn[][] = [];
  for (const t of run) {
    if (!isReply(t) || out.length === 0) out.push([t]);
    else out[out.length - 1].push(t);
  }
  return out;
}

/** Intercala por hora lo que cada equipo añadió en el mismo punto, sin separar respuestas de preguntas. */
export function mergeByTime(a: readonly SessionTurn[], b: readonly SessionTurn[], answersFirst = false): SessionTurn[] {
  if (a.length === 0 || b.length === 0) return [...a, ...b];
  const x = exchanges(a);
  const y = exchanges(b);
  const out: SessionTurn[] = [];
  // Lo que empieza por una respuesta contesta al mensaje anterior, que tienen los dos.
  if (answersFirst) for (const side of [x, y]) if (isReply(side[0][0])) out.push(...side.shift()!);
  while (x.length > 0 && y.length > 0) out.push(...(y[0][0].at < x[0][0].at ? y : x).shift()!);
  return out.concat(...x, ...y);
}

/**
 * Todos los mensajes de los dos lados, sin repetir. Manda el orden de `base`: no se ordena todo por
 * hora porque los relojes de los equipos pueden no coincidir. Lo que solo está en `other` va detrás
 * del último mensaje común que tenía delante.
 */
export function mergeTurns(base: readonly SessionTurn[], other: readonly SessionTurn[]): SessionTurn[] {
  const extra = missing(base, other);
  if (!extra.includes(true)) return [...base];
  const baseKeys = keysOf(base);
  const otherKeys = keysOf(other);
  const shared = new Set(otherKeys);
  const START = "";
  const after = new Map<string, SessionTurn[]>();
  const known = new Set(baseKeys);
  let anchor = START;
  other.forEach((t, i) => {
    if (!extra[i]) return void (anchor = known.has(otherKeys[i]) ? otherKeys[i] : baseKeys[i]);
    const added = after.get(anchor);
    if (added) added.push(t);
    else after.set(anchor, [t]);
  });

  const out: SessionTurn[] = [];
  let run: SessionTurn[] = [];
  anchor = START;
  const flush = () => {
    out.push(...mergeByTime(run, after.get(anchor) ?? [], anchor !== START));
    run = [];
  };
  base.forEach((t, i) => {
    if (!shared.has(baseKeys[i]) && !after.has(baseKeys[i])) return void run.push(t);
    flush();
    out.push(t);
    anchor = baseKeys[i];
  });
  flush();
  return out;
}

/** El gasto solo se acumula: de cada proveedor vale la cuenta más alta. */
function mergeUsage(a: SessionTokenUsage[] = [], b: SessionTokenUsage[] = []): SessionTokenUsage[] | undefined {
  const total = (u: SessionTokenUsage) => u.cache + u.input + u.output;
  const out = new Map(a.map((u) => [u.provider, u]));
  for (const u of b) {
    const mine = out.get(u.provider);
    if (!mine || total(u) > total(mine)) out.set(u.provider, u);
  }
  return out.size > 0 ? [...out.values()] : undefined;
}

/**
 * Une dos versiones de una conversación. El título, el modelo y demás son los de la más reciente. Si
 * a esa le faltaba algo, la unión lleva una fecha posterior a las dos para que llegue a ambos equipos.
 */
export function mergeSessions(a: Session, b: Session): Session {
  const [older, newer] = b.updatedAt >= a.updatedAt ? [a, b] : [b, a];
  const messages = mergeTurns(newer.messages, older.messages);
  const grew = messages.length > newer.messages.length;
  const tokenUsage = mergeUsage(newer.tokenUsage, older.tokenUsage);
  return {
    ...newer,
    messages,
    messageCount: messages.length,
    updatedAt: grew ? newer.updatedAt + 1 : newer.updatedAt,
    ...(tokenUsage ? { tokenUsage } : {}),
  };
}
