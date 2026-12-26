// Recuerdos separados por proyecto. El nombre va delante del texto, entre corchetes («[Tienda] Los pedidos
// salen los lunes»): así no cambia el formato guardado ni la sincronización, y una versión anterior de Lemo
// lo conserva y lo entiende. Lo que solo es de un bot lleva su id en ese sitio («[bot-abc123] …»).

export const MAX_PROJECT_CHARS = 40;
const PROJECT_RE = /^\[([^[\]\n]{1,40})\]\s+(?=\S)/;

export interface ProjectText {
  /** null: vale para todo. */
  project: string | null;
  text: string;
}

export function splitProject(text: string): ProjectText {
  const match = PROJECT_RE.exec(text);
  const project = match?.[1].trim();
  return match && project ? { project, text: text.slice(match[0].length) } : { project: null, text };
}

export function withProject(project: string | null, text: string): string {
  return project ? `[${project}] ${text.trim()}` : text.trim();
}

/** Nombre de proyecto limpio, o null si está vacío. */
export function projectName(raw: string): string | null {
  const name = raw.replace(/[[\]\s]+/g, " ").trim().slice(0, MAX_PROJECT_CHARS).trim();
  return name === "" ? null : name;
}

/** Para comparar nombres: sin mayúsculas, acentos ni signos. */
export function projectKey(name: string): string {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return plain.replace(/[^\p{L}\p{N}+#]+/gu, " ").trim() || plain.trim();
}
