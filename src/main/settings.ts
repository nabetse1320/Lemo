// Almacén de ajustes de Lemo (main process). No guarda secretos: las claves viven en SecretStore (auth/secrets.ts).

import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SETTINGS,
  MODEL_EFFORTS,
  VOICE_LIMITS,
  CHAT_SIZE_LIMITS,
  CONTEXT_LIMIT_MAX,
  CONTEXT_LIMIT_MIN,
  STT_ENGINES,
  WHISPER_MODELS,
  type SttEngine,
  type WhisperModel,
  PROVIDERS,
  defaultProviderConfigs,
  type Effort,
  type ProviderConfig,
  type ProviderId,
  type Settings,
  type SettingsPatch,
  SUBAGENTS_LIMITS,
} from "../shared/types";
import type { ISecretStore } from "./auth/types";

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const MAX_IDLE_MINUTES = 240;
const SETTINGS_VERSION = 2;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Validadores. Cada uno lanza Error con un mensaje en español si el valor no sirve.

function parseProviderId(value: unknown): ProviderId {
  const found = PROVIDERS.find((p) => p.id === value);
  if (!found) throw new Error("Proveedor no válido.");
  return found.id;
}

function parseText(key: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Ajuste no válido: ${key}`);
  return value.trim();
}

function parseEffort(value: unknown): Effort {
  const found = EFFORTS.find((e) => e === value);
  if (!found) throw new Error("Ajuste no válido: effort");
  return found;
}

function parseIdle(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Ajuste no válido: idleMinutes");
  return Math.min(MAX_IDLE_MINUTES, Math.max(0, value));
}

/** Tope de contexto: 0 (automático) o entre CONTEXT_LIMIT_MIN y CONTEXT_LIMIT_MAX tokens. */
function parseContextLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Ajuste no válido: contextLimit");
  if (value <= 0) return 0;
  return Math.round(Math.min(CONTEXT_LIMIT_MAX, Math.max(CONTEXT_LIMIT_MIN, value)));
}

/** Número dentro de [min, max] (se ajusta al límite más cercano), redondeado a una décima. */
function parseRange(key: string, value: unknown, limits: { min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Ajuste no válido: ${key}`);
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)) * 10) / 10;
}

function parseInteger(key: string, value: unknown, limits: { min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Ajuste no válido: ${key}`);
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)));
}

function parseBool(key: string, value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error(`Ajuste no válido: ${key}`);
  return value;
}

function parseModel(value: unknown): string {
  if (typeof value !== "string") throw new Error("Ajuste no válido: model");
  return value.trim();
}

function parseBaseUrl(value: unknown): string {
  if (typeof value !== "string") throw new Error("Ajuste no válido: baseUrl");
  const url = value.trim();
  if (url !== "" && !/^https?:\/\/\S+$/i.test(url)) {
    throw new Error("La URL base debe empezar por http:// o https://.");
  }
  return url;
}

// ---------------------------------------------------------------------------
// Fusión de parches. En modo estricto (UI) un valor inválido lanza; al cargar del disco
// se ignora y se conserva el valor anterior.

function attempt(strict: boolean, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    if (strict) throw err;
  }
}

function cloneSettings(s: Settings): Settings {
  const providers = {} as Record<ProviderId, ProviderConfig>;
  for (const p of PROVIDERS) providers[p.id] = { ...s.providers[p.id] };
  return { ...s, providers, quotaBackups:[...s.quotaBackups], hostQuotaBackups:[...s.hostQuotaBackups] };
}

function applyProviderFields(config: ProviderConfig, fields: Raw, strict: boolean): ProviderConfig {
  const next = { ...config };
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (value === undefined) continue;
    attempt(strict, () => {
      switch (key) {
        case "model":
          next.model = parseModel(value);
          break;
        case "baseUrl":
          next.baseUrl = parseBaseUrl(value);
          break;
        case "vision":
          next.vision = parseBool("vision", value);
          break;
        case "reasoningEfforts": {
          if (!Array.isArray(value)) throw new Error("Niveles de esfuerzo no válidos.");
          next.reasoningEfforts = MODEL_EFFORTS.filter((level) => value.includes(level));
          break;
        }
        case "reasoningEffort": {
          const level = MODEL_EFFORTS.find((item) => item === value);
          if (value !== "auto" && !level) throw new Error("Nivel de esfuerzo no válido.");
          next.reasoningEffort = level ?? "auto";
          break;
        }
        case "subagentModel":
          next.subagentModel = parseModel(value) || undefined;
          break;
        default:
          break;
      }
    });
  }
  if (next.model !== config.model || next.baseUrl !== config.baseUrl) {
    if (fields.reasoningEfforts === undefined) delete next.reasoningEfforts;
    if (fields.reasoningEffort === undefined) delete next.reasoningEffort;
  }
  return next;
}

function applyProvidersPatch(providers: Record<ProviderId, ProviderConfig>, value: unknown, strict: boolean): void {
  if (!isRecord(value)) throw new Error("Ajuste no válido: providers");
  for (const key of Object.keys(value)) {
    const fields = value[key];
    if (fields === undefined) continue;
    attempt(strict, () => {
      const id = parseProviderId(key);
      if (!isRecord(fields)) throw new Error(`Ajustes no válidos para ${key}.`);
      providers[id] = applyProviderFields(providers[id], fields, strict);
    });
  }
}

function applyKey(s: Settings, key: string, value: unknown, strict: boolean): void {
  switch (key) {
    case "provider":
      s.provider = parseProviderId(value);
      break;
    case "providers":
      applyProvidersPatch(s.providers, value, strict);
      break;
    case "effort":
      s.effort = parseEffort(value);
      break;
    case "hotkey":
      s.hotkey = parseText(key, value);
      break;
    case "stopHotkey":
      s.stopHotkey = parseText(key, value);
      break;
    case "idleMinutes":
      s.idleMinutes = parseIdle(value);
      break;
    case "contextLimit":
      s.contextLimit = parseContextLimit(value);
      break;
    case "voice":
      s.voice = parseBool(key, value);
      break;
    case "voiceName":
      if (typeof value !== "string" || value.length > 200) throw new Error("Ajuste no válido: voiceName");
      s.voiceName = value.trim();
      break;
    case "voiceRate":
      s.voiceRate = parseRange(key, value, VOICE_LIMITS.rate);
      break;
    case "voicePitch":
      s.voicePitch = parseRange(key, value, VOICE_LIMITS.pitch);
      break;
    case "sttEngine":
      if (typeof value !== "string" || !(STT_ENGINES as readonly string[]).includes(value)) {
        throw new Error("Ajuste no válido: sttEngine");
      }
      s.sttEngine = value as SttEngine;
      break;
    case "whisperModel":
      if (typeof value !== "string" || !Object.hasOwn(WHISPER_MODELS, value)) {
        throw new Error("Ajuste no válido: whisperModel");
      }
      s.whisperModel = value as WhisperModel;
      break;
    case "requireApproval":
      s.requireApproval = parseBool(key, value);
      break;
    case "memory":
      s.memory = parseBool(key, value);
      break;
    case "saveHistory":
      s.saveHistory = parseBool(key, value);
      break;
    case "handsApprovalPc":
      if (value !== "all" && value !== "changes" && value !== "none") throw new Error("Ajuste no válido: handsApprovalPc");
      s.handsApprovalPc = value;
      break;
    case "handsApprovalHost":
      if (value !== "standard" && value !== "outside" && value !== "none") throw new Error("Ajuste no válido: handsApprovalHost");
      s.handsApprovalHost = value;
      break;
    case "screenDefault":
      if (value !== "host" && value !== "pc") throw new Error("Ajuste no válido: screenDefault");
      s.screenDefault = value;
      break;
    case "handsTools":
      s.handsTools = parseBool(key, value);
      break;
    case "storageTarget":
      if (value !== "local" && value !== "host") throw new Error("Ajuste no válido: storageTarget");
      s.storageTarget = value;
      break;
    case "quotaBackups":
    case "hostQuotaBackups":
      if (!Array.isArray(value) || value.length > PROVIDERS.length) throw new Error("Lista de respaldos no válida.");
      s[key] = [...new Set(value.map(parseProviderId))];
      break;
    case "stepAccess":
    case "hostStepAccess":
      if (value !== "off" && value !== "same" && value !== "all") throw new Error("Permiso de delegación no válido.");
      s[key] = value;
      break;
    case "providerRouting":
    case "hostProviderRouting":
      if (value !== "primary" && value !== "local" && value !== "cost") throw new Error("Selección de proveedores no válida.");
      s[key] = value;
      break;
    case "subagentsMax":
      s.subagentsMax = parseInteger(key, value, SUBAGENTS_LIMITS);
      break;
    case "subagents":
    case "autoModel":
    case "hostAutoModel":
      s[key] = parseBool(key, value);
      break;
    case "webSearch":
      s.webSearch = parseBool(key, value);
      break;
    case "hostAlerts":
      s.hostAlerts = parseBool(key, value);
      break;
    case "acceptHostTasks":
      s.acceptHostTasks = parseBool(key, value);
      break;
    case "showInCaptures":
      s.showInCaptures = parseBool(key, value);
      break;
    case "chatWidth":
      s.chatWidth = parseInteger(key, value, CHAT_SIZE_LIMITS.width);
      break;
    case "chatHeight":
      s.chatHeight = parseInteger(key, value, CHAT_SIZE_LIMITS.height);
      break;
    case "vncViewerPath":
      if (typeof value !== "string" || value.length > 1024) throw new Error("Ajuste no válido: vncViewerPath");
      s.vncViewerPath = value.trim();
      break;
    default:
      // Claves desconocidas (p. ej. `auth` que devuelve la UI) se ignoran.
      break;
  }
}

/** Aplica un parche sobre una copia de `base`. Las claves desconocidas se ignoran. */
function applyPatch(base: Settings, patch: unknown, strict: boolean): Settings {
  if (!isRecord(patch)) throw new Error("Formato de ajustes no válido.");
  const next = cloneSettings(base);
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value === undefined) continue;
    attempt(strict, () => applyKey(next, key, value, strict));
  }
  return next;
}

/** Clave de API del formato v1 (apiKeyEnc cifrada con safeStorage, o apiKey en claro). Nunca se registra. */
async function readLegacyKey(raw: Raw): Promise<string> {
  if (typeof raw.apiKeyEnc === "string" && raw.apiKeyEnc !== "") {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return "";
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(raw.apiKeyEnc, "base64"));
      return result.trim();
    } catch {
      return "";
    }
  }
  return typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
}

export class SettingsStore {
  private readonly file = path.join(app.getPath("userData"), "settings.json");
  private current: Settings = cloneSettings({ ...DEFAULT_SETTINGS, providers: defaultProviderConfigs() });

  /**
   * Carga settings.json. Tolera archivo ausente o corrupto. Si el archivo es del formato v1,
   * migra: provider = anthropic, modelo a providers.anthropic y la clave a `secrets`.
   */
  async load(secrets: ISecretStore): Promise<void> {
    const raw = this.readFile();
    const legacy = !isRecord(raw.providers);

    let patch: Raw = raw;
    if (legacy) {
      const model = typeof raw.model === "string" ? raw.model.trim() : "";
      patch = {
        ...raw,
        provider: "anthropic",
        providers: model !== "" ? { anthropic: { model } } : {},
      };
    }
    this.current = applyPatch(
      { ...DEFAULT_SETTINGS, providers: defaultProviderConfigs() },
      patch,
      false,
    );

    if (!legacy || Object.keys(raw).length === 0) return;
    await this.migrateLegacyFile(raw, secrets);
  }

  /** Ajustes completos del proceso main (sin secretos). */
  get(): Settings {
    return cloneSettings(this.current);
  }

  /** Aplica un parche validado y lo guarda. Lanza Error (en español) si algún valor no es válido. */
  update(patch: SettingsPatch): Settings {
    const settings = applyPatch(this.current, patch, true);
    this.persist(settings);
    this.current = settings;
    return this.get();
  }

  private async migrateLegacyFile(raw: Raw, secrets: ISecretStore): Promise<void> {
    const key = await readLegacyKey(raw);
    const hadKey = raw.apiKeyEnc !== undefined || raw.apiKey !== undefined;
    if (key !== "") {
      try {
        await secrets.update((data) => {
          data.apiKeys.anthropic = key;
        });
      } catch (err) {
        // Sin almacén de secretos disponible: se conserva el archivo original para no perder la clave.
        console.error("No pude migrar la clave de API:", err instanceof Error ? err.message : err);
        return;
      }
    } else if (hadKey) {
      console.error("No pude leer la clave de API guardada en la versión anterior; tendrás que pegarla de nuevo.");
    }
    // Reescribe el archivo en el formato nuevo: a partir de aquí no contiene secretos.
    this.persist(this.current);
  }

  private readFile(): Raw {
    try {
      // Quita el BOM que añaden algunos editores (p. ej. el Bloc de notas) antes de parsear.
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, "utf8").replace(/^\uFEFF/, ""));
      return isRecord(parsed) ? parsed : {};
    } catch {
      // Archivo ilegible: guarda una copia antes de que se reescriba con los valores por defecto.
      if (fs.existsSync(this.file)) {
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt`);
        } catch {
          // Sin copia: se sigue con los valores por defecto.
        }
      }
      return {};
    }
  }

  private persist(s: Settings): void {
    // Lista explícita de campos: ningún secreto puede colarse en el archivo.
    const out = {
      version: SETTINGS_VERSION,
      provider: s.provider,
      providers: s.providers,
      effort: s.effort,
      hotkey: s.hotkey,
      stopHotkey: s.stopHotkey,
      idleMinutes: s.idleMinutes,
      contextLimit: s.contextLimit,
      voice: s.voice,
      voiceName: s.voiceName,
      voiceRate: s.voiceRate,
      voicePitch: s.voicePitch,
      sttEngine: s.sttEngine,
      whisperModel: s.whisperModel,
      requireApproval: s.requireApproval,
      memory: s.memory,
      saveHistory: s.saveHistory,
      storageTarget: s.storageTarget,
      handsTools: s.handsTools,
      screenDefault: s.screenDefault,
      handsApprovalPc: s.handsApprovalPc,
      handsApprovalHost: s.handsApprovalHost,
      vncViewerPath: s.vncViewerPath,
      quotaBackups: s.quotaBackups,
      hostQuotaBackups: s.hostQuotaBackups,
      stepAccess: s.stepAccess,
      hostStepAccess: s.hostStepAccess,
      providerRouting: s.providerRouting,
      hostProviderRouting: s.hostProviderRouting,
      autoModel: s.autoModel,
      hostAutoModel: s.hostAutoModel,
      subagents: s.subagents,
      subagentsMax: s.subagentsMax,
      webSearch: s.webSearch,
      hostAlerts: s.hostAlerts,
      acceptHostTasks: s.acceptHostTasks,
      showInCaptures: s.showInCaptures,
      chatWidth: s.chatWidth,
      chatHeight: s.chatHeight,
    };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
}
