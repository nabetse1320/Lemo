// Cuánto contexto ocupa la conversación y en qué se gasta (instrucciones, herramientas, mensajes…).
//
// El total sale del uso que devuelve la API (tokens de entrada de la última petición + los de su
// respuesta). El reparto por categorías es una estimación (caracteres / 3,6, imágenes a tanto
// fijo) que se escala a ese total, así que las partes siempre suman lo que dijo la API. Si la API
// no da uso, se muestra la estimación tal cual (estimated: true).
import type { ContextPart, ContextPartId, ContextUsage } from "../../shared/types";

/** Caracteres por token aproximados (español e inglés mezclados, JSON). */
const CHARS_PER_TOKEN = 3.6;
/** Tokens de una captura o imagen adjunta (orden de magnitud de una captura escalada). */
const IMAGE_TOKENS = 1600;
/** Bytes de un PDF u otro archivo binario por token (≈ 1.500–3.000 tokens por página). */
const FILE_BYTES_PER_TOKEN = 50;

/** Orden fijo de las categorías en la interfaz. */
const ORDER: readonly ContextPartId[] = ["system", "memory", "tools", "mcp", "messages", "tool_use", "files", "thinking"];

/** Tipos de bloque o elemento que pertenecen al uso de herramientas. */
const TOOL_TYPES = new Set([
  "tool_use",
  "tool_result",
  "server_tool_use",
  "mcp_tool_use",
  "mcp_tool_result",
  "web_search_tool_result",
  "web_fetch_tool_result",
  "function_call",
  "function_call_output",
]);
const IMAGE_TYPES = new Set(["image", "input_image", "image_url"]);
const FILE_TYPES = new Set(["document", "file", "input_file"]);
const THINKING_TYPES = new Set(["thinking", "redacted_thinking", "reasoning"]);
/** Claves que no son contenido para el modelo (identificadores, metadatos, firmas). */
const SKIP_KEYS = new Set([
  "id",
  "type",
  "role",
  "tool_use_id",
  "call_id",
  "toolset_name",
  "cache_control",
  "media_type",
  "detail",
  "is_error",
  "signature",
  "citations",
]);

/** Una herramienta tal como se ofrece al modelo; `mcp` para los servicios conectados. */
export interface ToolSpec {
  name?: string;
  description?: string;
  parameters?: unknown;
  /** Tokens fijos cuando la definición la pone el proveedor (computer use de Anthropic, búsqueda web). */
  fixedTokens?: number;
  mcp?: boolean;
}

export interface UsageInput {
  model: string;
  /** Prompt de sistema: instrucciones, memoria y la parte de servicios conectados (MCP). */
  system: { instructions: string; memory?: string; mcp?: string };
  tools: readonly ToolSpec[];
  /** Historial tal como se manda a la API (cualquier formato: Anthropic, Chat o Responses). */
  history: readonly unknown[];
  /** Tokens que dijo la API: entrada de la petición (con caché) y salida de su respuesta. */
  actual?: { input: number; output: number };
  limit: number;
  /** Ventana máxima del modelo si el tope de Ajustes la recorta. */
  modelLimit?: number;
  limitKnown: boolean;
}

export function tokensOfText(text: string): number {
  return text.length / CHARS_PER_TOKEN;
}

/** Calcula el uso de contexto. Nunca lanza. */
export function computeContextUsage(input: UsageInput): ContextUsage {
  const raw = new Map<ContextPartId, number>();
  const add = (id: ContextPartId, tokens: number): void => {
    if (tokens > 0) raw.set(id, (raw.get(id) ?? 0) + tokens);
  };

  add("system", tokensOfText(input.system.instructions));
  add("memory", tokensOfText(input.system.memory ?? ""));
  add("mcp", tokensOfText(input.system.mcp ?? ""));

  for (const tool of input.tools) {
    const tokens =
      tool.fixedTokens ??
      tokensOfText(`${tool.name ?? ""}${tool.description ?? ""}${safeJson(tool.parameters)}`) + 8;
    add(tool.mcp ? "mcp" : "tools", tokens);
  }

  for (const message of input.history) walk(message, "messages", add);

  let estimate = 0;
  for (const v of raw.values()) estimate += v;

  const actualTotal = input.actual ? input.actual.input + input.actual.output : 0;
  const estimated = actualTotal <= 0;
  const total = estimated ? estimate : actualTotal;
  const scale = estimate > 0 ? total / estimate : 0;

  const parts: ContextPart[] = [];
  for (const id of ORDER) {
    const tokens = Math.round((raw.get(id) ?? 0) * scale);
    if (tokens > 0) parts.push({ id, tokens });
  }
  const used = parts.reduce((sum, p) => sum + p.tokens, 0);

  return {
    model: input.model,
    used,
    limit: Math.max(1, Math.round(input.limit)),
    ...(input.modelLimit && input.modelLimit > input.limit ? { modelLimit: Math.round(input.modelLimit) } : {}),
    limitKnown: input.limitKnown,
    estimated,
    parts,
  };
}

/** Recorre un mensaje o bloque y suma sus tokens a la categoría que le toca. */
function walk(node: unknown, category: ContextPartId, add: (id: ContextPartId, tokens: number) => void): void {
  if (typeof node === "string") {
    add(category, tokensOfText(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) walk(item, category, add);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const obj = node as Record<string, unknown>;
  const type = typeof obj.type === "string" ? obj.type : "";

  if (IMAGE_TYPES.has(type)) {
    add("files", IMAGE_TOKENS);
    return;
  }
  if (FILE_TYPES.has(type)) {
    add("files", fileTokens(obj));
    return;
  }

  let here = category;
  if (TOOL_TYPES.has(type) || obj.role === "tool") here = "tool_use";
  else if (THINKING_TYPES.has(type)) here = "thinking";

  for (const [key, value] of Object.entries(obj)) {
    if (SKIP_KEYS.has(key)) continue;
    if (key === "tool_calls") walk(value, "tool_use", add);
    else if (key === "reasoning_content") walk(value, "thinking", add);
    // Pensamiento cifrado (redacted_thinking.data, reasoning.encrypted_content): ocupa, pero se estima corto.
    else if (key === "data" || key === "encrypted_content") add(here, typeof value === "string" ? value.length / 8 : 0);
    else walk(value, here, add);
  }
}

/** Tokens de un documento o archivo adjunto: texto por caracteres; binario (base64) por tamaño. */
function fileTokens(obj: Record<string, unknown>): number {
  let text = 0;
  let base64 = 0;
  const visit = (value: unknown, key: string): void => {
    if (typeof value === "string") {
      if (key === "media_type" || key === "type" || key === "filename" || key === "detail") return;
      const looksBase64 = value.length > 256 && /^(data:[^,]*,)?[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 512));
      if (looksBase64) base64 += value.length;
      else text += value.length;
    } else if (Array.isArray(value)) {
      for (const v of value) visit(v, key);
    } else if (typeof value === "object" && value !== null) {
      for (const [k, v] of Object.entries(value)) visit(v, k);
    }
  };
  for (const [k, v] of Object.entries(obj)) visit(v, k);
  return text / CHARS_PER_TOKEN + (base64 * 0.75) / FILE_BYTES_PER_TOKEN;
}

function safeJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}
