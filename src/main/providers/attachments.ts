// Adjuntos del usuario para los motores: decide qué llega al modelo, escribe la nota que lo explica
// y lo convierte al formato de cada API (Claude, Responses, Chat Completions).
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import {
  MODEL_LIMIT_BYTES,
  MODEL_TOTAL_BYTES,
  attachmentSupport,
  audioFormat,
  formatBytes,
  guessMime,
  modelLabel,
  unsupportedReason,
  type AttachmentMeta,
} from "../../shared/attachments";
import type { ProviderId } from "../../shared/types";

/** Adjunto con sus bytes, tal como lo recibe el motor. */
export interface EngineAttachment extends AttachmentMeta {
  /** Bytes del archivo; sin ellos (no se leyó porque el modelo no lo admite o es demasiado grande) no se manda. */
  data?: Buffer;
}

export interface PreparedAttachments {
  /** Los que se mandan al modelo, en orden. */
  included: EngineAttachment[];
  /** Texto que se añade al mensaje del usuario: qué adjuntó, dónde está guardado y qué no se pudo mandar. */
  note: string;
  /** Avisos para el chat (uno por adjunto que no llega al modelo). */
  notices: string[];
}

const KIND_WORDS: Record<AttachmentMeta["kind"], string> = {
  image: "imagen",
  pdf: "PDF",
  audio: "audio",
  video: "video",
  text: "texto",
  other: "archivo",
};

export function prepareAttachments(
  list: readonly EngineAttachment[] | undefined,
  provider: ProviderId,
  model: string,
  vision: boolean,
): PreparedAttachments {
  if (!list || list.length === 0) return { included: [], note: "", notices: [] };
  const support = attachmentSupport(provider, model, vision);
  const label = modelLabel(provider, model);
  const included: EngineAttachment[] = [];
  const notices: string[] = [];
  const lines: string[] = [];
  let total = 0;
  let onPc = false;
  let onHost = false;

  for (const file of list) {
    let reason = unsupportedReason(support, file, label);
    if (reason === null && !file.data) reason = `No pude leer ${file.name}.`;
    const cost = file.kind === "text" ? Math.min(file.size, MODEL_LIMIT_BYTES.text) : file.size;
    if (reason === null && total + cost > MODEL_TOTAL_BYTES) {
      reason = `${file.name} no cabe en el mensaje: los adjuntos superan ${formatBytes(MODEL_TOTAL_BYTES)} en total.`;
    }
    const where =
      file.path && file.machine === "host"
        ? ` Guardado en el portátil (Lemo Host) en ${file.path}.`
        : file.path
          ? ` Guardado en el PC del usuario en ${file.path}.`
          : "";
    if (file.machine === "host") onHost = true;
    else if (file.path) onPc = true;
    const head = `- ${file.name} (${KIND_WORDS[file.kind]}, ${formatBytes(file.size)}).${where}`;
    if (reason === null) {
      included.push(file);
      total += cost;
      lines.push(`${head} Va adjunto a este mensaje.`);
    } else {
      notices.push(reason);
      lines.push(`${head} No puedes verlo: ${reason}`);
    }
  }

  const hints: string[] = [];
  if (onPc) {
    hints.push(
      'Si el usuario quiere guardar un adjunto del PC en el portátil, usa la herramienta files con action "copy", ' +
        'machine "pc", path = la ruta del adjunto, to_machine "host" y to = la carpeta o ruta de destino en el portátil ' +
        "(por ejemplo ~/Descargas/<nombre>). Para esto no hace falta que diga «en mi PC»: el archivo lo mandó él.",
    );
  }
  if (onHost) {
    hints.push(
      "Los adjuntos del portátil ya están guardados allí. Si el usuario quiere tenerlos en otra carpeta, usa files " +
        'con action "move" (o "copy") en machine "host".',
    );
  }
  const note = ["[Archivos adjuntos por el usuario]", ...lines, ...hints].join("\n");
  return { included, note, notices };
}

function base64(file: EngineAttachment): string {
  return (file.data ?? Buffer.alloc(0)).toString("base64");
}

function dataUrl(file: EngineAttachment): string {
  return `data:${guessMime(file.name, file.mime)};base64,${base64(file)}`;
}

/** Contenido de un archivo de texto, recortado al límite y envuelto con su nombre. */
function textBlock(file: EngineAttachment): string {
  const limit = MODEL_LIMIT_BYTES.text;
  const data = file.data ?? Buffer.alloc(0);
  const raw = data.subarray(0, limit).toString("utf8");
  const cut = data.length > limit ? "\n[…recortado]" : "";
  return `<archivo nombre="${file.name.replace(/"/g, "'")}">\n${raw}${cut}\n</archivo>`;
}

/** Texto final del mensaje del usuario: lo que escribió más la nota de adjuntos. */
export function withNote(text: string, prepared: PreparedAttachments): string {
  return prepared.note ? `${text}\n\n${prepared.note}` : text;
}

// ---------------------------------------------------------------------------
// Claude

type ClaudeImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export function claudeContent(text: string, prepared: PreparedAttachments): string | Anthropic.Beta.BetaContentBlockParam[] {
  if (!prepared.note) return text;
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const file of prepared.included) {
    if (file.kind === "image") {
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: guessMime(file.name, file.mime) as ClaudeImageMime, data: base64(file) },
      });
    } else if (file.kind === "pdf") {
      blocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: base64(file) },
        title: file.name,
      });
    } else if (file.kind === "text") {
      blocks.push({ type: "text", text: textBlock(file) });
    }
  }
  blocks.push({ type: "text", text: withNote(text, prepared) });
  return blocks;
}

// ---------------------------------------------------------------------------
// OpenAI Responses

export function responsesContent(text: string, prepared: PreparedAttachments): OpenAI.Responses.ResponseInputMessageContentList {
  const parts: OpenAI.Responses.ResponseInputMessageContentList = [];
  for (const file of prepared.included) {
    if (file.kind === "image") {
      parts.push({ type: "input_image", image_url: dataUrl(file), detail: "auto" });
    } else if (file.kind === "pdf") {
      parts.push({ type: "input_file", filename: file.name, file_data: dataUrl(file) });
    } else if (file.kind === "text") {
      parts.push({ type: "input_text", text: textBlock(file) });
    }
  }
  parts.push({ type: "input_text", text: withNote(text, prepared) });
  return parts;
}

// ---------------------------------------------------------------------------
// Chat Completions

export function chatContent(
  text: string,
  prepared: PreparedAttachments,
): string | OpenAI.Chat.Completions.ChatCompletionContentPart[] {
  if (!prepared.note) return text;
  const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  for (const file of prepared.included) {
    if (file.kind === "image") {
      parts.push({ type: "image_url", image_url: { url: dataUrl(file) } });
    } else if (file.kind === "pdf") {
      parts.push({ type: "file", file: { filename: file.name, file_data: dataUrl(file) } });
    } else if (file.kind === "audio") {
      const format = audioFormat(file.mime, file.name);
      if (format) parts.push({ type: "input_audio", input_audio: { data: base64(file), format } });
    } else if (file.kind === "video") {
      // OpenRouter acepta video_url con data URL en los modelos que ven video (no está en los tipos de OpenAI).
      parts.push({ type: "video_url", video_url: { url: dataUrl(file) } } as unknown as OpenAI.Chat.Completions.ChatCompletionContentPart);
    } else if (file.kind === "text") {
      parts.push({ type: "text", text: textBlock(file) });
    }
  }
  parts.push({ type: "text", text: withNote(text, prepared) });
  return parts;
}
