// Contrato de los motores de conversación. Todos exponen la misma interfaz a main.
import type { AssistantEvent, ProviderId, Settings } from "../../shared/types";
import type { IComputer } from "../computer/types";

/** Credenciales resueltas para una petición. */
export interface Credentials {
  /** Clave de API (Authorization: Bearer / x-api-key). */
  apiKey?: string;
  /** Token OAuth de acceso vigente (ChatGPT). Se usa como Bearer. */
  accessToken?: string;
}

export interface EngineDeps {
  getSettings: () => Settings;
  computer: IComputer;
  emit: (e: AssistantEvent) => void;
  /** Pide permiso al usuario para usar mouse/teclado. Resuelve true/false. */
  requestApproval: (summary: string) => Promise<boolean>;
  /** true al empezar la primera acción de entrada de una petición; false al terminar la petición. */
  onWorkingChange?: (working: boolean) => void;
  /**
   * Credenciales del proveedor. Para ChatGPT refresca el token si caducó.
   * Lanza Error (mensaje en español) si no hay forma de autenticarse.
   */
  getCredentials: (provider: ProviderId) => Promise<Credentials>;
}

/** Interfaz común de todos los motores (y del router que los elige). */
export interface IAssistant {
  readonly busy: boolean;
  /** Nunca lanza: los problemas se notifican con emit({type:"error"}). Siempre termina con message_done y estado idle. */
  send(text: string): Promise<void>;
  stop(): void;
  /** Limpia el historial (detiene antes si está ocupado) y emite conversation_reset. */
  reset(reason?: string): void;
}
