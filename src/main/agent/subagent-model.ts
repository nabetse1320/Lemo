// Con qué modelo y razonamiento trabaja cada subagente. Manda lo que el usuario pida en el chat; si no dice
// nada, el modelo elegido en Ajustes para esa conexión y, si no hay, el del Lemo principal. Lo que pide se
// busca en las listas reales de los proveedores conectados: nunca se cambia por otro parecido sin decirlo.
import {
  effortLevels, getProvider, MODEL_EFFORTS, PROVIDERS,
  type ModelEffort, type ModelInfo, type ProviderConfig, type ProviderId, type Settings,
} from "../../shared/types";
import { recentUserText } from "../context/history";
import { bounded } from "../providers/provider-route";
import type { EngineDeps } from "../providers/types";

/** Lo que pide un encargo. */
export interface ModelRequest {
  model?: string;
  effort?: ModelEffort;
}

export interface WorkerModel {
  provider: ProviderId;
  config: ProviderConfig;
  /** Lo que se muestra: el modelo si no es el del principal, y el razonamiento si se pidió uno. */
  model: string;
  effort: string;
  /** Con qué seguir si no responde ni una vez. Solo si el modelo venía de Ajustes: el que pide el usuario no se cambia. */
  spare?: WorkerModel;
}

const EFFORT_LABEL: Record<ModelEffort, string> = {
  none: "sin razonamiento",
  minimal: "razonamiento mínimo",
  low: "razonamiento bajo",
  medium: "razonamiento medio",
  high: "razonamiento alto",
  xhigh: "razonamiento muy alto",
  max: "razonamiento máximo",
};

/** Conexiones sin clave: se consultan si tienen dirección, aunque el programa no esté abierto. */
const LOCAL: readonly ProviderId[] = ["ollama", "basalt", "custom"];
const CATALOG_MS = 8_000;
/** Si solo hace falta para afinar el modelo de Ajustes, no se espera tanto. */
const HINT_MS = 2_500;
const MAX_OPTIONS = 8;
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;
/** Modelos que no conversan. */
const OTHER_KIND = /embed|rerank|whisper|tts|audio|realtime|transcrib|moderation|image|imagen|\bveo\b|\bsora\b/i;

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

interface Name {
  words: string[];
  version: number[];
  dated: boolean;
}

/** «claude-opus-5-5», «Opus 5.5» y «opus5.5» se leen igual: palabras por un lado y versión por otro. */
function readName(text: string): Name {
  const clean = plain(text).replace(/\b(?:el|la|modelo|model|de|con)\b/g, " ");
  const undated = clean.replace(/(?<!\d)20\d\d[-_]?\d\d[-_]?\d\d(?!\d)/g, " ");
  const tokens = undated.replace(/(?<![a-z\d])v(?=\d)/g, "").match(/[a-z]+|\d+[a-z]*/g) ?? [];
  return {
    words: tokens.filter((t) => /[a-z]/.test(t)),
    version: tokens.filter((t) => !/[a-z]/.test(t)).map(Number),
    dated: undated !== clean,
  };
}

function newest(a: Name, b: Name): number {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const d = (b.version[i] ?? -1) - (a.version[i] ?? -1);
    if (d) return d;
  }
  return Number(a.dated) - Number(b.dated);
}

/**
 * El modelo que el usuario llama así. Con varias versiones del mismo («opus») vale la más nueva; si
 * difieren en algo más («gpt 6.2» entre -sol y -luna) devuelve las opciones para que elija.
 */
export function findModel(wanted: string, models: readonly ModelInfo[]): ModelInfo | ModelInfo[] {
  const same = plain(wanted).trim();
  const exact = models.find((m) => plain(m.id) === same) ?? models.find((m) => plain(m.label) === same);
  if (exact) return exact;
  const ask = readName(wanted);
  if (ask.words.length === 0) return [];
  const chat = models.filter((m) => !OTHER_KIND.test(m.id));
  const fitting = (text: (m: ModelInfo) => string) => chat.map((model) => ({ model, name: readName(text(model)) }))
    .filter(({ name }) => ask.words.every((w) => name.words.includes(w)) && ask.version.every((n, i) => name.version[i] === n));
  let rows = fitting((m) => m.id);
  if (rows.length === 0) rows = fitting((m) => m.label);
  const least = Math.min(...rows.map((r) => r.name.words.length));
  const near = rows.filter((r) => r.name.words.length === least);
  if (new Set(near.map((r) => [...r.name.words].sort().join(" "))).size > 1) return near.map((r) => r.model);
  const whole = near.filter((r) => ask.version.length > 0 && r.name.version.length === ask.version.length);
  return (whole.length ? whole : near).sort((a, b) => newest(a.name, b.name))[0]?.model ?? [];
}

/** Modelos que comparten alguna palabra con lo pedido, para que el principal corrija o pregunte. */
function similar(wanted: string, models: readonly ModelInfo[]): ModelInfo[] {
  const words = readName(wanted).words.filter((w) => w.length > 2);
  return models.filter((m) => !OTHER_KIND.test(m.id) && words.some((w) => plain(m.id).includes(w)));
}

const providerName = (id: ProviderId): string => getProvider(id).label.replace(/\s*\(.*\)$/, "");
const shortId = (id: string): string => id.slice(id.lastIndexOf("/") + 1);
const options = (models: readonly ModelInfo[]): string =>
  models.slice(0, MAX_OPTIONS).map((m) => m.id).join(", ") + (models.length > MAX_OPTIONS ? ` y ${models.length - MAX_OPTIONS} más` : "");

function withEffort(provider: ProviderId, config: ProviderConfig, effort: ModelEffort): ProviderConfig | string {
  const levels = effortLevels(provider, config);
  const level = levels.includes(effort) ? effort : effort === "max" && levels.includes("xhigh") ? "xhigh" : undefined;
  if (level) return { ...config, reasoningEfforts: [...levels], reasoningEffort: level };
  return levels.length > 0
    ? `${config.model} no tiene el razonamiento «${effort}». Admite: ${levels.join(", ")}.`
    : `Con ${config.model} no se puede elegir el razonamiento desde Lemo.`;
}

/** Palabras de los nombres de modelos que también salen en cualquier conversación. */
const COMMON = new Set("pro plus mini nano flash lite max chat code coder free preview latest fast turbo small medium large high low thinking instruct open sol luna terra local otro".split(" "));

/** El usuario nombró ese modelo o ese proveedor en la conversación. */
function named(deps: EngineDeps, provider: ProviderId, model: ModelInfo): boolean {
  const said = new Set(readName(deps.history ? recentUserText(deps.history) : "").words);
  return readName(`${model.id} ${model.label} ${providerName(provider)}`).words.some((w) => w.length > 2 && !COMMON.has(w) && said.has(w));
}

/** Resuelve lo que pide un encargo, o devuelve el motivo por el que no se puede. */
export async function workerModel(deps: EngineDeps, provider: ProviderId, want: ModelRequest, signal: AbortSignal): Promise<WorkerModel | string> {
  const s = deps.getSettings();
  let base: ProviderConfig = { ...s.providers[provider], vision: false };
  const catalog = (id: ProviderId, ms = CATALOG_MS): Promise<ModelInfo[]> =>
    deps.modelCatalog ? bounded(deps.modelCatalog({ ...s, provider: id }), ms, []) : Promise.resolve([]);
  const plainConfig = (id: ProviderId, model: string, info?: ModelInfo): ProviderConfig => id === provider && model === base.model
    ? base
    : { model, baseUrl: s.providers[id].baseUrl, vision: false, ...(info?.reasoningEfforts ? { reasoningEfforts: info.reasoningEfforts } : {}) };
  /** Con el razonamiento pedido, o el motivo por el que ese modelo no lo admite. */
  const finish = (id: ProviderId, config: ProviderConfig): WorkerModel | string => {
    const ready = want.effort ? withEffort(id, config, want.effort) : config;
    if (typeof ready === "string") return ready;
    const other = id !== provider || config.model !== base.model;
    return {
      provider: id,
      config: ready,
      model: other ? shortId(config.model) + (id !== provider ? ` (${providerName(id)})` : "") : "",
      effort: want.effort ? EFFORT_LABEL[ready.reasoningEffort as ModelEffort] : "",
    };
  };

  if (want.effort && base.reasoningEfforts === undefined) {
    const levels = (await catalog(provider)).find((m) => m.id === base.model)?.reasoningEfforts;
    if (levels) base = { ...base, reasoningEfforts: levels };
  }
  const wanted = want.model?.trim();
  if (!wanted) {
    const chosen = base.subagentModel?.trim() || base.model;
    if (chosen === base.model) return finish(provider, base);
    const info = (await catalog(provider, want.effort ? CATALOG_MS : HINT_MS)).find((m) => m.id === chosen);
    const picked = finish(provider, plainConfig(provider, chosen, info));
    if (typeof picked === "string") return picked;
    const spare = finish(provider, base);
    return typeof spare === "string" ? picked : { ...picked, spare };
  }
  if (/^(?:el )?(?:mismo|(?:modelo )?principal)$/.test(plain(wanted))) return finish(provider, base);

  const own = await catalog(provider);
  const found = findModel(wanted, own);
  if (!Array.isArray(found)) return finish(provider, plainConfig(provider, found.id, found));
  if (found.length > 0) return `«${wanted}» puede ser ${options(found)}. Usa el id del que pidió el usuario; si no está claro, pregúntale.`;

  const others = PROVIDERS.map((p) => p.id).filter((id) => id !== provider &&
    (LOCAL.includes(id) ? s.providers[id].baseUrl.trim() !== "" : deps.configuredProvider?.(id) === true));
  const lists = await Promise.all(others.map(async (id) => ({ id, models: await catalog(id) })));
  signal.throwIfAborted();
  const unclear: ModelInfo[] = [];
  for (const { id, models } of lists) {
    const match = findModel(wanted, models);
    if (Array.isArray(match)) {
      unclear.push(...match);
      continue;
    }
    const picked = finish(id, plainConfig(id, match.id, match));
    // Otra conexión recibe lo que lean y cobra aparte: si el usuario no la nombró, se le pregunta.
    if (typeof picked !== "string" && !named(deps, id, match) && !(await deps.requestApproval(
      `Usar otra conexión para los subagentes\n${getProvider(id).label}\nModelo: ${match.id}\nRecibirá los encargos y lo que lean en archivos, la web y tus servicios. El gasto va a esa cuenta.`))) {
      return `El usuario no permitió usar ${match.id}. No insistas: pregúntale con qué modelo prefiere seguir.`;
    }
    return picked;
  }
  if (unclear.length > 0) return `«${wanted}» puede ser ${options(unclear)}. Usa el id del que pidió el usuario; si no está claro, pregúntale.`;
  // Sin lista no se puede comprobar: se prueba tal cual y, si no existe, el subagente lo dirá.
  if (own.length === 0 && MODEL_ID.test(wanted)) return finish(provider, plainConfig(provider, wanted));
  const near = similar(wanted, [...own, ...lists.flatMap((l) => l.models)]);
  return `No encontré el modelo «${wanted}» en las conexiones del usuario.${near.length ? ` Parecidos: ${options(near)}.` : ""} No elijas otro por tu cuenta: díselo.`;
}

/** Ajustes con los que trabaja un subagente. */
export function workerSettings(s: Settings, { provider, config }: WorkerModel): Settings {
  return {
    ...s,
    provider,
    providers: { ...s.providers, [provider]: config },
    // Sin elección automática, sin recuerdos y sin cambiar de proveedor: eso lo lleva el coordinador.
    autoModel: false,
    memory: false,
    quotaBackups: [],
  };
}

export const isEffort = (value: unknown): value is ModelEffort => MODEL_EFFORTS.some((e) => e === value);
