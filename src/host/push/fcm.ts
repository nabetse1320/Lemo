// Envío de mensajes por Firebase Cloud Messaging (API HTTP v1) con la clave de una cuenta de servicio.
// La clave vive en ~/.lemo-host/fcm-key.json y se lee en cada uso: ponerla o quitarla no pide reiniciar.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { isRecord } from "../util";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_BASE = "https://fcm.googleapis.com/v1/projects/";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 15_000;
/** El permiso de Google dura una hora; se renueva un poco antes. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Reintentos si Google falla o no hay red: 1 s, 5 s y 20 s. */
const RETRY_MS = [1_000, 5_000, 20_000];

export interface FcmKey {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export interface FcmMessage {
  token: string;
  data: Record<string, string>;
  /** Alta: despierta el móvil aunque duerma. Solo para lo que se ve como notificación. */
  urgent: boolean;
  ttlSeconds: number;
}

/** gone: ese móvil ya no existe para FCM (desinstaló Lemo o cambió de token) y hay que olvidarlo. */
export type FcmResult = "sent" | "gone" | "failed";

/** null si no hay clave o no es de una cuenta de servicio. */
export function readFcmKey(path: string): FcmKey | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.type !== "service_account") return null;
  const { project_id: projectId, client_email: clientEmail, private_key: privateKey } = raw;
  if (typeof projectId !== "string" || !/^[a-z0-9-]{4,64}$/.test(projectId)) return null;
  if (typeof clientEmail !== "string" || typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) return null;
  return { projectId, clientEmail, privateKey };
}

const base64url = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** Petición firmada con la que Google da un permiso temporal para enviar. */
export function signAssertion(key: FcmKey, now: number): string {
  const iat = Math.floor(now / 1000);
  const head = base64url({ alg: "RS256", typ: "JWT" });
  const body = base64url({ iss: key.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 });
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key.privateKey, "base64url");
  return `${head}.${body}.${signature}`;
}

export interface FcmOptions {
  keyPath: string;
  /** Nunca recibe el contenido de los avisos ni los tokens. */
  log: (msg: string) => void;
  /** Para las pruebas. */
  fetch?: typeof fetch;
  retryMs?: number[];
}

export class FcmSender {
  private access: { value: string; until: number; owner: string } | null = null;
  private readonly fetch: typeof fetch;
  private readonly retryMs: number[];

  constructor(private readonly opts: FcmOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.retryMs = opts.retryMs ?? RETRY_MS;
  }

  available(): boolean {
    return readFcmKey(this.opts.keyPath) !== null;
  }

  /** Nunca lanza. */
  async send(message: FcmMessage): Promise<FcmResult> {
    const body = JSON.stringify({
      message: {
        token: message.token,
        data: message.data,
        android: { priority: message.urgent ? "HIGH" : "NORMAL", ttl: `${Math.max(0, Math.round(message.ttlSeconds))}s` },
      },
    });
    let reason = "";
    for (let attempt = 0; attempt <= this.retryMs.length; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, this.retryMs[attempt - 1]));
      const key = readFcmKey(this.opts.keyPath);
      if (!key) return "failed";
      try {
        const res = await this.fetch(`${SEND_BASE}${key.projectId}/messages:send`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${await this.accessToken(key)}` },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.ok) {
          await res.body?.cancel();
          return "sent";
        }
        const code = errorCode(await res.json().catch(() => undefined));
        if (code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") return "gone";
        reason = `${res.status}${code ? ` ${code}` : ""}`;
        if (res.status === 401) this.access = null;
        else if (res.status !== 429 && res.status < 500) break;
      } catch (err) {
        reason = err instanceof FcmAuthError ? err.message : "sin conexión con Google";
        if (err instanceof FcmAuthError && !err.retry) break;
      }
    }
    this.opts.log(`No se pudo enviar un aviso al móvil por FCM (${reason}).`);
    return "failed";
  }

  private async accessToken(key: FcmKey): Promise<string> {
    const now = Date.now();
    if (this.access && this.access.owner === key.clientEmail && now < this.access.until) return this.access.value;
    let assertion: string;
    try {
      assertion = signAssertion(key, now);
    } catch {
      throw new FcmAuthError("la clave de fcm-key.json no es válida", false);
    }
    const res = await this.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const raw: unknown = await res.json().catch(() => undefined);
    if (!res.ok || !isRecord(raw) || typeof raw.access_token !== "string") {
      throw new FcmAuthError(`Google no aceptó la clave: ${res.status}`, res.status === 429 || res.status >= 500);
    }
    const seconds = typeof raw.expires_in === "number" ? raw.expires_in : 3600;
    this.access = { value: raw.access_token, until: now + seconds * 1000 - RENEW_BEFORE_MS, owner: key.clientEmail };
    return raw.access_token;
  }
}

class FcmAuthError extends Error {
  constructor(message: string, readonly retry: boolean) {
    super(message);
  }
}

/** errorCode de FCM («UNREGISTERED»…) o, si no viene, el estado general («INVALID_ARGUMENT»…). */
function errorCode(raw: unknown): string {
  const error = isRecord(raw) && isRecord(raw.error) ? raw.error : undefined;
  if (!error) return "";
  for (const detail of Array.isArray(error.details) ? error.details : []) {
    if (isRecord(detail) && typeof detail.errorCode === "string") return detail.errorCode;
  }
  return typeof error.status === "string" ? error.status : "";
}
