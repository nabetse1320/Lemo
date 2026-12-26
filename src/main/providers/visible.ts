// Texto visible de una petición, repartido en mensajes: cada vez que el modelo escribe algo y luego
// usa herramientas, ese texto sale ya como mensaje propio (message_part) para que la UI lo muestre
// y lo lea sin esperar al final; message_done lleva el total y lo que quedaba por enviar (rest).
import type { AssistantEvent } from "../../shared/types";

/** Último trozo cuando el modelo agota los tokens de salida. */
export const CUT_OFF = "(respuesta cortada)";

/** Une los trozos de texto desde `from`, separados por una línea en blanco. */
export function joinTurns(turns: readonly string[], from = 0): string {
  return turns
    .slice(from)
    .filter((t) => t.length > 0)
    .join("\n\n")
    .trim();
}

/** Emite como message_part lo escrito desde la última parte. Devuelve el nuevo índice de enviados. */
export function emitPart(turns: readonly string[], sent: number, emit: (e: AssistantEvent) => void): number {
  const text = joinTurns(turns, sent);
  if (text) emit({ type: "message_part", text });
  return turns.length;
}

/** El message_done de una petición: todo el texto y lo que faltaba por enviar. */
export function doneEvent(turns: readonly string[], sent: number, stopped: boolean): AssistantEvent {
  const mark = (t: string): string => (stopped ? `${t} (detenido)`.trim() : t);
  return { type: "message_done", text: mark(joinTurns(turns)), rest: mark(joinTurns(turns, sent)) };
}
