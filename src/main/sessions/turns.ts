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

/** Título de una conversación a partir del primer mensaje del usuario. */
export function sessionTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return "Conversación";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
