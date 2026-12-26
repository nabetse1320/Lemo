// Búsqueda en las conversaciones (POST /v1/agent/search). Sin distinguir mayúsculas ni tildes, con un
// fragmento donde aparece. Ni la consulta ni los textos se registran. La app Android hace lo mismo con
// su copia local (data/SearchText.kt): si cambia aquí, cambia allí.
import { SEARCH_QUERY_MAX, SEARCH_RESULTS_MAX, type AgentSearchResult } from "../shared/host-protocol";
import { readSpeaker } from "../shared/groups";
import type { Session } from "../shared/types";

const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 90;

/** Minúsculas, sin tildes y con los espacios (y saltos de línea) reducidos a uno. */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/ς/g, "σ").replace(/\s+/g, " ");
}

/** Fragmento de `text` alrededor de la primera aparición de `needle` (ya normalizado), o undefined. */
export function snippetOf(text: string, needle: string): string | undefined {
  if (needle === "" || !fold(text).includes(needle)) return undefined;
  // Solo para el texto que coincide: de cada posición normalizada a su posición original.
  let folded = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const ch of text) {
    let part = fold(ch);
    if (part === " " && folded.endsWith(" ")) part = "";
    for (let i = 0; i < part.length; i++) {
      from.push(at);
      to.push(at + ch.length);
    }
    folded += part;
    at += ch.length;
  }
  const hit = folded.indexOf(needle);
  if (hit < 0) return undefined;
  let start = Math.max(0, from[hit] - SNIPPET_BEFORE);
  let end = Math.min(text.length, to[hit + needle.length - 1] + SNIPPET_AFTER);
  // Sin partir un par sustituto.
  if (start > 0 && /[\udc00-\udfff]/.test(text[start])) start--;
  if (end < text.length && /[\udc00-\udfff]/.test(text[end])) end++;
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + body + (end < text.length ? "…" : "");
}

/** Por título y por contenido; las más recientes primero. */
export function searchSessions(sessions: Iterable<Session>, query: string): AgentSearchResult[] {
  const needle = fold(query.slice(0, SEARCH_QUERY_MAX)).trim();
  if (needle === "") return [];
  const out: AgentSearchResult[] = [];
  for (const s of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    let snippet: string | undefined;
    // El fragmento sale del mensaje más reciente que lo contenga.
    for (let i = s.messages.length - 1; i >= 0 && snippet === undefined; i--) {
      snippet = snippetOf(readSpeaker(s.messages[i])?.text ?? s.messages[i].text, needle);
    }
    if (snippet === undefined && !fold(s.title).includes(needle)) continue;
    out.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, snippet: snippet ?? "" });
    if (out.length >= SEARCH_RESULTS_MAX) break;
  }
  return out;
}
