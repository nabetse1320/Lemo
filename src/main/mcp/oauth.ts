// Inicio de sesión OAuth de los servidores MCP remotos (registro dinámico + PKCE, lo hace el SDK).
// Este proveedor guarda lo que el SDK necesita en secrets.json (cifrado) y abre el navegador solo
// cuando el usuario pulsa «Conectar»; al preparar una conversación nunca abre nada.
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import { randomToken } from "../auth/pkce";
import type { McpOAuthState } from "./config";

/** Puerto local preferido para la redirección: estable, para reutilizar el cliente registrado. */
export const MCP_CALLBACK_PORT = 47619;
export const MCP_CALLBACK_PATH = "/mcp/callback";

export function callbackUrl(port: number): string {
  return `http://127.0.0.1:${port}${MCP_CALLBACK_PATH}`;
}

export interface OAuthStateStore {
  get(serverId: string): McpOAuthState;
  /** Cambia el estado guardado del servidor (se encola y cifra). */
  update(serverId: string, mutator: (state: McpOAuthState) => void): Promise<void>;
}

export interface InteractiveAuth {
  /** URL de redirección del servidor local de este inicio de sesión. */
  redirectUrl: string;
  /** Valor de state que debe volver en la redirección. */
  state: string;
  /** Abre la página de autorización en el navegador del usuario. */
  open(url: URL): void;
}

export class LemoOAuthProvider implements OAuthClientProvider {
  /** true si el SDK pidió autorización en el navegador y no estábamos en un inicio interactivo. */
  needsInteractiveAuth = false;

  constructor(
    private readonly serverId: string,
    private readonly store: OAuthStateStore,
    /** Presente solo durante «Conectar» (hay un servidor local esperando la redirección). */
    private readonly interactive?: InteractiveAuth,
  ) {}

  get redirectUrl(): string {
    return this.interactive?.redirectUrl ?? this.store.get(this.serverId).redirectUrl ?? callbackUrl(MCP_CALLBACK_PORT);
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Lemo",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    return this.interactive?.state ?? randomToken();
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const saved = this.store.get(this.serverId);
    if (!saved.clientInformation) return undefined;
    // En un inicio interactivo con otro puerto, el cliente registrado no sirve: se registra de nuevo.
    if (this.interactive && saved.redirectUrl !== this.interactive.redirectUrl) return undefined;
    return saved.clientInformation as unknown as OAuthClientInformationMixed;
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    const redirectUrl = this.redirectUrl;
    await this.store.update(this.serverId, (s) => {
      s.clientInformation = info as unknown as Record<string, unknown>;
      s.redirectUrl = redirectUrl;
    });
  }

  tokens(): OAuthTokens | undefined {
    return this.store.get(this.serverId).tokens as unknown as OAuthTokens | undefined;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.store.update(this.serverId, (s) => {
      s.tokens = tokens as unknown as Record<string, unknown>;
    });
  }

  redirectToAuthorization(url: URL): void {
    if (!this.interactive) {
      this.needsInteractiveAuth = true;
      return;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("El servicio pidió abrir una dirección que no es web.");
    }
    this.interactive.open(url);
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.store.update(this.serverId, (s) => {
      s.codeVerifier = codeVerifier;
    });
  }

  codeVerifier(): string {
    const verifier = this.store.get(this.serverId).codeVerifier;
    if (!verifier) throw new Error("Falta el verificador del inicio de sesión. Vuelve a pulsar «Conectar».");
    return verifier;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    await this.store.update(this.serverId, (s) => {
      if (scope === "all" || scope === "client") {
        delete s.clientInformation;
        delete s.redirectUrl;
      }
      if (scope === "all" || scope === "tokens") delete s.tokens;
      if (scope === "all" || scope === "verifier") delete s.codeVerifier;
      if (scope === "all" || scope === "discovery") delete s.discovery;
    });
  }

  async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
    await this.store.update(this.serverId, (s) => {
      s.discovery = state as unknown as Record<string, unknown>;
    });
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.store.get(this.serverId).discovery as unknown as OAuthDiscoveryState | undefined;
  }
}
