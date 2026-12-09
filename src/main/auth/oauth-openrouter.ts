// Conexión con OpenRouter por OAuth (PKCE). OpenRouter devuelve una clave de API que se guarda cifrada.
import { shell } from "electron";
import { createPkce, randomToken } from "./pkce";
import { startLoopback } from "./loopback";
import type { ISecretStore, OAuthLogin } from "./types";

const AUTH_URL = "https://openrouter.ai/auth";
const KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";
const CALLBACK_PATH = "/callback";
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Inicia sesión con OpenRouter en el navegador y guarda la clave obtenida. */
export const loginOpenRouter: OAuthLogin = async (store, signal) => {
  const pkce = createPkce();
  const state = randomToken();

  // OpenRouter accepts any localhost port for callback_url, so a random port is fine.
  const loop = await startLoopback({
    hosts: ["127.0.0.1", "::1"],
    path: CALLBACK_PATH,
    signal,
    timeoutMs: LOGIN_TIMEOUT_MS,
  });

  try {
    const callbackUrl = `http://localhost:${loop.port}${CALLBACK_PATH}`;
    const authUrl = new URL(AUTH_URL);
    authUrl.search = new URLSearchParams({
      callback_url: callbackUrl,
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      state,
    }).toString();
    await shell.openExternal(authUrl.toString());

    const callback = await loop.waitForCallback();
    if (callback.has("error")) {
      throw new Error("No se completó el inicio de sesión con OpenRouter.");
    }
    // State is checked when OpenRouter echoes it back.
    const returnedState = callback.get("state");
    if (returnedState !== null && returnedState !== state) {
      throw new Error("La respuesta de OpenRouter no coincide con este inicio de sesión. Inténtalo de nuevo.");
    }
    const code = callback.get("code");
    if (!code) throw new Error("OpenRouter no devolvió el código de autorización.");

    const key = await exchangeCode(code, pkce.verifier);

    await store.update((d) => {
      d.apiKeys.openrouter = key;
      d.oauthKeys.openrouter = true;
    });
  } finally {
    loop.close();
  }
};

async function exchangeCode(code: string, verifier: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(KEYS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error("No pude conectar con OpenRouter para completar el inicio de sesión.");
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    throw new Error(`No se pudo completar el inicio de sesión con OpenRouter (HTTP ${res.status}).`);
  }
  const key = isRecord(json) && typeof json.key === "string" ? json.key.trim() : "";
  if (key === "") throw new Error("OpenRouter no devolvió una clave de API.");
  return key;
}

/** Cierra la conexión con OpenRouter borrando la clave local. La clave sigue activa en openrouter.ai/settings/keys hasta que el usuario la revoque. */
export async function logoutOpenRouter(store: ISecretStore): Promise<void> {
  await store.update((d) => {
    delete d.apiKeys.openrouter;
    delete d.oauthKeys.openrouter;
  });
}
