// Proceso main de Lemo: ventana flotante, bandeja, atajos globales, inactividad y puente IPC.

import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  type OpenDialogOptions,
  type WebContents,
} from "electron";
import { SkillLibrary } from "./skills";
import crypto from "node:crypto";
import { connectBluetooth } from "./esp-ble";
import { FaceConnection, loadFaceConfig } from "./esp-config";
import { animation, connectFace, faceAction, type FaceGesture } from "./esp-face";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  IPC,
  LAYOUT,
  PROVIDERS,
  WINDOW_SIZE,
  windowSizeFor,
  CHAT_SIZE_LIMITS,
  getProvider,
  type ApprovalOptions,
  type AssistantEvent,
  type DownloadResult,
  HANDOFF_APPROVAL_TIMEOUT_MS,
  type HostStatus,
  type OverlayRegion,
  type ProviderAuthState,
  type SharedFile,
  type ProviderId,
  type PublicSettings,
  type SendOptions,
  type SessionList,
  type Settings,
  type SettingsPatch,
  type UpdateStatus,
  type WindowEvent,
  type WindowLayout,
  type WindowsSettingsPage,
  type ModelListDraft,
  WHISPER_MODELS,
  type WhisperModel,
} from "../shared/types";
import { Computer } from "./computer/computer";
import { ScreenRouter } from "./screen";
import { eligible } from "./agent/recovery";
import { AssistantRouter } from "./providers/router";
import type { EngineAttachment } from "./providers/attachments";
import { receiveAttachments } from "./attachments";
import { ATTACHMENTS_ONLY_TEXT, turnTextWithAttachments } from "../shared/attachments";
import { Hands } from "./hands/hands";
import { downloadToPc } from "./hands";
import { HostBrowserTool } from "./browser/browser";
import { guardComputer } from "./secure-form";
import { LocalSecureForms } from "./secure-form-local";
import { HostTasks, type TasksBackend } from "./tasks/tasks";
import type { Credentials } from "./providers/types";
import { SecretStore } from "./auth/secrets";
import type { ISecretStore, SecretsData } from "./auth/types";
import { getChatGPTAccessToken, loginChatGPT, logoutChatGPT, setUrlOpener } from "./auth/oauth-chatgpt";
import type {
  BrainSettingsPatch,
  BrainModel,
  BrainStatus,
  PairCodeResponse,
  ScheduledTask,
  TaskCreate,
  TaskPatch,
  TaskRunsResponse,
  TasksResponse,
} from "../shared/host-protocol";

setUrlOpener((url) => shell.openExternal(url));
import { loginOpenRouter, logoutOpenRouter } from "./auth/oauth-openrouter";
import { modelCatalog } from "./providers/auto-model";
import { listModels } from "./auth/models";
import { SettingsStore } from "./settings";
import { MemoryStore } from "./memory/store";
import { SessionStore } from "./sessions/store";
import { SessionRecorder } from "./sessions/recorder";
import { HostManager } from "./host/manager";
import { HostApiError, HostClient, HostNetworkError } from "./host/client";
import { HOST_APPROVAL_PREFIX, HostAlerts } from "./host/host-alerts";
import { PcTasks, type PcTaskOutcome } from "./host/pc-tasks";
import { VncLauncher, findVncViewer } from "./vnc";
import { Updater } from "./updates";
import { windowsUI } from "./computer/windows-ui";
import { ScreenViewer } from "./screen-viewer";
import { WindowsSpeech } from "./stt/windows";
import { WhisperNative, whisperNativeAvailable, whisperNativeDownloaded } from "./stt/whisper-native";
import { transcribeWithOpenAI } from "./stt/openai";
import { McpManager } from "./mcp/manager";
import { McpHostSync } from "./mcp/host-sync";
import { ExpressionStore } from "./expressions";

import { RendererCamera } from "./camera";

/** Dominios (y sus subdominios) a los que Lemo puede abrir enlaces. */
const OPENABLE_DOMAINS: readonly string[] = [
  "anthropic.com",
  "claude.com",
  "openai.com",
  "chatgpt.com",
  "openrouter.ai",
  "deepseek.com",
  "opencode.ai",
  "google.com",
  "x.ai",
  "ollama.com",
  "app.tavily.com",
];

const HIDE_FALLBACK_MS = 2500;
const IDLE_CHECK_MS = 10_000;
const APPROVAL_TIMEOUT_MS = 5 * 60_000;

/** Páginas de Configuración de Windows que Lemo puede abrir (solo en Windows). */
const WINDOWS_SETTINGS_URIS: Readonly<Record<WindowsSettingsPage, string>> = {
  speech: "ms-settings:speech",
  "privacy-speech": "ms-settings:privacy-speech",
  "privacy-microphone": "ms-settings:privacy-microphone",
};

/** Indicación para el modelo cuando el mensaje llega por voz en una llamada (no se guarda). */
const VOICE_CALL_HINT =
  "(Te lo dije por voz en una llamada: responde como en una conversación hablada, breve y natural, en una a tres frases, sin Markdown, listas, emojis ni enlaces; si hace falta algo largo, resúmelo y ofrece seguir.)";

/** Reconocimiento de voz de Windows: el auxiliar de PowerShell se arranca solo cuando hace falta. */
const windowsSpeech = new WindowsSpeech();
/** ¿Hay una llamada de voz en curso en la ventana? (para end_call). */
let voiceCallActive = false;
const whisperNative = new WhisperNative();

app.setAppUserModelId("co.lemo.app");

let store: SettingsStore;
let secrets: SecretStore;
let memory: MemoryStore;
let skills: SkillLibrary;
let sessions: SessionStore;
let recorder: SessionRecorder;
let hostManager: HostManager;
/** Avisos de Windows y permisos de las conversaciones del portátil (una conexión SSE con el host). */
let hostAlerts: HostAlerts;
/** Formularios seguros de este PC (herramienta secure_form) y su bóveda en memoria. */
let secureForms: LocalSecureForms;
/** Formularios del portátil abiertos en el chat (HostAlerts). */
let hostFormsOpen = 0;
/** Encargos del portátil para este PC (herramienta ask_pc del cerebro). */
let pcTasks: PcTasks | undefined;
/** Mientras se hace un encargo del portátil: su respuesta final o el último error. */
let hostTaskCapture: { text: string; error: string } | null = null;
/** «Tomar el control del portátil»: TigerVNC contra el escritorio del host emparejado. */
let vnc: VncLauncher;
let updater: Updater;
/** Ventana grande con la pantalla del host (se abre desde el chat). */
let screenViewer: ScreenViewer;
/** Cada cuánto se mira si hay una versión nueva (leer un archivo local: barato). */
const UPDATE_CHECK_MS = 30 * 60_000;
let computer: Computer;
/** Pantalla que controla Lemo: este PC o el host emparejado (los motores la usan como IComputer). */
let screenRouter: ScreenRouter;
let assistant: AssistantRouter;
/** Servicios conectados (MCP). */
let mcp: McpManager;
/** Copia de servicios conectados al Lemo Host (tareas programadas). */
let mcpHost: McpHostSync;
/** Expresiones de la cara que crea Lemo (userData/expressions.json). */
let expressions: ExpressionStore;
/** Cámara del PC (herramienta camera): la foto la toma la ventana de Lemo. */
let camera: RendererCamera;
/** Archivos compartidos en el chat durante la sesión de la app (id -> archivo). */
const sharedFiles = new Map<string, SharedFile>();
/** Rutas guardadas en este PC con downloadSharedFile: solo se pueden abrir o mostrar estas. */
const downloadedPaths = new Set<string>();
let win: BrowserWindow | null = null;
/** Esquina superior izquierda del personaje, en DIP de pantalla. */
let charPos: { x: number; y: number } | null = null;
/** Último diseño enviado al renderer. */
let lastLayout: WindowLayout | null = null;
/** Tamaño del chat mientras el usuario lo arrastra (aún sin guardar en Ajustes). */
let liveChatSize: { width: number; height: number } | null = null;
let tray: Tray | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

let visible = false;
let hiding = false;
let lastActivity = Date.now();
let computerActive = false;
/** Devuelve los clics a Lemo poco después de la última acción de mouse/teclado. */
let computerRestoreTimer: ReturnType<typeof setTimeout> | null = null;
const COMPUTER_RESTORE_MS = 700;

/** Fin del uso de mouse/teclado: la ventana vuelve a aceptar clics en sus zonas visibles. */
function endComputerAction(): void {
  if (computerRestoreTimer) {
    clearTimeout(computerRestoreTimer);
    computerRestoreTimer = null;
  }
  if (!computerActive) return;
  computerActive = false;
  if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(overlayRegions.length === 0);
}
let overlayRegions: OverlayRegion[] = [];
let quitting = false;

/** Inicio de sesión OAuth en curso (solo uno a la vez). */
let oauthController: AbortController | null = null;

/** Envío de ajustes al cerebro del host: espera tras el último cambio y último estado del host. */
const BRAIN_SYNC_DEBOUNCE_MS = 2_000;
let brainSyncTimer: ReturnType<typeof setTimeout> | null = null;
let lastHostState: HostStatus["state"] | null = null;

/** Aprobaciones pendientes: id -> resuelve la promesa (true = aprobado). */
const pendingApprovals = new Map<string, (approved: boolean, choice?: number) => void>();

// LEMO_USER_DATA=<carpeta>: datos (ajustes, secretos) en otra carpeta; permite probar junto a otra instancia.
if (process.env.LEMO_USER_DATA) app.setPath("userData", process.env.LEMO_USER_DATA);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showLemo(true));
  // Lemo vive en la bandeja: cerrar todas las ventanas no sale de la app.
  app.on("window-all-closed", () => undefined);
  app
    .whenReady()
    .then(start)
    .catch((err: unknown) => {
      console.error("Lemo no pudo iniciar:", err instanceof Error ? err.message : err);
      app.quit();
    });
}

async function start(): Promise<void> {
  secrets = new SecretStore();
  await secrets.load();
  store = new SettingsStore();
  await store.load(secrets);

  // Las expresiones nuevas llegan al personaje al momento (sin pasar por la grabación de sesiones).
  expressions = new ExpressionStore({
    onChange: (list) => sendToRenderer(IPC.assistantEvent, { type: "expressions", list }),
    onPreview: (name) => sendToRenderer(IPC.assistantEvent, { type: "expression_preview", name }),
  });

  memory = new MemoryStore();
  skills = new SkillLibrary(path.join(app.getPath("userData"), "skills"));
  try {
    await memory.load();
  } catch {
    // No se registra el error: podría contener fragmentos de la memoria. Se sigue sin recuerdos.
    console.error("No pude cargar la memoria; empiezo sin recuerdos.");
  }

  sessions = new SessionStore();
  try {
    await sessions.load();
  } catch {
    // No se registra el error: podría contener fragmentos de conversaciones. Se sigue sin historial.
    console.error("No pude cargar las conversaciones guardadas; empiezo sin historial.");
  }
  recorder = new SessionRecorder(sessions, () => store.get());

  // Lemo Host: sincroniza conversaciones y memoria con el host emparejado (si lo hay).
  hostManager = new HostManager({
    secrets,
    settings: store,
    sessions,
    memory,
    onStatus: (status) => {
      sendToRenderer(IPC.hostStatus, status);
      onHostStatusForBrain(status);
      refreshHostLinks();
      refreshTrayMenu();
    },
  });

  hostAlerts = new HostAlerts({
    getClient: () => hostManager.getClient(),
    enabled: () => store.get().hostAlerts || store.get().acceptHostTasks,
    alerts: () => store.get().hostAlerts,
    onPcEvent: (event) => {
      if (event.type === "pc_request") pcTasks?.onRequest(event);
      else pcTasks?.onCancel(event);
    },
    onConnected: () => pcTasks?.refresh(),
    // Va directo a la ventana: no es una respuesta del asistente, no cuenta como actividad ni pasa por el historial.
    emit: (e) => sendToRenderer(IPC.assistantEvent, e),
    lemoInFront,
    showLemo: () => showLemo(),
    openSession: (sessionId) => {
      showLemo();
      sendWindowEvent({ type: "open_session", sessionId });
    },
    iconPath: appIconPath(),
    onFormsChange: (open) => {
      hostFormsOpen = open;
      refreshFormProtection();
    },
  });

  screenViewer = new ScreenViewer({
    takeControl: async () => {
      await openHostDesktop();
    },
    iconPath: appIconPath(),
  });

  updater = new Updater({
    onChange: (status) => {
      sendWindowEvent({ type: "update_status", status });
      refreshTrayMenu();
    },
    quit: () => quitApp(),
  });

  vnc = new VncLauncher({
    getClient: () => hostManager.getClient(),
    getConfiguredPath: () => store.get().vncViewerPath,
  });

  pcTasks = new PcTasks({
    getClient: () => hostManager.getClient(),
    enabled: () => store.get().acceptHostTasks,
    busy: () => assistant.busy || pendingApprovals.size > 0,
    run: (task) => runHostTask(task),
    stop: () => stopAll(),
    screenshot: () => computer.screenshot(),
  });

  computer = new Computer({
    // Antes de tocar mouse/teclado: los clics y el texto llegan a la app de debajo, nunca a Lemo.
    beforeAction: () => {
      if (computerRestoreTimer) {
        clearTimeout(computerRestoreTimer);
        computerRestoreTimer = null;
      }
      if (computerActive || !win || win.isDestroyed()) return;
      computerActive = true;
      win.setIgnoreMouseEvents(true);
      // Primero blur (con la ventana aún enfocable, para que Chromium se entere de que perdió el
      // foco) y después no enfocable.
      win.blur();
      win.setFocusable(false);
    },
    // Lemo vuelve a aceptar clics poco después de cada acción (no al final de toda la tarea): así se
    // puede pulsar «Permitir» o «Detener» entre acciones. Si llega otra acción antes, sigue bloqueado.
    afterAction: () => {
      if (computerRestoreTimer) clearTimeout(computerRestoreTimer);
      computerRestoreTimer = setTimeout(endComputerAction, COMPUTER_RESTORE_MS);
    },
  });

  // Manos (files y run_command). Siempre piden permiso: requestApproval no depende de requireApproval.
  // hostManager ya existe aquí, así que las lecturas del host se hacen al usarse.
  const hands = new Hands({
    getSettings: () => store.get(),
    requestApproval,
    host: {
      getClient: () => hostManager.getClient(),
      hostName: () => hostManager.hostName(),
    },
    trashLocal: (absPath: string) => shell.trashItem(absPath),
    shareFile: (file: SharedFile) => {
      sharedFiles.set(file.id, file);
      emit({ type: "file_shared", file });
    },
  });

  // Formularios seguros: la tarjeta sale en el chat y los valores se quedan en memoria (el modelo ve
  // marcadores que el navegador y la pantalla sustituyen al escribir).
  secureForms = new LocalSecureForms({
    // Directo a la ventana: no pasa por el historial de conversaciones.
    emit: (e) => sendToRenderer(IPC.assistantEvent, e),
    onChange: (open) => {
      if (open > 0) {
        // Hay que poder escribir en la tarjeta: aunque Lemo acabe de usar el mouse, vuelve a aceptar clics.
        endComputerAction();
        if (!visible) showLemo();
      }
      refreshFormProtection();
    },
    log: (msg) => console.log(msg),
  });

  // Navegador del host (herramienta browser): Firefox propio del Lemo Host emparejado. Como las manos,
  // se consulta al usarse (el host puede emparejarse después).
  const browser = new HostBrowserTool({
    getSettings: () => store.get(),
    host: {
      getClient: () => hostManager.getClient(),
      hostName: () => hostManager.hostName(),
    },
    requestApproval,
    shareFile: (file: SharedFile) => {
      sharedFiles.set(file.id, file);
      emit({ type: "file_shared", file });
    },
    emit,
    vault: secureForms.vault,
  });

  // Pantalla: este PC (computer) o el host emparejado, según settings.screenDefault y cambios con use_screen.
  // Los getters del host son perezosos: hostManager ya existe, y el host puede emparejarse después.
  screenRouter = new ScreenRouter({
    getSettings: () => store.get(),
    local: computer,
    host: {
      getClient: () => hostManager.getClient(),
      hostName: () => hostManager.hostName(),
    },
    emit,
  });

  // Tareas programadas (herramienta scheduled_tasks): viven en el Lemo Host emparejado. Como el navegador,
  // se consultan al usarse (el host puede emparejarse después).
  const tasksBackend: TasksBackend = {
    isAvailable: () => hostManager.getClient() !== null,
    list: () => requireBrainClient().listTasks(),
    create: (req: TaskCreate) => requireBrainClient().createTask(req),
    update: (id: string, patch: TaskPatch) => requireBrainClient().updateTask(id, patch),
    remove: (id: string) => requireBrainClient().deleteTask(id),
    run: (id: string) => requireBrainClient().runTask(id),
  };
  const tasks = new HostTasks(tasksBackend);

  // Servicios conectados (MCP): servidores guardados cifrados en secrets.json. Sus herramientas
  // piden permiso por su cuenta (requestApproval), según lo elegido para cada servicio.
  mcpHost = new McpHostSync({
    mcp: () => mcp,
    client: () => hostManager.getClient(),
    openExternal: (url: string) => shell.openExternal(url),
    clientVersion: app.getVersion(),
  });
  mcp = new McpManager({
    secrets,
    requestApproval,
    openExternal: (url: string) => shell.openExternal(url),
    onChange: (servers) => sendToRenderer(IPC.mcpStatus, servers),
    clientVersion: app.getVersion(),
    hostView: (id) => mcpHost.hostView(id),
  });

  camera = new RendererCamera((id, reason) => {
    if (!win || win.isDestroyed()) return false;
    sendToRenderer(IPC.cameraRequest, { id, reason });
    return true;
  });

  assistant = new AssistantRouter({
    configuredProvider: id => {
      const auth = secrets.authState(id);
      return id === "chatgpt" ? auth.connected && !!auth.planUsage : auth.hasKey;
    },
    modelCatalog: modelCatalog(s => listModels(s.provider, secrets, s)),
    skills,
    history: () => recorder.history(),
    getSummary: () => recorder.lastCheckpoint()?.summary,
    saveCheckpoint: (summary, previous) => recorder.saveCheckpoint(summary, previous),
    getSettings: () => store.get(),
    computer: guardComputer(screenRouter, secureForms.vault),
    windowsUI: process.platform === "win32" ? windowsUI : undefined,
    emit,
    requestApproval,
    getCredentials,
    memory,
    hands,
    browser,
    tasks,
    mcp,
    expressions,
    voiceCall: { active: () => voiceCallActive },
    camera,
    secureForm: secureForms.secureForm,
    getSearchKey: () => secrets.get().searchKeys?.tavily || undefined,
    onWorkingChange: (working: boolean) => {
      if (!working) endComputerAction();
    },
  }, {
    getTranscript: () => recorder.modelTurns(),
    sessionId: () => recorder.currentId,
    recovery: () => {
      try { return recorder.recoverySlot(); } catch { return undefined; }
    },
  });

  configurePermissions();
  registerIpc();
  createWindow();
  createTray();
  setupFace();
  registerHotkeys(store.get());
  hostManager.start();
  refreshHostLinks();
  pcTasks.start();
  mcp.startBackground();
  try {
    const pending=sessions.recovery();
    for (const row of pending.list()) {
      const session=sessions.preview(row.id);
      if (!session || !eligible(row,store.get(),session.messages)) {
        pending.clear(row.id);
        emit({type:"notice",text:"Una tarea pendiente cambió de contexto o caducó. No la ejecuté."});
        continue;
      }
      if (assistant.busy || recorder.currentId) break;
      recorder.open(row.id);
      assistant.resume();
      void assistant.send(row.request,[],row);
      break;
    }
  } catch { emit({type:"notice",text:"No se pudo recuperar el trabajo pendiente de forma segura."}); }
  void repointStartAtLogin();
  setTimeout(() => void updater.check(), 8_000);
  setInterval(() => void updater.check(), UPDATE_CHECK_MS);

  // Al cambiar las pantallas se vuelve a ajustar al personaje a las áreas de trabajo actuales.
  screen.on("display-metrics-changed", (_event, _display, metrics) => {
    applyLayout(charPos ?? defaultCharPos());
    if (metrics.includes("scaleFactor") && win && !win.isDestroyed() && overlayRegions.length > 0) {
      win.setShape(overlayRegions);
    }
  });
  screen.on("display-removed", () => applyLayout(charPos ?? defaultCharPos()));
  screen.on("display-added", () => applyLayout(charPos ?? defaultCharPos()));
  idleTimer = setInterval(checkIdle, IDLE_CHECK_MS);
}

// ---------- Proveedores y credenciales ----------

function parseProviderId(value: unknown): ProviderId {
  const found = PROVIDERS.find((p) => p.id === value);
  if (!found) throw new Error("Proveedor no válido.");
  return found.id;
}

/** Borrador del formulario para listar modelos: solo cadenas http(s) cortas; lo demás se ignora. */
function parseModelListDraft(value: unknown): ModelListDraft {
  if (typeof value !== "object" || value === null) return {};
  const raw = value as Record<string, unknown>;
  const draft: ModelListDraft = {};
  if (typeof raw.baseUrl === "string") {
    const url = raw.baseUrl.trim();
    if (url !== "" && !/^https?:\/\/\S+$/i.test(url)) {
      throw new Error("La URL de la API debe empezar por http:// o https://");
    }
    if (url.length <= 2048) draft.baseUrl = url;
  }
  if (typeof raw.apiKey === "string" && raw.apiKey.length <= 4096) draft.apiKey = raw.apiKey.trim();
  return draft;
}

/** Credenciales para un motor. Lanza Error en español si el proveedor no tiene acceso configurado. */
async function getCredentials(provider: ProviderId): Promise<Credentials> {
  if (provider === "chatgpt") {
    return { accessToken: await getChatGPTAccessToken(secrets) };
  }
  const apiKey = secrets.get().apiKeys[provider]?.trim() ?? "";
  if (provider === "anthropic") {
    // Sin clave, el SDK usa ANTHROPIC_API_KEY o el perfil de `ant auth login`.
    return { apiKey: apiKey || undefined };
  }
  const info = getProvider(provider);
  if (info.auth.includes("none")) return { apiKey: apiKey || undefined };
  if (apiKey !== "") return { apiKey };
  const hint = provider === "openrouter" ? " o conéctate con tu cuenta" : "";
  throw new Error(`Falta la clave de API de ${info.label}. Ábrela en Ajustes (⚙)${hint}.`);
}

/** Ajustes e información de acceso para la UI. Nunca incluye claves ni tokens. */
function toPublic(): PublicSettings {
  const auth = {} as Record<ProviderId, ProviderAuthState>;
  for (const p of PROVIDERS) auth[p.id] = secrets.authState(p.id);
  return { ...store.get(), auth, tavilyKeySaved: Boolean(secrets.get().searchKeys?.tavily) };
}

// ---------- Cerebro del host (Lemo Host) ----------

/** Ajustes del cerebro que se envían al host. Sin secretos. */
function brainSettingsPatch(s: Settings): BrainSettingsPatch {
  const providers: Record<string, { model?: string; baseUrl?: string; vision?: boolean }> = {};
  for (const p of PROVIDERS) {
    const cfg = s.providers[p.id];
    providers[p.id] = { model: cfg.model, baseUrl: cfg.baseUrl, vision: cfg.vision };
  }
  return {
    provider: s.provider,
    providers,
    effort: s.effort,
    memory: s.memory,
    saveHistory: s.saveHistory,
    quotaBackups: s.hostQuotaBackups,
    stepAccess: s.hostStepAccess,
    providerRouting: s.hostProviderRouting,
    autoModel: s.hostAutoModel,
    webSearch: s.webSearch,
    handsTools: s.handsTools,
    handsApprovalHost: s.handsApprovalHost,
    requireApproval: s.requireApproval,
    contextLimit: s.contextLimit,
  };
}

/** Cliente del host emparejado. Lanza Error en español si no hay host. */
function requireBrainClient(): HostClient {
  const client = hostManager.getClient();
  if (!client) throw new Error("Primero empareja un Lemo Host en Ajustes.");
  return client;
}

/** Mensaje de un error para el registro (nunca contiene tokens: los errores del host son textos fijos). */
function logLabel(err: unknown): string {
  return err instanceof Error ? err.message : "error desconocido";
}

/**
 * Envía los ajustes al cerebro del host. Solo con host emparejado y en línea. Si el cerebro ya tiene una
 * IA conectada (ChatGPT o una clave), conserva su proveedor: lo decide la conexión, no el selector de
 * este PC (así un cambio de proveedor aquí no deja el cerebro sin credenciales). Nunca lanza.
 */
async function pushBrainSettings(): Promise<void> {
  try {
    if (hostManager.getStatus().state !== "online") return;
    const client = hostManager.getClient();
    if (!client) return;
    const s = store.get();
    const current = await client.brainStatus();
    const provider = current.configured ? current.provider : s.provider;
    await client.putBrainSettings({ ...brainSettingsPatch(s), provider });
  } catch (err) {
    console.warn("No pude enviar los ajustes del cerebro al host:", logLabel(err));
  }
}

/** Tras un cambio de ajustes, envía al host con 2 s de espera (solo si está emparejado y en línea). */
function scheduleBrainSync(): void {
  if (brainSyncTimer) clearTimeout(brainSyncTimer);
  brainSyncTimer = setTimeout(() => {
    brainSyncTimer = null;
    void pushBrainSettings();
  }, BRAIN_SYNC_DEBOUNCE_MS);
}

/** Al pasar a "en línea" (o al emparejar) se envían los ajustes del cerebro. */
function onHostStatusForBrain(status: HostStatus): void {
  const wasOnline = lastHostState === "online";
  lastHostState = status.state;
  if (status.state === "online" && !wasOnline) void pushBrainSettings();
}

/**
 * Almacén solo en memoria para un inicio de sesión del cerebro: no toca los secretos de este PC.
 * Se siembra con copias de hostId y chatgptClientId para reutilizar el registro con OpenAI.
 */
function memorySecretStore(seed: SecretsData): ISecretStore {
  let data: SecretsData = structuredClone(seed);
  return {
    get: () => structuredClone(data),
    update: async (mutator) => {
      const next = structuredClone(data);
      mutator(next);
      data = next;
    },
    authState: (provider): ProviderAuthState => ({
      hasKey: false,
      keyFromOAuth: false,
      connected: provider === "chatgpt" && data.chatgpt !== undefined,
    }),
  };
}

// ---------- Utilidades de envío al renderer ----------

/** true cuando la página del renderer terminó de cargar y puede recibir mensajes. */
let rendererReady = false;
/** Mensajes enviados antes de que el renderer estuviera listo; se entregan al terminar la carga. */
const pendingToRenderer: Array<[string, unknown]> = [];

function sendToRenderer(channel: string, payload: unknown): void {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  if (wc.isDestroyed()) return;
  // No se usa wc.isLoading(): dentro de did-finish-load aún puede ser true y el mensaje se perdería.
  if (!rendererReady) {
    pendingToRenderer.push([channel, payload]);
    return;
  }
  wc.send(channel, payload);
}

function sendWindowEvent(e: WindowEvent): void {
  sendToRenderer(IPC.windowEvent, e);
}

function emit(e: AssistantEvent): void {
  bumpActivity();
  if (hostTaskCapture) {
    if (e.type === "message_done") hostTaskCapture.text = e.text;
    else if (e.type === "error") hostTaskCapture.error = e.message;
  }
  recorder.onAssistantEvent(e);
  sendToRenderer(IPC.assistantEvent, e);
  forwardToViewer(e);
}

/** La ventana de la pantalla sigue la captura, lo que hace Lemo y si está trabajando. */
function forwardToViewer(e: AssistantEvent): void {
  if (!screenViewer) return;
  switch (e.type) {
    case "remote_screen":
      screenViewer.frame(e.dataUrl, e.hostName, e.width, e.height);
      break;
    case "action":
      screenViewer.status(e.label);
      break;
    case "state":
      screenViewer.busy(e.state !== "idle" && e.state !== "error");
      break;
    case "conversation_reset":
      screenViewer.reset();
      break;
    default:
      break;
  }
}

function emitError(message: string): void {
  emit({ type: "error", message });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Error inesperado.";
}

function bumpActivity(): void {
  lastActivity = Date.now();
}

// ---------- Ventana y visibilidad ----------

/** Posición inicial del personaje: esquina inferior derecha del área de trabajo principal. */
function defaultCharPos(): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: area.x + area.width - LAYOUT.defaultRight - LAYOUT.character,
    y: area.y + area.height - LAYOUT.defaultBottom - LAYOUT.character,
  };
}

/** Limita un valor al rango [min, max]; si el rango está invertido, usa min. */
function clampRange(value: number, min: number, max: number): number {
  return max < min ? min : Math.min(Math.max(value, min), max);
}

/**
 * Calcula dónde van la ventana, el personaje y el panel de chat para una posición deseada del personaje.
 * Solo lee las pantallas; no toca la ventana.
 */
function computeLayout(
  desired: { x: number; y: number },
  keep?: WindowLayout,
): {
  bounds: Electron.Rectangle;
  layout: WindowLayout;
  char: { x: number; y: number };
} {
  const C = LAYOUT.character;
  const M = LAYOUT.margin;

  const display = screen.getDisplayNearestPoint({
    x: Math.round(desired.x + C / 2),
    y: Math.round(desired.y + C / 2),
  });
  const area = display.workArea;
  // Tamaño del chat de Ajustes, recortado para que la ventana quepa en esta pantalla.
  const panel = panelSizeFor(area);
  const { width: W, height: H } = windowSizeFor(panel.width, panel.height);

  // El cuadro del personaje entero debe caber dentro del área de trabajo.
  const cx = Math.round(clampRange(desired.x, area.x, area.x + area.width - C));
  const cy = Math.round(clampRange(desired.y, area.y, area.y + area.height - C));

  if (keep) {
    // Arrastre: la ventana se mueve en bloque (mismo lado del chat, misma posición interna).
    // Puede salirse un poco del área; al soltar se recoloca.
    const kx = cx - keep.charX;
    const ky = cy - keep.charY;
    const kept = windowSizeFor(keep.panelWidth, keep.panelHeight);
    return {
      bounds: { x: kx, y: ky, width: kept.width, height: kept.height },
      layout: { ...keep, windowX: kx, windowY: ky },
      char: { x: cx, y: cy },
    };
  }

  // El chat va debajo si no cabe encima y debajo hay más sitio.
  const need = panel.height + LAYOUT.gap + M;
  const roomAbove = cy - area.y;
  const roomBelow = area.y + area.height - (cy + C);
  const below = roomAbove < need && roomBelow > roomAbove;
  const alignLeft = cx + C / 2 < area.x + area.width / 2;

  // La ventana también queda dentro del área de trabajo.
  const wantX = alignLeft ? cx - M : cx + C + M - W;
  const wantY = below ? cy - M : cy + C + M - H;
  const x = Math.round(clampRange(wantX, area.x, area.x + area.width - W));
  const y = Math.round(clampRange(wantY, area.y, area.y + area.height - H));

  return {
    bounds: { x, y, width: W, height: H },
    layout: { windowX: x, windowY: y, charX: cx - x, charY: cy - y, below, alignLeft, panelWidth: panel.width, panelHeight: panel.height },
    char: { x: cx, y: cy },
  };
}

type ComputedLayout = ReturnType<typeof computeLayout>;

/** Recolocación esperando a que el renderer se oculte (ver WindowEvent "relayout_prepare"). */
let pendingRelayout: { next: ComputedLayout; timer: NodeJS.Timeout } | null = null;
/** Si el renderer no responde a tiempo, se recoloca igualmente. */
const RELAYOUT_TIMEOUT_MS = 200;

function sameLocal(a: WindowLayout, b: WindowLayout): boolean {
  return (
    a.charX === b.charX &&
    a.charY === b.charY &&
    a.below === b.below &&
    a.alignLeft === b.alignLeft &&
    a.panelWidth === b.panelWidth &&
    a.panelHeight === b.panelHeight
  );
}

/** Ancho y alto máximo del chat (Ajustes), sin que la ventana pase del área de trabajo de la pantalla. */
function panelSizeFor(area: Electron.Rectangle): { width: number; height: number } {
  const s = liveChatSize ? { chatWidth: liveChatSize.width, chatHeight: liveChatSize.height } : store.get();
  const M = LAYOUT.margin;
  const fitW = area.width - 2 * M;
  const fitH = area.height - LAYOUT.gap - LAYOUT.character - 2 * M;
  return {
    width: Math.max(CHAT_SIZE_LIMITS.width.min, Math.min(s.chatWidth, fitW)),
    height: Math.max(CHAT_SIZE_LIMITS.height.min, Math.min(s.chatHeight, fitH)),
  };
}

/**
 * Coloca al personaje en esa posición (DIP de pantalla), mueve la ventana si hace falta y avisa al renderer.
 * live = arrastre en curso: la ventana se mueve en bloque. Si la posición interna del personaje
 * cambia, primero se oculta el contenido para que no se vea saltar.
 */
function applyLayout(desired: { x: number; y: number }, live = false, immediate = false): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  const base = pendingRelayout?.next.layout ?? lastLayout;
  const next = computeLayout(desired, live && base ? base : undefined);
  charPos = next.char;

  // Redimensionado del chat en curso: se aplica ya, sin ocultar el contenido en cada paso.
  if (immediate) {
    if (pendingRelayout) {
      clearTimeout(pendingRelayout.timer);
      pendingRelayout = null;
    }
    commitLayout(next);
    return;
  }

  if (pendingRelayout) {
    pendingRelayout.next = next;
    return;
  }
  if (!lastLayout || sameLocal(lastLayout, next.layout) || !rendererReady || !w.isVisible()) {
    commitLayout(next);
    return;
  }
  pendingRelayout = { next, timer: setTimeout(finishRelayout, RELAYOUT_TIMEOUT_MS) };
  sendWindowEvent({ type: "relayout_prepare" });
}

function finishRelayout(): void {
  const pending = pendingRelayout;
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingRelayout = null;
  commitLayout(pending.next);
}

/** Mueve la ventana y envía siempre el evento "layout" (el renderer lo necesita aunque no se mueva). */
function commitLayout({ bounds, layout }: ComputedLayout): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  const b = w.getBounds();
  if (b.x !== bounds.x || b.y !== bounds.y || b.width !== bounds.width || b.height !== bounds.height) {
    const scaleChanged = screen.getDisplayMatching(b).scaleFactor !== screen.getDisplayMatching(bounds).scaleFactor;
    w.setBounds(bounds);
    if (scaleChanged && overlayRegions.length > 0) w.setShape(overlayRegions);
  }
  lastLayout = layout;
  sendWindowEvent({ type: "layout", ...layout });
}

/**
 * Windows 10 2004+: con la protección de contenido la ventana no sale en capturas ni grabaciones
 * (la IA nunca se ve a sí misma). El ajuste showInCaptures la desactiva; LEMO_SHOW_IN_CAPTURES=1 también.
 */
function applyCaptureVisibility(s: Settings): void {
  if (!win || win.isDestroyed()) return;
  win.setContentProtection(!s.showInCaptures && process.env.LEMO_SHOW_IN_CAPTURES !== "1");
}

function createWindow(): void {
  const init = computeLayout(defaultCharPos());
  charPos = init.char;
  lastLayout = init.layout;
  const w = new BrowserWindow({
    x: init.bounds.x,
    y: init.bounds.y,
    width: init.bounds.width,
    height: init.bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    // La ventana es pequeña (solo personaje y chat); no debe superar la pantalla.
    enableLargerThanScreen: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win = w;

  // Debe registrarse antes que cualquier otro did-finish-load: marca el renderer como listo.
  w.webContents.on("did-start-loading", () => {
    device?.stop();
    faceId = 0;
    rendererReady = false;
    setOverlayRegions([]);
  });
  w.webContents.on("did-finish-load", () => {
    rendererReady = true;
    for (const [channel, payload] of pendingToRenderer.splice(0)) w.webContents.send(channel, payload);
  });

  w.setAlwaysOnTop(true, "screen-saver");
  w.setVisibleOnAllWorkspaces(true);
  // Windows 10 2004+: excluye la ventana de las capturas (la IA nunca se ve a sí misma).
  // LEMO_SHOW_IN_CAPTURES=1 la desactiva para depurar con herramientas de captura.
  // El ajuste "showInCaptures" lo cambia; LEMO_SHOW_IN_CAPTURES=1 fuerza mostrarla.
  applyCaptureVisibility(store.get());

  // LEMO_DEBUG=<carpeta>: guarda una imagen de la ventana cada segundo y reenvía la consola del renderer.
  const debugDir = process.env.LEMO_DEBUG;
  if (debugDir) {
    w.webContents.on("console-message", (e) => console.log(`[renderer:${e.level}] ${e.message}`));
    setInterval(() => {
      if (w.isDestroyed() || !w.isVisible()) return;
      w.webContents
        .capturePage()
        .then((img) => fs.writeFileSync(path.join(debugDir, "lemo-window.png"), img.toPNG()))
        .catch(() => undefined);
    }, 1000);
    // LEMO_DEBUG_SETTINGS=1 (o el id de una pestaña, p. ej. connectors): abre los ajustes al arrancar.
    const debugSettings = process.env.LEMO_DEBUG_SETTINGS;
    if (debugSettings) {
      w.webContents.once("did-finish-load", () => {
        const tab = debugSettings === "1" ? undefined : debugSettings;
        setTimeout(() => sendWindowEvent({ type: "open_settings", tab }), 1500);
      });
    }
    // LEMO_DEBUG_POS=<x>,<y>: coloca al personaje en ese punto de pantalla (DIP) al arrancar.
    // Se registra antes que el did-finish-load general, así el layout ya usa esta posición.
    const debugPos = process.env.LEMO_DEBUG_POS?.split(",").map(Number);
    if (debugPos?.length === 2 && debugPos.every(Number.isFinite)) {
      const [px, py] = debugPos;
      w.webContents.once("did-finish-load", () => applyLayout({ x: px, y: py }));
    }
    // LEMO_DEBUG_QUIT=<segundos>: sale de forma normal tras ese tiempo (guarda el estado de Chromium).
    const quitAfter = Number(process.env.LEMO_DEBUG_QUIT);
    if (quitAfter > 0) setTimeout(() => quitApp(), quitAfter * 1000);
    // LEMO_DEBUG_SEND=<texto>: envía ese mensaje al asistente al arrancar (pruebas sin teclado).
    const debugText = process.env.LEMO_DEBUG_SEND;
    if (debugText) {
      w.webContents.once("did-finish-load", () => {
        setTimeout(() => {
          recorder.onUserMessage(debugText);
          void assistant.send(debugText);
        }, 2000);
      });
    }
  }
  // Deja pasar los clics hasta que el renderer envíe la primera región visible.
  w.setIgnoreMouseEvents(true);

  // Al cargar (también tras recargar) el renderer necesita su diseño: ventana y posición del personaje.
  w.webContents.on("did-finish-load", () => applyLayout(charPos ?? defaultCharPos()));

  // Ocultar en vez de cerrar, salvo al salir de la app.
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    finishHide();
  });
  w.on("minimize", () => device?.stop());
  w.on("hide", () => device?.stop());
  w.on("closed", () => {
    win = null;
  });
  w.on("blur", () => w.setFocusable(false));

  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // Al arrancar con Windows, Lemo espera escondido (bandeja y atajo) en vez de aparecer solo.
  w.once("ready-to-show", () => {
    if (!process.argv.includes(AUTOSTART_ARG)) showLemo();
  });
  if (process.argv.includes("--dev")) {
    w.webContents.openDevTools({ mode: "detach" });
  }

  w.loadFile(path.join(__dirname, "index.html")).catch((err: unknown) => {
    console.error("No pude cargar la interfaz:", errorMessage(err));
  });
}

/** Activa el teclado tras un gesto explícito en Lemo o al invocarlo con el atajo. */
function focusLemoForKeyboard(): void {
  const w = win;
  // Sin «|| w.isFocused()»: Electron puede seguir creyendo que tiene el foco cuando Windows ya se lo
  // dio a otra app, y entonces el texto acabaría allí. Enfocar una ventana ya enfocada no hace nada.
  if (!w || w.isDestroyed() || !w.isVisible() || hiding || computerActive) return;
  w.setFocusable(true);
  w.focus();
  if (!w.isFocused()) w.setFocusable(false);
}

// ---------- Actualizaciones ----------

async function installUpdate(): Promise<void> {
  bumpActivity();
  try {
    await updater.install();
  } catch (err) {
    throw new Error(errorMessage(err));
  }
}

/** Desde la bandeja no hay chat que avise: los errores salen en un cuadro de diálogo. */
async function installUpdateFromTray(): Promise<void> {
  try {
    await installUpdate();
  } catch (err) {
    await dialog.showMessageBox({ type: "error", title: "Lemo", message: errorMessage(err) });
  }
}

// ---------- Arranque con Windows ----------

/** Argumento con el que Windows abre Lemo al iniciar sesión (arranca escondido). */
const AUTOSTART_ARG = "--autostart";

/**
 * Ejecutable y argumentos de la entrada de inicio (HKCU\...\Run). Sin empaquetar, Lemo es
 * «electron.exe <carpeta de la app>»; la ruta es absoluta para no depender de la carpeta actual.
 */
function loginItemTarget(): { path: string; args: string[] } {
  return {
    path: process.execPath,
    args: app.isPackaged ? [AUTOSTART_ARG] : [app.getAppPath(), AUTOSTART_ARG],
  };
}

/** Nombre del valor en el registro (sin él, Electron usaría el AppUserModelId). */
const LOGIN_ITEM_NAME = "Lemo";

/** Nuestra entrada de inicio (con el nombre LOGIN_ITEM_NAME), apunte a este ejecutable o no. */
function ownLoginItem(): Electron.LaunchItems | undefined {
  return (app.getLoginItemSettings(loginItemTarget()).launchItems ?? []).find(
    (item) => item.name === LOGIN_ITEM_NAME && item.enabled,
  );
}

function startsAtLogin(): boolean {
  // Solo cuenta si abre ESTE Lemo (p. ej. no la versión de desarrollo cuando se usa la instalada).
  const item = ownLoginItem();
  return !!item && path.resolve(item.path).toLowerCase() === path.resolve(process.execPath).toLowerCase();
}

/**
 * Si «Iniciar con Windows» estaba activado para otra copia de Lemo (p. ej. la de desarrollo antes de
 * instalarlo), se pasa a esta: la que el usuario está usando ahora es la que debe arrancar.
 */
async function repointStartAtLogin(): Promise<void> {
  // Una instancia de prueba (LEMO_USER_DATA) no toca la entrada de inicio real.
  if (!app.isPackaged || process.env.LEMO_USER_DATA || startsAtLogin()) return;
  // Electron solo lista las entradas que abren este ejecutable: la de otra copia se lee del registro.
  if (!(await hasRunEntry())) return;
  try {
    setStartAtLogin(true);
  } catch {
    // Sin cambio: se puede activar a mano en Ajustes.
  }
}

/** ¿Existe el valor LOGIN_ITEM_NAME en HKCU\...\Run (de cualquier copia de Lemo)? */
function hasRunEntry(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", LOGIN_ITEM_NAME],
      { windowsHide: true },
      (err, stdout) => resolve(!err && /REG_SZ/.test(stdout)),
    );
  });
}

function setStartAtLogin(on: boolean): boolean {
  app.setLoginItemSettings({ openAtLogin: on, name: LOGIN_ITEM_NAME, ...loginItemTarget() });
  return startsAtLogin();
}

let device: FaceConnection | undefined;
let faceId = 0;

function setupFace(): void {
  const file = path.join(app.getPath("userData"), "esp-face.bin");
  let locked = false;
  let suspended = false;
  const allowed = () => !locked && !suspended && rendererReady && win && !win.isDestroyed();
  const active = () => allowed() && visible && !hiding && win!.isVisible() && !win!.isMinimized();
  const gesture = (kind: FaceGesture) => {
    if (!allowed()) return;
    const shown = !!active();
    switch (faceAction(kind, shown)) {
      case "ignore": return;
      case "hide": return hideLemo();
      case "toggle_chat": sendWindowEvent({ type: "toggle_chat" }); break;
      case "wake": if (!shown) showLemo(); break;
    }
    bumpActivity();
  };
  const state = () => active() ? faceId : 255;
  const voice = (pressed: boolean, renew: boolean) => {
    if (pressed && !active()) return;
    if (pressed) bumpActivity();
    sendWindowEvent({ type: "push_to_talk", pressed, renew, expires: Date.now()+650 });
  };
  let saved: unknown;
  try {
    if (fs.existsSync(file)) saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
  } catch { console.warn("No se pudo leer la vinculación de ESP-Face."); }
  device = new FaceConnection(loadFaceConfig(saved), config => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Cifrado local no disponible.");
    fs.writeFileSync(file+".tmp", safeStorage.encryptString(JSON.stringify(config)));
    fs.renameSync(file+".tmp", file);
  }, ({ mode, ip, key }) => mode === "ble"
    ? connectBluetooth(key, state, gesture, voice)
    : connectFace(ip, key, state, gesture, voice));
  powerMonitor.on("lock-screen", () => { locked = true; device?.stop(); });
  powerMonitor.on("unlock-screen", () => { locked = false; });
  powerMonitor.on("suspend", () => { suspended = true; device?.stop(); });
  powerMonitor.on("resume", () => { suspended = false; });
  app.once("before-quit", () => device?.close());
  onIpc(IPC.faceState, (state, tone) => {
    if (typeof state === "string" && (tone === null || typeof tone === "string")) faceId = animation(state, tone);
  });
  handleIpc(IPC.faceDevice, command => device!.handle(command));
}

function showLemo(focusInput = false): void {
  if (!win || win.isDestroyed()) return;
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  // El juego puede minimizarse si la ventana flotante le quita el foco al mostrarse.
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.showInactive();
  visible = true;
  hiding = false;
  if (focusInput) focusLemoForKeyboard();
  sendWindowEvent({ type: "appear", focusInput: focusInput && win.isFocused() });
  bumpActivity();
}

function hideLemo(): void {
  if (!visible || hiding) return;
  device?.stop();
  hiding = true;
  sendWindowEvent({ type: "disappear" });
  hideTimer = setTimeout(finishHide, HIDE_FALLBACK_MS);
}

function finishHide(): void {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (win && !win.isDestroyed()) {
    win.hide();
    win.setFocusable(false);
  }
  visible = false;
  hiding = false;
}

function toggleLemo(): void {
  if (visible && !hiding) hideLemo();
  else showLemo(true);
}

function checkIdle(): void {
  const s = store.get();
  if (s.idleMinutes <= 0 || !visible || hiding) return;
  if (assistant.busy || pendingApprovals.size > 0) return;
  if (Date.now() - lastActivity > s.idleMinutes * 60_000) hideLemo();
}

// ---------- Aprobaciones y parada ----------

/** Lemo está visible, sin ocultarse y con el foco: sus permisos no necesitan aviso de Windows. */
function lemoInFront(): boolean {
  return visible && !hiding && !!win && !win.isDestroyed() && win.isFocused();
}

/** Conexión con el host al día: avisos, permisos y encargos del portátil. */
function refreshHostLinks(): void {
  hostAlerts.refresh();
  pcTasks?.refresh();
}

/**
 * Hace en este PC un encargo del portátil (herramienta ask_pc): conversación nueva, el encargo como
 * mensaje del usuario y la respuesta final de vuelta. Nunca lanza.
 */
async function runHostTask(task: string): Promise<PcTaskOutcome> {
  if (assistant.busy) return { ok: false, text: "El Lemo del PC está ocupado con otra tarea. Inténtalo dentro de un rato." };
  showLemo();
  assistant.reset("Encargo del portátil.");
  recorder.onUserMessage(`Encargo del portátil: ${task}`);
  emit({ type: "external_message", text: task, tag: "Encargo del portátil" });
  const outgoing =
    "Encargo del Lemo del portátil. El usuario te lo pidió allí (quizá desde el móvil) y puede no estar delante de este PC; " +
    "los permisos que pidas le llegan al móvil.\n\n" +
    task +
    "\n\nCuando termines, responde con un resumen breve de lo que hiciste y del resultado: esa respuesta es lo que recibe el portátil.";
  const capture = { text: "", error: "" };
  hostTaskCapture = capture;
  try {
    await assistant.send(outgoing, []);
  } catch (err) {
    capture.error = errorMessage(err);
  } finally {
    if (hostTaskCapture === capture) hostTaskCapture = null;
  }
  const text = capture.text.trim();
  if (text) return { ok: true, text };
  return { ok: false, text: capture.error || "El Lemo del PC terminó sin respuesta." };
}

/**
 * Permiso durante un encargo del portátil: se pide allí (sale en el móvil y, con los avisos encendidos,
 * también aquí como tarjeta del portátil). Si el host no responde, undefined: se pide aquí.
 */
async function requestHostTaskApproval(taskId: string, summary: string, opts?: ApprovalOptions): Promise<boolean | undefined> {
  const client = hostManager.getClient();
  if (!client) return undefined;
  const ac = new AbortController();
  const abortOnStop = (): void => ac.abort();
  hostApprovalAborts.add(abortOnStop);
  try {
    const res = await client.pcApproval(
      { id: taskId, summary, ...(opts?.choices ? { choices: opts.choices } : {}), ...(opts?.kind ? { kind: opts.kind } : {}) },
      ac.signal,
    );
    if (!opts?.choices) return res.allow;
    if (!res.allow || res.choice === undefined || !opts.choices[res.choice]) return false;
    opts.select?.(res.choice);
    return true;
  } catch (err) {
    if (ac.signal.aborted) return false;
    // 404: el encargo ya terminó en el portátil. Otro fallo: se pregunta aquí.
    if (err instanceof HostApiError && err.status === 404) return false;
    return undefined;
  } finally {
    hostApprovalAborts.delete(abortOnStop);
  }
}

/** Permisos de encargos que esperan al portátil: se cancelan al detener. */
const hostApprovalAborts = new Set<() => void>();

function requestApproval(summary: string, opts?: ApprovalOptions): Promise<boolean> {
  const taskId = pcTasks?.activeTaskId();
  if (taskId) {
    return requestHostTaskApproval(taskId, summary, opts).then((answer) => answer ?? requestLocalApproval(summary, opts));
  }
  return requestLocalApproval(summary, opts);
}

function requestLocalApproval(summary: string, opts?: ApprovalOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    // Hay que poder pulsar «Permitir»: aunque Lemo acabe de usar el mouse, vuelve a aceptar clics.
    endComputerAction();
    if (!visible) showLemo();
    const id = crypto.randomUUID();
    const finish = (approved: boolean, choice?: number): void => {
      if (!pendingApprovals.delete(id)) return;
      clearTimeout(timer);
      if (!opts?.choices) {
        resolve(approved && choice === undefined);
        return;
      }
      emit({ type: "approval_cancelled", id });
      if (!approved || choice === undefined || !opts.choices[choice]) return resolve(false);
      opts.select?.(choice);
      resolve(true);
    };
    // Un handoff espera a que el usuario haga algo en el host: más tiempo que un permiso normal.
    const timer = setTimeout(
      () => finish(false),
      opts?.choices || opts?.kind === "handoff" ? HANDOFF_APPROVAL_TIMEOUT_MS : APPROVAL_TIMEOUT_MS,
    );
    pendingApprovals.set(id, finish);
    emit({ type: "approval_request", id, summary, choices: opts?.choices, ...(opts?.kind ? { kind: opts.kind } : {}) });
  });
}

/** Con un formulario seguro abierto, la ventana de Lemo no sale en capturas de pantalla ni grabaciones. */
function refreshFormProtection(): void {
  if (!win || win.isDestroyed()) return;
  win.setContentProtection((secureForms?.open ?? 0) + hostFormsOpen > 0);
}

function stopAll(): void {
  assistant.stop();
  secureForms.stop();
  for (const abort of [...hostApprovalAborts]) abort();
  for (const finish of [...pendingApprovals.values()]) finish(false);
}

function newConversation(): void {
  bumpActivity();
  secureForms.reset();
  assistant.reset("Nueva conversación.");
}

// ---------- Conversaciones guardadas ----------

/** Solo se aceptan rutas que downloadSharedFile devolvió en esta sesión. */
function parseDownloadedPath(value: unknown): string {
  if (typeof value !== "string" || !downloadedPaths.has(value)) {
    throw new Error("Ese archivo no se descargó desde Lemo en esta sesión.");
  }
  return value;
}

function parseSessionId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("Id de conversación no válido.");
  return value;
}

function sessionList(): SessionList {
  return { currentId: recorder.currentId, items: sessions.list() };
}

// ---------- Atajos globales ----------

function registerHotkeys(s: Settings): void {
  globalShortcut.unregisterAll();
  registerShortcut(s.hotkey, toggleLemo);
  registerShortcut(s.stopHotkey, () => {
    stopAll();
    sendWindowEvent({ type: "stop" });
  });
}

function registerShortcut(accelerator: string, handler: () => void): void {
  let ok = false;
  try {
    ok = globalShortcut.register(accelerator, handler);
  } catch {
    ok = false;
  }
  if (!ok) emitError(`No pude registrar el atajo ${accelerator}; cámbialo en Ajustes.`);
}

// ---------- Bandeja ----------

function appIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.join(app.getAppPath(), "resources", "icon.png");
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(appIconPath()));
  tray.setToolTip("Lemo");
  tray.on("click", () => toggleLemo());
  refreshTrayMenu();
}

/** Menú de la bandeja. Se rehace al cambiar el emparejamiento (la opción de escritorio depende de él). */
function refreshTrayMenu(): void {
  if (!tray || !hostManager) return;
  const paired = hostManager.getStatus().state !== "unpaired";
  const update = updater?.get();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Mostrar / esconder", click: () => toggleLemo() },
      { label: "Nueva conversación", click: () => newConversation() },
      {
        label: "Ajustes",
        click: () => {
          showLemo();
          sendWindowEvent({ type: "open_settings" });
        },
      },
      {
        label: "Tomar el control del portátil",
        enabled: paired,
        click: () => void openHostDesktopFromTray(),
      },
      ...(update?.state === "available"
        ? [{ label: `Actualizar a la versión ${update.latest ?? ""}`, click: () => void installUpdateFromTray() }]
        : []),
      { type: "separator" },
      { label: "Salir", click: () => quitApp() },
    ]),
  );
}

/** Desde la bandeja no hay ventana de chat que avise: los errores salen en un cuadro de diálogo. */
async function openHostDesktopFromTray(): Promise<void> {
  try {
    await openHostDesktop();
  } catch (err) {
    await dialog.showMessageBox({ type: "error", title: "Lemo", message: errorMessage(err) });
  }
}

/** Abre TigerVNC contra el escritorio del host. Errores en español; "no_viewer" se conserva en el mensaje. */
async function openHostDesktop(): Promise<{ ok: true; alreadyOpen: boolean }> {
  bumpActivity();
  try {
    const { alreadyOpen } = await vnc.open();
    return { ok: true, alreadyOpen };
  } catch (err) {
    throw new Error(errorMessage(err));
  }
}

// ---------- Regiones de la ventana ----------

function isOverlayRegion(value: unknown): value is OverlayRegion {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, width, height } = value as OverlayRegion;
  return [x, y, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= currentWindowSize().width && y + height <= currentWindowSize().height;
}

/** Tamaño de la ventana con la última colocación (el del chat por defecto si aún no hay). */
function currentWindowSize(): { width: number; height: number } {
  return lastLayout ? windowSizeFor(lastLayout.panelWidth, lastLayout.panelHeight) : WINDOW_SIZE;
}

function setOverlayRegions(regions: OverlayRegion[]): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  const wasEmpty = overlayRegions.length === 0;
  overlayRegions = regions;
  const empty = regions.length === 0;
  // Una forma vacía restablecería la ventana rectangular. En su lugar, se ignora el mouse.
  if (!empty) w.setShape(regions);
  if (!computerActive && empty !== wasEmpty) w.setIgnoreMouseEvents(empty);
}

// ---------- IPC ----------

function isLemoSender(sender: WebContents): boolean {
  return win !== null && !win.isDestroyed() && sender.id === win.webContents.id;
}

/** Escucha un canal send() aceptando solo mensajes de la ventana de Lemo. */
function onIpc(channel: string, listener: (...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (isLemoSender(event.sender)) listener(...args);
  });
}

/** Registra un canal invoke() aceptando solo llamadas de la ventana de Lemo. */
function isWhisperModel(value: unknown): value is WhisperModel {
  return typeof value === "string" && Object.hasOwn(WHISPER_MODELS, value);
}

function handleIpc(channel: string, listener: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isLemoSender(event.sender)) throw new Error("Origen no permitido.");
    return listener(...args);
  });
}

/** Solo la ventana de Lemo (no otras páginas ni ventanas) puede usar permisos sensibles. */
function isOwnWebContents(wc: WebContents | null): boolean {
  return wc !== null && isLemoSender(wc);
}

/**
 * Permisos de la sesión por defecto. Solo se conceden el micrófono y la cámara (desde la ventana
 * de Lemo; sin capturar la pantalla por aquí) y escribir en el portapapeles; el resto se deniega.
 */
function configurePermissions(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    let allow = false;
    if (isOwnWebContents(wc)) {
      if (permission === "media") {
        const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
        // Micrófono (dictado, llamadas) o cámara (fotos y la herramienta camera).
        allow = types.length > 0 && types.every((t) => t === "audio" || t === "video");
      } else if (permission === "clipboard-sanitized-write") {
        allow = true;
      }
    }
    callback(allow);
  });
  ses.setPermissionCheckHandler((wc, permission) => {
    if (permission === "media") return isOwnWebContents(wc);
    return true;
  });
}

/** Convierte lo recibido por IPC (ArrayBuffer o Uint8Array) en Buffer. Lanza Error en español si no sirve. */
function toBuffer(data: unknown): Buffer {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("El audio no es válido.");
}

function registerIpc(): void {
  onIpc(IPC.sendMessage, (text, options) => {
    if (typeof text !== "string") return;
    const opts = typeof options === "object" && options !== null ? (options as SendOptions) : {};
    const hasFiles = Array.isArray(opts.attachments) && opts.attachments.length > 0;
    if (text.trim() === "" && !hasFiles) return;
    bumpActivity();
    void (async () => {
      let files: EngineAttachment[] = [];
      if (hasFiles) {
        try {
          files = await receiveAttachments(opts.attachments, path.join(app.getPath("downloads"), "Lemo"));
        } catch (err) {
          emitError(errorMessage(err));
          emit({ type: "message_done", text: "" });
          emit({ type: "state", state: "idle" });
          return;
        }
      }
      const base = text.trim() === "" ? ATTACHMENTS_ONLY_TEXT : text;
      const record = turnTextWithAttachments(text, files);
      // En una llamada el modelo recibe además la indicación de llamada (el historial guarda solo lo dicho).
      const outgoing = opts.voiceCall === true ? `${base}\n\n${VOICE_CALL_HINT}` : base;
      // Lemo está trabajando: el mensaje (escrito o dicho en una llamada) va en cola y le llega en su
      // siguiente paso (el recorder lo guarda entonces, con interjection_read, para que quede en orden).
      if (assistant.interject({ id: typeof opts.id === "string" ? opts.id : "", text: outgoing, record, attachments: files })) {
        return;
      }
      // El historial guarda el texto del usuario y sus adjuntos (recorder).
      recorder.onUserMessage(record);
      await assistant.send(outgoing, files);
    })().catch((err: unknown) => emitError(errorMessage(err)));
  });

  handleIpc(IPC.transcribeOpenAI, async (data) => {
    const wav = toBuffer(data);
    if (wav.byteLength === 0) throw new Error("No hay audio que transcribir.");
    bumpActivity();
    // Se usa la clave de OpenAI aunque el proveedor activo sea otro.
    const apiKey = secrets.get().apiKeys.openai?.trim() ?? "";
    if (apiKey === "") {
      throw new Error(
        "Para usar la transcripción de OpenAI guarda tu clave de API de OpenAI en Ajustes → IA (proveedor OpenAI).",
      );
    }
    return transcribeWithOpenAI(apiKey, wav);
  });

  handleIpc(IPC.whisperNativeStatus, async (model) => {
    if (!isWhisperModel(model)) throw new Error("Modelo de Whisper no válido.");
    const available = whisperNativeAvailable();
    return { available, downloaded: available && (await whisperNativeDownloaded(model)) };
  });
  ipcMain.handle(IPC.whisperNativePrepare, (event, model: unknown) => {
    if (!isLemoSender(event.sender)) throw new Error("Origen no permitido.");
    if (!isWhisperModel(model)) throw new Error("Modelo de Whisper no válido.");
    const sender = event.sender;
    return whisperNative.prepare(model, (p) => { if (!sender.isDestroyed()) sender.send(IPC.whisperNativeProgress, p); });
  });
  handleIpc(IPC.whisperNativeTranscribe, (model, audio) => {
    if (!isWhisperModel(model)) throw new Error("Modelo de Whisper no válido.");
    if (!(audio instanceof ArrayBuffer) && !ArrayBuffer.isView(audio)) throw new Error("Audio no válido.");
    const bytes = audio instanceof ArrayBuffer ? new Uint8Array(audio) : new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength);
    const copy = new Float32Array(Math.floor(bytes.byteLength / 4));
    new Uint8Array(copy.buffer).set(bytes.subarray(0, copy.byteLength));
    return whisperNative.transcribe(model, copy);
  });
  handleIpc(IPC.windowsListen, () => windowsSpeech.listen());
  onIpc(IPC.callState, (active) => {
    voiceCallActive = active === true;
  });
  onIpc(IPC.windowsStopListening, () => windowsSpeech.stop());

  onIpc(IPC.openWindowsSettings, (page) => {
    if (process.platform !== "win32") return;
    if (typeof page !== "string" || !Object.prototype.hasOwnProperty.call(WINDOWS_SETTINGS_URIS, page)) return;
    shell.openExternal(WINDOWS_SETTINGS_URIS[page as WindowsSettingsPage]).catch(() => undefined);
  });

  onIpc(IPC.stop, () => stopAll());
  onIpc(IPC.newConversation, () => newConversation());

  onIpc(IPC.respondApproval, (id, approved, index) => {
    const choice = typeof index === "number" && Number.isInteger(index) ? index : undefined;
    if (typeof id !== "string") return;
    bumpActivity();
    // Los permisos del portátil (prefijo "host:") se responden en el host; el resto, aquí.
    if (id.startsWith(HOST_APPROVAL_PREFIX)) {
      void hostAlerts.respond(id, approved === true, choice);
      return;
    }
    pendingApprovals.get(id)?.(approved === true, choice);
  });

  // Los valores no se registran: solo se validan y van a la bóveda (o al portátil).
  handleIpc(IPC.submitSecureForm, async (id, values) => {
    if (typeof id !== "string") return false;
    bumpActivity();
    if (values !== null && (typeof values !== "object" || Array.isArray(values))) return false;
    const clean = values === null ? null : Object.fromEntries(
      Object.entries(values as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
    if (id.startsWith(HOST_APPROVAL_PREFIX)) return hostAlerts.submitForm(id, clean);
    try {
      return secureForms.submit(id, clean);
    } catch (err) {
      emitError(errorMessage(err));
      return false;
    }
  });

  handleIpc(IPC.getSettings, () => toPublic());

  handleIpc(IPC.saveSettings, (patch) => {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      throw new Error("Ajustes no válidos.");
    }
    // SettingsStore.update valida cada campo y lanza Error en español si alguno no sirve.
    const before = store.get();
    const after = store.update(patch as SettingsPatch);
    if (before.hotkey !== after.hotkey || before.stopHotkey !== after.stopHotkey) {
      registerHotkeys(after);
    }
    if (before.showInCaptures !== after.showInCaptures) applyCaptureVisibility(after);
    // Tamaño del chat: la ventana cambia de tamaño y se recoloca junto al personaje.
    if (before.chatWidth !== after.chatWidth || before.chatHeight !== after.chatHeight) {
      applyLayout(charPos ?? defaultCharPos());
    }
    hostManager.refresh();
    refreshHostLinks();
    scheduleBrainSync();
    return toPublic();
  });

  handleIpc(IPC.setApiKey, async (provider, key) => {
    const id = parseProviderId(provider);
    if (typeof key !== "string") throw new Error("La clave de API debe ser texto.");
    const value = key.trim();
    if (value !== "" && !getProvider(id).auth.includes("apikey")) {
      throw new Error(`${getProvider(id).label} no usa clave de API.`);
    }
    await secrets.update((data) => {
      if (value === "") {
        delete data.apiKeys[id];
        delete data.oauthKeys[id];
      } else {
        data.apiKeys[id] = value;
        data.oauthKeys[id] = false;
      }
    });
    return toPublic();
  });

  handleIpc(IPC.setSearchKey, async (key) => {
    if (typeof key !== "string") throw new Error("La clave de Tavily debe ser texto.");
    const value = key.trim();
    if (value.length > 300) throw new Error("La clave de Tavily es demasiado larga.");
    if (/\s/.test(value)) throw new Error("La clave de Tavily no puede contener espacios.");
    await secrets.update((data) => {
      const keys = { ...data.searchKeys };
      if (value === "") delete keys.tavily;
      else keys.tavily = value;
      // Sin claves de búsqueda no se deja el objeto vacío en secrets.json.
      if (keys.tavily === undefined) delete data.searchKeys;
      else data.searchKeys = keys;
    });
    return toPublic();
  });

  handleIpc(IPC.startOAuth, async (provider) => {
    const id = parseProviderId(provider);
    if (id !== "chatgpt" && id !== "openrouter") {
      throw new Error("Este proveedor no usa inicio de sesión.");
    }
    // Un inicio nuevo cancela el anterior.
    oauthController?.abort();
    const controller = new AbortController();
    oauthController = controller;
    try {
      if (id === "chatgpt") await loginChatGPT(secrets, controller.signal);
      else await loginOpenRouter(secrets, controller.signal);
    } finally {
      if (oauthController === controller) oauthController = null;
    }
    // El login ocurre en el navegador: al volver, Lemo se muestra para continuar.
    if (!visible) showLemo();
    return toPublic();
  });

  onIpc(IPC.cancelOAuth, () => {
    oauthController?.abort();
  });

  handleIpc(IPC.logout, async (provider) => {
    const id = parseProviderId(provider);
    if (id === "chatgpt") await logoutChatGPT(secrets);
    else if (id === "openrouter") await logoutOpenRouter(secrets);
    return toPublic();
  });

  handleIpc(IPC.listModels, (provider, draft) =>
    listModels(parseProviderId(provider), secrets, store.get(), parseModelListDraft(draft)),
  );

  handleIpc(IPC.setSkillLearning, enabled => {
    if (typeof enabled !== "boolean") throw new Error("Preferencia inválida.");
    return skills.setLearning(enabled);
  });
  handleIpc(IPC.previewSkill, name => {
    if (typeof name !== "string") throw new Error("Skill inválida.");
    return skills.preview(name);
  });
  handleIpc(IPC.listSkills, () => skills.list());
  handleIpc(IPC.createSkill, source => {
    if (typeof source !== "string") throw new Error("Skill inválida.");
    return skills.create(source);
  });
  handleIpc(IPC.openSkills, async () => {
    await skills.ensure();
    const error = await shell.openPath(skills.root);
    if (error) throw new Error(error);
  });
  handleIpc(IPC.listMemories, () => memory.list());
  handleIpc(IPC.getExpressions, () => expressions.list());

  handleIpc(IPC.deleteMemory, async (id) => {
    if (typeof id !== "string" || id.trim() === "") throw new Error("Id de recuerdo no válido.");
    await memory.remove(id);
    return memory.list();
  });

  handleIpc(IPC.clearMemories, () => memory.clear());

  handleIpc(IPC.listSessions, () => sessionList());

  handleIpc(IPC.openSession, async (id) => {
    const sid = parseSessionId(id);
    stopAll();
    secureForms.reset();
    await sessions.flush();
    const s = recorder.open(sid);
    assistant.resume();
    bumpActivity();
    return s;
  });

  handleIpc(IPC.deleteSession, async (id) => {
    const sid = parseSessionId(id);
    if (recorder.currentId === sid) {
      stopAll();
      recorder.forget(sid);
      assistant.reset("Nueva conversación.");
    }
    assistant.forgetParked(sid);
    await sessions.remove(sid);
    return sessionList();
  });

  handleIpc(IPC.clearSessions, async () => {
    stopAll();
    assistant.reset("Nueva conversación.");
    assistant.forgetParked();
    await sessions.clear();
  });

  // ---------- Lemo Host ----------

  handleIpc(IPC.pairHost, (address, code) => {
    if (typeof address !== "string" || typeof code !== "string") throw new Error("Datos de emparejamiento no válidos.");
    if (address.length > 300 || code.length > 64) throw new Error("Datos de emparejamiento no válidos.");
    bumpActivity();
    return hostManager.pair(address, code).then((status) => {
      refreshHostLinks();
      return status;
    });
  });

  handleIpc(IPC.unpairHost, () =>
    hostManager.unpair().then((status) => {
      refreshHostLinks();
      return status;
    }),
  );
  handleIpc(IPC.getHostStatus, () => hostManager.getStatus());
  handleIpc(IPC.syncHostNow, () => hostManager.syncNow());

  // Cerebro del host: la IA que usa Lemo Host para el móvil. Las credenciales nunca vuelven a la UI.
  handleIpc(IPC.hostBrainStatus, async (): Promise<BrainStatus | null> => {
    const client = hostManager.getClient();
    if (!client || hostManager.getStatus().state === "offline") return null;
    try {
      return await client.brainStatus();
    } catch (err) {
      if (err instanceof HostNetworkError) return null;
      throw err;
    }
  });

  // Inicio de sesión con ChatGPT para el cerebro: usa su propia sesión (no la de este PC). Comparte el
  // cancelador de OAuth, así que cancelOAuth() también lo corta.
  handleIpc(IPC.hostBrainConnectChatGPT, async (): Promise<BrainStatus> => {
    const client = requireBrainClient();
    bumpActivity();
    const real = secrets.get();
    const seed: SecretsData = { apiKeys: {}, oauthKeys: {} };
    if (real.hostId) seed.hostId = real.hostId;
    if (real.chatgptClientId) seed.chatgptClientId = real.chatgptClientId;
    const temp = memorySecretStore(seed);

    oauthController?.abort();
    const controller = new AbortController();
    oauthController = controller;
    try {
      await loginChatGPT(temp, controller.signal);
    } finally {
      if (oauthController === controller) oauthController = null;
    }

    const tempData = temp.get();
    const session = tempData.chatgpt;
    if (!session) throw new Error("No se completó el inicio de sesión con ChatGPT.");
    // Si este PC no tenía registro con OpenAI (o identificador), se queda con el que se creó aquí.
    await secrets.update((d) => {
      if (!d.chatgptClientId && tempData.chatgptClientId) d.chatgptClientId = tempData.chatgptClientId;
      if (!d.hostId && tempData.hostId) d.hostId = tempData.hostId;
    });

    const status = await client.putBrainCredentials({ provider: "chatgpt", chatgpt: session });
    const provider = status.connectedProviders && status.configured ? status.provider : "chatgpt";
    return client.putBrainSettings({ ...brainSettingsPatch(store.get()), provider });
  });

  // Usa en el cerebro la clave de API que este PC ya tiene para ese proveedor. Solo por petición explícita.
  handleIpc(IPC.hostBrainUseApiKey, async (provider): Promise<BrainStatus> => {
    const id = parseProviderId(provider);
    const apiKey = secrets.get().apiKeys[id]?.trim() ?? "";
    if (apiKey === "") {
      throw new Error(`Este PC no tiene clave de API de ${getProvider(id).label}. Guárdala en Ajustes → IA.`);
    }
    const client = requireBrainClient();
    bumpActivity();
    const settings = store.get();
    const baseUrl = settings.providers[id].baseUrl;
    if (id === "custom" && !baseUrl.trim()) throw new Error("Guarda primero la URL de la API.");
    const status = await client.putBrainCredentials({ provider: id, apiKey,
      ...(id === "custom" || id === "ollama" || id === "basalt" ? { baseUrl } : {}) });
    const active = status.connectedProviders && status.configured ? status.provider : id;
    return client.putBrainSettings({ ...brainSettingsPatch(settings), provider: active });
  });

  handleIpc(IPC.hostBrainDisconnect, (id): Promise<BrainStatus> =>
    requireBrainClient().deleteBrainCredentials(id === undefined ? undefined : parseProviderId(id)));

  handleIpc(IPC.hostBrainModels, async (provider): Promise<BrainModel[]> => {
    bumpActivity();
    return (await requireBrainClient().brainModels(parseProviderId(provider))).models;
  });

  handleIpc(IPC.hostBrainSelect, async (raw): Promise<BrainStatus> => {
    bumpActivity();
    const client = requireBrainClient();
    if (raw === null) return client.selectBrain(null);
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Selección no válida.");
    const { provider, model, effort } = raw as Record<string, unknown>;
    if (typeof model !== "string" || !model.trim() || model.length > 200) throw new Error("Elige un modelo.");
    if (typeof effort !== "string" || effort.length > 20) throw new Error("Razonamiento no válido.");
    return client.selectBrain({ provider: parseProviderId(provider), model: model.trim(), effort });
  });

  // Tareas programadas (pantalla de ajustes). Las guarda y ejecuta el Lemo Host emparejado.
  handleIpc(IPC.tasksList, (): Promise<TasksResponse> => requireBrainClient().listTasks());
  handleIpc(IPC.tasksUpdate, async (id: unknown, patch: unknown): Promise<ScheduledTask> => {
    if (typeof id !== "string" || id === "") throw new Error("Tarea no válida.");
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new Error("Cambios no válidos.");
    const client = requireBrainClient();
    bumpActivity();
    return client.updateTask(id, patch as TaskPatch);
  });
  handleIpc(IPC.tasksDelete, async (id: unknown): Promise<void> => {
    if (typeof id !== "string" || id === "") throw new Error("Tarea no válida.");
    const client = requireBrainClient();
    bumpActivity();
    await client.deleteTask(id);
  });
  handleIpc(IPC.tasksRun, async (id: unknown): Promise<{ sessionId: string }> => {
    if (typeof id !== "string" || id === "") throw new Error("Tarea no válida.");
    const client = requireBrainClient();
    bumpActivity();
    return client.runTask(id);
  });
  handleIpc(IPC.tasksRuns, (id: unknown): Promise<TaskRunsResponse> => {
    if (typeof id !== "string" || id === "") throw new Error("Tarea no válida.");
    return requireBrainClient().taskRuns(id);
  });
  handleIpc(IPC.tasksShot, (id: unknown, runId: unknown, n: unknown): Promise<string> => {
    if (typeof id !== "string" || id === "") throw new Error("Tarea no válida.");
    if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(runId)) throw new Error("Ejecución no válida.");
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw new Error("Captura no válida.");
    return requireBrainClient().taskShot(id, runId, n);
  });

  // Código para emparejar un móvil. Se comprueba la huella fijada antes de mostrarlo.
  handleIpc(IPC.hostPairPhone, async (): Promise<PairCodeResponse> => {
    const client = requireBrainClient();
    const pairing = secrets.get().host;
    if (!pairing) throw new Error("Primero empareja un Lemo Host en Ajustes.");
    bumpActivity();
    const received = Date.now();
    const res = await client.newPairCode();
    const normalize = (value: string): string => value.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
    if (normalize(res.fingerprint256) !== normalize(pairing.fingerprint256)) {
      throw new Error("La huella del host no coincide con la guardada. Vuelve a emparejar este portátil.");
    }
    // expiresAt viene del reloj del host, que puede ir desfasado: la cuenta atrás de la UI usa el
    // reloj de este PC con el tiempo restante (los hosts antiguos no lo envían: 10 minutos).
    const remaining = res.expiresInMs ?? 10 * 60 * 1000;
    return { ...res, expiresAt: received + remaining };
  });

  // Archivos compartidos en el chat: se guardan en este PC con el diálogo del sistema.
  handleIpc(IPC.downloadSharedFile, async (id): Promise<DownloadResult> => {
    const file = typeof id === "string" ? sharedFiles.get(id) : undefined;
    if (!file) throw new Error("Ese archivo ya no está disponible.");
    const options = { defaultPath: path.join(app.getPath("downloads"), file.name) };
    const choice = win && !win.isDestroyed()
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return { saved: false };
    await downloadToPc(file, choice.filePath, { getClient: () => hostManager.getClient() });
    downloadedPaths.add(choice.filePath);
    return { saved: true, path: choice.filePath };
  });
  handleIpc(IPC.openDownloadedFile, async (filePath) => {
    const target = parseDownloadedPath(filePath);
    const error = await shell.openPath(target);
    if (error) throw new Error(`No pude abrir el archivo: ${error}`);
  });
  handleIpc(IPC.showDownloadedFile, (filePath) => {
    shell.showItemInFolder(parseDownloadedPath(filePath));
  });

  // Escritorio remoto (TigerVNC). El túnel va por la conexión fijada de Lemo Host.
  handleIpc(IPC.openHostDesktop, () => openHostDesktop());
  handleIpc(IPC.detectVncViewer, (): string | null => findVncViewer(store.get().vncViewerPath));
  handleIpc(IPC.getStartAtLogin, (): boolean => startsAtLogin());
  handleIpc(IPC.checkForUpdate, (): Promise<UpdateStatus> => updater.check());
  handleIpc(IPC.installUpdate, (): Promise<void> => installUpdate());
  handleIpc(IPC.setStartAtLogin, (on: unknown): boolean => {
    if (typeof on !== "boolean") throw new Error("Valor no válido.");
    return setStartAtLogin(on);
  });
  handleIpc(IPC.pickVncViewer, async (): Promise<PublicSettings | null> => {
    const current = store.get().vncViewerPath;
    const options: OpenDialogOptions = {
      title: "Indica vncviewer.exe de TigerVNC",
      properties: ["openFile"],
      filters: [{ name: "Programa", extensions: ["exe"] }],
      ...(current !== "" ? { defaultPath: path.dirname(current) } : {}),
    };
    const choice = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (choice.canceled || choice.filePaths.length === 0) return null;
    store.update({ vncViewerPath: choice.filePaths[0] });
    return toPublic();
  });
  onIpc(IPC.openScreenViewer, () => screenViewer.open());
  onIpc(IPC.cameraResult, (id, result) => camera.resolve(id, result));
  onIpc(IPC.openTigerVncDownload, () => {
    shell.openExternal("https://tigervnc.org/").catch(() => undefined);
  });

  // Configuración de voz de Windows: ahí se instalan más voces para leer en voz alta.
  onIpc(IPC.openVoiceSettings, () => {
    if (process.platform === "win32") void shell.openExternal("ms-settings:speech");
  });

  onIpc(IPC.openExternal, (url) => {
    if (typeof url !== "string") return;
    const parsed = parseOpenableUrl(url);
    if (!parsed) {
      emitError("No abro ese enlace: solo se permiten páginas https de proveedores conocidos.");
      return;
    }
    shell.openExternal(parsed).catch(() => undefined);
  });

  // Servicios conectados (MCP). Las vistas nunca llevan valores de variables ni cabeceras.
  handleIpc(IPC.mcpList, () => {
    void mcpHost.refresh();
    return mcp.views();
  });
  handleIpc(IPC.mcpSave, async (input) => {
    const views = await mcp.save(input);
    const id = typeof (input as { id?: unknown } | null)?.id === "string" ? (input as { id: string }).id : "";
    if (id) void mcpHost.push(id);
    return views;
  });
  handleIpc(IPC.mcpRemove, async (id) => {
    if (typeof id !== "string") throw new Error("Servicio no válido.");
    const wasOnHost = mcp.config(id)?.onHost === true;
    const views = await mcp.remove(id);
    if (wasOnHost) void mcpHost.forget(id);
    return views;
  });
  handleIpc(IPC.mcpSetEnabled, async (id, enabled) => {
    if (typeof id !== "string" || typeof enabled !== "boolean") throw new Error("Servicio no válido.");
    const views = await mcp.setEnabled(id, enabled);
    void mcpHost.push(id);
    return views;
  });
  handleIpc(IPC.mcpHostEnable, async (id) => {
    if (typeof id !== "string") throw new Error("Servicio no válido.");
    bumpActivity();
    await mcpHost.enable(id);
    return mcp.views();
  });
  handleIpc(IPC.mcpHostDisable, async (id) => {
    if (typeof id !== "string") throw new Error("Servicio no válido.");
    await mcpHost.disable(id);
    return mcp.views();
  });
  handleIpc(IPC.mcpConnect, (id) => {
    if (typeof id !== "string") throw new Error("Servicio no válido.");
    bumpActivity();
    return mcp.connect(id);
  });
  handleIpc(IPC.mcpSignOut, (id) => {
    if (typeof id !== "string") throw new Error("Servicio no válido.");
    return mcp.signOut(id);
  });
  onIpc(IPC.mcpCancelAuth, () => {
    mcp.cancelAuth();
    mcpHost.cancel();
  });

  onIpc(IPC.activity, () => bumpActivity());
  onIpc(IPC.focusForKeyboard, () => focusLemoForKeyboard());

  onIpc(IPC.setOverlayRegions, (value) => {
    if (Array.isArray(value) && value.length <= 3 && value.every(isOverlayRegion)) setOverlayRegions(value);
  });

  // Se recibe en cada pointermove al arrastrar: sin registros ni trabajo extra.
  onIpc(IPC.moveCharacterTo, (x, y, live) => {
    if (typeof x !== "number" || typeof y !== "number") return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    applyLayout({ x, y }, live === true);
  });

  onIpc(IPC.resizeChat, (width, height, done) => {
    if (typeof width !== "number" || typeof height !== "number") return;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    const size = {
      width: Math.round(clampRange(width, CHAT_SIZE_LIMITS.width.min, CHAT_SIZE_LIMITS.width.max)),
      height: Math.round(clampRange(height, CHAT_SIZE_LIMITS.height.min, CHAT_SIZE_LIMITS.height.max)),
    };
    bumpActivity();
    liveChatSize = size;
    applyLayout(charPos ?? defaultCharPos(), false, true);
    if (done !== true) return;
    // Se guarda lo que cabe en esta pantalla (lo que el usuario ve), no lo que pidió al pasarse.
    const fitted = lastLayout ? { width: lastLayout.panelWidth, height: lastLayout.panelHeight } : size;
    liveChatSize = null;
    try {
      store.update({ chatWidth: fitted.width, chatHeight: fitted.height });
    } catch (err) {
      emitError(errorMessage(err));
    }
    applyLayout(charPos ?? defaultCharPos(), false, true);
  });

  onIpc(IPC.relayoutReady, () => finishRelayout());

  onIpc(IPC.hideDone, () => {
    if (hiding) finishHide();
  });
  onIpc(IPC.requestHide, () => hideLemo());
  onIpc(IPC.quit, () => quitApp());
}

/** Devuelve la URL normalizada si es https y su dominio está permitido; si no, null. */
function parseOpenableUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const allowed = OPENABLE_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  return allowed ? parsed.toString() : null;
}

// ---------- Salida ----------

function quitApp(): void {
  if (quitting) return;
  quitting = true;
  if (idleTimer) clearInterval(idleTimer);
  if (brainSyncTimer) clearTimeout(brainSyncTimer);
  hostAlerts.dispose();
  pcTasks?.dispose();
  hostManager.stop();
  // Cierra el servidor local del escritorio remoto; TigerVNC (si está abierto) sigue abierto.
  vnc.dispose();
  screenViewer.dispose();
  globalShortcut.unregisterAll();
  assistant.stop(true);
  // El router libera también el Computer local (computer) que le pasamos.
  screenRouter.dispose();
  windowsSpeech.dispose();
  whisperNative.dispose();
  // Cierra las conexiones MCP y los programas de los servidores locales.
  void mcp.closeAll();
  void sessions.flush().then(() => app.quit());
}
