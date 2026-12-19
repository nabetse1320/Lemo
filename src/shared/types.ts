// Contrato compartido entre main, preload y renderer. No importar electron aquí.

import type { BrainModel, BrainStatus, PairCodeResponse, ScheduledTask, SecureFormSpec, TaskPatch, TaskRunsResponse, TasksResponse } from "./host-protocol";
import type { FaceExpression } from "./expressions";

export type CharacterState =
  | "idle" // reposo, respirando/parpadeando
  | "listening" // el usuario está escribiendo
  | "thinking" // esperando al modelo
  | "talking" // llega texto en streaming
  | "working" // ejecutando acciones de computer use
  | "error";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const MODEL_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];
export type ModelEffortChoice = ModelEffort | "auto";

// ---------------------------------------------------------------------------
// Proveedores

export type ProviderId =
  | "anthropic"
  | "openai"
  | "chatgpt"
  | "openrouter"
  | "deepseek"
  | "opencode"
  | "opencodego"
  | "gemini"
  | "xai"
  | "ollama"
  | "basalt"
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
  | "basalt" // Qwen4: low|high|xhigh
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
    id: "opencodego",
    label: "OpenCode Go",
    engine: "chat",
    auth: ["apikey"],
    // Chat Completions de la suscripción Go (la consola traduce también los modelos de otras APIs).
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    defaultModel: "deepseek-v4.1-flash",
    visionDefault: true,
    effortStyle: "none",
    keyUrl: "https://opencode.ai/console/api",
    note: "Suscripción mensual de OpenCode Go (una clave de Zen no sirve). Kimi, GLM, DeepSeek, Qwen, MiniMax y más con la misma clave.",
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
    id: "basalt",
    label: "Basalt (local)",
    engine: "chat",
    auth: ["none"],
    baseUrl: "http://127.0.0.1:8080/v1",
    defaultModel: "qwen4",
    visionDefault: true,
    effortStyle: "basalt",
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

/**
 * URL base de una API compatible con OpenAI: sin espacios ni barras finales y, si solo trae el
 * servidor (p. ej. `http://127.0.0.1:8080`), con `/v1` añadido. Una URL con ruta se respeta.
 */
export function normalizeApiBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === "/" || parsed.pathname === "") return `${trimmed}/v1`;
  } catch {
    // Si no se puede analizar, se usa tal cual y el error saldrá al conectar.
  }
  return trimmed;
}

/** Valores del formulario de Ajustes sin guardar para listar modelos. Vacío = usar lo guardado. */
export interface ModelListDraft {
  baseUrl?: string;
  apiKey?: string;
}

/** Ajustes por proveedor (no secretos). */
export interface ProviderConfig {
  model: string;
  /** Solo se usa en ollama/basalt/custom (en el resto manda ProviderInfo.baseUrl). */
  baseUrl: string;
  /** El modelo acepta imágenes: Lemo puede ver y controlar la pantalla. */
  vision: boolean;
  /** Capacidades y selección del modelo de esta conexión. */
  reasoningEfforts?: ModelEffort[];
  reasoningEffort?: ModelEffortChoice;
}

export function isQwen4Model(model: string): boolean {
  return /^(?:qwen\/)?qwen4(?:$|[-_:])/i.test(model.trim());
}

/** Reconoce Qwen4 en la API local de Basalt para las conexiones guardadas como «Otro». */
export function providerEffortStyle(id: ProviderId, config: Pick<ProviderConfig, "model" | "baseUrl">): EffortStyle {
  if (id === "custom" && isQwen4Model(config.model)) {
    try {
      const url = new URL(normalizeApiBaseUrl(config.baseUrl));
      const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
      if (loopback && url.protocol === "http:" && url.port === "8080" && url.pathname === "/v1") {
        return "basalt";
      }
    } catch {
      // La URL todavía puede estar incompleta en el formulario.
    }
  }
  return getProvider(id).effortStyle;
}

export function modelEffortLevels(id: ProviderId, config: ProviderConfig): readonly ModelEffort[] | undefined {
  if (config.reasoningEfforts !== undefined) return config.reasoningEfforts;
  if (providerEffortStyle(id, config) === "basalt" && isQwen4Model(config.model)) {
    return ["none", "low", "high", "xhigh"];
  }
  return undefined;
}

export function modelEffortChoice(levels: readonly ModelEffort[], preferred: ModelEffortChoice): ModelEffortChoice {
  if (preferred === "auto" || levels.includes(preferred)) return preferred;
  // Los ajustes previos al selector por modelo podían usar estos dos alias.
  if (preferred === "medium" && levels.includes("high")) return "high";
  if (preferred === "max" && levels.includes("xhigh")) return "xhigh";
  return "auto";
}

export type ProviderRouting = "primary" | "local" | "cost";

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
  /**
   * Tope de la ventana de contexto en tokens (0 = el máximo del modelo). Nunca pasa del máximo del
   * modelo: con un tope menor Lemo resume antes y cada petición cuesta menos.
   */
  contextLimit: number;
  /** Leer en voz alta las respuestas (speechSynthesis). */
  voice: boolean;
  /** Nombre de la voz del sistema (SpeechSynthesisVoice.name). "" = automática (la primera en español). */
  voiceName: string;
  /** Velocidad de lectura, de VOICE_LIMITS.rate. 1 = normal. */
  voiceRate: number;
  /** Tono de la voz, de VOICE_LIMITS.pitch. 1 = normal. */
  voicePitch: number;
  /** Motor que entiende la voz del usuario (dictado y llamadas). */
  sttEngine: SttEngine;
  /** Modelo de Whisper local (solo con sttEngine "whisper"). */
  whisperModel: WhisperModel;
  /** Pedir permiso antes de usar mouse/teclado en cada petición. */
  requireApproval: boolean;
  /** Memoria a largo plazo: Lemo recuerda cosas del usuario entre conversaciones. */
  memory: boolean;
  /** Guardar las conversaciones (sesiones) en este equipo para poder reabrirlas. */
  saveHistory: boolean;
  /**
   * Dónde se guardan conversaciones y recuerdos. "local": solo en este equipo (como siempre).
   * "host": en el Lemo Host emparejado, con copia completa en este equipo; si el host no está
   * disponible se sigue trabajando con la copia local y se sincroniza al volver.
   */
  storageTarget: StorageTarget;
  /**
   * Herramientas de archivos y comandos ("manos"). Con un host emparejado actúan en el host por
   * defecto; en este PC solo si el usuario lo pide, y siempre con aprobación.
   */
  handsTools: boolean;
  /**
   * Cuándo pide permiso en ESTE PC: all = para todo (también leer y listar); changes = solo para
   * cambios (escribir, editar, mover, borrar, copiar hacia aquí) y comandos; none = nunca.
   */
  handsApprovalPc: HandsApprovalPc;
  /**
   * Cuándo pide permiso en el HOST: standard = comandos, borrar/mover y cambios fuera de la
   * carpeta de trabajo; outside = solo cambios fuera de la carpeta de trabajo (comandos libres);
   * none = nunca. Leer y listar nunca piden permiso en el host.
   */
  handsApprovalHost: HandsApprovalHost;
  /**
   * Pantalla que controla Lemo al empezar cada conversación: host = la del host emparejado (si su
   * pantalla está activada y disponible; si no, este PC); pc = este PC. El modelo puede cambiarla
   * durante la conversación con la herramienta use_screen cuando el usuario lo pide.
   */
  screenDefault: ScreenTarget;
  /**
   * Ruta de vncviewer.exe de TigerVNC para «Tomar el control del portátil». "" = buscarlo solo
   * (PATH y carpetas habituales).
   */
  vncViewerPath: string;
  /** Permitir que Lemo busque en internet (ver webSearchMode). Se aplica desde la próxima conversación. */
  quotaBackups: ProviderId[];
  hostQuotaBackups: ProviderId[];
  stepAccess: "off" | "same" | "all";
  hostStepAccess: "off" | "same" | "all";
  providerRouting: ProviderRouting;
  hostProviderRouting: ProviderRouting;
  autoModel: boolean;
  hostAutoModel: boolean;
  webSearch: boolean;
  /** Avisos del portátil en Windows: recordatorios, avisos de tareas y peticiones de permiso o ayuda de las conversaciones del portátil. */
  hostAlerts: boolean;
  /**
   * El Lemo del portátil puede encargarle tareas a este PC (herramienta ask_pc), p. ej. cuando le pides algo
   * desde el móvil. Apagado por defecto: lo enciende el usuario.
   */
  acceptHostTasks: boolean;
  /** Mostrar la ventana de Lemo en capturas y grabaciones de pantalla. Por defecto se oculta (la IA nunca se ve a sí misma). */
  showInCaptures: boolean;
  /** Ancho del panel de chat en px (CHAT_SIZE_LIMITS.width). */
  chatWidth: number;
  /** Alto máximo del panel de chat en px (CHAT_SIZE_LIMITS.height). */
  chatHeight: number;
}

/**
 * Cómo busca Lemo en internet con cada proveedor:
 * - native: herramienta del propio proveedor (Claude: web_search + web_fetch; OpenAI/ChatGPT:
 *   web_search de Responses; OpenRouter: complemento "web"). Puede tener coste adicional.
 * - tavily: herramienta propia "web_search" que llama a la API de Tavily con la clave del usuario.
 */
export function webSearchMode(provider: ProviderId): "native" | "tavily" {
  return provider === "anthropic" || provider === "openai" || provider === "chatgpt" || provider === "openrouter"
    ? "native"
    : "tavily";
}

/** Un mensaje de una conversación guardada. Solo texto: nunca capturas de pantalla. */
/** Límites de los ajustes de voz (los valores fuera de rango se ajustan al más cercano). */
/** Tamaños que admite el panel de chat (Ajustes → General → Tamaño del chat). */
export const CHAT_SIZE_LIMITS = {
  width: { min: 300, max: 720, step: 10 },
  height: { min: 320, max: 900, step: 10 },
} as const;

export const VOICE_LIMITS = {
  rate: { min: 0.5, max: 2, step: 0.1 },
  pitch: { min: 0.5, max: 1.5, step: 0.1 },
} as const;

// ---------- Reconocimiento de voz (dictado y llamadas) ----------

/**
 * Motores de reconocimiento de voz:
 * - "whisper": Whisper en el propio equipo (transformers.js en un Worker, WebGPU si hay; si no, WASM).
 *   Gratis y privado; descarga el modelo la primera vez.
 * - "windows": reconocedor de Windows (WinRT) en un proceso auxiliar de PowerShell. Necesita activar
 *   "Reconocimiento de voz en línea" en la privacidad de Windows (envía el audio a Microsoft).
 * - "openai": transcripción en la API de OpenAI (OPENAI_TRANSCRIBE_MODEL) con la clave de OpenAI guardada.
 */
export type SttEngine = "whisper" | "windows" | "openai";
export const STT_ENGINES: readonly SttEngine[] = ["whisper", "windows", "openai"];

export type WhisperModel = "base" | "small" | "large-v3-turbo";
export const WHISPER_MODELS: Readonly<Record<WhisperModel, { id: string; label: string; approxSize: string }>> = {
  base: { id: "onnx-community/whisper-base", label: "Rápido", approxSize: "unos 200 MB" },
  small: { id: "onnx-community/whisper-small", label: "Equilibrado", approxSize: "unos 600 MB" },
  "large-v3-turbo": { id: "onnx-community/whisper-large-v3-turbo", label: "Preciso", approxSize: "unos 1,6 GB" },
};

/** Progreso de la descarga o carga del modelo de Whisper nativo (misma forma que WhisperProgress del renderer). */
export interface WhisperNativeProgress {
  phase: "download" | "load" | "ready";
  fraction?: number;
  loaded?: number;
  total?: number;
}

export const OPENAI_TRANSCRIBE_MODEL = "gpt-transcribe";

/** Resultado de escuchar una frase con el reconocedor de Windows. */
export interface WindowsListenResult {
  /**
   * ok: se entendió `text`. silence: nadie habló antes del tiempo límite. cancelled: se cortó con
   * windowsStopListening (text puede traer lo entendido hasta entonces, o ""). privacy: falta activar
   * "Reconocimiento de voz en línea". unavailable: no hay reconocedor (no es Windows, sin micrófono,
   * sin idioma de voz...). error: otro fallo (ver message).
   */
  status: "ok" | "silence" | "cancelled" | "privacy" | "unavailable" | "error";
  text: string;
  /** Explicación en español para la interfaz (siempre en privacy, unavailable y error). */
  message?: string;
}

/** Páginas de la configuración de Windows que Lemo puede abrir. */
export type WindowsSettingsPage = "speech" | "privacy-speech" | "privacy-microphone";

/** Archivo adjunto que la interfaz manda con un mensaje: la ruta si existe en disco o, si no, sus bytes. */
export interface OutgoingAttachment {
  name: string;
  mime: string;
  /** Ruta en este PC (archivos elegidos o arrastrados desde el explorador). */
  path?: string;
  /** Contenido (imágenes pegadas, archivos sin ruta). */
  data?: ArrayBuffer;
}

/** Foto que la ventana de Lemo toma para la herramienta camera (JPEG en base64, sin prefijo data:). */
export type CameraResult = { ok: true; data: string; width: number; height: number } | { ok: false; error: string };

/** Petición de main a la ventana: tomar una foto con la cámara mientras Lemo «mira». */
export interface CameraRequest {
  id: string;
  /** Qué va a mirar Lemo (puede ir vacío). */
  reason: string;
}

export interface SendOptions {
  /** Archivos adjuntos (ver shared/attachments.ts). Con adjuntos el texto puede ir vacío. */
  attachments?: OutgoingAttachment[];
  /**
   * El mensaje llega por voz en una llamada: main añade para el modelo una indicación de responder
   * breve y hablado (sin Markdown ni listas). El texto guardado y mostrado es el del usuario, sin la indicación.
   */
  voiceCall?: boolean;
  /**
   * Id de la burbuja en el chat. Si Lemo está trabajando, el mensaje queda en cola y le llega en su
   * siguiente paso; main avisa con interjection_read (ya lo leyó) o interjection_dropped (se detuvo antes).
   */
  id?: string;
}

export interface SessionTurn {
  role: "user" | "assistant";
  text: string;
  /** Milisegundos desde epoch. */
  at: number;
}

/** El panel flotante muestra una parte del historial. El buscador usa la conversación completa. */
export const SESSION_PREVIEW_MESSAGES = 60;

/** Datos de una conversación guardada para la lista del historial. */
export interface SessionSummary {
  /** Identificador estable, seguro como nombre de archivo ([a-z0-9-]). */
  id: string;
  /** Primer mensaje del usuario en una línea, como máximo 60 caracteres. */
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Número de mensajes (usuario + Lemo). */
  messageCount: number;
  /** Proveedor y modelo con los que se habló por última vez. */
  provider: ProviderId;
  model: string;
  /**
   * Tokens gastados por proveedor en esta conversación, acumulados tras cada tarea (solo si la API
   * reportó uso). Si una tarea usó varios proveedores, aparece uno por cada uno.
   */
  tokenUsage?: SessionTokenUsage[];
}

/** Gasto de tokens de un proveedor en una conversación (acumulado por tarea). */
export interface SessionTokenUsage {
  provider: ProviderId;
  /** El modelo que usó este proveedor por última vez en la conversación. */
  model: string;
  /** Tokens leídos o escritos en la caché del proveedor. */
  cache: number;
  /** Tokens de entrada (sin los que vinieron de la caché). */
  input: number;
  /** Tokens generados en las respuestas. */
  output: number;
}

/** Conserva solo las entradas válidas del gasto de tokens; undefined si no queda ninguna. */
export function sanitizeTokenUsage(value: unknown): SessionTokenUsage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SessionTokenUsage[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const o = raw as Record<string, unknown>;
    const found = PROVIDERS.find((p) => p.id === o.provider);
    if (!found) continue;
    const nums = [o.cache, o.input, o.output];
    if (!nums.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) continue;
    out.push({
      provider: found.id,
      model: typeof o.model === "string" ? o.model.slice(0, 200) : "",
      cache: Math.round(o.cache as number),
      input: Math.round(o.input as number),
      output: Math.round(o.output as number),
    });
  }
  return out.length ? out : undefined;
}

/** Total de tokens gastados entre todos los proveedores (caché + entrada + salida). */
export function tokenUsageTotal(list: readonly SessionTokenUsage[] | undefined): number {
  return (list ?? []).reduce((sum, u) => sum + u.cache + u.input + u.output, 0);
}

/** Una conversación guardada completa. */
export interface Session extends SessionSummary {
  messages: SessionTurn[];
}

/** Respuesta de listSessions: las conversaciones (la más reciente primero) y cuál está abierta. */
export interface SessionList {
  /** Id de la conversación en curso, o null si aún no se ha guardado ninguna en esta conversación. */
  currentId: string | null;
  items: SessionSummary[];
}

/** Un recuerdo de la memoria a largo plazo (se guarda cifrado en memory.json). */
export interface MemoryItem {
  /** Identificador corto y estable ("m1", "m2"…), visible para el modelo. */
  id: string;
  /** Frase corta y autocontenida, p. ej. "Se llama Ana". */
  text: string;
  /** Milisegundos desde epoch. */
  createdAt: number;
  updatedAt: number;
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
  contextLimit: 0,
  voice: false,
  voiceName: "",
  voiceRate: 1,
  voicePitch: 1,
  sttEngine: "whisper",
  whisperModel: "small",
  requireApproval: true,
  memory: true,
  saveHistory: true,
  storageTarget: "local",
  handsTools: true,
  handsApprovalPc: "all",
  handsApprovalHost: "standard",
  screenDefault: "host",
  vncViewerPath: "",
  quotaBackups: [],
  hostQuotaBackups: [],
  stepAccess: "same",
  hostStepAccess: "same",
  providerRouting: "cost",
  hostProviderRouting: "cost",
  autoModel: true,
  hostAutoModel: true,
  webSearch: false,
  hostAlerts: true,
  acceptHostTasks: false,
  showInCaptures: false,
  chatWidth: 360,
  chatHeight: 410,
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
/** Límites del tope de contexto (Settings.contextLimit), en tokens. */
export const CONTEXT_LIMIT_MIN = 8_000;
export const CONTEXT_LIMIT_MAX = 10_000_000;
/** Topes que se ofrecen en la interfaz (solo los menores que el máximo del modelo). */
export const CONTEXT_LIMIT_CHOICES: readonly number[] = [16_000, 32_000, 64_000, 100_000, 128_000, 200_000, 256_000, 400_000, 500_000, 1_000_000];

export type PublicSettings = Settings & {
  auth: Record<ProviderId, ProviderAuthState>;
  /** Hay una clave de Tavily guardada (nunca se envía la clave a la UI). */
  tavilyKeySaved: boolean;
};

// ---------- Lemo Host (almacenamiento en otro equipo) ----------

export type StorageTarget = "local" | "host";

export type HandsApprovalPc = "all" | "changes" | "none";
export type ScreenTarget = "host" | "pc";
export type HandsApprovalHost = "standard" | "outside" | "none";

export interface SkillInfo {
  name: string;
  description: string;
  triggers: string[];
  manualOnly: boolean;
  learned: boolean;
}

/** Opciones de una petición de permiso (ver AssistantEvent approval_request). */
export interface ApprovalOptions {
  choices?: string[];
  select?: (index: number) => void;
  /** handoff: el usuario debe hacer algo en el host y avisar («Ya terminé»); espera más tiempo. */
  kind?: "handoff";
}

/** Pide permiso al usuario en el chat. Resuelve true si lo concede; false si lo rechaza o caduca. */
export type RequestApproval = (summary: string, opts?: ApprovalOptions) => Promise<boolean>;

/** Un «handoff» (el usuario hace algo en el host) espera hasta 15 minutos antes de darse por cancelado. */
export const HANDOFF_APPROVAL_TIMEOUT_MS = 15 * 60_000;

/** Archivo que Lemo compartió en el chat (herramienta files, acción share). */
export interface SharedFile {
  /** Id aleatorio; solo sirve para descargar este archivo durante la sesión de la app. */
  id: string;
  name: string;
  size: number;
  machine: "host" | "pc";
  /** Ruta absoluta en ese equipo. */
  path: string;
  /** Nombre del host cuando machine es "host". */
  hostName?: string;
}

/** Resultado de descargar un archivo compartido. */
export interface DownloadResult {
  /** false si el usuario canceló el diálogo de guardar. */
  saved: boolean;
  /** Ruta donde quedó guardado en este PC. */
  path?: string;
}

/** Estado de la conexión con Lemo Host, para la interfaz. */
export interface HostStatus {
  /**
   * unpaired: no hay host emparejado. paused: emparejado pero storageTarget es "local".
   * connecting: probando la conexión o sincronizando por primera vez. online: conectado y al día
   * (o sincronizando). offline: no responde; se trabaja con la copia local. error: responde pero
   * falló algo (ver message), p. ej. certificado distinto o token revocado.
   */
  state: "unpaired" | "paused" | "connecting" | "online" | "offline" | "error";
  /** Dirección "ip:puerto" o "nombre:puerto" del host emparejado. */
  address?: string;
  hostName?: string;
  /** Huella SHA-256 del certificado fijado ("AB:CD:…"), para comprobarla en el host. */
  fingerprint?: string;
  /** Última sincronización completa correcta (ms epoch). */
  lastSyncAt?: number;
  /** Cambios locales que aún no llegaron al host. */
  pending: number;
  /** Explicación en español (siempre en offline y error). */
  message?: string;
}

/** Cambios de ajustes desde la UI. providers se fusiona por proveedor y campo. */
export type SettingsPatch = Partial<Omit<Settings, "providers">> & {
  providers?: Partial<Record<ProviderId, Partial<ProviderConfig>>>;
};

export interface ModelInfo {
  price?: { input: number; output: number; request: number };
  id: string;
  label: string;
  /** true/false si se sabe si acepta imágenes; undefined si no se sabe. */
  vision?: boolean;
  reasoningEfforts?: ModelEffort[];
}

// ---------------------------------------------------------------------------
// Uso de contexto

/**
 * Categorías del contexto: instrucciones del sistema, memoria, definiciones de herramientas,
 * servicios conectados (MCP), mensajes, uso de herramientas (llamadas y resultados), imágenes y
 * archivos, y razonamiento.
 */
export type ContextPartId = "system" | "memory" | "tools" | "mcp" | "messages" | "tool_use" | "files" | "thinking";

export interface ContextPart {
  id: ContextPartId;
  tokens: number;
}

/** Cuánto contexto ocupa la conversación tras la última respuesta del modelo. */
export interface ContextUsage {
  model: string;
  /** Tokens ocupados (suma de parts). */
  used: number;
  /** Ventana de contexto en uso: la del modelo, o el tope de Ajustes si es menor. */
  limit: number;
  /** Ventana máxima del modelo (igual a limit si no hay tope). */
  modelLimit?: number;
  /** false si la ventana es una aproximación (el proveedor no la dijo). */
  limitKnown: boolean;
  /** true si el total es una estimación (la API no devolvió el uso). */
  estimated: boolean;
  /** Reparto por categorías (solo las que ocupan algo), en orden fijo. */
  parts: ContextPart[];
}

// ---------------------------------------------------------------------------
// Eventos

/** Eventos del asistente hacia la UI. */
export type AssistantEvent =
  | { type: "state"; state: CharacterState }
  /** Uso de contexto de la conversación tras cada respuesta del modelo (ver main/context/usage.ts). */
  | { type: "context_usage"; usage: ContextUsage }
  /**
   * Tokens gastados por una petición del modelo (ver providers/*). El grabador de sesiones los
   * acumula por proveedor en la conversación. `input` no incluye los de `cache`.
   */
  | { type: "token_usage"; provider: ProviderId; model: string; cache: number; input: number; output: number }
  /** Fragmento de texto de la respuesta en curso. */
  | { type: "text_delta"; text: string }
  /** Nota breve de progreso entre acciones ("Abriendo el navegador..."). */
  | { type: "progress"; text: string }
  /** Acción de computer use que se va a ejecutar, en español ("Clic en (512, 300)"). */
  | { type: "action"; label: string }
  /**
   * Un mensaje de Lemo terminado antes de seguir trabajando (lo que escribió antes de usar
   * herramientas: «Reviso…»). La UI lo cierra como burbuja propia y lo lee ya; lo siguiente va en otra.
   */
  | { type: "message_part"; text: string }
  /**
   * Fin de la respuesta completa a un mensaje del usuario. `text` es todo el texto visible (para
   * guardar la conversación); `rest`, solo lo que no llegó antes como message_part (lo que falta
   * por mostrar y leer). Sin `rest`, todo `text` es nuevo.
   */
  | { type: "message_done"; text: string; rest?: string }
  /** Lemo usó end_call: la ventana cuelga la llamada de voz al terminar de leer la respuesta. */
  | { type: "end_call" }
  /**
   * Mensajes que el usuario escribió mientras Lemo trabajaba y que ya le llegaron al modelo (ids de
   * SendOptions.id). `text`: lo que se guarda en la conversación.
   */
  | { type: "interjection_read"; ids: string[]; text: string }
  /** Mensajes en cola que no llegaron a leerse porque se detuvo o reinició la conversación. */
  | { type: "interjection_dropped"; ids: string[] }
  /** Lemo pide permiso para controlar mouse/teclado. Responder con respondApproval(id, ...). */
  /**
   * Lemo pide permiso (o pide que el usuario haga algo). kind "handoff": el usuario tiene que hacer
   * algo en la pantalla del host (iniciar sesión, resolver un captcha…); la UI muestra «Ya terminé» y
   * «Cancelar» en vez de «Permitir». Sin kind, es un permiso normal.
   */
  | {
      type: "approval_request";
      id: string;
      summary: string;
      kind?: "handoff";
      choices?: string[];
      /**
       * Quién lo pide. "host": una conversación del cerebro del portátil (una tarea programada o el
       * móvil); la respuesta (respondApproval) se reenvía al portátil. Sin source, es este PC.
       */
      source?: "host";
      /** Título de la conversación del portátil que lo pide (solo con source "host"). */
      sessionTitle?: string;
    }
  /** Un permiso pendiente dejó de estarlo (lo respondieron en otro dispositivo o caducó): ocultarlo. */
  | { type: "approval_cancelled"; id: string }
  /**
   * Lemo pide datos con un formulario seguro (herramienta secure_form): solo la definición de los
   * campos, nunca valores. Responder con submitSecureForm(id, valores | null). source "host": lo pide
   * una conversación del portátil (id con prefijo "host:").
   */
  | ({ type: "secure_form_request"; id: string; deadline: number; source?: "host"; sessionTitle?: string } & SecureFormSpec)
  /** El formulario se envió, se canceló o caducó (aquí o en otro dispositivo): cerrar la tarjeta. */
  | { type: "secure_form_cancelled"; id: string }
  /**
   * Nueva captura de la pantalla del HOST tomada por Lemo (no se emite para este PC): el chat
   * muestra una miniatura en vivo mientras trabaja. dataUrl = "data:image/jpeg;base64,…".
   */
  | { type: "remote_screen"; dataUrl: string; hostName: string; width: number; height: number }
  /** Pantalla que controla Lemo ahora (al empezar a usarla y al cambiar con use_screen). */
  | { type: "screen_target"; target: ScreenTarget; label: string }
  /** Lemo comparte un archivo en su respuesta actual: el chat muestra una tarjeta con «Descargar». */
  | { type: "file_shared"; file: SharedFile }
  /** La conversación se reinició (botón o automáticamente). */
  | { type: "conversation_reset"; reason: string }
  /** Nota informativa dentro de la conversación, sin borrarla (p. ej. "Ahora hablas con …"). */
  | { type: "notice"; text: string; verification?: boolean }
  /** Mensaje que no escribió el usuario en este chat (un encargo del portátil): sale como suyo, con una etiqueta. */
  | { type: "external_message"; text: string; tag: string }
  /** Cambiaron las expresiones propias de la cara (face_expressions): la lista completa. */
  | { type: "expressions"; list: FaceExpression[] }
  /** Mostrar ya esta expresión en la cara (face_expressions preview). */
  | { type: "expression_preview"; name: string }
  | { type: "error"; message: string };

/** Órdenes de main al renderer sobre la ventana. */
export type WindowEvent =
  /** Pulsador externo: el dictado se detiene al soltar o al perder conexión. */
  | { type: "toggle_chat" }
  | { type: "push_to_talk"; pressed: boolean; renew: boolean; expires: number }
  /** La ventana acaba de mostrarse. Si se invocó para escribir, enfoca también la entrada. */
  | { type: "appear"; focusInput: boolean }
  /** Reproducir animación de esconderse y luego llamar a lemo.hideDone(). */
  | { type: "disappear" }
  /** Abrir el panel de ajustes (p. ej. desde la bandeja). */
  | { type: "open_settings"; /** Pestaña que abrir (id de Ajustes); sin ella, la última. */ tab?: string }
  /** Se pulsó el atajo global de detener: callar la voz, colgar la llamada y cortar el dictado. */
  | { type: "stop" }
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
  | { type: "relayout_prepare" }
  /** Cambió el estado de las actualizaciones (se comprueba al arrancar y cada 30 min). */
  | { type: "update_status"; status: UpdateStatus }
  /**
   * Abrir una conversación guardada en el chat (p. ej. al pulsar una notificación de Windows de un
   * aviso del portátil). El renderer la pide con openSession(id) y la muestra.
   */
  | { type: "open_session"; sessionId: string };

/** Estado que recibe la ventana «Pantalla de <host>» (ver main/screen-viewer.ts). */
export interface ViewerUpdate {
  hostName: string;
  /** Última captura (data: URL JPEG) o null si aún no hay. */
  dataUrl: string | null;
  width: number;
  height: number;
  /** Lo que hace Lemo ahora («Abriendo example.com»); vacío si nada. */
  status: string;
  /** true mientras Lemo está respondiendo. */
  busy: boolean;
  /** Siempre encima (lo añade main al enviar). */
  pinned?: boolean;
}

/** Canales de la ventana de la pantalla (su preload es aparte y solo expone esto). */
export const VIEWER_IPC = {
  update: "lemo-viewer:update", // main → ventana: ViewerUpdate
  ready: "lemo-viewer:ready", // ventana → main: pide el estado actual
  takeControl: "lemo-viewer:take-control", // invoke() → void (abre TigerVNC)
  setPinned: "lemo-viewer:set-pinned", // send(boolean)
} as const;

/**
 * Actualizaciones de Lemo instalado. scripts/release.mjs deja los instaladores y el manifiesto
 * lemo-update.json en release/; Lemo instalado lee esa carpeta y se actualiza con un clic.
 */
export interface UpdateStatus {
  /** Versión de este Lemo. */
  current: string;
  /**
   * dev: Lemo sin instalar (se actualiza al reconstruir). unavailable: no se puede leer la carpeta
   * de versiones (ver message). current: es la última. available: hay una más nueva (latest).
   */
  state: "dev" | "unavailable" | "current" | "available";
  latest: string | null;
  message?: string;
}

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

/** Tamaño de la ventana para un panel de chat de ese ancho y alto máximo. */
export function windowSizeFor(panelWidth: number, panelHeight: number): { width: number; height: number } {
  return {
    width: panelWidth + 2 * LAYOUT.margin,
    height: panelHeight + LAYOUT.gap + LAYOUT.character + 2 * LAYOUT.margin,
  };
}

/** Tamaño de la ventana con el panel por defecto. */
export const WINDOW_SIZE = windowSizeFor(LAYOUT.panelWidth, LAYOUT.panelMaxHeight);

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
  /**
   * Ancho y alto máximo del panel de chat: los de Ajustes, recortados para que la ventana quepa en
   * la pantalla. La ventana mide windowSizeFor(panelWidth, panelHeight).
   */
  panelWidth: number;
  panelHeight: number;
}

/** Región de la ventana en coordenadas locales. */
export interface OverlayRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** API expuesta en window.lemo por el preload. */
export type FaceMode = "wifi" | "ble";
export interface FaceDeviceStatus {
  mode: FaceMode;
  ip: string;
  paired: boolean;
  status: string;
}
export type FaceCommand =
  | { action: "select"; mode: FaceMode }
  | { action: "connect"; mode: FaceMode; ip?: string; key?: string }
  | { action: "forget" };

export interface LemoAPI {
  sendMessage(text: string, options?: SendOptions): void;
  /** Ruta en disco de un File elegido o arrastrado ("" si no tiene, p. ej. una imagen pegada). */
  pathForFile(file: File): string;
  /** Lemo quiere mirar por la cámara: la ventana toma la foto y responde con cameraResult. */
  onCameraRequest(cb: (req: CameraRequest) => void): () => void;
  cameraResult(id: string, result: CameraResult): void;
  stop(): void;
  newConversation(): void;
  respondApproval(id: string, approved: boolean, choice?: number): void;
  /**
   * Envía (o, con null, cancela) un formulario seguro. Los valores van solo al proceso principal (o al
   * portátil): no pasan por el modelo ni se guardan. false si no se pudo enviar (la tarjeta sigue).
   */
  submitSecureForm(id: string, values: Record<string, string> | null): Promise<boolean>;
  getSettings(): Promise<PublicSettings>;
  saveSettings(patch: SettingsPatch): Promise<PublicSettings>;
  /** Guarda la clave de API de un proveedor. "" la borra. */
  setApiKey(provider: ProviderId, key: string): Promise<PublicSettings>;
  /** Abre la configuración de voz de Windows (para instalar más voces). */
  openVoiceSettings(): void;
  /** Abre una página de la configuración de Windows (voz, privacidad de voz, micrófono). */
  openWindowsSettings(page: WindowsSettingsPage): void;
  /**
   * Transcribe audio con OpenAI. `wav`: WAV PCM 16 bits, 16 kHz, mono. Devuelve el texto ("" si no
   * había voz). Rechaza con un Error en español (sin clave de OpenAI, red, cuota...).
   */
  transcribeOpenAI(wav: ArrayBuffer): Promise<string>;
  /** Whisper nativo (whisper.cpp con Vulkan): ¿disponible aquí? y ¿modelo descargado? */
  whisperNativeStatus(model: WhisperModel): Promise<{ available: boolean; downloaded: boolean }>;
  /** Descarga (si hace falta) y carga el modelo nativo; el progreso llega por onWhisperNativeProgress. */
  whisperNativePrepare(model: WhisperModel): Promise<{ device: string; gpu: boolean }>;
  /** Transcribe audio Float32 mono a 16 kHz (el buffer del Float32Array) con Whisper nativo. */
  whisperNativeTranscribe(model: WhisperModel, audio: ArrayBuffer): Promise<string>;
  onWhisperNativeProgress(cb: (progress: WhisperNativeProgress) => void): () => void;
  /** Escucha una frase con el reconocedor de Windows (arranca el proceso auxiliar si hace falta). */
  windowsListen(): Promise<WindowsListenResult>;
  /** La ventana avisa de si hay una llamada de voz en curso (para la herramienta end_call). */
  setCallState(active: boolean): void;
  /** Corta la escucha de Windows en curso: windowsListen resuelve con "cancelled". */
  windowsStopListening(): void;
  /** Guarda (cifrada) la clave de Tavily para buscar en internet. "" la borra. */
  setSearchKey(key: string): Promise<PublicSettings>;
  /** Inicia sesión con OAuth en el navegador (chatgpt, openrouter). Rechaza con un mensaje en español. */
  startOAuth(provider: ProviderId): Promise<PublicSettings>;
  /** Cancela un inicio de sesión OAuth en curso. */
  cancelOAuth(): void;
  /** Cierra la sesión OAuth (revoca tokens) o borra la clave obtenida por OAuth. */
  logout(provider: ProviderId): Promise<PublicSettings>;
  /**
   * Lista los modelos del proveedor. Usa la URL y la clave del borrador si llegan; si no, las
   * guardadas. Rechaza con un mensaje en español.
   */
  listModels(provider: ProviderId, draft?: ModelListDraft): Promise<ModelInfo[]>;
  /** Abre una URL https en el navegador (solo dominios de proveedores conocidos). */
  openExternal(url: string): void;
  /** Recuerdos de la memoria a largo plazo, del más antiguo al más reciente. */
  listSkills(): Promise<{ items: SkillInfo[]; errors: string[]; learning: boolean }>;
  setSkillLearning(enabled: boolean): Promise<void>;
  previewSkill(name: string): Promise<string>;
  openSkills(): Promise<void>;
  createSkill(source: string): Promise<void>;
  listMemories(): Promise<MemoryItem[]>;
  /** Expresiones propias de la cara (las crea Lemo con face_expressions). */
  getExpressions(): Promise<FaceExpression[]>;
  /** Borra un recuerdo y devuelve la lista actualizada. */
  deleteMemory(id: string): Promise<MemoryItem[]>;
  /** Borra todos los recuerdos. */
  clearMemories(): Promise<void>;
  /** Conversaciones guardadas, de la más reciente a la más antigua. */
  listSessions(): Promise<SessionList>;
  /**
   * Abre una conversación guardada: detiene lo que esté haciendo Lemo, la convierte en la
   * conversación en curso (el modelo recibe su texto como historial) y la devuelve para pintarla.
   * No emite conversation_reset. Lanza Error si no existe.
   */
  openSession(id: string): Promise<Session>;
  /** Borra una conversación guardada (si es la que está en curso, empieza una nueva) y devuelve la lista. */
  deleteSession(id: string): Promise<SessionList>;
  /** Borra todas las conversaciones guardadas y empieza una nueva. */
  clearSessions(): Promise<void>;
  onAssistantEvent(cb: (e: AssistantEvent) => void): () => void;
  onWindowEvent(cb: (e: WindowEvent) => void): () => void;
  /**
   * Empareja con un Lemo Host. `address`: "192.168.1.176" o "portatil.local:47821" (puerto por
   * defecto HOST_DEFAULT_PORT). `code`: el código que muestra `lemo-host pair` en el host.
   * Rechaza con un Error en español (código incorrecto o caducado, host inalcanzable...).
   * Al emparejar, storageTarget pasa a "host" y se hace la primera sincronización.
   */
  pairHost(address: string, code: string): Promise<HostStatus>;
  /** Olvida el host (revoca el token si responde). storageTarget vuelve a "local". Los datos locales se conservan. */
  unpairHost(): Promise<HostStatus>;
  getHostStatus(): Promise<HostStatus>;
  /** Sincroniza ahora (si storageTarget es "host"). Resuelve con el estado al terminar. */
  syncHostNow(): Promise<HostStatus>;
  /**
   * Estado del cerebro del host (la IA que usa el host para el móvil). null si no hay host emparejado
   * o no responde. Rechaza con un Error en español si el host no admite cerebro (actualizarlo).
   */
  hostBrainStatus(): Promise<BrainStatus | null>;
  /**
   * Conecta el cerebro del host con ChatGPT: inicio de sesión en el navegador con una sesión propia del
   * host (la de este PC no cambia). Se cancela con cancelOAuth(). Devuelve el estado del cerebro.
   */
  hostBrainConnectChatGPT(): Promise<BrainStatus>;
  /** Usa en el cerebro del host la clave de API que este PC tiene guardada para ese proveedor. */
  hostBrainUseApiKey(provider: ProviderId): Promise<BrainStatus>;
  /** Olvida las credenciales del cerebro del host (con ChatGPT, revoca su sesión). */
  hostBrainDisconnect(provider?: ProviderId): Promise<BrainStatus>;
  /** Modelos de un proveedor conectado en el portátil, consultados desde el portátil. */
  hostBrainModels(provider: ProviderId): Promise<BrainModel[]>;
  /** Proveedor, modelo y razonamiento del portátil; null vuelve a seguir los ajustes del PC. */
  hostBrainSelect(choice: { provider: ProviderId; model: string; effort: string } | null): Promise<BrainStatus>;
  /** Pide a Lemo Host un código para emparejar un móvil (caduca en 10 minutos). */
  hostPairPhone(): Promise<PairCodeResponse>;
  /** Tareas programadas del Lemo Host emparejado, con su hora actual. Rechaza si no hay host. */
  listTasks(): Promise<TasksResponse>;
  /** Cambia una tarea programada (solo los campos del parche; el host valida). */
  updateTask(id: string, patch: TaskPatch): Promise<ScheduledTask>;
  /** Borra una tarea programada (su conversación se conserva). */
  deleteTask(id: string): Promise<void>;
  /** Ejecuta una tarea ahora, sin cambiar su horario. Devuelve la conversación donde corre. */
  runTask(id: string): Promise<{ sessionId: string }>;
  /** Historial de ejecuciones de una tarea (más reciente primero). Rechaza si no hay host o la tarea no existe. */
  taskRuns(id: string): Promise<TaskRunsResponse>;
  /** Captura JPEG de una ejecución como data URL («data:image/jpeg;base64,…», máx. 2 MB). */
  taskShot(id: string, runId: string, n: number): Promise<string>;
  /**
   * Descarga a este PC un archivo compartido en el chat: abre el diálogo de guardar (por defecto en
   * Descargas con su nombre) y lo copia desde el host (por streaming) o desde este PC.
   * Rechaza con un mensaje en español si falla (host sin conexión, archivo ya no existe…).
   */
  downloadSharedFile(id: string): Promise<DownloadResult>;
  /** Abre un archivo de este PC con su programa predeterminado (solo rutas devueltas por downloadSharedFile). */
  openDownloadedFile(path: string): Promise<void>;
  /** Muestra un archivo de este PC en el Explorador (solo rutas devueltas por downloadSharedFile). */
  showDownloadedFile(path: string): Promise<void>;
  /**
   * «Tomar el control del portátil»: abre TigerVNC en este PC contra el escritorio del host, por el túnel
   * de Lemo. Rechaza con un Error en español (sin host, sin TigerVNC, host sin escritorio remoto...).
   * alreadyOpen = ya había una sesión abierta (no se abre otra).
   */
  openHostDesktop(): Promise<{ ok: true; alreadyOpen: boolean }>;
  /** Elige vncviewer.exe con un diálogo y lo guarda en Ajustes. null si se cancela. */
  pickVncViewer(): Promise<PublicSettings | null>;
  /** Ruta de TigerVNC que se usará (la configurada o la encontrada), o null si no hay. */
  detectVncViewer(): Promise<string | null>;
  /** ¿Lemo arranca al iniciar sesión en Windows? */
  getStartAtLogin(): Promise<boolean>;
  /** Comprueba ahora si hay una versión nueva. */
  checkForUpdate(): Promise<UpdateStatus>;
  /** Abre (o trae delante) la ventana grande con la pantalla del host. */
  openScreenViewer(): void;
  /** Ejecuta el instalador de la versión nueva y cierra Lemo (el instalador lo vuelve a abrir). */
  installUpdate(): Promise<void>;
  /** Activa o quita el arranque al iniciar sesión; devuelve el estado resultante. */
  setStartAtLogin(on: boolean): Promise<boolean>;
  /** Abre la página de descarga de TigerVNC en el navegador. */
  openTigerVncDownload(): void;
  /** Cambios de estado del host (main -> renderer). */
  onHostStatus(cb: (s: HostStatus) => void): () => void;
  /** Servicios conectados (MCP), sin secretos. */
  mcpList(): Promise<McpServerView[]>;
  /** Añade o cambia un servidor. Lanza Error en español si algo no es válido. */
  mcpSave(input: McpServerInput): Promise<McpServerView[]>;
  mcpRemove(id: string): Promise<McpServerView[]>;
  mcpSetEnabled(id: string, enabled: boolean): Promise<McpServerView[]>;
  /** Conecta (y abre el inicio de sesión en el navegador si el servicio lo pide). */
  mcpConnect(id: string): Promise<McpServerView[]>;
  /** Borra la sesión OAuth guardada del servidor. */
  mcpSignOut(id: string): Promise<McpServerView[]>;
  mcpCancelAuth(): void;
  /**
   * Copia el servidor al Lemo Host para usarlo en las tareas. Si pide iniciar sesión, abre el
   * navegador para una sesión propia del host.
   */
  mcpHostEnable(id: string): Promise<McpServerView[]>;
  /** Lo quita del Lemo Host (y su sesión allí). */
  mcpHostDisable(id: string): Promise<McpServerView[]>;
  /** Cambios de estado de los servidores MCP (main -> renderer). */
  onMcpStatus(cb: (servers: McpServerView[]) => void): () => void;
  /** Reinicia el contador de inactividad. Llamar en cada interacción del usuario. */
  notifyActivity(): void;
  /** Activa el teclado para el campo que el usuario está intentando editar. */
  focusForKeyboard(): void;
  /** Actualiza la forma de la ventana al cambiar la geometría del personaje o del chat. */
  setOverlayRegions(regions: OverlayRegion[]): void;
  /**
   * Pide colocar la esquina superior izquierda del personaje en ese punto (DIP de pantalla).
   * main lo ajusta al área de trabajo de la pantalla más cercana, mueve la ventana y responde
   * con un WindowEvent "layout".
   * live = true mientras se arrastra: la ventana se mueve en bloque con el personaje (el chat no
   * cambia de lado). live = false al soltar o al restaurar: se recalcula la colocación completa.
   */
  moveCharacterTo(screenX: number, screenY: number, live: boolean): void;
  /**
   * Cambia el tamaño del chat arrastrando su esquina o sus bordes: main redimensiona la ventana al
   * momento (sin ocultar el contenido) y, con done = true, lo guarda en Ajustes (chatWidth/chatHeight).
   */
  resizeChat(width: number, height: number, done: boolean): void;
  /** Respuesta a "relayout_prepare": el contenido ya se pintó oculto. */
  relayoutReady(): void;
  /** El renderer terminó la animación de esconderse: main oculta la ventana. */
  hideDone(): void;
  /** Pide a main que esconda a Lemo (con animación). */
  faceState(state: CharacterState, tone: string | null): void;
  faceDevice(command?: FaceCommand): Promise<FaceDeviceStatus>;
  requestHide(): void;
  quit(): void;
}

/** Nombres de canales IPC. */
// ---------- Servicios conectados (MCP) ----------

/** Cómo llega Lemo al servidor MCP: por URL (Streamable HTTP, o SSE en servidores antiguos) o con un programa local (stdio). */
export type McpTransport = "http" | "stdio";

/**
 * Cuándo pide permiso una herramienta del servicio:
 * - writes: las que pueden cambiar algo (todas menos las que el servidor marca como de solo lectura).
 * - always: todas.
 * - never: ninguna.
 * Una herramienta aprobada no vuelve a preguntar durante la misma petición.
 */
export type McpApproval = "writes" | "always" | "never";
export const MCP_APPROVALS: readonly McpApproval[] = ["writes", "always", "never"];

/** Estado de la conexión con un servidor MCP. */
export type McpStatus = "off" | "connecting" | "connected" | "needs_auth" | "authorizing" | "error";

/** Herramienta de un servidor, para mostrarla en Ajustes. */
export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  /** El servidor la marca como de solo lectura (annotations.readOnlyHint). */
  readOnly: boolean;
}

/** Servidor MCP tal como lo ve la interfaz. Nunca lleva los valores de las variables ni de las cabeceras. */
export interface McpServerView {
  id: string;
  name: string;
  /** Prefijo de sus herramientas para el modelo ("gmail" → gmail__search). */
  prefix: string;
  transport: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  /** Nombres de las variables de entorno guardadas (stdio). */
  envKeys: string[];
  /** Nombres de las cabeceras HTTP guardadas (http). */
  headerKeys: string[];
  enabled: boolean;
  approval: McpApproval;
  status: McpStatus;
  /** Explicación en español si status es error o needs_auth. */
  error?: string;
  /** true si hay una sesión OAuth guardada. */
  signedIn: boolean;
  tools: McpToolInfo[];
  /** true si el usuario lo copió al Lemo Host (tareas programadas y conversaciones del móvil). */
  onHost: boolean;
  /** Estado en el host, si se conoce (solo con onHost). */
  host?: { status: McpStatus; error?: string; tools: number };
}

/**
 * Alta o cambio de un servidor. Sin id = nuevo. En env y headers, un valor null conserva el valor
 * guardado de esa clave (la interfaz no los conoce); las claves que no aparecen se borran.
 */
export interface McpServerInput {
  id?: string;
  name: string;
  transport: McpTransport;
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  enabled?: boolean;
  approval?: McpApproval;
}

export const IPC = {
  sendMessage: "lemo:send-message", // send(text, options?: SendOptions)
  stop: "lemo:stop", // send()
  newConversation: "lemo:new-conversation", // send()
  respondApproval: "lemo:respond-approval", // send(id, approved)
  submitSecureForm: "lemo:submit-secure-form", // invoke(id, values | null) -> boolean
  getSettings: "lemo:get-settings", // invoke() -> PublicSettings
  saveSettings: "lemo:save-settings", // invoke(patch) -> PublicSettings
  setApiKey: "lemo:set-api-key", // invoke(provider, key) -> PublicSettings
  setSearchKey: "lemo:set-search-key", // invoke(key) -> PublicSettings
  openVoiceSettings: "lemo:open-voice-settings", // send()
  openWindowsSettings: "lemo:open-windows-settings", // send(page)
  transcribeOpenAI: "lemo:transcribe-openai", // invoke(wav: ArrayBuffer) -> string
  whisperNativeStatus: "lemo:whisper-native-status", // invoke(model) -> { available, downloaded }
  whisperNativePrepare: "lemo:whisper-native-prepare", // invoke(model) -> { device, gpu }
  whisperNativeTranscribe: "lemo:whisper-native-transcribe", // invoke(model, audio) -> string
  whisperNativeProgress: "lemo:whisper-native-progress", // main -> renderer: WhisperNativeProgress
  windowsListen: "lemo:windows-listen", // invoke() -> WindowsListenResult
  callState: "lemo:call-state", // send(active: boolean)
  windowsStopListening: "lemo:windows-stop-listening", // send()
  startOAuth: "lemo:start-oauth", // invoke(provider) -> PublicSettings
  cancelOAuth: "lemo:cancel-oauth", // send()
  logout: "lemo:logout", // invoke(provider) -> PublicSettings
  listModels: "lemo:list-models", // invoke(provider, draft?) -> ModelInfo[]
  openExternal: "lemo:open-external", // send(url)
  listSkills: "lemo:list-skills",
  setSkillLearning: "lemo:skill-learning",
  previewSkill: "lemo:preview-skill",
  openSkills: "lemo:open-skills",
  createSkill: "lemo:create-skill",
  listMemories: "lemo:list-memories", // invoke() -> MemoryItem[]
  getExpressions: "lemo:get-expressions", // invoke() -> FaceExpression[]
  deleteMemory: "lemo:delete-memory", // invoke(id) -> MemoryItem[]
  clearMemories: "lemo:clear-memories", // invoke()
  listSessions: "lemo:list-sessions", // invoke() -> SessionList
  openSession: "lemo:open-session", // invoke(id) -> Session
  deleteSession: "lemo:delete-session", // invoke(id) -> SessionList
  clearSessions: "lemo:clear-sessions", // invoke()
  assistantEvent: "lemo:assistant-event", // main -> renderer (AssistantEvent)
  windowEvent: "lemo:window-event", // main -> renderer (WindowEvent)
  pairHost: "lemo:pair-host", // invoke(address, code) -> HostStatus
  unpairHost: "lemo:unpair-host", // invoke() -> HostStatus
  getHostStatus: "lemo:get-host-status", // invoke() -> HostStatus
  syncHostNow: "lemo:sync-host-now", // invoke() -> HostStatus
  hostStatus: "lemo:host-status", // main -> renderer (HostStatus)
  hostBrainStatus: "lemo:host-brain-status", // invoke() -> BrainStatus | null
  hostBrainConnectChatGPT: "lemo:host-brain-connect-chatgpt", // invoke() -> BrainStatus
  hostBrainUseApiKey: "lemo:host-brain-use-api-key", // invoke(provider) -> BrainStatus
  hostBrainDisconnect: "lemo:host-brain-disconnect", // invoke() -> BrainStatus
  hostBrainModels: "lemo:host-brain-models", // invoke(provider) -> BrainModel[]
  hostBrainSelect: "lemo:host-brain-select", // invoke(choice | null) -> BrainStatus
  hostPairPhone: "lemo:host-pair-phone", // invoke() -> PairCodeResponse
  tasksList: "lemo:tasks-list", // invoke() -> TasksResponse
  tasksUpdate: "lemo:tasks-update", // invoke(id, patch) -> ScheduledTask
  tasksDelete: "lemo:tasks-delete", // invoke(id)
  tasksRun: "lemo:tasks-run", // invoke(id) -> { sessionId }
  tasksRuns: "lemo:tasks-runs", // invoke(id) -> TaskRunsResponse
  tasksShot: "lemo:tasks-shot", // invoke(id, runId, n) -> string (data URL JPEG)
  downloadSharedFile: "lemo:download-shared-file", // invoke(id) -> DownloadResult
  openDownloadedFile: "lemo:open-downloaded-file", // invoke(path)
  showDownloadedFile: "lemo:show-downloaded-file", // invoke(path)
  openHostDesktop: "lemo:open-host-desktop", // invoke() -> { ok: true, alreadyOpen }
  pickVncViewer: "lemo:pick-vnc-viewer", // invoke() -> PublicSettings | null
  detectVncViewer: "lemo:detect-vnc-viewer", // invoke() -> string | null
  getStartAtLogin: "lemo:get-start-at-login", // invoke() -> boolean
  checkForUpdate: "lemo:check-for-update", // invoke() -> UpdateStatus
  openScreenViewer: "lemo:open-screen-viewer", // send()
  installUpdate: "lemo:install-update", // invoke() -> void (Lemo se cierra)
  setStartAtLogin: "lemo:set-start-at-login", // invoke(on) -> boolean
  openTigerVncDownload: "lemo:open-tigervnc-download", // send()
  activity: "lemo:activity", // send()
  focusForKeyboard: "lemo:focus-for-keyboard", // send()
  setOverlayRegions: "lemo:set-overlay-regions", // send(OverlayRegion[])
  moveCharacterTo: "lemo:move-character-to", // send(screenX, screenY, live)
  resizeChat: "lemo:resize-chat", // send(width, height, done)
  relayoutReady: "lemo:relayout-ready", // send()
  hideDone: "lemo:hide-done", // send()
  faceState: "lemo:face-state",
  faceDevice: "lemo:face-device",
  requestHide: "lemo:request-hide", // send()
  quit: "lemo:quit", // send()
  cameraRequest: "lemo:camera-request", // main -> renderer (CameraRequest)
  cameraResult: "lemo:camera-result", // send(id, CameraResult)
  mcpList: "lemo:mcp-list", // invoke() -> McpServerView[]
  mcpSave: "lemo:mcp-save", // invoke(McpServerInput) -> McpServerView[]
  mcpRemove: "lemo:mcp-remove", // invoke(id) -> McpServerView[]
  mcpSetEnabled: "lemo:mcp-set-enabled", // invoke(id, enabled) -> McpServerView[]
  mcpConnect: "lemo:mcp-connect", // invoke(id) -> McpServerView[] (inicia sesión si hace falta)
  mcpSignOut: "lemo:mcp-sign-out", // invoke(id) -> McpServerView[]
  mcpCancelAuth: "lemo:mcp-cancel-auth", // send()
  mcpHostEnable: "lemo:mcp-host-enable", // invoke(id) -> McpServerView[]
  mcpHostDisable: "lemo:mcp-host-disable", // invoke(id) -> McpServerView[]
  mcpStatus: "lemo:mcp-status", // main -> renderer (McpServerView[])
} as const;

declare global {
  interface Window {
    lemo: LemoAPI;
  }
}
