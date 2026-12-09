// Contrato compartido entre main, preload y renderer. No importar electron aquí.

export type CharacterState =
  | "idle" // reposo, respirando/parpadeando
  | "listening" // el usuario está escribiendo
  | "thinking" // esperando al modelo
  | "talking" // llega texto en streaming
  | "working" // ejecutando acciones de computer use
  | "error";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (recomendado)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (más rápido)" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (el más económico)" },
] as const;

export interface Settings {
  /** Clave de API de Anthropic. Vacía = usar ANTHROPIC_API_KEY o el perfil de `ant auth login`. */
  apiKey: string;
  model: string;
  effort: Effort;
  /** Atajo global para mostrar/ocultar a Lemo (formato Accelerator de Electron). */
  hotkey: string;
  /** Atajo global para detener lo que esté haciendo Lemo. */
  stopHotkey: string;
  /** Minutos sin uso antes de esconderse. 0 = nunca. */
  idleMinutes: number;
  /** Leer en voz alta las respuestas (speechSynthesis). */
  voice: boolean;
  /** Pedir permiso antes de usar mouse/teclado en cada petición. */
  requireApproval: boolean;
}

/** Lo que ve el renderer: nunca recibe la clave. */
export type PublicSettings = Omit<Settings, "apiKey"> & { hasApiKey: boolean };

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  model: "claude-opus-5-5",
  effort: "medium",
  hotkey: "CommandOrControl+Shift+Space",
  stopHotkey: "CommandOrControl+Shift+Backspace",
  idleMinutes: 5,
  voice: false,
  requireApproval: true,
};

/** Eventos del asistente hacia la UI. */
export type AssistantEvent =
  | { type: "state"; state: CharacterState }
  /** Fragmento de texto de la respuesta en curso. */
  | { type: "text_delta"; text: string }
  /** Nota breve de progreso entre acciones ("Abriendo el navegador..."). */
  | { type: "progress"; text: string }
  /** Acción de computer use que se va a ejecutar, en español ("Clic en (512, 300)"). */
  | { type: "action"; label: string }
  /** Fin de la respuesta completa a un mensaje del usuario. `text` es todo el texto visible. */
  | { type: "message_done"; text: string }
  /** Lemo pide permiso para controlar mouse/teclado. Responder con respondApproval(id, ...). */
  | { type: "approval_request"; id: string; summary: string }
  /** La conversación se reinició (botón o automáticamente). */
  | { type: "conversation_reset"; reason: string }
  | { type: "error"; message: string };

/** Órdenes de main al renderer sobre la ventana. */
export type WindowEvent =
  /** La ventana acaba de mostrarse: reproducir animación de aparición y enfocar la entrada. */
  | { type: "appear" }
  /** Reproducir animación de esconderse y luego llamar a lemo.hideDone(). */
  | { type: "disappear" }
  /** Abrir el panel de ajustes (p. ej. desde la bandeja). */
  | { type: "open_settings" };

/** API expuesta en window.lemo por el preload. */
export interface LemoAPI {
  sendMessage(text: string): void;
  stop(): void;
  newConversation(): void;
  respondApproval(id: string, approved: boolean): void;
  getSettings(): Promise<PublicSettings>;
  /** Guarda ajustes. Para no cambiar la clave, omite apiKey; "" la borra. */
  saveSettings(patch: Partial<Settings>): Promise<PublicSettings>;
  onAssistantEvent(cb: (e: AssistantEvent) => void): () => void;
  onWindowEvent(cb: (e: WindowEvent) => void): () => void;
  /** Reinicia el contador de inactividad. Llamar en cada interacción del usuario. */
  notifyActivity(): void;
  /** true = la ventana recibe clics; false = los clics atraviesan las zonas transparentes. */
  setInteractive(interactive: boolean): void;
  /** Mueve la ventana dx,dy píxeles (arrastrar al personaje). */
  moveWindowBy(dx: number, dy: number): void;
  /** El renderer terminó la animación de esconderse: main oculta la ventana. */
  hideDone(): void;
  /** Pide a main que esconda a Lemo (con animación). */
  requestHide(): void;
  quit(): void;
}

/** Nombres de canales IPC. */
export const IPC = {
  sendMessage: "lemo:send-message", // send(text)
  stop: "lemo:stop", // send()
  newConversation: "lemo:new-conversation", // send()
  respondApproval: "lemo:respond-approval", // send(id, approved)
  getSettings: "lemo:get-settings", // invoke() -> PublicSettings
  saveSettings: "lemo:save-settings", // invoke(patch) -> PublicSettings
  assistantEvent: "lemo:assistant-event", // main -> renderer (AssistantEvent)
  windowEvent: "lemo:window-event", // main -> renderer (WindowEvent)
  activity: "lemo:activity", // send()
  setInteractive: "lemo:set-interactive", // send(boolean)
  moveWindowBy: "lemo:move-window-by", // send(dx, dy)
  hideDone: "lemo:hide-done", // send()
  requestHide: "lemo:request-hide", // send()
  quit: "lemo:quit", // send()
} as const;

declare global {
  interface Window {
    lemo: LemoAPI;
  }
}
