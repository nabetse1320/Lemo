import { readSpeaker } from "./groups";
import { noticeLine, readNotice, shownRequest } from "./notices";
import { stripNotes } from "./state-note";
import type { SessionTurn } from "./types";

/** Letras de la vista previa del último mensaje. */
const PREVIEW_CHARS = 140;

/** Un mensaje en una línea («Tú: …» si es del usuario), para las listas. undefined si no hay texto. */
export function previewOf(last: SessionTurn | undefined): string | undefined {
  if (!last) return undefined;
  const notice = readNotice(last);
  const said = readSpeaker(last);
  // Solo hace falta el principio: el mensaje puede ser muy largo.
  // De un adjunto basta el nombre: su ruta (attachmentsSummary) no dice nada en la lista.
  const text = (notice ? noticeLine(notice) : said ? `${said.name}: ${stripNotes(said.text)}` : last.role === "assistant" ? stripNotes(last.text) : shownRequest(last.text))
    .slice(0, PREVIEW_CHARS * 4)
    .replace(/^(📎 .*?\)) · en el (?:portátil|PC): .*$/gmu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return undefined;
  const chars = [...text];
  const cut = chars.length > PREVIEW_CHARS ? `${chars.slice(0, PREVIEW_CHARS).join("").trimEnd()}…` : text;
  return last.role === "user" && !notice ? `Tú: ${cut}` : cut;
}
