// Archivos adjuntos del chat (escritorio y móvil): tipos, qué admite cada modelo y límites.
// Lo usan la interfaz (para avisar antes de enviar), main y el cerebro del host (para preparar la petición).
import { getProvider, type ProviderId } from "./types";

/** Clase de archivo, según cómo se puede mandar al modelo. */
export type AttachmentKind = "image" | "pdf" | "audio" | "video" | "text" | "other";

/** Datos de un adjunto que se guardan con la conversación y se muestran en el chat. */
export interface AttachmentMeta {
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  /** Dónde quedó guardado, para el modelo y la interfaz ("C:\…\foto.jpg" o "~/Lemo/Recibidos/foto.jpg"). */
  path?: string;
  /** Equipo donde está guardado. */
  machine?: "pc" | "host";
}

/** Adjuntos por mensaje. */
export const ATTACHMENTS_MAX_COUNT = 10;
/** Tamaño máximo de un adjunto (se guarda aunque no se mande al modelo). */
export const ATTACHMENT_MAX_BYTES = 200 * 1024 * 1024;

/** Lo máximo que se manda al modelo de cada clase (los proveedores rechazan peticiones mayores). */
export const MODEL_LIMIT_BYTES: Record<AttachmentKind, number> = {
  image: 5 * 1024 * 1024,
  pdf: 30 * 1024 * 1024,
  audio: 20 * 1024 * 1024,
  video: 20 * 1024 * 1024,
  text: 300 * 1024,
  other: 0,
};
/** Total de bytes de adjuntos que se mandan al modelo en un mensaje. */
export const MODEL_TOTAL_BYTES = 40 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "log", "html", "htm", "css", "scss", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "php", "java", "kt",
  "kts", "c", "h", "cpp", "hpp", "cs", "go", "rs", "swift", "sh", "bash", "ps1", "bat", "sql", "env.example",
  "gradle", "properties", "vue", "svelte", "dart", "lua", "r", "tex", "srt", "vtt",
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  bmp: "image/bmp",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Imágenes que todos los proveedores aceptan. Las demás (HEIC, BMP…) no se mandan al modelo. */
const MODEL_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function extensionOf(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot + 1) : "";
}

/** Tipo MIME a partir del que dio el sistema o, si no sirve, de la extensión. */
export function guessMime(name: string, mime?: string): string {
  const given = (mime ?? "").trim().toLowerCase();
  if (given !== "" && given !== "application/octet-stream") return given;
  const ext = extensionOf(name);
  if (MIME_BY_EXTENSION[ext]) return MIME_BY_EXTENSION[ext];
  if (TEXT_EXTENSIONS.has(ext)) return "text/plain";
  return "application/octet-stream";
}

export function attachmentKind(name: string, mime: string): AttachmentKind {
  const m = guessMime(name, mime);
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("text/") || TEXT_EXTENSIONS.has(extensionOf(name))) return "text";
  if (m === "application/json" || m === "application/xml" || m.endsWith("+json") || m.endsWith("+xml")) return "text";
  return "other";
}

/** Nombre de archivo seguro (sin carpetas ni caracteres raros), con un máximo de 120 caracteres. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]/g, "_").replace(/^\.+/, "").trim();
  const out = clean === "" ? "archivo" : clean;
  if (out.length <= 120) return out;
  const ext = extensionOf(out);
  return ext && ext.length < 12 ? `${out.slice(0, 119 - ext.length)}.${ext}` : out.slice(0, 120);
}

/** Qué clases de archivo puede recibir el modelo activo. */
export type AttachmentSupport = Record<AttachmentKind, boolean>;

/**
 * Capacidades por proveedor y modelo. Las imágenes dependen de «Puede ver» (vision). El texto se
 * manda siempre (como texto). PDF, audio y video solo donde la API los acepta de verdad:
 * - Claude: PDF.  OpenAI (clave): PDF.  OpenRouter: PDF (lo lee para cualquier modelo).
 * - Gemini (directo): audio.  OpenRouter con un modelo Gemini: audio y video.
 */
export function attachmentSupport(provider: ProviderId, model: string, vision: boolean): AttachmentSupport {
  const m = model.toLowerCase();
  const geminiOnRouter = provider === "openrouter" && m.includes("gemini");
  return {
    image: vision,
    text: true,
    pdf: provider === "anthropic" || provider === "openai" || provider === "openrouter",
    audio: provider === "gemini" || geminiOnRouter,
    video: geminiOnRouter,
    other: false,
  };
}

/** ¿Se puede mandar este archivo concreto al modelo (clase y formato)? */
export function modelAccepts(support: AttachmentSupport, kind: AttachmentKind, mime: string, name = ""): boolean {
  if (!support[kind]) return false;
  if (kind === "image") return MODEL_IMAGE_MIMES.has(guessMime(name, mime));
  if (kind === "audio") return audioFormat(mime, name) !== null;
  return true;
}

/** Formato de input_audio (Chat Completions): solo wav y mp3. */
export function audioFormat(mime: string, name = ""): "wav" | "mp3" | null {
  const m = guessMime(name, mime);
  if (m === "audio/wav" || m === "audio/x-wav" || m === "audio/wave") return "wav";
  if (m === "audio/mpeg" || m === "audio/mp3") return "mp3";
  return null;
}

const KIND_NAMES: Record<AttachmentKind, string> = {
  image: "imágenes",
  pdf: "PDF",
  audio: "audios",
  video: "videos",
  text: "archivos de texto",
  other: "este tipo de archivo",
};

export function kindLabel(kind: AttachmentKind): string {
  return KIND_NAMES[kind];
}

/** Nombre corto del modelo activo para los avisos ("Claude (Anthropic) · claude-opus-5-5"). */
export function modelLabel(provider: ProviderId, model: string): string {
  const label = getProvider(provider).label;
  return model.trim() ? `${label} · ${model.trim()}` : label;
}

/**
 * Por qué un adjunto no llegará al modelo, o null si llegará. Para avisar en la interfaz antes de
 * enviar y en el chat después.
 */
export function unsupportedReason(
  support: AttachmentSupport,
  file: { name: string; mime: string; size: number },
  model: string,
): string | null {
  const kind = attachmentKind(file.name, file.mime);
  if (!support[kind]) {
    if (kind === "other") return `El modelo no puede abrir ${file.name}.`;
    return `El modelo actual (${model}) no permite ${KIND_NAMES[kind]}.`;
  }
  if (!modelAccepts(support, kind, file.mime, file.name)) {
    if (kind === "image") return `El modelo no acepta imágenes en este formato (${file.name}); usa PNG, JPG, GIF o WebP.`;
    if (kind === "audio") return `El modelo solo acepta audio WAV o MP3 (${file.name}).`;
    return `El modelo no puede abrir ${file.name}.`;
  }
  // El texto largo se recorta en vez de rechazarse.
  if (kind !== "text" && file.size > MODEL_LIMIT_BYTES[kind]) {
    return `${file.name} es demasiado grande para el modelo (máximo ${formatBytes(MODEL_LIMIT_BYTES[kind])}).`;
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return mb < 10 ? `${mb.toFixed(1).replace(".", ",")} MB` : `${Math.round(mb)} MB`;
}

/**
 * Líneas que se guardan con el mensaje del usuario en el historial (y se ven al reabrirlo):
 * «📎 foto.jpg (1,2 MB) · en el portátil: ~/Lemo/Recibidos/foto.jpg».
 */
export function attachmentsSummary(list: readonly AttachmentMeta[]): string {
  return list
    .map((a) => {
      const where = a.path ? ` · ${a.machine === "host" ? "en el portátil" : "en el PC"}: ${a.path}` : "";
      return `📎 ${a.name} (${formatBytes(a.size)})${where}`;
    })
    .join("\n");
}

/** Texto del mensaje del usuario para guardar: lo que escribió y, debajo, sus adjuntos. */
export function turnTextWithAttachments(text: string, list: readonly AttachmentMeta[]): string {
  if (list.length === 0) return text;
  const summary = attachmentsSummary(list);
  return text.trim() ? `${text.trim()}\n\n${summary}` : summary;
}

/** Lo que recibe el modelo cuando el usuario solo manda archivos, sin escribir nada. */
export const ATTACHMENTS_ONLY_TEXT = "Te envío estos archivos.";
