// Contrato del almacén de secretos y de los inicios de sesión OAuth.
import type { ModelInfo, ProviderAuthState, ProviderId } from "../../shared/types";
import type { McpSecrets } from "../mcp/config";

/** Sesión de "Sign in with ChatGPT". */
export interface ChatGPTSession {
  /** client_id emitido por OpenAI en el registro dinámico (oaiapp_...). Se conserva aunque se cierre sesión. */
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch ms en que caduca accessToken. */
  expiresAt: number;
  /** Scopes concedidos (separados por espacios). */
  scope: string;
  /** Email o nombre de la cuenta (del id_token), si se conoce. */
  account?: string;
}

/** Emparejamiento con un Lemo Host: con esto se conecta y se autentica (token Bearer). */
export interface HostPairing {
  /** IP o nombre del host, sin puerto ni corchetes. */
  address: string;
  port: number;
  hostId: string;
  hostName: string;
  deviceId: string;
  /** Token de este equipo (Bearer). Nunca se muestra ni se registra. */
  token: string;
  /** Certificado del host (PEM), fijado al emparejar. */
  certPem: string;
  /** Huella SHA-256 del certificado ("AB:CD:…"), para comprobarla. */
  fingerprint256: string;
}

export interface SecretsData {
  apiKeys: Partial<Record<ProviderId, string>>;
  /** Proveedores cuya clave se obtuvo por OAuth (OpenRouter). */
  oauthKeys: Partial<Record<ProviderId, boolean>>;
  /** Identificador estable de esta instalación para ext_agent_host_id ("urn:uuid:..."). */
  hostId?: string;
  /** client_id de ChatGPT emitido en el primer registro; se reutiliza al volver a iniciar sesión. */
  chatgptClientId?: string;
  chatgpt?: ChatGPTSession;
  /** Claves de buscadores web (Tavily) para los proveedores sin búsqueda propia. */
  searchKeys?: { tavily?: string };
  /** Emparejamiento con Lemo Host (storageTarget "host"). Ausente = no emparejado. */
  host?: HostPairing;
  /**
   * Servicios conectados (MCP): servidores y sesiones OAuth. Van aquí, cifrados, porque las URL,
   * los argumentos, las variables y las cabeceras suelen llevar claves.
   */
  mcp?: McpSecrets;
}

export interface ISecretStore {
  /** Copia de los datos actuales. */
  get(): SecretsData;
  /**
   * Aplica cambios y guarda cifrado (safeStorage) de forma atómica. Las llamadas se encolan:
   * cada mutator ve el resultado de la anterior. Rechaza si no se pudo guardar.
   */
  update(mutator: (data: SecretsData) => void): Promise<void>;
  authState(provider: ProviderId): ProviderAuthState;
}

/** Firma de los módulos de OAuth. `signal` permite cancelar (cierra el servidor local). */
export type OAuthLogin = (store: ISecretStore, signal: AbortSignal) => Promise<void>;

export type ModelLister = (provider: ProviderId) => Promise<ModelInfo[]>;
