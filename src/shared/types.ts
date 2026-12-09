// Contrato compartido entre main, preload y renderer. No importar electron aquí.

export type CharacterState =
  | "idle" // reposo, respirando/parpadeando
  | "listening" // el usuario está escribiendo
  | "thinking" // esperando al modelo
  | "talking" // llega texto en streaming
  | "working" // ejecutando acciones de computer use
  | "error";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

// ---------------------------------------------------------------------------
// Proveedores

export type ProviderId =
  | "anthropic"
  | "openai"
  | "chatgpt"
  | "openrouter"
  | "deepseek"
  | "opencode"
  | "gemini"
  | "xai"
  | "ollama"
  | "custom";

/**
 * Motor que atiende al proveedor:
 * - anthropic: Claude API con el toolset nativo de computer use.
 * - responses: OpenAI Responses API (clave de OpenAI o plan de ChatGPT).
 * - chat: Chat Completions compatible con OpenAI (resto de proveedores).
 */
export type EngineKind = "anthropic" | "responses" | "chat";

export type AuthMethod = "apikey" | "oauth" | "none";

/** Cómo se envía el nivel de esfuerzo/razonamiento a la API. */
export type EffortStyle =
  | "anthropic" // output_config.effort
  | "openai" // reasoning_effort (chat) / reasoning.effort (responses): low|medium|high
  | "deepseek" // reasoning_effort: low|high|max
  | "openrouter" // reasoning: { effort: low|medium|high }
  | "none"; // no se envía

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  engine: EngineKind;
  /** Métodos de acceso, en orden de preferencia para la UI. */
  auth: AuthMethod[];
  /** URL base de la API (vacía en anthropic; editable en custom/ollama). */
  baseUrl: string;
  /** Modelo por defecto; "" = el usuario debe elegir uno (la UI carga la lista). */
  defaultModel: string;
  /** ¿El modelo por defecto acepta imágenes (necesario para ver la pantalla)? */
  visionDefault: boolean;
  effortStyle: EffortStyle;
  /** Dónde conseguir la clave de API. */
  keyUrl?: string;
  keyPlaceholder?: string;
  /** Texto de ayuda breve que muestra la UI. */
  note?: string;
}

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "anthropic",
    label: "Claude (Anthropic)",
    engine: "anthropic",
    auth: ["apikey"],
    baseUrl: "",
    defaultModel: "claude-opus-5-5",
    visionDefault: true,
    effortStyle: "anthropic",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "sk-ant-…",
    note: "El mejor control del computador. Sin clave, usa ANTHROPIC_API_KEY o `ant auth login`. Las suscripciones Claude Pro/Max no se pueden usar en apps de terceros.",
  },
  {
    id: "chatgpt",
    label: "ChatGPT (tu plan Plus/Pro)",
    engine: "responses",
    auth: ["oauth"],
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6.2-sol",
    visionDefault: true,
    effortStyle: "openai",
    note: "Usa el uso incluido en tu plan de ChatGPT, sin clave de API.",
  },
  {
    id: "openai",
    label: "OpenAI (clave de API)",
    engine: "responses",
    auth: ["apikey"],
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6.2-sol",
    visionDefault: true,
    effortStyle: "openai",
    keyUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "sk-…",
  },
  {
    id: "openrouter",
    label: "OpenRouter (cientos de modelos)",
    engine: "chat",
    auth: ["oauth", "apikey"],
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "",
    visionDefault: true,
    effortStyle: "openrouter",
    keyUrl: "https://openrouter.ai/settings/keys",
    keyPlaceholder: "sk-or-…",
    note: "Conéctate con tu cuenta y elige cualquier modelo (GPT, Gemini, DeepSeek, Llama…). Para ver la pantalla elige uno con visión.",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    engine: "chat",
    auth: ["apikey"],
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-flash",
    visionDefault: true,
    effortStyle: "deepseek",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyPlaceholder: "sk-…",
    note: "deepseek-flash puede ver la pantalla; deepseek-v4-pro solo conversa.",
  },
  {
    id: "opencode",
    label: "OpenCode Zen",
    engine: "chat",
    auth: ["apikey"],
    baseUrl: "https://opencode.ai/zen/v1",
    defaultModel: "",
    visionDefault: false,
    effortStyle: "none",
    keyUrl: "https://opencode.ai/zen",
    note: "Solo modelos que usan Chat Completions.",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    engine: "chat",
    auth: ["apikey"],
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "",
    visionDefault: true,
    effortStyle: "openai",
    keyUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "xai",
    label: "xAI Grok",
    engine: "chat",
    auth: ["apikey"],
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "",
    visionDefault: true,
    effortStyle: "none",
    keyUrl: "https://console.x.ai",
    keyPlaceholder: "xai-…",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    engine: "chat",
    auth: ["none"],
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "",
    visionDefault: false,
    effortStyle: "none",
    note: "Modelos en tu propio equipo. Para ver la pantalla usa uno con visión (p. ej. qwen-vl) y activa «Puede ver la pantalla».",
  },
  {
    id: "custom",
    label: "Otro (compatible con OpenAI)",
    engine: "chat",
    auth: ["apikey", "none"],
    baseUrl: "",
    defaultModel: "",
    visionDefault: false,
    effortStyle: "none",
    note: "Cualquier API compatible con Chat Completions de OpenAI.",
  },
];

export function getProvider(id: ProviderId): ProviderInfo {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Proveedor desconocido: ${id}`);
  return p;
}

/** Ajustes por proveedor (no secretos). */
export interface ProviderConfig {
  model: string;
  /** Solo se usa en ollama/custom (en el resto manda ProviderInfo.baseUrl). */
  baseUrl: string;
  /** El modelo acepta imágenes: Lemo puede ver y controlar la pantalla. */
  vision: boolean;
}

export interface Settings {
  provider: ProviderId;
  providers: Record<ProviderId, ProviderConfig>;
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

export function defaultProviderConfigs(): Record<ProviderId, ProviderConfig> {
  const out = {} as Record<ProviderId, ProviderConfig>;
  for (const p of PROVIDERS) {
    out[p.id] = { model: p.defaultModel, baseUrl: p.baseUrl, vision: p.visionDefault };
  }
  return out;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: "anthropic",
  providers: defaultProviderConfigs(),
  effort: "medium",
  hotkey: "CommandOrControl+Shift+Space",
  stopHotkey: "CommandOrControl+Shift+Backspace",
  idleMinutes: 5,
  voice: false,
  requireApproval: true,
};

/** Estado de acceso de un proveedor visible para la UI (nunca incluye secretos). */
export interface ProviderAuthState {
  /** Hay clave de API guardada. */
  hasKey: boolean;
  /** La clave vino de un inicio de sesión OAuth (OpenRouter). */
  keyFromOAuth: boolean;
  /** Sesión OAuth activa (ChatGPT). */
  connected: boolean;
  /** Cuenta conectada (email o nombre), si se conoce. */
  account?: string;
  /** ChatGPT: el permiso de uso del plan fue concedido. */
  planUsage?: boolean;
}

/** Lo que ve el renderer: nunca recibe claves ni tokens. */
export type PublicSettings = Settings & { auth: Record<ProviderId, ProviderAuthState> };

/** Cambios de ajustes desde la UI. providers se fusiona por proveedor y campo. */
export type SettingsPatch = Partial<Omit<Settings, "providers">> & {
  providers?: Partial<Record<ProviderId, Partial<ProviderConfig>>>;
};

export interface ModelInfo {
  id: string;
  label: string;
  /** true/false si se sabe si acepta imágenes; undefined si no se sabe. */
  vision?: boolean;
}

// ---------------------------------------------------------------------------
// Eventos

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
  | { type: "open_settings" }
  /**
   * Nueva colocación de la ventana y del personaje dentro de ella. main la envía al cargar,
   * tras cada moveCharacterTo y cuando cambian las pantallas. Ver LAYOUT.
   */
  | ({ type: "layout" } & WindowLayout)
  /**
   * main va a mover la ventana y a cambiar la posición del personaje dentro de ella. El renderer
   * oculta el contenido, espera a que se pinte oculto y llama a lemo.relayoutReady(); lo vuelve a
   * mostrar tras aplicar el siguiente "layout". Así no se ve al personaje saltar un fotograma.
   */
  | { type: "relayout_prepare" };

/**
 * Medidas compartidas por main y renderer. La ventana mide solo lo necesario para el personaje
 * y el chat (si la ventana cubriera la pantalla, los navegadores Chromium la tomarían por una
 * ventana que los tapa y dejarían de dibujar).
 */
export const LAYOUT = {
  /** Lado del cuadro del personaje (.lemo-character). */
  character: 150,
  /** Ancho del panel de chat. */
  panelWidth: 360,
  /** Alto máximo del panel de chat. */
  panelMaxHeight: 410,
  /** Separación entre el personaje y el panel. */
  gap: 10,
  /** Margen transparente alrededor (sombras, cola del bocadillo, destellos). */
  margin: 16,
  /** Posición inicial: distancia del personaje al borde derecho e inferior del área de trabajo. */
  defaultRight: 28,
  defaultBottom: 24,
} as const;

/** Tamaño fijo de la ventana. */
export const WINDOW_SIZE = {
  width: LAYOUT.panelWidth + 2 * LAYOUT.margin,
  height: LAYOUT.panelMaxHeight + LAYOUT.gap + LAYOUT.character + 2 * LAYOUT.margin,
} as const;

export interface WindowLayout {
  /** Esquina superior izquierda de la ventana en DIP de pantalla. */
  windowX: number;
  windowY: number;
  /** Esquina superior izquierda del personaje, relativa a la ventana. */
  charX: number;
  charY: number;
  /** true = el chat va debajo del personaje; false = encima. */
  below: boolean;
  /** true = el chat se extiende a la derecha (alineado con el borde izquierdo del personaje). */
  alignLeft: boolean;
}

/** API expuesta en window.lemo por el preload. */
export interface LemoAPI {
  sendMessage(text: string): void;
  stop(): void;
  newConversation(): void;
  respondApproval(id: string, approved: boolean): void;
  getSettings(): Promise<PublicSettings>;
  saveSettings(patch: SettingsPatch): Promise<PublicSettings>;
  /** Guarda la clave de API de un proveedor. "" la borra. */
  setApiKey(provider: ProviderId, key: string): Promise<PublicSettings>;
  /** Inicia sesión con OAuth en el navegador (chatgpt, openrouter). Rechaza con un mensaje en español. */
  startOAuth(provider: ProviderId): Promise<PublicSettings>;
  /** Cancela un inicio de sesión OAuth en curso. */
  cancelOAuth(): void;
  /** Cierra la sesión OAuth (revoca tokens) o borra la clave obtenida por OAuth. */
  logout(provider: ProviderId): Promise<PublicSettings>;
  /** Lista los modelos del proveedor con las credenciales guardadas. Rechaza con un mensaje en español. */
  listModels(provider: ProviderId): Promise<ModelInfo[]>;
  /** Abre una URL https en el navegador (solo dominios de proveedores conocidos). */
  openExternal(url: string): void;
  onAssistantEvent(cb: (e: AssistantEvent) => void): () => void;
  onWindowEvent(cb: (e: WindowEvent) => void): () => void;
  /** Reinicia el contador de inactividad. Llamar en cada interacción del usuario. */
  notifyActivity(): void;
  /** true = la ventana recibe clics; false = los clics atraviesan las zonas transparentes. */
  setInteractive(interactive: boolean): void;
  /**
   * Pide colocar la esquina superior izquierda del personaje en ese punto (DIP de pantalla).
   * main lo ajusta al área de trabajo de la pantalla más cercana, mueve la ventana y responde
   * con un WindowEvent "layout".
   * live = true mientras se arrastra: la ventana se mueve en bloque con el personaje (el chat no
   * cambia de lado). live = false al soltar o al restaurar: se recalcula la colocación completa.
   */
  moveCharacterTo(screenX: number, screenY: number, live: boolean): void;
  /** Respuesta a "relayout_prepare": el contenido ya se pintó oculto. */
  relayoutReady(): void;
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
  setApiKey: "lemo:set-api-key", // invoke(provider, key) -> PublicSettings
  startOAuth: "lemo:start-oauth", // invoke(provider) -> PublicSettings
  cancelOAuth: "lemo:cancel-oauth", // send()
  logout: "lemo:logout", // invoke(provider) -> PublicSettings
  listModels: "lemo:list-models", // invoke(provider) -> ModelInfo[]
  openExternal: "lemo:open-external", // send(url)
  assistantEvent: "lemo:assistant-event", // main -> renderer (AssistantEvent)
  windowEvent: "lemo:window-event", // main -> renderer (WindowEvent)
  activity: "lemo:activity", // send()
  setInteractive: "lemo:set-interactive", // send(boolean)
  moveCharacterTo: "lemo:move-character-to", // send(screenX, screenY, live)
  relayoutReady: "lemo:relayout-ready", // send()
  hideDone: "lemo:hide-done", // send()
  requestHide: "lemo:request-hide", // send()
  quit: "lemo:quit", // send()
} as const;

declare global {
  interface Window {
    lemo: LemoAPI;
  }
}
