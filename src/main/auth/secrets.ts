// Almacén cifrado de claves de API y sesiones OAuth (main process). Nunca loguea secretos.
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { ProviderAuthState, ProviderId } from "../../shared/types";
import type { ChatGPTSession, ISecretStore, SecretsData } from "./types";
import { sanitizeMcp } from "../mcp/config";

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
  if (isRecord(value.searchKeys)) {
    // Solo cadenas no vacías: cualquier otro valor se descarta.
    const tavily = value.searchKeys.tavily;
    if (typeof tavily === "string" && tavily !== "") out.searchKeys = { tavily };
  }
  if (typeof value.hostId === "string" && value.hostId !== "") out.hostId = value.hostId;
  const h = value.host;
  if (isRecord(h)) {
    const { address, port, hostId, hostName, deviceId, token, certPem, fingerprint256 } = h;
    if (
      typeof address === "string" && address !== "" &&
      typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 &&
      typeof hostId === "string" && hostId !== "" &&
      typeof hostName === "string" &&
      typeof deviceId === "string" && deviceId !== "" &&
      typeof token === "string" && token !== "" &&
      typeof certPem === "string" && certPem !== "" &&
      typeof fingerprint256 === "string" && fingerprint256 !== ""
    ) {
      out.host = { address, port, hostId, hostName, deviceId, token, certPem, fingerprint256 };
    }
  }
  const mcp = sanitizeMcp(value.mcp);
  if (mcp) out.mcp = mcp;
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
  /** Cola de escrituras: evita que dos update() concurrentes se pisen. */
  private queue: Promise<void> = Promise.resolve();

  private file(): string {
    return path.join(app.getPath("userData"), "secrets.json");
  }

  /** Carga secrets.json. Tolera archivo ausente o corrupto (empieza vacío). */
  async load(): Promise<void> {
    this.locked = false;
    const { data, reEncrypt } = await this.readFile();
    this.data = data;
    if (reEncrypt) {
      // La clave del sistema rotó: se vuelve a cifrar con la actual (mejor esfuerzo).
      await this.update(() => undefined).catch(() => undefined);
    }
  }

  get(): SecretsData {
    return structuredClone(this.data);
  }

  update(mutator: (data: SecretsData) => void): Promise<void> {
    const run = async (): Promise<void> => {
      const next = structuredClone(this.data);
      mutator(next);
      await this.persist(next);
      this.data = next;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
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

  private async readFile(): Promise<{ data: SecretsData; reEncrypt: boolean }> {
    const empty = { data: emptyData(), reEncrypt: false };
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file(), "utf8").replace(/^\uFEFF/, ""));
    } catch {
      return empty; // ausente o corrupto
    }
    if (!isRecord(raw) || raw.v !== FILE_VERSION) return empty;

    if (typeof raw.enc === "string") {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) {
          this.locked = true;
          return empty;
        }
        // decryptStringAsync también lee lo cifrado con la antigua encryptString.
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(raw.enc, "base64"));
        return { data: sanitize(JSON.parse(result)), reEncrypt: shouldReEncrypt };
      } catch {
        this.locked = true;
        return empty;
      }
    }
    // En claro (sin cifrado disponible al guardarse): se cifra en cuanto sea posible.
    const data = sanitize(raw.plain);
    const canEncrypt = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
    return { data, reEncrypt: canEncrypt };
  }

  private async persist(data: SecretsData): Promise<void> {
    if (this.locked) {
      throw new Error("No puedo leer los secretos guardados, así que no los sobrescribo. Revisa secrets.json.");
    }
    const body: Stored = (await safeStorage.isAsyncEncryptionAvailable())
      ? { v: FILE_VERSION, enc: (await safeStorage.encryptStringAsync(JSON.stringify(data))).toString("base64") }
      : { v: FILE_VERSION, plain: data };

    const file = this.file();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
