// Almacén de ajustes de Lemo (main process). La clave de API se guarda cifrada con safeStorage cuando está disponible.

import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS, type Effort, type PublicSettings, type Settings } from "../shared/types";

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const MAX_IDLE_MINUTES = 240;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(key: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Ajuste no válido: ${key}`);
  }
  return value.trim();
}

/** Valida y normaliza un ajuste (sin apiKey). Lanza Error si el valor no es válido. */
function normalize(key: keyof Settings, value: unknown): unknown {
  switch (key) {
    case "model":
    case "hotkey":
    case "stopHotkey":
      return nonEmptyString(key, value);
    case "effort":
      if (typeof value !== "string" || !(EFFORTS as readonly string[]).includes(value)) {
        throw new Error("Ajuste no válido: effort");
      }
      return value;
    case "idleMinutes":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error("Ajuste no válido: idleMinutes");
      }
      return Math.min(MAX_IDLE_MINUTES, Math.max(0, value));
    case "voice":
    case "requireApproval":
      if (typeof value !== "boolean") throw new Error(`Ajuste no válido: ${key}`);
      return value;
    default:
      return value;
  }
}

export class SettingsStore {
  private readonly file = path.join(app.getPath("userData"), "settings.json");
  private current: Settings = { ...DEFAULT_SETTINGS };

  /** Carga el archivo de ajustes. Tolera archivo ausente o corrupto (usa valores por defecto). */
  load(): void {
    const raw = this.readFile();
    const next: Raw = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      if (key === "apiKey" || !(key in raw)) continue;
      try {
        next[key] = normalize(key, raw[key]);
      } catch {
        // Valor inválido en disco: se conserva el valor por defecto.
      }
    }
    next.apiKey = this.readApiKey(raw);
    this.current = next as unknown as Settings;
  }

  /** Ajustes completos del proceso main. Nunca enviar esto al renderer: usar toPublic(). */
  get(): Settings {
    return { ...this.current };
  }

  /** Versión segura para el renderer: sin la clave, con hasApiKey. */
  toPublic(): PublicSettings {
    const { apiKey, ...rest } = this.current;
    return { ...rest, hasApiKey: apiKey !== "" };
  }

  /**
   * Aplica un parche y lo guarda. Si `patch.apiKey` es undefined se conserva la clave actual;
   * si es string se guarda sin espacios ("" la borra). Lanza Error si algún valor no es válido.
   */
  update(patch: Partial<Settings>): Settings {
    if (!isRecord(patch)) throw new Error("Formato de ajustes no válido.");
    const next: Raw = { ...this.current };
    for (const key of Object.keys(patch) as (keyof Settings)[]) {
      const value: unknown = (patch as Raw)[key];
      if (value === undefined) continue;
      if (key === "apiKey") {
        if (typeof value !== "string") throw new Error("La clave de API debe ser texto.");
        next.apiKey = value.trim();
        continue;
      }
      if (!(key in DEFAULT_SETTINGS)) continue;
      next[key] = normalize(key, value);
    }
    const settings = next as unknown as Settings;
    this.persist(settings);
    this.current = settings;
    return this.get();
  }

  private readFile(): Raw {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  private readApiKey(raw: Raw): string {
    if (typeof raw.apiKeyEnc === "string" && raw.apiKeyEnc !== "") {
      if (!safeStorage.isEncryptionAvailable()) return "";
      try {
        return safeStorage.decryptString(Buffer.from(raw.apiKeyEnc, "base64")).trim();
      } catch {
        return "";
      }
    }
    return typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  }

  private persist(settings: Settings): void {
    const { apiKey, ...rest } = settings;
    const out: Raw = { ...rest };
    if (apiKey !== "") {
      if (safeStorage.isEncryptionAvailable()) {
        out.apiKeyEnc = safeStorage.encryptString(apiKey).toString("base64");
      } else {
        out.apiKey = apiKey;
      }
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
}
