// "Sign in with ChatGPT" (OAuth + PKCE, registro dinámico de cliente) para Lemo.
import { randomUUID } from "node:crypto";
import { createPkce, randomToken } from "./pkce";
import { startLoopback } from "./loopback";
import type { ChatGPTSession, ISecretStore, OAuthLogin } from "./types";

const AUTH_BASE = "https://auth.openai.com";
const AUTHORIZE_URL = `${AUTH_BASE}/api/accounts/authorize`;
const TOKEN_URL = `${AUTH_BASE}/api/accounts/oauth/token`;
const DISCOVERY_URL = `${AUTH_BASE}/.well-known/openid-configuration`;
const RESOURCE = "https://api.openai.com/v1";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const DYNAMIC_CLIENT_ID = "dynamic_agent_client";
const APP_NAME = "Lemo";
const CALLBACK_PATH = "/auth/callback";
const CALLBACK_PORT = 1455;

const LOGIN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const REVOKE_TIMEOUT_MS = 5_000;
const REFRESH_MARGIN_MS = 60_000;
const DEFAULT_EXPIRES_IN_S = 3600;

const FORM_HEADERS = {
  "Content-Type": "application/x-www-form-urlencoded",
  Accept: "application/json",
} as const;

/** Errores que significan que el refresh token ya no sirve: hay que volver a iniciar sesión. */
const DEAD_REFRESH_CODES: ReadonlySet<string> = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

const SESSION_EXPIRED_MSG = "Tu sesión de ChatGPT caducó; vuelve a conectarte en Ajustes (⚙).";
const NETWORK_REFRESH_MSG = "No pude renovar la sesión de ChatGPT (sin conexión).";

type Raw = Record<string, unknown>;

/**
 * Abre la página de inicio de sesión en el navegador. Este módulo no importa Electron (Lemo Host
 * lo usa para renovar tokens): main lo fija con setUrlOpener(shell.openExternal) al arrancar.
 */
let openUrl: (url: string) => Promise<void> = async () => {
  throw new Error("No puedo abrir el navegador desde aquí.");
};

export function setUrlOpener(fn: (url: string) => Promise<void>): void {
  openUrl = fn;
}

interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresIn?: number;
  scope?: string;
}

type PostResult =
  | { kind: "network" }
  | { kind: "http"; status: number; code?: string; description?: string }
  | { kind: "ok"; json: unknown };

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return undefined;
  }
}

function oauthErrorCode(json: unknown): string | undefined {
  if (!isRecord(json)) return undefined;
  if (typeof json.error === "string") return json.error;
  if (isRecord(json.error)) return str(json.error.code);
  return undefined;
}

function oauthErrorDescription(json: unknown): string | undefined {
  return isRecord(json) ? str(json.error_description) : undefined;
}

function parseTokens(json: unknown): TokenSet | undefined {
  if (!isRecord(json)) return undefined;
  const accessToken = str(json.access_token);
  if (!accessToken) return undefined;
  const expiresIn = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : undefined;
  return {
    accessToken,
    refreshToken: str(json.refresh_token),
    idToken: str(json.id_token),
    expiresIn,
    scope: str(json.scope),
  };
}

/** Decodifica el payload de un JWT para mostrarlo (sin verificar firma: solo se usa para nombre y nonce). */
function decodeJwtPayload(token: string): Raw | undefined {
  const part = token.split(".")[1];
  if (!part) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function hasPlanScope(scope: string): boolean {
  return scope.split(/\s+/).includes(PLAN_SCOPE);
}

function isAuthOrigin(url: string): boolean {
  try {
    return new URL(url).origin === AUTH_BASE;
  } catch {
    return false;
  }
}

/** Crea el identificador estable de esta instalación (una sola vez). */
async function ensureHostId(store: ISecretStore): Promise<string> {
  if (!store.get().hostId) {
    const hostId = `urn:uuid:${randomUUID()}`;
    await store.update((d) => {
      d.hostId = d.hostId ?? hostId;
    });
  }
  const hostId = store.get().hostId;
  if (!hostId) throw new Error("No pude crear el identificador de esta instalación.");
  return hostId;
}

/** POST form-encoded al endpoint de tokens. Nunca lanza: devuelve el resultado clasificado. */
async function postToken(body: URLSearchParams): Promise<PostResult> {
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: FORM_HEADERS,
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { kind: "network" };
  }
  const json = await readJson(res);
  if (!res.ok) {
    return {
      kind: "http",
      status: res.status,
      code: oauthErrorCode(json),
      description: oauthErrorDescription(json),
    };
  }
  return { kind: "ok", json };
}

/** Inicia sesión con ChatGPT en el navegador y guarda la sesión cifrada. */
export const loginChatGPT: OAuthLogin = async (store, signal) => {
  const hostId = await ensureHostId(store);
  const storedClientId = store.get().chatgptClientId;
  const dynamic = storedClientId === undefined;
  const requestedClientId = storedClientId ?? DYNAMIC_CLIENT_ID;
  const pkce = createPkce();
  const state = randomToken();
  const nonce = randomToken();

  const loop = await startLoopback({
    hosts: ["127.0.0.1"],
    preferredPort: CALLBACK_PORT,
    path: CALLBACK_PATH,
    signal,
    timeoutMs: LOGIN_TIMEOUT_MS,
  });

  try {
    // Must be 127.0.0.1 (not localhost): OpenAI registers this exact form.
    const redirectUri = `http://127.0.0.1:${loop.port}${CALLBACK_PATH}`;
    const authorize = new URL(AUTHORIZE_URL);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: requestedClientId,
      ext_agent_host_id: hostId,
      ...(dynamic ? { agent_name_hint: APP_NAME } : {}),
      redirect_uri: redirectUri,
      scope: SCOPE,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
    }).toString();
    await openUrl(authorize.toString());

    const callback = await loop.waitForCallback();
    const callbackError = callback.get("error");
    if (callbackError) {
      throw new Error(
        callbackError === "access_denied"
          ? "Cancelaste el inicio de sesión."
          : `No se completó el inicio de sesión (${callbackError}).`,
      );
    }
    if (callback.get("state") !== state) {
      throw new Error("La respuesta de OpenAI no coincide con este inicio de sesión. Inténtalo de nuevo.");
    }
    const code = callback.get("code");
    if (!code) throw new Error("OpenAI no devolvió el código de autorización.");

    // Client id: issued by dynamic registration on the first login, reused afterwards.
    const issuedClientId = callback.get("client_id") ?? undefined;
    let clientId: string;
    if (dynamic) {
      if (!issuedClientId) throw new Error("El registro con OpenAI no se completó; inténtalo de nuevo.");
      clientId = issuedClientId;
    } else {
      if (issuedClientId && issuedClientId !== storedClientId) {
        throw new Error("La aplicación registrada con OpenAI cambió; inténtalo de nuevo.");
      }
      clientId = requestedClientId;
    }

    const result = await postToken(
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: pkce.verifier,
        redirect_uri: redirectUri,
        resource: RESOURCE,
      }),
    );
    if (result.kind === "network") {
      throw new Error("No pude conectar con OpenAI para completar el inicio de sesión.");
    }
    if (result.kind === "http") {
      const detail = result.code ?? `HTTP ${result.status}`;
      const extra = result.description ? ` (${result.description})` : "";
      throw new Error(`No se pudo completar el inicio de sesión con ChatGPT: ${detail}${extra}.`);
    }

    const tokens = parseTokens(result.json);
    if (!tokens?.refreshToken) throw new Error("OpenAI no devolvió los tokens de sesión.");

    const claims = tokens.idToken ? decodeJwtPayload(tokens.idToken) : undefined;
    if (claims && typeof claims.nonce === "string" && claims.nonce !== nonce) {
      throw new Error("La respuesta de OpenAI no coincide con este inicio de sesión. Inténtalo de nuevo.");
    }
    const account = claims ? (str(claims.email) ?? str(claims.name)) : undefined;

    const expiresAt = Date.now() + (tokens.expiresIn ?? DEFAULT_EXPIRES_IN_S) * 1000;
    const session: ChatGPTSession = {
      clientId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt,
      scope: tokens.scope ?? SCOPE,
    };
    if (account) session.account = account;

    await store.update((d) => {
      d.chatgptClientId = clientId;
      d.chatgpt = session;
    });
  } finally {
    loop.close();
  }
};

let refreshing: Promise<string> | undefined;

/**
 * Devuelve un access token vigente de ChatGPT, renovándolo si caduca en menos de un minuto.
 * Las renovaciones concurrentes comparten una sola petición.
 */
export async function getChatGPTAccessToken(store: ISecretStore): Promise<string> {
  const session = store.get().chatgpt;
  if (!session) throw new Error("Conecta tu cuenta de ChatGPT en Ajustes (⚙).");
  if (!hasPlanScope(session.scope)) {
    throw new Error("Tu cuenta de ChatGPT no concedió el uso del plan en apps externas.");
  }
  if (session.expiresAt - REFRESH_MARGIN_MS > Date.now()) return session.accessToken;

  refreshing ??= refreshSession(store, session).finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

async function refreshSession(store: ISecretStore, session: ChatGPTSession): Promise<string> {
  const result = await postToken(
    new URLSearchParams({
      grant_type: "refresh_token",
      client_id: session.clientId,
      refresh_token: session.refreshToken,
      resource: RESOURCE,
    }),
  );
  if (result.kind === "network") throw new Error(NETWORK_REFRESH_MSG);
  if (result.kind === "http") {
    if (result.code && DEAD_REFRESH_CODES.has(result.code)) {
      // Keep chatgptClientId and hostId so a new login reuses the same registration.
      await store.update((d) => {
        delete d.chatgpt;
      });
      throw new Error(SESSION_EXPIRED_MSG);
    }
    throw new Error(`No pude renovar la sesión de ChatGPT (${result.code ?? `HTTP ${result.status}`}).`);
  }

  const tokens = parseTokens(result.json);
  if (!tokens) throw new Error("No pude renovar la sesión de ChatGPT (respuesta inesperada).");
  const expiresAt = Date.now() + (tokens.expiresIn ?? DEFAULT_EXPIRES_IN_S) * 1000;

  await store.update((d) => {
    const current = d.chatgpt;
    // If the user logged out meanwhile, do not resurrect the session.
    if (!current || current.refreshToken !== session.refreshToken) return;
    current.accessToken = tokens.accessToken;
    current.refreshToken = tokens.refreshToken ?? current.refreshToken;
    current.expiresAt = expiresAt;
    current.scope = tokens.scope ?? current.scope;
  });
  return tokens.accessToken;
}

/** Cierra la sesión de ChatGPT: revoca el refresh token (mejor esfuerzo) y borra la sesión local. */
export async function logoutChatGPT(store: ISecretStore): Promise<void> {
  const session = store.get().chatgpt;
  if (session) await revokeRefreshToken(session.refreshToken, session.clientId);
  await store.update((d) => {
    delete d.chatgpt;
  });
}

async function revokeRefreshToken(refreshToken: string, clientId: string): Promise<void> {
  try {
    const signal = AbortSignal.timeout(REVOKE_TIMEOUT_MS);
    const discovery = await fetch(DISCOVERY_URL, { headers: { Accept: "application/json" }, signal });
    if (!discovery.ok) return;
    const meta = await readJson(discovery);
    const endpoint = isRecord(meta) ? str(meta.revocation_endpoint) : undefined;
    // Only send the token to OpenAI's own auth origin.
    if (!endpoint || !isAuthOrigin(endpoint)) return;
    await fetch(endpoint, {
      method: "POST",
      headers: FORM_HEADERS,
      body: new URLSearchParams({
        token: refreshToken,
        token_type_hint: "refresh_token",
        client_id: clientId,
      }),
      signal,
    });
  } catch {
    // Best effort: the local session is removed regardless.
  }
}
