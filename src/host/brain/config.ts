// Configuración del cerebro del host: brain.json (sellado con la clave del almacén, permisos 0600).
// Guarda los ajustes (sin secretos) y las credenciales de la IA. Nunca loguea valores.
import { readFileSync } from "node:fs";
import type { BrainCredentials, BrainSettingsPatch } from "../../shared/host-protocol";
import {
  CONTEXT_LIMIT_MAX, CONTEXT_LIMIT_MIN, DEFAULT_SETTINGS, MODEL_EFFORTS, SUBAGENTS_LIMITS, type ModelEffort, type ModelEffortChoice,
  PROVIDERS,
  getProvider,
  type Effort,
  type HandsApprovalHost,
  type ProviderAuthState,
  type ProviderId,
  type Settings,
} from "../../shared/types";
import type { Credentials } from "../../main/providers/types";
import type { ISecretStore, SecretsData } from "../../main/auth/types";
import { getChatGPTAccessToken, logoutChatGPT } from "../../main/auth/oauth-chatgpt";
import { openJson, sealJson } from "../storage";
import { SerialQueue, isNotFound, isRecord, writeFileAtomic } from "../util";
import { BrainError } from "./types";

export interface BrainSelection {
  provider: ProviderId;
  model: string;
  effort: ModelEffortChoice;
  levels: ModelEffort[];
  vision: boolean;
}

export interface BrainConfig {
  selection?: BrainSelection;
  settings: BrainSettingsPatch;
  connections: Partial<Record<ProviderId, BrainCredentials>>;
  profiles: Partial<Record<ProviderId, BrainSelection>>;
}

type ChatGPTCreds = Extract<BrainCredentials, { chatgpt: unknown }>["chatgpt"];

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const APPROVAL_HOST: readonly HandsApprovalHost[] = ["standard", "outside", "none"];
const BOOLEAN_KEYS = ["autoModel", "subagents", "memory", "saveHistory", "webSearch", "handsTools", "requireApproval", "phoneAdb"] as const;
const MAX_MODEL_CHARS = 200;
const MAX_URL_CHARS = 500;
const MAX_KEY_CHARS = 1000;
const MAX_TOKEN_CHARS = 10_000;

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}

function has(v: unknown): boolean {
  return v !== undefined && v !== null;
}

export function providerIdOf(v: unknown): ProviderId {
  const found = typeof v === "string" ? PROVIDERS.find((p) => p.id === v) : undefined;
  if (!found) throw bad("Proveedor no válido.");
  return found.id;
}

export function modelIdOf(v: unknown): string {
  const model = stringOf(v, "El modelo", MAX_MODEL_CHARS, 1).trim();
  if (!model || /[\s\x00-\x1f]/.test(model)) throw bad("Modelo no válido.");
  return model;
}

function savedSelection(raw: unknown): BrainSelection | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.levels)) return;
  try {
    const levels = raw.levels.map(v => oneOf(v, MODEL_EFFORTS, "Nivel"));
    const effort = oneOf(raw.effort, ["auto", ...levels] as const, "Razonamiento");
    return { provider: providerIdOf(raw.provider), model: modelIdOf(raw.model), levels, effort, vision: boolOf(raw.vision, "Visión") };
  } catch {
    // Una selección obsoleta no invalida las credenciales guardadas.
    return;
  }
}

function stringOf(v: unknown, what: string, max: number, min = 0): string {
  if (typeof v !== "string" || v.length < min || v.length > max) {
    throw bad(`${what} no es válido.`);
  }
  return v;
}

function boolOf(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") throw bad(`${what} debe ser verdadero o falso.`);
  return v;
}

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw bad(`${what} no es válido.`);
  return v as T;
}

function httpUrl(v: string): string {
  if (v === "") return v;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw bad("La URL de la API no es válida.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw bad("La URL de la API debe ser http o https.");
  return v;
}

/**
 * Valida un BrainSettingsPatch. Los proveedores, el esfuerzo y la aprobación en el host deben ser
 * valores conocidos; las claves desconocidas se ignoran (la app envía más ajustes que el host usa).
 */
export function parseSettingsPatch(raw: unknown): BrainSettingsPatch {
  if (!has(raw)) return {};
  if (!isRecord(raw)) throw bad("Los ajustes deben ser un objeto.");
  const out: BrainSettingsPatch = {};
  if (has(raw.quotaBackups)) {
    if (!Array.isArray(raw.quotaBackups) || raw.quotaBackups.length > PROVIDERS.length) throw bad("Respaldos no válidos.");
    out.quotaBackups = [...new Set(raw.quotaBackups.map(providerIdOf))];
  }
  if (has(raw.stepAccess)) out.stepAccess = oneOf(raw.stepAccess, ["off","same","all"] as const, "Acceso de auxiliares");
  if (has(raw.providerRouting)) out.providerRouting = oneOf(raw.providerRouting, ["primary","local","cost"] as const, "Proveedores");
  if (has(raw.provider)) out.provider = providerIdOf(raw.provider);
  if (has(raw.providers)) {
    if (!isRecord(raw.providers)) throw bad("Los ajustes de los proveedores deben ser un objeto.");
    const providers: NonNullable<BrainSettingsPatch["providers"]> = {};
    for (const [id, value] of Object.entries(raw.providers)) {
      const pid = providerIdOf(id);
      if (!isRecord(value)) throw bad("Los ajustes de un proveedor deben ser un objeto.");
      const p: (typeof providers)[string] = {};
      if (has(value.model)) p.model = stringOf(value.model, "El modelo", MAX_MODEL_CHARS);
      if (has(value.subagentModel)) p.subagentModel = stringOf(value.subagentModel, "El modelo de los subagentes", MAX_MODEL_CHARS).trim();
      if (has(value.baseUrl)) p.baseUrl = httpUrl(stringOf(value.baseUrl, "La URL de la API", MAX_URL_CHARS).trim());
      if (has(value.vision)) p.vision = boolOf(value.vision, "«vision»");
      providers[pid] = p;
    }
    out.providers = providers;
  }
  if (has(raw.effort)) out.effort = oneOf(raw.effort, EFFORTS, "El esfuerzo");
  for (const key of BOOLEAN_KEYS) {
    if (has(raw[key])) out[key] = boolOf(raw[key], `«${key}»`);
  }
  if (has(raw.subagentsMax)) {
    const n = raw.subagentsMax;
    if (typeof n !== "number" || !Number.isFinite(n)) throw bad("El número de subagentes no es válido.");
    out.subagentsMax = Math.round(Math.min(SUBAGENTS_LIMITS.max, Math.max(SUBAGENTS_LIMITS.min, n)));
  }
  if (has(raw.contextLimit)) {
    const n = raw.contextLimit;
    if (typeof n !== "number" || !Number.isFinite(n)) throw bad("El tope de contexto debe ser un número.");
    out.contextLimit = n <= 0 ? 0 : Math.round(Math.min(CONTEXT_LIMIT_MAX, Math.max(CONTEXT_LIMIT_MIN, n)));
  }
  if (has(raw.handsApprovalHost)) {
    out.handsApprovalHost = oneOf(raw.handsApprovalHost, APPROVAL_HOST, "La aprobación de archivos en el host");
  }
  return out;
}

/** Une un parche nuevo con el guardado: los proveedores se fusionan uno a uno. */
export function mergeSettingsPatch(cur: BrainSettingsPatch, next: BrainSettingsPatch): BrainSettingsPatch {
  const out: BrainSettingsPatch = { ...cur, ...next };
  if (next.providers) {
    const providers: NonNullable<BrainSettingsPatch["providers"]> = { ...(cur.providers ?? {}) };
    for (const [id, p] of Object.entries(next.providers)) providers[id] = { ...(providers[id] ?? {}), ...p };
    out.providers = providers;
  }
  return out;
}

/** Valida credenciales de la IA: una sesión de ChatGPT propia o una clave de API. */
export function parseCredentials(raw: unknown): BrainCredentials {
  if (!isRecord(raw)) throw bad("Las credenciales deben ser un objeto.");
  if (raw.provider === "chatgpt") {
    const c = raw.chatgpt;
    if (!isRecord(c)) throw bad("Faltan los datos de la sesión de ChatGPT.");
    if (typeof c.expiresAt !== "number" || !Number.isFinite(c.expiresAt)) {
      throw bad("La caducidad de la sesión de ChatGPT no es válida.");
    }
    const chatgpt: ChatGPTCreds = {
      clientId: stringOf(c.clientId, "El client_id", 200, 1),
      accessToken: stringOf(c.accessToken, "El token de acceso", MAX_TOKEN_CHARS, 1),
      refreshToken: stringOf(c.refreshToken, "El token de renovación", MAX_TOKEN_CHARS, 1),
      expiresAt: c.expiresAt,
      scope: has(c.scope) ? stringOf(c.scope, "El scope", 1000) : "",
    };
    if (has(c.account)) chatgpt.account = stringOf(c.account, "La cuenta", 200);
    return { provider: "chatgpt", chatgpt };
  }
  const provider = providerIdOf(raw.provider);
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (apiKey === "" || apiKey.length > MAX_KEY_CHARS) throw bad("Falta la clave de API o no es válida.");
  const baseUrl = has(raw.baseUrl) ? httpUrl(stringOf(raw.baseUrl, "La URL de la API", MAX_URL_CHARS).trim()) : undefined;
  return { provider, apiKey, ...(baseUrl ? { baseUrl } : {}) };
}

/** Ajustes efectivos: DEFAULT_SETTINGS fusionado con el parche, con los valores forzados del host. */
export function effectiveSettings(patch: BrainSettingsPatch): Settings {
  const s: Settings = structuredClone(DEFAULT_SETTINGS);
  if (patch.provider !== undefined) s.provider = providerIdOf(patch.provider);
  for (const [key, p] of Object.entries(patch.providers ?? {})) {
    const id = key as ProviderId;
    const cur = s.providers[id];
    s.providers[id] = {
      model: p.model ?? cur.model,
      baseUrl: p.baseUrl ?? cur.baseUrl,
      vision: p.vision ?? cur.vision,
      ...(p.subagentModel ? { subagentModel: p.subagentModel } : {}),
    };
  }
  if (patch.effort !== undefined) s.effort = patch.effort as Effort;
  if (patch.quotaBackups) s.quotaBackups = patch.quotaBackups.map(providerIdOf);
  if (patch.stepAccess === "off" || patch.stepAccess === "same" || patch.stepAccess === "all") s.stepAccess = patch.stepAccess;
  if (patch.providerRouting === "primary" || patch.providerRouting === "local" || patch.providerRouting === "cost") s.providerRouting = patch.providerRouting;
  if (patch.autoModel !== undefined) s.autoModel = patch.autoModel;
  if (patch.subagents !== undefined) s.subagents = patch.subagents;
  if (patch.subagentsMax !== undefined) s.subagentsMax = patch.subagentsMax;
  if (patch.memory !== undefined) s.memory = patch.memory;
  if (patch.webSearch !== undefined) s.webSearch = patch.webSearch;
  if (patch.handsTools !== undefined) s.handsTools = patch.handsTools;
  if (patch.handsApprovalHost !== undefined) s.handsApprovalHost = patch.handsApprovalHost as HandsApprovalHost;
  if (patch.requireApproval !== undefined) s.requireApproval = patch.requireApproval;
  if (patch.contextLimit !== undefined) s.contextLimit = patch.contextLimit;
  s.screenDefault = "host";
  s.storageTarget = "local";
  s.saveHistory = patch.saveHistory !== false;
  return s;
}

/** La sesión de ChatGPT guardada, si la hay. */
export function chatGPTOf(c: BrainCredentials | undefined): ChatGPTCreds | undefined {
  return c && "chatgpt" in c ? c.chatgpt : undefined;
}

/** La clave de API guardada para ese proveedor, si la hay. */
export function apiKeyOf(c: BrainCredentials | undefined, provider: ProviderId): string | undefined {
  return c && "apiKey" in c && c.provider === provider ? c.apiKey : undefined;
}

function notConnected(provider: ProviderId): string {
  return `Conecta el portátil a ${getProvider(provider).label} desde Lemo en tu PC.`;
}

/** Configuración del cerebro guardada en brain.json (ajustes y credenciales de la IA). */
export class BrainConfigStore {
  private cfg: BrainConfig = { settings: {}, connections: {}, profiles: {} };
  private readonly queue = new SerialQueue();

  constructor(
    private readonly file: string,
    private readonly key: Buffer,
    private readonly log: (msg: string) => void,
  ) {}

  /** Carga brain.json. Ausente = sin configurar; ilegible = sin configurar, con aviso (no se borra). */
  load(): void {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (err) {
      if (isNotFound(err)) return;
      this.log("No pude leer brain.json; el cerebro empieza sin configurar.");
      return;
    }
    try {
      const raw: unknown = openJson(this.key, text);
      if (!isRecord(raw)) throw bad("formato");
      const settings = parseSettingsPatch(raw.settings);
      const connections: BrainConfig["connections"] = {};
      const profiles: BrainConfig["profiles"] = {};
      const selection = savedSelection(raw.selection);
      // Las instalaciones anteriores solo tenían una conexión. La migración se
      // persiste con el siguiente cambio, siempre dentro del archivo sellado.
      const legacy = has(raw.credentials) ? parseCredentials(raw.credentials) : undefined;
      for (const { id } of PROVIDERS) {
        const entry = isRecord(raw.connections) ? raw.connections[id] : undefined;
        try {
          const c = entry ? parseCredentials(entry) : legacy?.provider === id ? legacy : undefined;
          if (c?.provider === id) {
            if ("apiKey" in c && !c.baseUrl && id === "custom") c.baseUrl = settings.providers?.custom?.baseUrl;
            connections[id] = c;
          }
        } catch {
          this.log("Se omitió una conexión no válida del portátil.");
        }
        const profile = isRecord(raw.profiles) ? savedSelection(raw.profiles[id]) : undefined;
        if (profile?.provider === id) profiles[id] = profile;
      }
      if (selection) profiles[selection.provider] = selection;
      this.cfg = { settings, connections, profiles, selection };
    } catch {
      this.log("brain.json no es válido; el cerebro empieza sin configurar.");
      this.cfg = { settings: {}, connections: {}, profiles: {} };
    }
  }

  /** Copia de la configuración guardada. */
  snapshot(): BrainConfig {
    return structuredClone(this.cfg);
  }

  effectiveSettings(): Settings {
    const s = effectiveSettings(this.cfg.settings);
    if (this.cfg.selection) s.provider = this.cfg.selection.provider;
    for (const { id } of PROVIDERS) {
      const c = this.cfg.connections[id];
      if (c && "apiKey" in c && c.baseUrl) s.providers[id].baseUrl = c.baseUrl;
      const profile = this.cfg.profiles[id];
      if (profile && (id !== s.provider || this.cfg.selection)) {
        s.providers[id] = { ...s.providers[id], model: profile.model, vision: profile.vision,
          reasoningEfforts: [...profile.levels], reasoningEffort: profile.effort };
      }
    }
    return s;
  }

  /** Cambia la configuración y la guarda cifrada. Se encolan: cada cambio ve el anterior. */
  update(mutate: (draft: BrainConfig) => void): Promise<void> {
    return this.queue.run(async () => {
      const draft = structuredClone(this.cfg);
      mutate(draft);
      await writeFileAtomic(this.file, sealJson(this.key, draft));
      this.cfg = draft;
    });
  }

  /** Adaptador ISecretStore para los módulos de ChatGPT (renovar y cerrar sesión). */
  secrets(provider: ProviderId = "chatgpt"): ISecretStore {
    return new ConfigSecretStore(this, provider);
  }
}

/** Ve las credenciales del cerebro como SecretsData y escribe de vuelta solo la sesión de ChatGPT. */
class ConfigSecretStore implements ISecretStore {
  constructor(private readonly store: BrainConfigStore, private readonly provider: ProviderId) {}

  get(): SecretsData {
    return secretsOf(this.store.snapshot().connections[this.provider]);
  }

  async update(mutator: (data: SecretsData) => void): Promise<void> {
    await this.store.update((draft) => {
      const data = secretsOf(draft.connections.chatgpt);
      mutator(data);
      if (data.chatgpt) draft.connections.chatgpt = { provider: "chatgpt", chatgpt: { ...data.chatgpt } };
      else delete draft.connections.chatgpt;
    });
  }

  authState(provider: ProviderId): ProviderAuthState {
    const c = this.store.snapshot().connections[provider];
    if (provider === "chatgpt") {
      const session = chatGPTOf(c);
      return {
        hasKey: false,
        keyFromOAuth: false,
        connected: session !== undefined,
        ...(session?.account ? { account: session.account } : {}),
      };
    }
    return { hasKey: apiKeyOf(c, provider) !== undefined, keyFromOAuth: false, connected: false };
  }
}

function secretsOf(c: BrainCredentials | undefined): SecretsData {
  const data: SecretsData = { apiKeys: {}, oauthKeys: {} };
  const session = chatGPTOf(c);
  if (session) {
    data.chatgpt = { ...session };
    data.chatgptClientId = session.clientId;
  } else if (c && "apiKey" in c) {
    data.apiKeys[c.provider as ProviderId] = c.apiKey;
  }
  return data;
}

/** true si hay credenciales utilizables para el proveedor (sin red). */
export function canAuthenticate(store: BrainConfigStore, provider: ProviderId): boolean {
  const c = store.snapshot().connections[provider];
  if (provider === "chatgpt") return chatGPTOf(c) !== undefined;
  if (apiKeyOf(c, provider)) return true;
  return getProvider(provider).auth.includes("none");
}

/** Mismo criterio que getCredentials de main.ts. Lanza Error en español si no hay acceso. */
export async function getCredentials(store: BrainConfigStore, provider: ProviderId): Promise<Credentials> {
  const c = store.snapshot().connections[provider];
  if (provider === "chatgpt") {
    if (!chatGPTOf(c)) throw new Error(notConnected(provider));
    return { accessToken: await getChatGPTAccessToken(store.secrets()) };
  }
  const key = apiKeyOf(c, provider);
  if (key) return { apiKey: key };
  if (getProvider(provider).auth.includes("none")) return {};
  throw new Error(notConnected(provider));
}

/** Cada desconexión afecta únicamente al proveedor solicitado. */
export async function forgetCredentials(store: BrainConfigStore, provider: ProviderId): Promise<void> {
  if (provider === "chatgpt" && store.snapshot().connections.chatgpt) await logoutChatGPT(store.secrets());
  await store.update(draft => {
    if (provider !== "chatgpt") delete draft.connections[provider];
    delete draft.profiles[provider];
    if (draft.selection?.provider === provider) delete draft.selection;
  });
}
