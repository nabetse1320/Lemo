// Utilidades comunes para convertir una conversación guardada en historial de los motores.
import type { SessionTurn } from "../../shared/types";

/** Mensajes más recientes que se envían al modelo al reabrir una conversación. */
export const MAX_SEED_TURNS = 40;
/** Límite aproximado de caracteres del historial que se envía al modelo. */
export const MAX_SEED_CHARS = 60_000;

/**
 * Prepara los mensajes guardados para usarlos como historial de un motor:
 * - quita los vacíos y une los consecutivos del mismo rol (con una línea en blanco);
 * - se queda con los más recientes (MAX_SEED_TURNS y MAX_SEED_CHARS);
 * - empieza siempre por un mensaje del usuario y termina siempre en uno del asistente
 *   (un mensaje del usuario sin respuesta al final se descarta).
 * Devuelve [] si no queda ningún par usuario/asistente.
 */
export function normalizeTurns(turns: readonly SessionTurn[]): SessionTurn[] {
  const merged: SessionTurn[] = [];
  for (const t of turns) {
    const text = t.text.trim();
    if (text === "") continue;
    const last = merged[merged.length - 1];
    if (last && last.role === t.role) {
      last.text = `${last.text}\n\n${text}`;
      last.at = t.at;
    } else {
      merged.push({ role: t.role, text, at: t.at });
    }
  }

  let kept = merged.slice(-MAX_SEED_TURNS);
  let chars = 0;
  let start = kept.length;
  while (start > 0 && chars + kept[start - 1].text.length <= MAX_SEED_CHARS) {
    start--;
    chars += kept[start].text.length;
  }
  kept = kept.slice(start);

  while (kept.length > 0 && kept[0].role !== "user") kept.shift();
  while (kept.length > 0 && kept[kept.length - 1].role !== "assistant") kept.pop();
  return kept;
}

/** Título de una conversación a partir del primer mensaje del usuario. */
export function sessionTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return "Conversación";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
