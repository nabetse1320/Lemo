// Tamaño de la ventana de contexto de un modelo. Se pregunta al proveedor cuando lo dice
// (Anthropic: max_input_tokens; OpenRouter y servidores compatibles: context_length y similares)
// y, si no, el catálogo público models.dev y, como último recurso, una tabla aproximada. El resultado se guarda en memoria por proveedor y modelo.
import type Anthropic from "@anthropic-ai/sdk";
import type { ProviderId } from "../../shared/types";

export interface ContextWindow {
  tokens: number;
  /** false si es una aproximación (el proveedor no lo dijo). */
  known: boolean;
  /** Ventana máxima del modelo, cuando el tope de Ajustes la recorta (ver capWindow). */
  max?: number;
}

/**
 * Aplica el tope de Ajustes (Settings.contextLimit, 0 = sin tope). Nunca pasa del máximo del modelo:
 * un tope mayor no hace nada.
 */
export function capWindow(window: ContextWindow, limit: number | undefined): ContextWindow {
  if (!limit || limit <= 0 || limit >= window.tokens) return window;
  return { tokens: limit, known: window.known, max: window.tokens };
}

const TIMEOUT_MS = 6000;
/** Si la consulta falla, se vuelve a intentar pasado este tiempo. */
const RETRY_MS = 10 * 60_000;
/**
 * Un valor conocido se vuelve a preguntar pasado este tiempo: un servidor local (llama.cpp, Basalt…)
 * puede reiniciarse con otra ventana sin que cambie el nombre del modelo.
 */
const KNOWN_TTL_MS = 5 * 60_000;
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const cache = new Map<string, { value: ContextWindow; until: number }>();
const inflight = new Map<string, Promise<ContextWindow>>();

export interface WindowSource {
  /** Cliente de Anthropic ya autenticado (motor de Claude). */
  anthropic?: Anthropic;
  /** URL base OpenAI-compatible y clave, para preguntar `GET {base}/models`. */
  baseUrl?: string;
  apiKey?: string;
}

/** Ventana de contexto del modelo. Nunca lanza: si no se sabe, devuelve la aproximación. */
export function contextWindow(provider: ProviderId, model: string, source: WindowSource = {}): Promise<ContextWindow> {
  const key = `${provider}\n${model}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return Promise.resolve(hit.value);
  const pending = inflight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<ContextWindow> => {
    let asked: number | undefined;
    try {
      asked = await askProvider(provider, model, source);
    } catch {
      asked = undefined;
    }
    if (!asked) {
      try {
        asked = await askCatalog(provider, model);
      } catch {
        asked = undefined;
      }
    }
    const value: ContextWindow = asked && asked > 0 ? { tokens: asked, known: true } : { tokens: guessWindow(model), known: false };
    cache.set(key, { value, until: Date.now() + (value.known ? KNOWN_TTL_MS : RETRY_MS) });
    return value;
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** Ventana ya conocida (sin preguntar al proveedor), o la aproximación por nombre. */
export function knownWindow(provider: ProviderId, model: string): ContextWindow {
  return cache.get(`${provider}\n${model}`)?.value ?? { tokens: guessWindow(model), known: false };
}

/** Guarda la ventana que dijo el propio servidor (p. ej. en un error de contexto). */
export function rememberWindow(provider: ProviderId, model: string, tokens: number): void {
  cache.set(`${provider}\n${model}`, { value: { tokens, known: true }, until: Date.now() + KNOWN_TTL_MS });
}

async function askProvider(provider: ProviderId, model: string, source: WindowSource): Promise<number | undefined> {
  if (provider === "anthropic" && source.anthropic) {
    const info = await source.anthropic.models.retrieve(model, {}, { timeout: TIMEOUT_MS, maxRetries: 0 });
    return numberOf((info as unknown as Record<string, unknown>).max_input_tokens);
  }
  if (provider === "openrouter") {
    return findInModelList(await fetchJson(OPENROUTER_MODELS_URL, {}), model);
  }
  if (source.baseUrl && provider !== "openai" && provider !== "chatgpt") {
    const headers: Record<string, string> = source.apiKey ? { Authorization: `Bearer ${source.apiKey}` } : {};
    return findInModelList(await fetchJson(`${source.baseUrl.replace(/\/+$/, "")}/models`, headers), model);
  }
  return undefined;
}

const CATALOG_URL = "https://models.dev/api.json";
const CATALOG_TTL_MS = 24 * 60 * 60_000;
const CATALOG_TIMEOUT_MS = 20_000;
/** Proveedor de Lemo → proveedor en models.dev. Los locales (Ollama, Basalt) no se buscan: su ventana la fija el servidor. */
const CATALOG_PROVIDER: Partial<Record<ProviderId, string>> = {
  anthropic: "anthropic",
  openai: "openai",
  chatgpt: "openai",
  openrouter: "openrouter",
  deepseek: "deepseek",
  opencode: "opencode",
  opencodego: "opencode-go",
  gemini: "google",
  xai: "xai",
  custom: "",
};

/** Índice del catálogo: proveedor → modelo → ventana, y modelo (sin prefijo) → ventana más común. */
interface CatalogIndex {
  byProvider: Map<string, Map<string, number>>;
  anyProvider: Map<string, number>;
}
let catalog: { index: CatalogIndex; until: number } | null = null;
let catalogPending: Promise<CatalogIndex> | null = null;

/** Ventana según models.dev. Con un proveedor conocido, solo vale su propia ficha; con «custom», la de cualquiera. */
async function askCatalog(provider: ProviderId, model: string): Promise<number | undefined> {
  const id = CATALOG_PROVIDER[provider];
  if (id === undefined) return undefined;
  const index = await loadCatalog();
  const wanted = model.replace(/^models\//, "");
  if (id) return index.byProvider.get(id)?.get(wanted);
  return index.anyProvider.get(bareModel(wanted));
}

function loadCatalog(): Promise<CatalogIndex> {
  if (catalog && Date.now() < catalog.until) return Promise.resolve(catalog.index);
  if (catalogPending) return catalogPending;
  catalogPending = (async () => {
    try {
      const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const index = indexCatalog(await res.json());
      catalog = { index, until: Date.now() + CATALOG_TTL_MS };
      return index;
    } catch (err) {
      // Sin red: se vuelve a intentar más tarde y mientras tanto queda la tabla.
      if (catalog) return catalog.index;
      catalog = { index: { byProvider: new Map(), anyProvider: new Map() }, until: Date.now() + RETRY_MS };
      throw err;
    }
  })().finally(() => {
    catalogPending = null;
  });
  return catalogPending;
}

/** Lee `{proveedor: {models: {id: {limit: {context}}}}}` y se queda solo con las ventanas. */
export function indexCatalog(json: unknown): CatalogIndex {
  const byProvider = new Map<string, Map<string, number>>();
  const votes = new Map<string, Map<number, number>>();
  if (!isRecord(json)) return { byProvider, anyProvider: new Map() };
  for (const [pid, p] of Object.entries(json)) {
    if (!isRecord(p) || !isRecord(p.models)) continue;
    const models = new Map<string, number>();
    for (const [mid, m] of Object.entries(p.models)) {
      const ctx = isRecord(m) && isRecord(m.limit) ? numberOf(m.limit.context) : undefined;
      if (!ctx) continue;
      models.set(mid, ctx);
      const bare = bareModel(mid);
      const v = votes.get(bare) ?? new Map<number, number>();
      v.set(ctx, (v.get(ctx) ?? 0) + 1);
      votes.set(bare, v);
    }
    byProvider.set(pid, models);
  }
  const anyProvider = new Map<string, number>();
  for (const [bare, v] of votes) {
    // La ventana que dan más proveedores; si empatan, la menor (más segura).
    const best = [...v.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best) anyProvider.set(bare, best[0]);
  }
  return { byProvider, anyProvider };
}

/** "deepseek/deepseek-v4.1-flash" → "deepseek-v4.1-flash". */
function bareModel(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1).toLowerCase();
}

/** Busca el modelo en una lista `{data: [...]}` y lee su ventana con los nombres de campo habituales. */
function findInModelList(json: unknown, model: string): number | undefined {
  if (!isRecord(json) || !Array.isArray(json.data)) return undefined;
  const wanted = model.replace(/^models\//, "");
  for (const m of json.data) {
    if (!isRecord(m)) continue;
    const id = typeof m.id === "string" ? m.id.replace(/^models\//, "") : "";
    if (id !== wanted) continue;
    const meta = isRecord(m.meta) ? m.meta : {};
    const top = isRecord(m.top_provider) ? m.top_provider : {};
    return (
      numberOf(m.context_length) ??
      numberOf(m.context_window) ??
      numberOf(m.n_ctx) ??
      numberOf(m.context_size) ??
      numberOf(m.max_model_len) ?? // vLLM
      numberOf(m.max_context_length) ??
      numberOf(m.input_token_limit) ?? // Gemini
      numberOf(top.context_length) ??
      numberOf(meta.n_ctx) ?? // llama.cpp
      numberOf(meta.n_ctx_train)
    );
  }
  return undefined;
}

/** Aproximación por nombre de modelo cuando el proveedor no lo dice. */
export function guessWindow(model: string): number {
  const m = model.toLowerCase();
  if (/gemini/.test(m)) return 1_048_576;
  if (/deepseek-v4/.test(m)) return m.includes("free") ? 200_000 : 1_000_000;
  if (/gpt-4\.1|llama-4/.test(m)) return 1_000_000;
  if (/gpt-5|gpt-6|codex/.test(m)) return 400_000;
  if (/qwen3|kimi-k2/.test(m)) return 262_144;
  if (/grok-4/.test(m)) return 256_000;
  if (/claude|^o\d|\/o\d|glm-4\.[6-9]|glm-5/.test(m)) return 200_000;
  if (/grok|deepseek|gpt-4o|qwen|mistral|kimi|glm/.test(m)) return 128_000;
  return 128_000;
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
