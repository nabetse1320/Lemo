// Almacén cifrado de claves de API y sesiones OAuth (main process). Nunca loguea secretos.
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { ProviderAuthState, ProviderId } from "../../shared/types";
import type { ChatGPTSession, ISecretStore, SecretsData } from "./types";

const FILE_VERSION = 1;
const PLAN_SCOPE = "chatgpt.tokens.use.direct";

type Raw = Record<string, unknown>;

type Stored = { v: typeof FILE_VERSION; enc: string } | { v: typeof FILE_VERSION; plain: SecretsData };

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyData(): SecretsData {
  return { apiKeys: {}, oauthKeys: {} };
}

/** Copia solo los campos esperados; descarta cualquier otra cosa del archivo. */
function sanitize(value: unknown): SecretsData {
  const out = emptyData();
  if (!isRecord(value)) return out;

  if (isRecord(value.apiKeys)) {
    for (const [id, key] of Object.entries(value.apiKeys)) {
      if (typeof key === "string" && key !== "") out.apiKeys[id as ProviderId] = key;
    }
  }
  if (isRecord(value.oauthKeys)) {
    for (const [id, flag] of Object.entries(value.oauthKeys)) {
      if (flag === true) out.oauthKeys[id as ProviderId] = true;
    }
  }
  if (typeof value.hostId === "string" && value.hostId !== "") out.hostId = value.hostId;
  if (typeof value.chatgptClientId === "string" && value.chatgptClientId !== "") {
    out.chatgptClientId = value.chatgptClientId;
  }
  const s = value.chatgpt;
  if (
    isRecord(s) &&
    typeof s.clientId === "string" &&
    typeof s.accessToken === "string" &&
    typeof s.refreshToken === "string" &&
    typeof s.expiresAt === "number" &&
    typeof s.scope === "string"
  ) {
    const session: ChatGPTSession = {
      clientId: s.clientId,
      accessToken: s.accessToken,
      refreshToken: s.refreshToken,
      expiresAt: s.expiresAt,
      scope: s.scope,
    };
    if (typeof s.account === "string") session.account = s.account;
    out.chatgpt = session;
  }
  return out;
}

export class SecretStore implements ISecretStore {
  private data: SecretsData = emptyData();
  /** true si el archivo cifrado no se pudo descifrar: no se sobrescribe para no perder datos. */
  private locked = false;

  private file(): string {
    return path.join(app.getPath("userData"), "secrets.json");
  }

  /** Carga secrets.json. Tolera archivo ausente o corrupto (empieza vacío). */
  load(): void {
    this.locked = false;
    this.data = this.readFile();
  }

  get(): SecretsData {
    return structuredClone(this.data);
  }

  update(mutator: (data: SecretsData) => void): void {
    const next = structuredClone(this.data);
    mutator(next);
    this.persist(next);
    this.data = next;
  }

  authState(provider: ProviderId): ProviderAuthState {
    const d = this.data;
    const state: ProviderAuthState = {
      hasKey: !!d.apiKeys[provider],
      keyFromOAuth: !!d.oauthKeys[provider],
      connected: false,
    };
    if (provider === "chatgpt") {
      const s = d.chatgpt;
      state.connected = !!s;
      if (s?.account) state.account = s.account;
      state.planUsage = !!s && s.scope.split(/\s+/).includes(PLAN_SCOPE);
    }
    return state;
  }

  private readFile(): SecretsData {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file(), "utf8").replace(/^\uFEFF/, ""));
    } catch {
      return emptyData(); // ausente o corrupto
    }
    if (!isRecord(raw) || raw.v !== FILE_VERSION) return emptyData();

    if (typeof raw.enc === "string") {
      if (!safeStorage.isEncryptionAvailable()) {
        this.locked = true;
        return emptyData();
      }
      try {
        const json: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(raw.enc, "base64")));
        return sanitize(json);
      } catch {
        this.locked = true;
        return emptyData();
      }
    }
    return sanitize(raw.plain);
  }

  private persist(data: SecretsData): void {
    if (this.locked) {
      throw new Error("No puedo leer los secretos guardados, así que no los sobrescribo. Revisa secrets.json.");
    }
    const body: Stored = safeStorage.isEncryptionAvailable()
      ? { v: FILE_VERSION, enc: safeStorage.encryptString(JSON.stringify(data)).toString("base64") }
      : { v: FILE_VERSION, plain: data };

    const file = this.file();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
