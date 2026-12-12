// Lista los modelos disponibles de cada proveedor con las credenciales guardadas.
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import {
  getProvider,
  normalizeApiBaseUrl,
  type ModelInfo,
  type ModelListDraft,
  type ProviderId,
  type Settings,
} from "../../shared/types";
import { getChatGPTAccessToken } from "./oauth-chatgpt";
import type { ISecretStore } from "./types";

const TIMEOUT_MS = 15_000;
const CHATGPT_MODELS_URL = "https://api.openai.com/v1/models";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models?supported_parameters=tools";
const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const OPENAI_CHAT_ID = /^(gpt|o\d|chatgpt)/;
/** Heuristic for OpenAI-compatible servers that do not say whether a model sees images. */
const VISION_HINT = /vision|[-_]vl|gemini|grok-4|gpt-4o|gpt-5|gpt-6|claude|llava|pixtral|llama-4|qwen.*vl|gemma-3/i;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Builds a ModelInfo, omitting `vision` when it is unknown. */
function model(id: string, label: string, vision: boolean | undefined): ModelInfo {
  return vision === undefined ? { id, label } : { id, label, vision };
}

/** Lista los modelos del proveedor. Lanza Error con mensaje en español. */
export async function listModels(
  provider: ProviderId,
  store: ISecretStore,
  settings: Settings,
  draft: ModelListDraft = {},
): Promise<ModelInfo[]> {
  // Lo escrito en el formulario (sin guardar) manda; si no llega, se usa lo guardado.
  const key = draft.apiKey?.trim() || (store.get().apiKeys[provider]?.trim() ?? "");

  switch (provider) {
    case "anthropic":
      return guard(() => listAnthropic(key));
    case "chatgpt": {
      const token = await getChatGPTAccessToken(store);
      return guard(() => listChatGPT(token));
    }
    case "openai":
      requireKey(key);
      return guard(() => listOpenAI(key));
    case "openrouter":
      return guard(() => listOpenRouter(key));
    case "deepseek":
      requireKey(key);
      return guard(() => listDeepSeek(key));
    case "opencode":
    case "gemini":
    case "xai":
    case "ollama":
    case "custom": {
      const baseUrl =
        provider === "ollama" || provider === "custom"
          ? normalizeApiBaseUrl(draft.baseUrl?.trim() || settings.providers[provider].baseUrl)
          : getProvider(provider).baseUrl;
      if (!baseUrl) throw new Error("Escribe la URL de la API (p. ej. http://127.0.0.1:8080/v1).");
      return guard(() => listCompatible(provider, baseUrl, key));
    }
  }
}

function requireKey(key: string): void {
  if (key === "") throw new Error("Primero guarda la clave de API.");
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new Error(`No pude cargar los modelos: ${describe(err)}`);
  }
}

async function listAnthropic(key: string): Promise<ModelInfo[]> {
  // Without a key the SDK falls back to ANTHROPIC_API_KEY or the `ant` CLI login.
  const client = new Anthropic({
    ...(key ? { apiKey: key } : {}),
    timeout: TIMEOUT_MS,
    maxRetries: 0,
  });
  const models: ModelInfo[] = [];
  for await (const m of client.models.list()) {
    models.push(model(m.id, m.display_name, true));
  }
  return models;
}

async function listChatGPT(token: string): Promise<ModelInfo[]> {
  const json = await fetchJson(CHATGPT_MODELS_URL, { Authorization: `Bearer ${token}` });
  if (isRecord(json) && Array.isArray(json.models)) {
    const out: ModelInfo[] = [];
    for (const m of json.models) {
      if (!isRecord(m) || m.visibility !== "list") continue;
      const slug = str(m.slug);
      if (!slug) continue;
      out.push(model(slug, str(m.display_name) ?? slug, true));
    }
    return out;
  }
  if (isRecord(json) && Array.isArray(json.data)) {
    const out: ModelInfo[] = [];
    for (const m of json.data) {
      const id = isRecord(m) ? str(m.id) : undefined;
      if (id) out.push(model(id, id, true));
    }
    return out;
  }
  throw new Error("respuesta inesperada del servidor.");
}

async function listOpenAI(key: string): Promise<ModelInfo[]> {
  const client = new OpenAI({ apiKey: key, timeout: TIMEOUT_MS, maxRetries: 0 });
  const ids = (await listIds(client)).filter((id) => OPENAI_CHAT_ID.test(id));
  ids.sort((a, b) => b.localeCompare(a));
  return ids.map((id) => model(id, id, undefined));
}

async function listOpenRouter(key: string): Promise<ModelInfo[]> {
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  const json = await fetchJson(OPENROUTER_MODELS_URL, headers);
  if (!isRecord(json) || !Array.isArray(json.data)) throw new Error("respuesta inesperada del servidor.");

  const out: ModelInfo[] = [];
  for (const m of json.data) {
    if (!isRecord(m)) continue;
    const id = str(m.id);
    if (!id) continue;
    const arch = isRecord(m.architecture) ? m.architecture : undefined;
    const vision = stringList(arch?.input_modalities).includes("image");
    out.push(model(id, str(m.name) ?? id, vision));
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

async function listDeepSeek(key: string): Promise<ModelInfo[]> {
  const client = new OpenAI({ apiKey: key, baseURL: DEEPSEEK_BASE_URL, timeout: TIMEOUT_MS, maxRetries: 0 });
  const ids = await listIds(client);
  return ids.map((id) => model(id, id, deepseekVision(id)));
}

function deepseekVision(id: string): boolean | undefined {
  if (id.includes("pro") && !id.includes("vision")) return false;
  if (id.includes("deepseek-flash")) return true;
  if (id.includes("vision")) return true;
  return undefined;
}

/** `GET {base}/models` en formato OpenAI (`data[].id`). Sin clave no se manda `Authorization`. */
async function listCompatible(provider: ProviderId, baseUrl: string, key: string): Promise<ModelInfo[]> {
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  const json = await fetchJson(`${baseUrl.replace(/\/+$/, "")}/models`, headers);
  if (!isRecord(json) || !Array.isArray(json.data)) throw new Error("respuesta inesperada del servidor.");

  const isGemini = provider === "gemini";
  const models: ModelInfo[] = [];
  for (const m of json.data) {
    const raw = isRecord(m) ? str(m.id) : undefined;
    if (!raw) continue;
    const id = isGemini ? raw.replace(/^models\//, "") : raw;
    // Algunos servidores (OpenRouter, Basalt…) dicen qué entradas acepta el modelo.
    const arch = isRecord(m) && isRecord(m.architecture) ? m.architecture : undefined;
    const modalities = stringList(arch?.input_modalities);
    const vision = modalities.length > 0 ? modalities.includes("image") : VISION_HINT.test(id) ? true : undefined;
    models.push(model(id, str((m as Raw).name) ?? id, vision));
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}

async function listIds(client: OpenAI): Promise<string[]> {
  const ids: string[] = [];
  for await (const m of client.models.list()) {
    ids.push(m.id);
  }
  return ids;
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new Error(timedOut ? "el servidor tardó demasiado en responder." : "sin conexión con el servidor.");
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as unknown;
}
