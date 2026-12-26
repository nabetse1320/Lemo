// Utilidades comunes para convertir una conversación guardada en historial de los motores.
import type { SessionTurn } from "../../shared/types";

/**
 * Prepara el texto pendiente y los turnos conservados. El motor resume según su ventana
 * real al recibir la siguiente petición, sin perder antes el inicio de una tarea larga.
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

  if (merged[0]?.role === "assistant") merged.shift();
  // Una sesión interrumpida puede terminar con la petición que aún falta resolver.
  return merged;
}

/** Lo que se conserva literal al resumir a mitad de una tarea: el encargo, la última corrección y lo último. */
export function retainedTurns(messages: readonly SessionTurn[], taskStart: number, goal: SessionTurn): SessionTurn[] {
  let correction: SessionTurn | undefined;
  for (let i = messages.length - 1; i >= taskStart; i--) {
    if (messages[i].role === "user") {
      correction = messages[i];
      break;
    }
  }
  const recent = messages.slice(Math.max(taskStart, messages.length - 3));
  if (correction && !recent.includes(correction)) recent.unshift(correction);
  // Conserva el encargo incluso si la tarea dura más que el historial visible.
  return [goal, ...recent.filter((t) => t !== goal)]
    .map((t) => ({ ...t, text: t.text.length > 16_384 ? t.text.slice(0, 16_350) + "… [recortado]" : t.text }));
}

/** Título de una conversación a partir del primer mensaje del usuario. */
export function sessionTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return "Conversación";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
