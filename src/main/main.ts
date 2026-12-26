// Proceso main de Lemo: ventana flotante, bandeja, atajos globales, inactividad y puente IPC.

import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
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
import { connectUsb } from "./esp-usb";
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
  runsAtHome,
  type ApprovalOptions,
  type AssistantEvent,
  type BoardPanelCommand,
  type DownloadResult,
  HANDOFF_APPROVAL_TIMEOUT_MS,
  type HostStatus,
  type OverlayRegion,
  type ProviderAuthState,
  type SharedFile,
  type SharedPreview,
  type OpenedSession,
  type ProviderId,
  type PublicSettings,
  type SendOptions,
  type SessionList,
  type SessionSummary,
  type SessionTurn,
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
import { eligible, type Recovery } from "./agent/recovery";
import { AssistantRouter } from "./providers/router";
import type { EngineAttachment } from "./providers/attachments";
import { receiveAttachments } from "./attachments";
import { ATTACHMENTS_ONLY_TEXT, turnTextWithAttachments } from "../shared/attachments";
import { Hands } from "./hands/hands";
import { downloadToPc } from "./hands";
import { conversationFiles, readPreview } from "./chat-media";
import { ImageOutbox } from "./media/outbox";
import { describeMedia } from "./media/sniff";
import { HostBrowserTool } from "./browser/browser";
import { guardComputer } from "./secure-form";
import { LocalSecureForms } from "./secure-form-local";
import { remoteTasks } from "./tasks/remote";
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
  SessionFileEntry,
} from "../shared/host-protocol";
import { diaryOf, MAX_DIARY_TEXT } from "../shared/diary";
import { botEntries, botIn, botPrompt, isBotId, sameJob, settingsFor, withFaces, type Bot } from "../shared/bots";
import { groupEntries, isGroupId, membersOf, writeSpeaker, type Group } from "../shared/groups";
import { previewOf } from "../shared/session-preview";
import { GroupRound } from "./groups/round";
import { saveGroup, shareGroup, type GroupStore } from "./groups/store";
import { groupPrompt } from "./groups/view";
import { isDay, isSegment, MAIN_ID, MAIN_TITLE, segmentOf, threadOf, threadSummary } from "../shared/main-thread";
import { stripNotes } from "../shared/state-note";

setUrlOpener((url) => shell.openExternal(url));
import { loginOpenRouter, logoutOpenRouter } from "./auth/oauth-openrouter";
import { modelCatalog } from "./providers/auto-model";
import { listModels } from "./auth/models";
import { paceLog, readPace, summarize } from "./agent/pace";
import { SettingsStore } from "./settings";
import { MemoryStore } from "./memory/store";
import { forgetOwn, memoryFor } from "./memory/view";
import { Bots, saveBot, type BotStore } from "./bots";
import { Relay, teamPrompt, type Incoming } from "./relay";
import { searchMemories } from "./memory/tool";
import { newSessionId, SessionStore } from "./sessions/store";
import { sessionTitle } from "./sessions/turns";
import { SessionRecorder } from "./sessions/recorder";
import { LiveView } from "./sessions/live-view";
import { ERRAND_ICON, errandOwner, isErrandId, plainNotice, writeNotice, type ErrandView, type Notice } from "../shared/notices";
import { errandSessionTitle, errandSource, Errands, trackOutcome, type ErrandJob, type ErrandOutcome } from "./errands/errands";
import { Exclusive, exclusiveScreen, exclusiveTool, exclusiveUI, type Take } from "./errands/exclusive";
import { HostManager } from "./host/manager";
import { HostApiError, HostClient, HostNetworkError } from "./host/client";
import { HOST_APPROVAL_PREFIX, HostAlerts } from "./host/host-alerts";
import { PcTasks, type PcTaskOutcome } from "./host/pc-tasks";
import { VncLauncher, findVncViewer } from "./vnc";
import { Updater } from "./updates";
import { windowsUI } from "./computer/windows-ui";
import { ScreenViewer } from "./screen-viewer";
import { Board } from "./board/board";
import { PcEvents } from "./board/pc-events";
import { BoardRules } from "./board/rules";
import { WindowsSpeech } from "./stt/windows";
import { WhisperNative, whisperNativeAvailable, whisperNativeDownloaded } from "./stt/whisper-native";
import { voiceEngine } from "./tts/engine";
import { LocalVoices } from "./tts/voices";
import { parseLocalVoice, type LocalVoice, type SpokenAudio } from "../shared/local-voice";
import { transcribeWithOpenAI } from "./stt/openai";
import { McpManager } from "./mcp/manager";
import { McpHostSync } from "./mcp/host-sync";
import { ExpressionStore } from "./expressions";

import { RendererCamera } from "./camera";
import { VOICE_CALL_HINT } from "./voice-call";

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

/** Reconocimiento de voz de Windows: el auxiliar de PowerShell se arranca solo cuando hace falta. */
const windowsSpeech = new WindowsSpeech();
/** ¿Hay una llamada de voz en curso en la ventana? (para end_call). */
let voiceCallActive = false;
const whisperNative = new WhisperNative();
/** Voces de Lemo (TTS en este equipo), en userData/voces. */
let voices: LocalVoices;

const LEMO_APP_ID = "co.lemo.app";
app.setAppUserModelId(LEMO_APP_ID);

let store: SettingsStore;
let secrets: SecretStore;
let memory: MemoryStore;
let skills: SkillLibrary;
let sessions: SessionStore;
let hostManager: HostManager;
/** Avisos de Windows y permisos de las conversaciones del portátil (una conexión SSE con el host). */
let hostAlerts: HostAlerts;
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
/** Tareas programadas del Lemo Host emparejado. */
let tasksBackend: TasksBackend;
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
/** Imágenes que Lemo mostró en el chat (userData/imagenes-chat); se borran con su conversación. */
let images: ImageOutbox;
const pacePath = (): string => path.join(app.getPath("userData"), "ritmo.jsonl");
let writePace: ReturnType<typeof paceLog>;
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

  voices = new LocalVoices({
    dir: path.join(app.getPath("userData"), "voces"),
    ...voiceEngine(),
    onChange: () => void voices.state().then((state) => sendToRenderer(IPC.localVoicesChanged, state), () => undefined),
  });
  void voices.cleanUp();

  memory = new MemoryStore();
  writePace = paceLog(pacePath());
  skills = new SkillLibrary(path.join(app.getPath("userData"), "skills"));
  try {
    await memory.load();
  } catch {
    // No se registra el error: podría contener fragmentos de la memoria. Se sigue sin recuerdos.
    console.error("No pude cargar la memoria; empiezo sin recuerdos.");
  }

  sessions = new SessionStore();
  let historyRead = false;
  try {
    await sessions.load();
    historyRead = true;
  } catch {
    // No se registra el error: podría contener fragmentos de conversaciones. Se sigue sin historial.
    console.error("No pude cargar las conversaciones guardadas; empiezo sin historial.");
  }
  images = new ImageOutbox(path.join(app.getPath("userData"), "imagenes-chat"));
  sessions.onRemoved((id) => void images.removeSession(id).catch(() => undefined));
  sessions.onSegment((id, removed) => {
    const desk = deskOf(segmentOf(id)!.thread);
    if (!desk) return;
    if (removed) {
      desk.recorder.forgetSegment(id);
      desk.stale = true;
    }
    if (front === desk && desk.recorder.onThread && (removed || !desk.recorder.ownsSegment(id))) sendWindowEvent({ type: "main_changed" });
  });
  sessions.onBots((gone) => {
    for (const id of gone) {
      errands.forget(id);
      relay.forget(id);
      arrivals = arrivals.filter((a) => a.thread !== id);
      void forgetOwn(memory, id).catch(() => console.error("No pude borrar los recuerdos de un bot."));
      for (const desk of [...desks.values()]) {
        if (desk.round) {
          desk.round.forget(id);
          if (desk.round.speaker?.id === id) desk.assistant.stop();
        }
        if (desk.id !== id && desk.bot?.id !== id) continue;
        if (desk.id === id) desk.recorder.diary.cancel();
        leaveDesk(desk);
      }
    }
    for (const desk of desks.values()) {
      const group = desk.group && sessions.groups.get(desk.id);
      if (group && desk.group!.updatedAt !== group.updatedAt) {
        desk.group = group;
        desk.title = group.name;
      }
      const bot = desk.bot && sessions.bots.get(desk.bot.id);
      if (!desk.bot || !bot || desk.bot.updatedAt === bot.updatedAt) continue;
      if (!sameJob(desk.bot, bot)) desk.stale = true;
      desk.bot = bot;
      if (desk.id !== bot.id) continue;
      desk.title = bot.name;
      if (desk === front) sendWindowEvent({ type: "main_changed" });
    }
    // Cambió el grupo o uno de los suyos.
    if (front.group) sendWindowEvent({ type: "main_changed" });
    sendWindowEvent({ type: "bots_changed" });
  });
  // Solo con el historial leído: si no se pudo abrir, no se sabe qué conversaciones existen.
  if (historyRead) void images.prune(sessions.ids()).catch(() => undefined);
  // Restos de una vista previa a medias.
  void fs.promises.rm(path.join(app.getPath("userData"), "vistas-previas"), { recursive: true, force: true }).catch(() => undefined);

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
    onThreadsChanged: () => hostManager.syncSoon(),
    onErrands: (list) => sendToRenderer(IPC.assistantEvent, { type: "errands", list, host: true }),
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
    busy: () => home.assistant.busy || home.approvals.size > 0,
    run: (task) => runHostTask(task),
    stop: () => halt(home),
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

  // Tareas programadas (herramienta scheduled_tasks): viven en el Lemo Host emparejado. Como el navegador,
  // se consultan al usarse (el host puede emparejarse después).
  tasksBackend = remoteTasks({
    isAvailable: () => hostManager.getClient() !== null,
    client: requireBrainClient,
    sync: () => hostManager.syncNow(),
  });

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
    requestApproval: (summary, opts) => requestApproval(home, summary, opts),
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

  setupBoard();

  errands = new Errands({
    work: workErrand,
    tell: (id, text) => desks.get(id)?.assistant.interject({ id: "", text, record: text, attachments: [] }) ?? false,
    halt: (id) => {
      const desk = desks.get(id);
      if (desk) halt(desk);
    },
    room: () => true,
    exists: (id) => desks.has(id) || sessions.has(id),
    saves: () => store.get().saveHistory,
    nameOf: (thread) => sessions.bots.get(thread)?.name,
    refuses: (thread) => relay.refusesErrand(thread),
    launched: (thread, job) => relay.errandLaunched(thread, job),
    deliver: async (id, notice, files, cut) => {
      if (!relay.errandDone(id, notice, files, cut)) await deliver(errandOwner(id), notice, files);
    },
    changed: tellWork,
    load: () => sessions.openWork("encargos"),
    save: (value) => void sessions.saveOpenWork("encargos", value).catch(() => console.error("No pude guardar los encargos.")),
  });
  relay = new Relay({
    bots: () => sessions.bots.list(),
    settings: (thread) => settingsFor(store.get(), sessions.bots.get(thread)),
    free: threadFree,
    work: workMessage,
    halt: (thread) => {
      const desk = deskOf(thread);
      if (desk) halt(desk);
    },
    sent: (thread, notice) => emit({ type: "bot_message", role: "assistant", text: writeNotice(notice) }, deskOf(thread)),
    deliver: (thread, { notice, files }) => void deliver(thread, notice, files),
    finished: (thread, outcome) => answered(thread, outcome.ok ? outcome.reply : (outcome.error ?? outcome.reply)),
    stopErrand: (id) => void errands.stop(id),
    hasErrand: (id) => errands.has(id),
    ask: (thread, summary) => requestLocalApproval(deskOf(thread) ?? home, summary),
    saves: () => store.get().saveHistory,
    changed: tellWork,
    load: () => sessions.openWork("mensajes"),
    save: (value) => void sessions.saveOpenWork("mensajes", value).catch(() => console.error("No pude guardar los mensajes entre bots.")),
  });
  sessions.onRemoved((id) => {
    errands.forget(id);
    relay.lostErrands();
    if (isChat(id)) relay.forget(id);
    arrivals = arrivals.filter((a) => a.notice.sessionId !== id && a.thread !== id);
  });
  home = front = createDesk("", "");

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
  resumeInterrupted();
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
  const providers: NonNullable<BrainSettingsPatch["providers"]> = {};
  for (const p of PROVIDERS) {
    const cfg = s.providers[p.id];
    providers[p.id] = { model: cfg.model, baseUrl: cfg.baseUrl, vision: cfg.vision, subagentModel: cfg.subagentModel ?? "" };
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
    subagents: s.subagents,
    subagentsMax: s.subagentsMax,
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

/** Archivo para el chat: se recuerda por id y, si es de este PC, con su tipo y medidas. */
function shareFile(file: SharedFile, desk: Desk): void {
  const shared = file.machine === "pc" ? { ...file, ...describeMedia(file.path) } : file;
  sharedFiles.set(shared.id, shared);
  emit({ type: "file_shared", file: shared }, desk);
}

/** Lo que pasa en una conversación. La ventana solo recibe lo de la que está delante, y lo que cualquiera le pregunte al usuario. */
function emit(e: AssistantEvent, desk: Desk = home): void {
  desk.live.observe(e);
  desk.recorder.onAssistantEvent(e);
  if (e.type === "file_shared" && store.get().saveHistory && desk.recorder.storageId) {
    // Para que la tarjeta siga ahí al reabrir la conversación. Sin registrar el error: lleva rutas.
    void sessions.addSharedFile(desk.recorder.storageId, e.file, Date.now()).catch(() => console.error("No pude apuntar un archivo del chat."));
  }
  if (desk.outcome) {
    trackOutcome(desk.outcome, e);
    errands.observe(desk.id, e);
  }
  const thread = seatOf(desk);
  if (thread) relay.observe(thread, e);
  if (e.type === "conversation_reset" && desk !== home) e = { ...e, aside: desk.title };
  let asks = false;
  if (e.type === "approval_request" || e.type === "secure_form_request") {
    asks = true;
    errands.asking(desk.id, e.id, true);
    if (thread) relay.asking(thread, e.id, true);
    if (desk !== home) e = { ...e, source: "errand", sessionTitle: desk.title };
  } else if (e.type === "approval_cancelled" || e.type === "secure_form_cancelled") {
    asks = true;
    errands.asking(desk.id, e.id, false);
    if (thread) relay.asking(thread, e.id, false);
  }
  if (desk === home) {
    if (hostTaskCapture) {
      if (e.type === "message_done") hostTaskCapture.text = e.text;
      else if (e.type === "error") hostTaskCapture.error = e.message;
    }
  }
  if (desk === home || asks) tellBoard(e);
  if (desk !== front && !asks) return;
  bumpActivity();
  sendToRenderer(IPC.assistantEvent, e);
  if (desk === front) forwardToViewer(e);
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
  bumpActivity();
  sendToRenderer(IPC.assistantEvent, { type: "error", message });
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
          home.recorder.onUserMessage(debugText);
          void work(home, debugText);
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

// ---------- Placa ESP32: pines, programas y reglas (src/main/board) ----------

let board: Board;
let boardRules: BoardRules;
let boardNews = false;
let characterState = "";

function setupBoard(): void {
  const events = new PcEvents(event => boardRules.windows(event));
  boardRules = new BoardRules({
    file: path.join(app.getPath("userData"), "board-rules.json"),
    board: async command => { await board.send(command); },
    pc: action => {
      switch (action.type) {
        case "notify": {
          const toast = new Notification({ title: "Lemo", body: action.text, icon: nativeImage.createFromPath(appIconPath()) });
          toast.on("click", () => showLemo());
          toast.show();
          return;
        }
        case "open": return openRuleTarget(action.target);
        case "lock": execFile("rundll32.exe", ["user32.dll,LockWorkStation"], { windowsHide: true }, () => undefined); return;
        case "lemo": return askLemoFromRule(action.text);
      }
    },
    events,
    appId: LEMO_APP_ID,
  });
  board = new Board({
    link: () => device?.board(),
    requestApproval: (summary, opts) => requestApproval(home, summary, opts),
    conversation: () => home.recorder.currentId ?? "",
    rules: boardRules,
  });
  for (const [event, name] of [["lock-screen", "lock"], ["unlock-screen", "unlock"], ["suspend", "suspend"], ["resume", "resume"],
    ["on-ac", "plugged"], ["on-battery", "unplugged"]] as const) {
    powerMonitor.on(event as "resume", () => boardRules.happened({ type: "pc", event: name }));
  }
  // Los avisos de los programas de la placa se recogen al enterarse y, por si se reinició, cada 15 s.
  let connected = false;
  let asked = 0;
  setInterval(() => {
    const now = device?.board()?.connected() ?? false;
    const arrived = now && !connected;
    connected = now;
    if (!now || !boardRules.needsBoard || !(boardNews || arrived || Date.now() - asked > 15_000)) return;
    boardNews = false;
    asked = Date.now();
    void board.send({ o: "avisos" }).then(reply => {
      for (const note of Array.isArray(reply.avisos) ? reply.avisos as { n: string; de: string; d?: unknown }[] : []) {
        boardRules.happened({ type: "board", event: note.n, program: note.de, value: note.d });
      }
    }).catch(() => undefined);
  }, 250);
  app.once("before-quit", () => boardRules.close());
  handleIpc(IPC.boardPanel, command => board.panel(command as BoardPanelCommand | undefined));
}

/** Lo que hace Lemo, para las reglas que dependen de él. */
function tellBoard(e: AssistantEvent): void {
  if (!boardRules) return;
  if (e.type === "message_done" && e.text) boardRules.happened({ type: "lemo", state: "done" });
  if (e.type === "approval_request") boardRules.happened({ type: "lemo", state: "approval" });
  if (e.type === "error") boardRules.happened({ type: "lemo", state: "error" });
  if (e.type === "conversation_reset") board.forget();
}

async function openRuleTarget(target: string): Promise<void> {
  if (/^https?:/i.test(target)) return shell.openExternal(target);
  const problem = await shell.openPath(target);
  if (problem) throw new Error(`No pude abrir ${target}.`);
}

/** Encargo de una regla: conversación nueva, como los del portátil. */
async function askLemoFromRule(text: string): Promise<void> {
  if (home.assistant.busy) throw new Error("Lemo estaba ocupado con otra cosa.");
  showLemo();
  show(home);
  home.assistant.reset("Encargo de una regla de la placa.");
  home.recorder.onUserMessage(`Encargo de una regla: ${text}`);
  emit({ type: "external_message", text, tag: "Regla de la placa" });
  void work(home,
    `Encargo de una regla que el usuario creó en su placa ESP32. Puede no estar delante del PC.\n\n${text}`,
  ).catch((err: unknown) => emitError(errorMessage(err)));
}

function setupFace(): void {
  const file = path.join(app.getPath("userData"), "esp-face.bin");
  let locked = false;
  let suspended = false;
  const allowed = () => !locked && !suspended && rendererReady && win && !win.isDestroyed();
  const active = () => allowed() && visible && !hiding && win!.isVisible() && !win!.isMinimized();
  const gesture = (kind: FaceGesture) => {
    boardRules.happened({ type: "board", event: kind === "single" ? "touch" : kind });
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
  const news = () => { boardNews = true; };
  let saved: unknown;
  try {
    if (fs.existsSync(file)) saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
  } catch { console.warn("No se pudo leer la vinculación de ESP-Face."); }
  device = new FaceConnection(loadFaceConfig(saved), config => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Cifrado local no disponible.");
    fs.writeFileSync(file+".tmp", safeStorage.encryptString(JSON.stringify(config)));
    fs.renameSync(file+".tmp", file);
  }, ({ mode, ip, key }) => mode === "usb" ? connectUsb(gesture, voice, undefined, undefined, news)
    : mode === "ble" ? connectBluetooth(key, state, gesture, voice, undefined, undefined, news)
    : connectFace(ip, key, state, gesture, voice, news));
  powerMonitor.on("lock-screen", () => { locked = true; device?.stop(); });
  powerMonitor.on("unlock-screen", () => { locked = false; });
  powerMonitor.on("suspend", () => { suspended = true; device?.stop(); });
  powerMonitor.on("resume", () => { suspended = false; });
  app.once("before-quit", () => device?.close());
  onIpc(IPC.faceState, (state, tone) => {
    if (typeof state === "string" && (tone === null || typeof tone === "string")) faceId = animation(state, tone);
    if (typeof state !== "string" || state === characterState) return;
    characterState = state;
    if (state !== "error") boardRules.happened({ type: "lemo", state });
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
  // Un encargo sigue aunque Lemo se esconda; si necesita algo, vuelve a salir.
  if (home.assistant.busy || working(front) || allDesks().some((d) => d.approvals.size > 0)) return;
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
  if (home.assistant.busy || mainWorking()) return { ok: false, text: "El Lemo del PC está ocupado con otra tarea. Inténtalo dentro de un rato." };
  showLemo();
  show(home);
  home.assistant.reset("Encargo del portátil.");
  home.recorder.onUserMessage(`Encargo del portátil: ${task}`);
  emit({ type: "external_message", text: task, tag: "Encargo del portátil" });
  const outgoing =
    "Encargo del Lemo del portátil. El usuario te lo pidió allí (quizá desde el móvil) y puede no estar delante de este PC; " +
    "los permisos que pidas le llegan al móvil.\n\n" +
    task +
    "\n\nCuando termines, responde con un resumen breve de lo que hiciste y del resultado: esa respuesta es lo que recibe el portátil.";
  const capture = { text: "", error: "" };
  hostTaskCapture = capture;
  try {
    await work(home, outgoing);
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

function requestApproval(desk: Desk, summary: string, opts?: ApprovalOptions): Promise<boolean> {
  const taskId = desk === home ? pcTasks?.activeTaskId() : undefined;
  if (taskId) {
    return requestHostTaskApproval(taskId, summary, opts).then((answer) => answer ?? requestLocalApproval(desk, summary, opts));
  }
  return requestLocalApproval(desk, summary, opts);
}

function requestLocalApproval(desk: Desk, summary: string, opts?: ApprovalOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    // Hay que poder pulsar «Permitir»: aunque Lemo acabe de usar el mouse, vuelve a aceptar clics.
    endComputerAction();
    if (!visible) showLemo();
    const id = crypto.randomUUID();
    const finish = (approved: boolean, choice?: number): void => {
      if (!desk.approvals.delete(id)) return;
      clearTimeout(timer);
      // También si se detuvo o caducó: sin esto la tarjeta se quedaba en el chat pidiendo algo ya cancelado.
      emit({ type: "approval_cancelled", id }, desk);
      if (!opts?.choices) {
        resolve(approved && choice === undefined);
        return;
      }
      if (!approved || choice === undefined || !opts.choices[choice]) return resolve(false);
      opts.select?.(choice);
      resolve(true);
    };
    // Más tiempo si el usuario tiene que hacer algo en el host, o si trabaja sin él: puede no estar mirando.
    const thread = seatOf(desk);
    const timer = setTimeout(
      () => finish(false),
      opts?.choices || opts?.kind === "handoff" || desk.outcome || (thread && relay.unattended(thread)) ? HANDOFF_APPROVAL_TIMEOUT_MS : APPROVAL_TIMEOUT_MS,
    );
    desk.approvals.set(id, finish);
    const who = desk.round?.speaker;
    emit({ type: "approval_request", id, summary: who ? `${who.name}: ${summary}` : summary, choices: opts?.choices, ...(opts?.kind ? { kind: opts.kind } : {}) }, desk);
  });
}

/** Con un formulario seguro abierto, la ventana de Lemo no sale en capturas de pantalla ni grabaciones. */
function refreshFormProtection(): void {
  if (!win || win.isDestroyed()) return;
  win.setContentProtection(hostFormsOpen + allDesks().reduce((n, d) => n + d.forms.open, 0) > 0);
}

/** Detiene lo que hace una conversación y cancela lo que le tenía pedido al usuario. */
function halt(desk: Desk): void {
  const thread = seatOf(desk);
  if (thread) relay.halted(thread);
  desk.round?.stop();
  desk.assistant.stop();
  desk.forms.stop();
  if (desk === home) for (const abort of [...hostApprovalAborts]) abort();
  for (const finish of [...desk.approvals.values()]) finish(false);
}

/** Lo mismo, pero si es un encargo queda apuntado como detenido y así se cuenta en su hilo. */
function stopDesk(desk: Desk): void {
  if (!errands.stop(desk.id)) halt(desk);
}

/** El atajo de detener: también lo que no está a la vista. */
function stopEverything(): void {
  errands.stopAll();
  relay.stopAll();
  for (const desk of allDesks()) halt(desk);
}

function newConversation(): void {
  bumpActivity();
  if (mainWorking()) {
    // La principal sigue con lo suyo, y lo nuevo se abre aparte.
    const desk = createDesk(newSessionId(), "Nueva conversación");
    desks.set(desk.id, desk);
    show(desk);
    desk.assistant.reset("Nueva conversación.");
    return;
  }
  show(home);
  for (const finish of [...home.approvals.values()]) finish(false);
  home.forms.reset();
  home.assistant.reset("Nueva conversación.");
}

// ---------- Mesas: una por conversación abierta ----------

/**
 * Una conversación con todo lo suyo: quien la graba, su motor, sus formularios y lo que tiene pendiente del usuario.
 * La de siempre (home) es donde se habla: la principal u otra. Las demás se abren aparte para que un encargo trabaje sin
 * ocuparla, o para mirar otra conversación sin parar la principal. Cada bot y cada grupo tiene la suya, que sigue abierta al dejar de verse.
 */
interface Desk {
  /** Su conversación. Vacío en la de siempre, que va cambiando. */
  id: string;
  title: string;
  recorder: SessionRecorder;
  assistant: AssistantRouter;
  forms: LocalSecureForms;
  live: LiveView;
  /** Permisos pendientes: id -> responde. */
  approvals: Map<string, (approved: boolean, choice?: number) => void>;
  /** Mientras trabaja en un encargo: cómo va quedando. */
  outcome?: ErrandOutcome;
  /** El bot al que atiende. */
  bot?: Bot;
  /** El grupo al que atiende, su ronda y el bot que habla en ella o que habló el último. */
  group?: Group;
  round?: GroupRound;
  speaker?: Bot;
  /** Los ajustes con los que trabaja: un bot puede tener su propio modelo. */
  settings: () => Settings;
  /** Se borró algo de su hilo o cambió su trabajo, y el motor aún recuerda lo de antes: se rehace con el siguiente mensaje. */
  stale: boolean;
  /** Pregunta en curso de mayShare. */
  sharing?: Promise<boolean>;
}

let home: Desk;
/** La que se ve en el chat. */
let front: Desk;
const desks = new Map<string, Desk>();
let errands: Errands;
/** Quién escribió a quién entre la principal y los bots, y quién espera respuesta. */
let relay: Relay;
/** Pantallas y navegador: solo hay uno de cada para todas. */
const exclusive = new Exclusive();
/** Avisos que esperan a que su hilo esté libre. */
let arrivals: Array<{ thread: string; notice: Notice; files: SharedFile[]; written: () => void }> = [];

const allDesks = (): Desk[] => [home, ...desks.values()];
/** Quién lleva una conversación. undefined si no está abierta; la principal es siempre de la mesa de siempre. */
const deskOf = (id: string): Desk | undefined => (id === MAIN_ID || home?.recorder.currentId === id ? home : desks.get(id));
const isChat = (id: string): boolean => threadOf(id) === undefined;
/** La conversación desde la que se puede escribir a los bots: cualquiera salvo un grupo, que tiene sus turnos, y un encargo. */
const seatOf = (desk: Desk): string | null => (desk.group || isErrandId(desk.id) ? null : desk.recorder.currentId);
/** El hilo sin fin que tiene abierto, si no es una conversación normal. */
const threadIn = (desk: Desk): string | null => (desk.recorder.onThread ? desk.recorder.currentId : null);
/** Lo que está en marcha aparte en este PC: los encargos de cada hilo y lo que un bot hace para otro. */
const openWork = (): ErrandView[] => [...errands.views(), ...relay.views()];
const tellWork = (): void => sendToRenderer(IPC.assistantEvent, { type: "errands", list: openWork(), chat: front?.recorder.currentId });
const botStore: BotStore = { list: () => sessions.bots.list(), write: (bot) => sessions.bots.write(bot) };
const groupStore: GroupStore = { list: () => sessions.groups.list(), bots: () => sessions.bots.list(), write: (group) => sessions.groups.write(group) };
/** Atiende una petición. En un grupo, mientras quede alguien por hablar. */
const working = (desk: Desk): boolean => desk.assistant.busy || !!desk.round?.running;
/** Es la conversación de siempre de un bot o de un grupo: sigue abierta al dejar de verse. */
const stays = (desk: Desk): boolean => !!desk.group || desk.bot?.id === desk.id;

function createDesk(id: string, title: string, bot?: Bot, group?: Group): Desk {
  const say = (e: AssistantEvent): void => (desk.round ? desk.round.hear(e) : emit(e, desk));
  /** Con quién se habla: su trabajo, sus ajustes y su memoria. */
  const self = (): Bot | undefined => desk.speaker ?? desk.bot;
  /** Lo que lee el que habla en un grupo antes de su turno. */
  let heard: SessionTurn[] = [];
  const share = (file: SharedFile): void => shareFile(file, desk);
  const ask = (summary: string, opts?: ApprovalOptions): Promise<boolean> => requestApproval(desk, summary, opts);
  const take: Take = (what) => exclusive.take(what, id, nameOf(desk));
  // Se consulta al usarse: el host puede emparejarse después.
  const host = {
    getClient: () => hostManager.getClient(),
    hostName: () => hostManager.hostName(),
  };
  const getSettings = (): Settings => settingsFor(store.get(), self());
  /** Si no es la suya de siempre, es la de una de sus tareas o encargos. */
  const ownThread = bot?.id === id;
  const recorder = new SessionRecorder(
    sessions, getSettings, ownThread || group ? id : undefined, () => desk.group?.name ?? desk.bot?.name ?? MAIN_TITLE,
    (text) => (group && desk.speaker ? writeSpeaker(desk.speaker, text) : text),
  );

  // Formularios seguros: la tarjeta sale en el chat y los valores se quedan en memoria (el modelo ve
  // marcadores que el navegador y la pantalla sustituyen al escribir).
  const forms = new LocalSecureForms({
    emit: say,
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

  // Manos (files y run_command). Siempre piden permiso: requestApproval no depende de requireApproval.
  const hands = new Hands({
    getSettings,
    requestApproval: ask,
    host,
    trashLocal: (absPath: string) => shell.trashItem(absPath),
    shareFile: share,
  });

  // Navegador del host (herramienta browser): Firefox propio del Lemo Host emparejado.
  const browser = new HostBrowserTool({
    getSettings,
    host,
    requestApproval: ask,
    shareFile: share,
    emit: say,
    vault: forms.vault,
  });

  // Pantalla: este PC (computer) o el host emparejado, según settings.screenDefault y cambios con use_screen.
  const screenRouter = new ScreenRouter({ getSettings, local: computer, host, emit: say });

  const bots = new Bots(botStore, ask, (created) => {
    say({ type: "notice", text: `Bot «${created.name}» creado. Está en la lista de conversaciones, en Bots.` });
  }, (to, text) => relay.send(seatOf(desk), to, text), groupStore, (created) => {
    say({ type: "notice", text: `Grupo «${created.name}» creado. Está en la lista de conversaciones, en Grupos.` });
  });

  const assistant = new AssistantRouter({
    configuredProvider: id => {
      const auth = secrets.authState(id);
      return id === "chatgpt" ? auth.connected && !!auth.planUsage : auth.hasKey;
    },
    modelCatalog: modelCatalog(s => listModels(s.provider, secrets, s)),
    pace: row => { if (store.get().saveHistory) writePace(row); },
    skills,
    history: () => recorder.history(),
    // Un grupo no se resume: cada bot lo lee a su manera (groups/view.ts).
    ...(group ? {} : {
      getSummary: () => recorder.summary(),
      saveCheckpoint: (summary: string, previous?: SessionTurn[]) => recorder.saveCheckpoint(summary, previous),
    }),
    diary: (from, to) => recorder.onThread ? recorder.diary.read(from, to) : "",
    persona: () => {
      if (desk.group) return desk.speaker ? groupPrompt(desk.group, membersOf(desk.group, sessions.bots.list()), desk.speaker) : "";
      const team = isErrandId(id) ? "" : teamPrompt(sessions.bots.list(), bot?.id, !recorder.onThread);
      return bot ? [botPrompt(desk.bot ?? bot, ownThread ? "thread" : isErrandId(id) ? "errand" : "task"), team].filter(Boolean).join("\n\n") : team;
    },
    ...(bot || group ? {} : { otherSessions: () => recorder.otherSessions() }),
    getSettings,
    computer: guardComputer(exclusiveScreen(screenRouter, take), forms.vault),
    windowsUI: process.platform === "win32" ? exclusiveUI(windowsUI, "pc", take) : undefined,
    emit: say,
    requestApproval: ask,
    getCredentials,
    memory: memoryFor(memory, bot || group ? () => self()! : undefined),
    hands,
    // Enseñar en el chat una imagen que el modelo ya recibió.
    showImage: async (image, caption) => {
      share(await images.save(recorder.storageId ?? "", image, { caption, machine: "pc" }));
    },
    browser: exclusiveTool(browser, "browser", take),
    tasks: new HostTasks(tasksBackend, { ...(bot || group ? { self: () => self()! } : {}), bots: () => sessions.bots.list() }),
    mcp: { toolset: (other) => mcp.toolset(other ?? ask) },
    voiceCall: { active: () => voiceCallActive && front === desk },
    // Un encargo no usa la cara ni la cámara de quien está hablando con otro; la placa sigue a la conversación de siempre.
    ...(isErrandId(id) ? {} : { expressions, camera }),
    // En un grupo se llama a los demás con @.
    ...(isErrandId(id) || group ? {} : { bots }),
    ...(id === "" ? { board, errands: errands.in(MAIN_ID, () => home.recorder.currentId === MAIN_ID) } : {}),
    ...(ownThread ? { errands: errands.in(id) } : {}),
    secureForm: forms.secureForm,
    getSearchKey: () => secrets.get().searchKeys?.tavily || undefined,
    onWorkingChange: (working: boolean) => {
      if (!working) endComputerAction();
    },
  }, group ? { getTranscript: () => heard, longThread: () => recorder.onThread, diary: recorder.diary } : {
    getTranscript: () => recorder.modelTurns(),
    turnCount: () => recorder.turnCount(),
    seeded: () => recorder.seeded(),
    news: () => recorder.news(),
    longThread: () => recorder.onThread,
    diary: recorder.diary,
    sessionId: () => recorder.currentId,
    recovery: () => {
      try { return recorder.recoverySlot(); } catch { return undefined; }
    },
  });
  const desk: Desk = { id, title, recorder, assistant, forms, live: new LiveView(), approvals: new Map(), bot, group, settings: getSettings, stale: false };
  if (group) {
    desk.round = new GroupRound({
      group: () => sessions.groups.get(id),
      bots: () => sessions.bots.list(),
      thread: () => recorder.ownThread(),
      settings: (member) => settingsFor(store.get(), member),
      speak: async (member, history, prompt, files) => {
        desk.speaker = member;
        heard = history;
        // Un motor nuevo cada vez: otro bot, otro modelo y otros antecedentes.
        assistant.resume();
        await assistant.send(voiceCallActive && front === desk ? `${prompt}\n\n${VOICE_CALL_HINT}` : prompt, files);
      },
      interject: (item) => assistant.interject(item),
      ask,
      share: () => shareGroup(groupStore, id),
      emit: (e) => emit(e, desk),
    });
  }
  return desk;
}

/** Cómo se la nombra al modelo de otra conversación. */
function nameOf(desk: Desk): string {
  if (desk.group) return `el grupo «${desk.title}»`;
  if (desk !== home) return desk.bot?.id === desk.id ? `el bot «${desk.title}»` : `la conversación «${desk.title}»`;
  return home.recorder.currentId === MAIN_ID ? "la conversación principal" : "la conversación que tiene abierta el usuario";
}

/** Atiende una petición y, al terminar, suelta lo que comparte con las demás. */
async function work(desk: Desk, text: string, files: EngineAttachment[] = [], restored?: Recovery): Promise<void> {
  const thread = seatOf(desk);
  // undefined si lo empezó otro bot: entonces lo cierra quien lo empezó.
  const turn = thread ? relay.begin(thread) : undefined;
  try {
    if (desk.round) await desk.round.run(text, files);
    else await desk.assistant.send(text, files, restored);
  } finally {
    turn?.end();
    if (!working(desk)) {
      exclusive.release(desk.id);
      void writeArrivals();
      errands.pump();
      relay.pump();
    }
  }
}

/** Antes de una petición: si lo guardado cambió por fuera, el motor se rehace. */
function freshen(desk: Desk): void {
  if (!desk.stale || !(desk.recorder.onThread || desk.bot) || working(desk)) return;
  desk.stale = false;
  desk.assistant.resume();
  desk.assistant.forgetParked(desk.recorder.currentId ?? undefined);
}

/** Cambia la conversación que se ve. Las demás siguen como estaban, salvo una abierta aparte que no es de un bot, un grupo ni un encargo en marcha, ni sigue con lo que le contestó un bot. */
function show(desk: Desk): void {
  const left = front;
  if (left === desk) return;
  front = desk;
  screenViewer?.reset();
  if (left !== home && !left.outcome && !stays(left) && !relay.unattended(seatOf(left) ?? "")) closeDesk(left);
  // La de siempre pudo quedar libre para atender lo que le escribieron.
  setImmediate(() => relay.pump());
}

/** Abre aparte una conversación guardada. Antes hay que esperar a sessions.flush(). Lanza Error si no existe. */
function openDesk(id: string): Desk {
  const open = desks.get(id);
  if (open) return open;
  const owner = botIn(id);
  const desk = createDesk(id, "", owner ? sessions.bots.get(owner) : undefined);
  desk.title = desk.recorder.open(id).title;
  desk.assistant.resume();
  desks.set(id, desk);
  return desk;
}

/** La de un bot, abierta en su hilo. Antes hay que esperar a sessions.flush(). Lanza Error si ya no existe. */
function botDesk(id: string): Desk {
  const open = desks.get(id);
  if (open) return open;
  const bot = sessions.bots.get(id);
  if (!bot) throw new Error("Ese bot ya no existe.");
  const desk = createDesk(id, bot.name, bot);
  desk.recorder.openThread();
  desk.assistant.resume();
  desks.set(id, desk);
  return desk;
}

/** La de un grupo. Lo mismo. */
function groupDesk(id: string): Desk {
  const open = desks.get(id);
  if (open) return open;
  const group = sessions.groups.get(id);
  if (!group) throw new Error("Ese grupo ya no existe.");
  const desk = createDesk(id, group.name, undefined, group);
  desk.recorder.openThread();
  desks.set(id, desk);
  return desk;
}

function closeDesk(desk: Desk): void {
  desks.delete(desk.id);
  halt(desk);
  desk.forms.reset();
}

/** Deja una conversación normal que se abrió sola para lo que contestó un bot. */
function dropDesk(desk: Desk): void {
  if (desk === home || desk === front || working(desk) || desks.get(desk.id) !== desk) return;
  desks.delete(desk.id);
  desk.forms.reset();
}

/** Se borró su conversación: si se estaba viendo, vuelve la de siempre. */
function leaveDesk(desk: Desk): void {
  const seen = desk === front;
  if (seen) show(home);
  closeDesk(desk);
  if (seen) sendWindowEvent({ type: "open_session", sessionId: home.recorder.currentId ?? MAIN_ID, quiet: true });
}

/** Contestó mientras se miraba otra conversación. */
function botAnswered(desk: Desk): void {
  if (desk.round) {
    if (desk !== front && desks.has(desk.id) && desk.round.summary) answered(desk.id, desk.round.summary);
    return;
  }
  const last = desk.recorder.current()?.messages.at(-1);
  if (desk !== front && desks.has(desk.id) && last?.role === "assistant") answered(desk.id, last.text);
}

/** Un hilo le contestó al usuario, que puede no estar mirándolo. */
function answered(thread: string, text: string): void {
  const chat = isChat(thread) ? sessions.list().find((s) => s.id === thread) : undefined;
  // Se borró o no se guardó: no hay nada que abrir.
  if (isChat(thread) && !chat && !deskOf(thread)) return;
  const title = chat?.title ?? (thread === MAIN_ID ? "Lemo" : (deskOf(thread)?.title || "Lemo"));
  if (!lemoInFront()) toast(title, plainNotice(stripNotes(text)), () => sendWindowEvent({ type: "open_session", sessionId: thread }));
  else if (seatOf(front) !== thread && threadIn(front) !== thread) {
    if (chat) return sendToRenderer(IPC.assistantEvent, { type: "notice", text: `Lemo ya te contestó en «${title}». Ábrela desde la lista de conversaciones.` });
    const where = thread === MAIN_ID ? "Está en su conversación, la primera de la lista." : "Ábrelo desde la lista de conversaciones.";
    sendToRenderer(IPC.assistantEvent, { type: "notice", text: `«${title}» ya te contestó. ${where}` });
  }
}

/** Lo que se ve al ponerla delante. */
function frontView(): OpenedSession | null {
  const s = front.recorder.current();
  const bots = withFaces(sessions.bots.list());
  return s && { ...s, live: front.live.snapshot(), ...(front === home ? {} : { aside: true, title: front.title }), ...(front.bot ? { bot: bots.find((b) => b.id === front.bot?.id) ?? front.bot } : {}), ...(front.group ? { group: front.group, members: membersOf(front.group, bots) } : {}) };
}

// ---------- Encargos ----------

async function workErrand(job: ErrandJob, request: string): Promise<ErrandOutcome> {
  await sessions.flush();
  const outcome: ErrandOutcome = { ok: true, reply: "" };
  // Lo detuvieron mientras tanto.
  if (!errands.wanted(job.id)) return outcome;
  const bot = sessions.bots.get(errandOwner(job.id));
  const title = errandSessionTitle(job.title, bot?.name);
  let desk = desks.get(job.id);
  if (desk?.assistant.busy) return { ok: false, reply: "", error: "Su conversación está ocupada con otra cosa." };
  if (!desk && sessions.has(job.id)) desk = openDesk(job.id);
  if (!desk) {
    desk = createDesk(job.id, title, bot);
    desks.set(job.id, desk);
  }
  desk.outcome = outcome;
  desk.recorder.onUserMessage(request, { id: job.id, title });
  emit({ type: "external_message", text: request, tag: `Desde ${errandSource(bot?.name)}` }, desk);
  return finishErrand(desk, outcome, work(desk, request));
}

async function finishErrand(desk: Desk, outcome: ErrandOutcome, done: Promise<void>): Promise<ErrandOutcome> {
  try {
    await done;
  } finally {
    desk.outcome = undefined;
    if (desk !== front) closeDesk(desk);
  }
  return outcome;
}

/** Una conversación está atendiendo una petición. */
function threadWorking(thread: string): boolean {
  const desk = deskOf(thread);
  return !!desk && desk.recorder.currentId === thread && working(desk);
}

/** La mesa de siempre no puede dejar la principal: trabaja en ella o espera a algún bot para seguir. */
function mainWorking(): boolean {
  return home.recorder.currentId === MAIN_ID && (home.assistant.busy || relay.waitsIn(MAIN_ID));
}

/** Escribe un aviso en un hilo en cuanto esté libre, esté abierto o no. Resuelve cuando ya está escrito. */
function deliver(thread: string, notice: Notice, files: SharedFile[]): Promise<void> {
  return new Promise((written) => {
    arrivals.push({ thread, notice, files, written });
    void writeArrivals();
  });
}

async function writeArrivals(): Promise<void> {
  if (arrivals.length === 0) return;
  await sessions.flush();
  // Si no se escriben ahora, se vuelve a intentar al terminar la petición o al abrir Lemo.
  if (quitting) return;
  for (const thread of new Set(arrivals.map((a) => a.thread))) if (!threadWorking(thread)) writeIn(thread);
}

/** Los avisos que esperaban a ese hilo, que tiene que estar libre. Antes hay que esperar a sessions.flush(). */
function writeIn(thread: string): void {
  const arrived = arrivals.filter((a) => a.thread === thread);
  if (arrived.length === 0) return;
  arrivals = arrivals.filter((a) => a.thread !== thread);
  if (isChat(thread)) return writeInChat(thread, arrived);
  if (thread !== MAIN_ID && !sessions.bots.get(thread)) return;
  const desk = thread === MAIN_ID ? home : botDesk(thread);
  const seen = threadIn(front) === thread;
  for (const { notice, files, written } of arrived) {
    const { segment, at } = desk.recorder.addNotice(notice);
    keepFiles(segment, files, at);
    written();
    if (notice.kind !== "errand" || notice.end === "stopped") continue;
    if (!lemoInFront()) toast([desk.bot?.name, `${ERRAND_ICON} ${notice.title}`].filter(Boolean).join(" · "), plainNotice(notice.text), () => sendWindowEvent({ type: "open_session", sessionId: thread }));
    else if (!seen && front.id !== notice.sessionId) {
      sendToRenderer(IPC.assistantEvent, { type: "notice", text: `Terminó el encargo «${notice.title}». El resultado está en ${errandSource(desk.bot?.name)}.` });
    }
  }
  if (seen) sendWindowEvent({ type: "main_changed" });
}

/** Lo mismo en un chat normal, que se abre aparte un momento si hace falta. */
function writeInChat(id: string, arrived: typeof arrivals): void {
  // Pudo borrarse mientras tanto.
  const open = deskOf(id);
  const desk = open ?? (sessions.has(id) ? openDesk(id) : undefined);
  if (!desk) return;
  for (const { notice, files, written } of arrived) {
    emit({ type: "bot_message", role: "assistant", text: writeNotice(notice) }, desk);
    keepFiles(desk.recorder.storageId, files, Date.now());
    written();
  }
  if (!open) dropDesk(desk);
}

/** Archivos que se hicieron en otra conversación, para abrirlos también desde el mensaje que habla de ellos. */
function keepFiles(segment: string | null, files: readonly SharedFile[], at: number): void {
  if (!segment || !store.get().saveHistory) return;
  for (const file of files) void sessions.addSharedFile(segment, file, at).catch(() => console.error("No pude apuntar un archivo del chat."));
}

// ---------- Mensajes entre bots ----------

/** ¿Puede empezar ahora con lo que le escribió otro bot? */
function threadFree(thread: string): boolean {
  if (quitting) return false;
  if (thread !== MAIN_ID || home.recorder.currentId === MAIN_ID) return !threadWorking(thread);
  // La mesa de siempre está en otra conversación: se lleva a la principal solo si nadie la mira ni la necesita.
  return front !== home && !home.assistant.busy && home.approvals.size === 0 && store.get().saveHistory;
}

/** Trabaja en un hilo con lo que le escribió otro bot (ver RelayDeps.work). */
async function workMessage(thread: string, { notice, files, prompt }: Incoming, begin: () => boolean): Promise<string | undefined> {
  await sessions.flush();
  if (!threadFree(thread)) return undefined;
  if (isChat(thread)) return workInChat(thread, { notice, files, prompt }, begin);
  if (thread !== MAIN_ID && !sessions.bots.get(thread)) return "Ese bot ya no existe.";
  if (thread === MAIN_ID && home.recorder.currentId !== MAIN_ID) {
    home.forms.reset();
    enterMain();
  }
  const desk = thread === MAIN_ID ? home : botDesk(thread);
  if (!(await mayShare(desk))) return "El usuario no quiso que esta conversación saliera de sus equipos.";
  if (threadIn(desk) !== thread || desk.assistant.busy || !begin()) return undefined;
  freshen(desk);
  writeIn(thread);
  await takeMessage(desk, { notice, files, prompt });
  return undefined;
}

/** Un chat normal sigue con lo que le contestó un bot, aunque el usuario ya esté en otra conversación. */
async function workInChat(id: string, incoming: Incoming, begin: () => boolean): Promise<string | undefined> {
  if (!deskOf(id) && !sessions.has(id)) return "Esa conversación ya no existe.";
  const desk = deskOf(id) ?? openDesk(id);
  try {
    if (!begin()) return undefined;
    writeIn(id);
    await takeMessage(desk, incoming);
    return undefined;
  } finally {
    dropDesk(desk);
  }
}

/** Lo que escribió otro bot entra como una petición. */
async function takeMessage(desk: Desk, { notice, files, prompt }: Incoming): Promise<void> {
  const text = writeNotice(notice);
  desk.recorder.onUserMessage(text);
  keepFiles(desk.recorder.storageId, files, Date.now());
  emit({ type: "bot_message", role: "user", text }, desk);
  await work(desk, desk.recorder.outgoing(prompt));
}

/** Avisos abiertos. Sin guardar la referencia, Electron los recoge y dejan de llegar sus clics. */
const toasts = new Set<Notification>();

function toast(title: string, body: string, open: () => void): void {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title, body: body.replace(/\s+/g, " ").slice(0, 250), icon: nativeImage.createFromPath(appIconPath()) });
  toasts.add(note);
  note.on("click", () => {
    toasts.delete(note);
    showLemo();
    open();
  });
  note.on("close", () => toasts.delete(note));
  note.show();
}

/** Retoma lo que se quedó a medias al cerrarse Lemo: la principal, los encargos y, si no hay otra abierta, una conversación. */
function resumeInterrupted(): void {
  let rows: Recovery[] = [];
  let clear: (id: string) => void = () => undefined;
  try {
    const pending = sessions.recovery();
    rows = pending.list();
    clear = (id) => pending.clear(id);
  } catch {
    emit({ type: "notice", text: "No se pudo recuperar el trabajo pendiente de forma segura." });
  }
  const ready = (row: Recovery): boolean => {
    try {
      const desk = deskOf(row.id);
      const messages = threadOf(row.id) === row.id ? desk?.recorder.threadView().messages : sessions.preview(row.id)?.messages;
      if (messages && eligible(row, desk?.settings() ?? settingsFor(store.get(), sessions.bots.get(botIn(row.id) ?? "")), messages)) return true;
    } catch { /* No se pudo leer: tampoco se retoma. */ }
    clear(row.id);
    return false;
  };
  /** El turno que se quedó a medias en un hilo. false si ya no se puede. */
  const again = (row: Recovery | undefined): boolean => {
    if (!row) return false;
    const desk = row.id === MAIN_ID ? home : sessions.bots.get(row.id) && botDesk(row.id);
    if (!desk) clear(row.id);
    if (!desk || desk.assistant.busy || !ready(row)) return false;
    if (row.id === MAIN_ID) enterMain();
    void work(desk, row.request, [], row);
    return true;
  };
  relay.restore((thread) => again(rows.find((r) => r.id === thread)));
  for (const row of rows) if (isBotId(row.id)) again(row);
  for (const row of [...rows].sort((a, b) => Number(b.id === MAIN_ID) - Number(a.id === MAIN_ID))) {
    if (isErrandId(row.id) || isBotId(row.id)) continue;
    if (home.assistant.busy || home.recorder.currentId) break;
    if (!ready(row)) {
      emit({ type: "notice", text: "Una tarea pendiente cambió de contexto o caducó. No la ejecuté." });
      continue;
    }
    if (row.id === MAIN_ID) home.recorder.openThread();
    else home.recorder.open(row.id);
    home.assistant.resume();
    void work(home, row.request, [], row);
  }
  errands.restore((id) => {
    const row = rows.find((r) => r.id === id);
    if (!row || !ready(row)) return undefined;
    return () => {
      const desk = openDesk(id);
      const outcome: ErrandOutcome = { ok: true, reply: "" };
      desk.outcome = outcome;
      return finishErrand(desk, outcome, work(desk, row.request, [], row));
    };
  });
  relay.lostErrands(true);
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

/** La principal va siempre la primera, como una sola conversación. */
function sessionList(): SessionList {
  const items = sessions.list();
  const segments = (thread: string) => items.filter((s) => segmentOf(s.id)?.thread === thread);
  const withPreview = (s: SessionSummary): SessionSummary => {
    const last = segments(s.id).reduce<SessionSummary | undefined>((a, b) => (a && a.updatedAt >= b.updatedAt ? a : b), undefined);
    const preview = last && previewOf(sessions.get(last.id, 1)?.messages.at(-1));
    return preview === undefined ? s : { ...s, preview };
  };
  const threadOfOne = ({ id, name }: { id: string; name: string }) => {
    const summary = threadSummary(segments(id), id, name);
    return summary && withPreview(summary);
  };
  return {
    currentId: front.recorder.currentId,
    items: [withPreview(home.recorder.threadSummary(items)), ...items.filter((s) => !isSegment(s.id))],
    bots: botEntries(sessions.bots.list(), threadOfOne, store.get().provider),
    groups: groupEntries(sessions.groups.list(), threadOfOne, store.get().provider),
  };
}

/** La mesa de siempre pasa a la principal. Antes hay que esperar a sessions.flush(). */
function enterMain(): void {
  home.recorder.openThread();
  home.assistant.resume();
  home.live.clear();
}

/** Abre la principal como conversación en curso. */
async function openMain(): Promise<OpenedSession> {
  await sessions.flush();
  enterMain();
  bumpActivity();
  // Algún bot pudo contestar mientras había otra abierta.
  setImmediate(() => relay.pump());
  return home.recorder.threadView();
}

async function openSession(sid: string): Promise<OpenedSession> {
  // Un aviso puede traer el id de un tramo: se abre el hilo.
  const id = threadOf(sid) ?? sid;
  bumpActivity();
  // Ya está abierta: se ve tal como va, sin parar nada.
  if (home.recorder.currentId === id && (id === MAIN_ID || front !== home)) {
    show(home);
    return frontView()!;
  }
  await sessions.flush();
  if (isBotId(id)) {
    show(botDesk(id));
    return frontView()!;
  }
  if (isGroupId(id)) {
    show(groupDesk(id));
    return frontView()!;
  }
  if (id !== MAIN_ID && (isErrandId(id) || botIn(id) || desks.has(id) || mainWorking())) {
    show(openDesk(id));
    return frontView()!;
  }
  halt(home);
  home.forms.reset();
  show(home);
  if (id === MAIN_ID) return openMain();
  home.recorder.open(id);
  home.assistant.resume();
  home.live.clear();
  return frontView()!;
}

/** Archivos que se compartieron en esos tramos o en esa conversación. Se registran para verlos y descargarlos por id. */
async function filesOf(ids: readonly string[]): Promise<SessionFileEntry[]> {
  const lists = await Promise.all(ids.map(async (id) => conversationFiles(id, await sessions.sharedFiles(id), home.recorder.ownsSegment(id) ? null : hostManager.getClient())));
  const files = lists.flat().sort((a, b) => a.at - b.at);
  for (const { file } of files) sharedFiles.set(file.id, file);
  return files;
}

/** El hilo sin fin que se ve o, si se mira otra conversación, la principal. */
function threadDesk(): Desk {
  return front.recorder.onThread ? front : home;
}

/**
 * Si en un hilo sin fin se habló con un modelo de casa y ahora hay uno en la nube, se pregunta antes de
 * mandarle lo anterior. Solo una vez: tras el primer mensaje, lo último del hilo ya es de la nube.
 */
function mayShare(desk: Desk): Promise<boolean> {
  if (desk.sharing) return desk.sharing;
  // En un grupo depende de a quién le toque (groups/round.ts).
  if (desk.group) return Promise.resolve(true);
  if (!desk.recorder.onThread || desk.assistant.busy) return Promise.resolve(true);
  const settings = desk.settings();
  const last = desk.recorder.threadSummary();
  const local = (id: ProviderId) => runsAtHome(id, settings.providers[id].baseUrl);
  if (last.messageCount === 0 || !local(last.provider) || local(settings.provider)) return Promise.resolve(true);
  const label = getProvider(settings.provider).label;
  desk.sharing = requestLocalApproval(
    desk,
    `Hasta ahora esta conversación se quedaba en tus equipos. Si sigues con ${label}, le mando el resumen y los últimos mensajes.`,
  ).finally(() => (desk.sharing = undefined));
  return desk.sharing;
}

// ---------- Atajos globales ----------

function registerHotkeys(s: Settings): void {
  globalShortcut.unregisterAll();
  registerShortcut(s.hotkey, toggleLemo);
  registerShortcut(s.stopHotkey, () => {
    stopEverything();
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
    const desk = front;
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
          emit({ type: "message_done", text: "" }, desk);
          emit({ type: "state", state: "idle" }, desk);
          return;
        }
      }
      const base = text.trim() === "" ? ATTACHMENTS_ONLY_TEXT : text;
      const record = turnTextWithAttachments(text, files);
      // En una llamada el modelo recibe además la indicación de llamada (el historial guarda solo lo dicho).
      const outgoing = opts.voiceCall === true ? `${base}\n\n${VOICE_CALL_HINT}` : base;
      // Lemo está trabajando: el mensaje (escrito o dicho en una llamada) va en cola y le llega en su
      // siguiente paso (el recorder lo guarda entonces, con interjection_read, para que quede en orden).
      if (!(await mayShare(desk))) {
        emit({ type: "notice", text: "No lo envié. Puedes volver al modelo local o empezar una conversación nueva." }, desk);
        emit({ type: "message_done", text: "" }, desk);
        emit({ type: "state", state: "idle" }, desk);
        return;
      }
      const id = typeof opts.id === "string" ? opts.id : "";
      const item = { id, text: outgoing, record, attachments: files };
      if (desk.round?.running) {
        if (id) desk.live.queue(id, record);
        desk.round.say(item);
        return;
      }
      if (!desk.round && desk.assistant.interject(item)) {
        const thread = seatOf(desk);
        if (thread) relay.said(thread);
        if (id) desk.live.queue(id, record);
        return;
      }
      freshen(desk);
      // El historial guarda el texto del usuario y sus adjuntos (recorder).
      desk.recorder.onUserMessage(record, desk === home || desk.bot || desk.group ? undefined : { id: desk.id, title: sessionTitle(record) });
      await work(desk, desk.round ? text : desk.recorder.outgoing(outgoing), files);
      if (stays(desk)) botAnswered(desk);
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

  onIpc(IPC.stop, () => stopDesk(front));
  onIpc(IPC.stopErrand, (id, onHost) => {
    if (typeof id !== "string") return;
    bumpActivity();
    if (onHost !== true) errands.stop(id) || relay.stop(id);
    else void hostManager.getClient()?.stopAgent(id).catch((err: unknown) => emitError(errorMessage(err)));
  });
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
    for (const desk of allDesks()) desk.approvals.get(id)?.(approved === true, choice);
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
      return allDesks().some((desk) => desk.forms.submit(id, clean));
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

  handleIpc(IPC.paceSummary, async () => summarize(await readPace(pacePath()), Date.now() - 7 * 86_400_000) ?? null);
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
  handleIpc(IPC.searchMemories, (query) => {
    if (typeof query !== "string") throw new Error("Búsqueda no válida.");
    return searchMemories(memory.list(), query.slice(0, 500), null, 30);
  });
  handleIpc(IPC.getExpressions, () => expressions.list());

  handleIpc(IPC.deleteMemory, async (id) => {
    if (typeof id !== "string" || id.trim() === "") throw new Error("Id de recuerdo no válido.");
    await memory.remove(id);
    return memory.list();
  });

  handleIpc(IPC.clearMemories, () => memory.clear());

  const diaryList = (thread: string) => sessions.diaryOf(thread).list().filter((e) => e.text !== "" && diaryOf(e.id)?.thread === thread).reverse();
  handleIpc(IPC.listDiary, (thread) => diaryList(typeof thread === "string" ? thread : MAIN_ID));
  handleIpc(IPC.saveDiary, async (id, text) => {
    const of = typeof id === "string" ? diaryOf(id) : undefined;
    if (!of || typeof id !== "string" || typeof text !== "string" || text.length > MAX_DIARY_TEXT) throw new Error("Texto no válido.");
    const diary = sessions.diaryOf(of.thread);
    const old = diary.get(id);
    const clean = text.split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
    if (!old) throw new Error("Ese día ya no está en el diario.");
    if (clean === "") await diary.remove(id);
    else if (clean !== old.text) await diary.write({ ...old, text: clean, updatedAt: Math.max(Date.now(), old.updatedAt + 1), edited: true });
    return diaryList(of.thread);
  });
  handleIpc(IPC.deleteDiary, async (thread, id) => {
    if (typeof thread !== "string" || (id !== undefined && (typeof id !== "string" || diaryOf(id)?.thread !== thread))) throw new Error("Fecha no válida.");
    if (id !== undefined) await sessions.diaryOf(thread).remove(id);
    else if (thread === MAIN_ID) await sessions.diary.clear();
    else for (const e of diaryList(thread)) await sessions.diaryOf(thread).remove(e.id);
    return diaryList(thread);
  });

  handleIpc(IPC.listSessions, () => sessionList());

  handleIpc(IPC.openSession, (id) => openSession(parseSessionId(id)));

  handleIpc(IPC.startSession, async () => {
    tellWork();
    // Una nueva abierta aparte y sin mensajes no se puede volver a enseñar.
    if (!frontView()) show(home);
    const open = frontView();
    if (open) return open;
    // Sin historial no hay hilo que seguir.
    if (home.assistant.busy || !store.get().saveHistory) return null;
    return openMain();
  });

  handleIpc(IPC.currentMain, () => (front.recorder.onThread ? frontView() : null));

  handleIpc(IPC.mainPage, async (before) => {
    if (!isDay(before)) throw new Error("Fecha no válida.");
    const { messages, segments, older } = threadDesk().recorder.threadPage(before);
    return { messages, files: await filesOf(segments), ...(older ? { older } : {}) };
  });

  handleIpc(IPC.deleteMainDay, async (day) => {
    if (!isDay(day)) throw new Error("Fecha no válida.");
    const desk = threadDesk();
    if (desk.recorder.onThread) halt(desk);
    await sessions.flush();
    for (const { id } of sessions.segments(desk.recorder.threadId)) if (segmentOf(id)?.day === day) await sessions.remove(id);
    if (!desk.recorder.onThread) return desk.recorder.threadView();
    desk.recorder.openThread();
    desk.assistant.resume();
    desk.live.clear();
    return frontView()!;
  });

  // ---------- Bots ----------

  handleIpc(IPC.saveBot, async (draft, id) => {
    if (id !== undefined && typeof id !== "string") throw new Error("Bot no válido.");
    bumpActivity();
    await saveBot(botStore, draft, id);
    return sessionList();
  });
  handleIpc(IPC.deleteBot, async (id) => {
    if (typeof id !== "string" || !isBotId(id)) throw new Error("Bot no válido.");
    bumpActivity();
    await sessions.bots.remove(id);
    return sessionList();
  });
  handleIpc(IPC.saveGroup, async (draft, id) => {
    if (id !== undefined && typeof id !== "string") throw new Error("Grupo no válido.");
    bumpActivity();
    await saveGroup(groupStore, draft, id);
    return sessionList();
  });
  handleIpc(IPC.deleteGroup, async (id) => {
    if (typeof id !== "string" || !isGroupId(id)) throw new Error("Grupo no válido.");
    bumpActivity();
    await sessions.groups.remove(id);
    return sessionList();
  });

  handleIpc(IPC.deleteSession, async (id) => {
    const sid = parseSessionId(id);
    const desk = desks.get(sid);
    if (desk) {
      errands.forget(sid);
      relay.lostErrands();
      leaveDesk(desk);
    }
    if (home.recorder.currentId === sid) {
      halt(home);
      home.recorder.forget(sid);
      home.assistant.reset("Nueva conversación.");
    }
    home.assistant.forgetParked(sid);
    await sessions.remove(sid);
    return sessionList();
  });

  handleIpc(IPC.clearSessions, async () => {
    errands.forget();
    relay.forget();
    arrivals = [];
    show(home);
    for (const desk of desks.values()) closeDesk(desk);
    halt(home);
    home.assistant.reset("Nueva conversación.");
    home.recorder.forgetAll();
    home.assistant.forgetParked();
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
    bumpActivity();
    return tasksBackend.update(id, patch as TaskPatch);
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
  handleIpc(IPC.sharedPreview, async (id): Promise<SharedPreview | null> => {
    const file = typeof id === "string" ? sharedFiles.get(id) : undefined;
    if (!file) return null;
    return readPreview(file, { getClient: () => hostManager.getClient(), tempDir: path.join(app.getPath("userData"), "vistas-previas") });
  });
  handleIpc(IPC.sessionFiles, async (id) => {
    const sid = parseSessionId(id);
    return filesOf(threadOf(sid) === sid ? (deskOf(sid)?.recorder.threadPage().segments ?? []) : [sid]);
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

  handleIpc(IPC.localVoices, () => voices.state());
  handleIpc(IPC.downloadLocalVoice, (id) => {
    if (typeof id !== "string") throw new Error("Voz no válida.");
    return voices.download(id);
  });
  onIpc(IPC.cancelLocalVoiceDownload, (id) => {
    if (typeof id === "string") voices.cancelDownload(id);
  });
  handleIpc(IPC.importLocalVoice, async (): Promise<LocalVoice | null> => {
    const ask = async (title: string, name: string, extension: string): Promise<string | null> => {
      const options: OpenDialogOptions = { title, properties: ["openFile"], filters: [{ name, extensions: [extension] }] };
      const choice = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return choice.canceled ? null : (choice.filePaths[0] ?? null);
    };
    const model = await ask("Elige el modelo de la voz (.onnx)", "Voz Piper", "onnx");
    if (!model) return null;
    const config = LocalVoices.configFor(model) ?? (await ask("Falta su configuración: elige el archivo .onnx.json", "Configuración de la voz", "json"));
    return config ? voices.importPiper(model, config) : null;
  });
  handleIpc(IPC.removeLocalVoice, async (id) => {
    if (typeof id !== "string") throw new Error("Voz no válida.");
    await voices.remove(id);
    if (parseLocalVoice(store.get().voiceName)?.id === id) store.update({ voiceName: "" });
  });
  onIpc(IPC.prepareLocalVoice, (name) => {
    const ref = typeof name === "string" ? parseLocalVoice(name) : null;
    if (ref) void voices.prepare(ref).catch(() => undefined);
  });
  handleIpc(IPC.speakLocalVoice, async (name, text, speed): Promise<SpokenAudio | null> => {
    const ref = typeof name === "string" ? parseLocalVoice(name) : null;
    if (!ref || typeof text !== "string" || text.trim() === "" || typeof speed !== "number" || !(speed >= 0.25 && speed <= 4)) {
      throw new Error("Lectura no válida.");
    }
    const audio = await voices.speak(ref, text, speed);
    if (!audio) return null;
    const { buffer, byteOffset, byteLength } = audio.samples;
    return { samples: buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer, sampleRate: audio.sampleRate };
  });
  onIpc(IPC.cancelLocalVoice, () => voices.cancel());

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
  // Lo que esté en marcha se retoma al volver a abrir Lemo.
  errands.close();
  relay.close();
  for (const desk of allDesks()) {
    desk.round?.stop();
    desk.assistant.stop(true);
  }
  computer.dispose();
  windowsSpeech.dispose();
  whisperNative.dispose();
  voices?.dispose();
  // Cierra las conexiones MCP y los programas de los servidores locales.
  void mcp.closeAll();
  void sessions.flush().then(() => app.quit());
}
