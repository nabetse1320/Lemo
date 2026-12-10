// Proceso main de Lemo: ventana flotante, bandeja, atajos globales, inactividad y puente IPC.

import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
  type WebContents,
} from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  IPC,
  LAYOUT,
  PROVIDERS,
  WINDOW_SIZE,
  getProvider,
  type AssistantEvent,
  type DownloadResult,
  type ProviderAuthState,
  type SharedFile,
  type ProviderId,
  type PublicSettings,
  type SendOptions,
  type SessionList,
  type Settings,
  type SettingsPatch,
  type WindowEvent,
  type WindowLayout,
  type WindowsSettingsPage,
} from "../shared/types";
import { Computer } from "./computer/computer";
import { ScreenRouter } from "./screen";
import { AssistantRouter } from "./providers/router";
import { Hands } from "./hands/hands";
import { downloadToPc } from "./hands";
import type { Credentials, IAssistant } from "./providers/types";
import { SecretStore } from "./auth/secrets";
import { getChatGPTAccessToken, loginChatGPT, logoutChatGPT } from "./auth/oauth-chatgpt";
import { loginOpenRouter, logoutOpenRouter } from "./auth/oauth-openrouter";
import { listModels } from "./auth/models";
import { SettingsStore } from "./settings";
import { MemoryStore } from "./memory/store";
import { SessionStore } from "./sessions/store";
import { SessionRecorder } from "./sessions/recorder";
import { HostManager } from "./host/manager";
import { WindowsSpeech } from "./stt/windows";
import { transcribeWithOpenAI } from "./stt/openai";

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

app.setAppUserModelId("co.lemo.app");

let store: SettingsStore;
let secrets: SecretStore;
let memory: MemoryStore;
let sessions: SessionStore;
let recorder: SessionRecorder;
let hostManager: HostManager;
let computer: Computer;
/** Pantalla que controla Lemo: este PC o el host emparejado (los motores la usan como IComputer). */
let screenRouter: ScreenRouter;
let assistant: IAssistant;
/** Archivos compartidos en el chat durante la sesión de la app (id -> archivo). */
const sharedFiles = new Map<string, SharedFile>();
/** Rutas guardadas en este PC con downloadSharedFile: solo se pueden abrir o mostrar estas. */
const downloadedPaths = new Set<string>();
let win: BrowserWindow | null = null;
/** Esquina superior izquierda del personaje, en DIP de pantalla. */
let charPos: { x: number; y: number } | null = null;
/** Último diseño enviado al renderer. */
let lastLayout: WindowLayout | null = null;
let tray: Tray | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

let visible = false;
let hiding = false;
let lastActivity = Date.now();
let computerActive = false;
let quitting = false;

/** Inicio de sesión OAuth en curso (solo uno a la vez). */
let oauthController: AbortController | null = null;

/** Aprobaciones pendientes: id -> resuelve la promesa (true = aprobado). */
const pendingApprovals = new Map<string, (approved: boolean) => void>();

// LEMO_USER_DATA=<carpeta>: datos (ajustes, secretos) en otra carpeta; permite probar junto a otra instancia.
if (process.env.LEMO_USER_DATA) app.setPath("userData", process.env.LEMO_USER_DATA);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showLemo());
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

  memory = new MemoryStore();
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
    onStatus: (status) => sendToRenderer(IPC.hostStatus, status),
  });

  computer = new Computer({
    // Antes de tocar mouse/teclado: los clics y el texto llegan a la app de debajo, nunca a Lemo.
    beforeAction: () => {
      if (computerActive || !win || win.isDestroyed()) return;
      computerActive = true;
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      win.blur();
    },
    afterAction: () => undefined,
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

  assistant = new AssistantRouter({
    getSettings: () => store.get(),
    computer: screenRouter,
    emit,
    requestApproval,
    getCredentials,
    memory,
    hands,
    getSearchKey: () => secrets.get().searchKeys?.tavily || undefined,
    onWorkingChange: (working: boolean) => {
      if (working) return;
      computerActive = false;
      if (win && !win.isDestroyed()) {
        win.setFocusable(true);
        win.setIgnoreMouseEvents(true, { forward: true });
      }
    },
  }, { getTranscript: () => recorder.turns() });

  configurePermissions();
  registerIpc();
  createWindow();
  createTray();
  registerHotkeys(store.get());
  hostManager.start();

  // Al cambiar las pantallas se vuelve a ajustar al personaje a las áreas de trabajo actuales.
  screen.on("display-metrics-changed", () => applyLayout(charPos ?? defaultCharPos()));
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
  recorder.onAssistantEvent(e);
  sendToRenderer(IPC.assistantEvent, e);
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
  const W = WINDOW_SIZE.width;
  const H = WINDOW_SIZE.height;

  const display = screen.getDisplayNearestPoint({
    x: Math.round(desired.x + C / 2),
    y: Math.round(desired.y + C / 2),
  });
  const area = display.workArea;

  // El cuadro del personaje entero debe caber dentro del área de trabajo.
  const cx = Math.round(clampRange(desired.x, area.x, area.x + area.width - C));
  const cy = Math.round(clampRange(desired.y, area.y, area.y + area.height - C));

  if (keep) {
    // Arrastre: la ventana se mueve en bloque (mismo lado del chat, misma posición interna).
    // Puede salirse un poco del área; al soltar se recoloca.
    const kx = cx - keep.charX;
    const ky = cy - keep.charY;
    return {
      bounds: { x: kx, y: ky, width: W, height: H },
      layout: { ...keep, windowX: kx, windowY: ky },
      char: { x: cx, y: cy },
    };
  }

  // El chat va debajo si no cabe encima y debajo hay más sitio.
  const need = LAYOUT.panelMaxHeight + LAYOUT.gap + M;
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
    layout: { windowX: x, windowY: y, charX: cx - x, charY: cy - y, below, alignLeft },
    char: { x: cx, y: cy },
  };
}

type ComputedLayout = ReturnType<typeof computeLayout>;

/** Recolocación esperando a que el renderer se oculte (ver WindowEvent "relayout_prepare"). */
let pendingRelayout: { next: ComputedLayout; timer: NodeJS.Timeout } | null = null;
/** Si el renderer no responde a tiempo, se recoloca igualmente. */
const RELAYOUT_TIMEOUT_MS = 200;

function sameLocal(a: WindowLayout, b: WindowLayout): boolean {
  return a.charX === b.charX && a.charY === b.charY && a.below === b.below && a.alignLeft === b.alignLeft;
}

/**
 * Coloca al personaje en esa posición (DIP de pantalla), mueve la ventana si hace falta y avisa al renderer.
 * live = arrastre en curso: la ventana se mueve en bloque. Si la posición interna del personaje
 * cambia, primero se oculta el contenido para que no se vea saltar.
 */
function applyLayout(desired: { x: number; y: number }, live = false): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  const base = pendingRelayout?.next.layout ?? lastLayout;
  const next = computeLayout(desired, live && base ? base : undefined);
  charPos = next.char;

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
    w.setBounds(bounds);
  }
  lastLayout = layout;
  sendWindowEvent({ type: "layout", ...layout });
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
    rendererReady = false;
  });
  w.webContents.on("did-finish-load", () => {
    rendererReady = true;
    for (const [channel, payload] of pendingToRenderer.splice(0)) w.webContents.send(channel, payload);
  });

  w.setAlwaysOnTop(true, "screen-saver");
  w.setVisibleOnAllWorkspaces(true);
  // Windows 10 2004+: excluye la ventana de las capturas (la IA nunca se ve a sí misma).
  // LEMO_SHOW_IN_CAPTURES=1 la desactiva para depurar con herramientas de captura.
  w.setContentProtection(process.env.LEMO_SHOW_IN_CAPTURES !== "1");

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
    // LEMO_DEBUG_SETTINGS=1: abre los ajustes al arrancar para revisarlos sin hacer clic.
    if (process.env.LEMO_DEBUG_SETTINGS === "1") {
      w.webContents.once("did-finish-load", () => {
        setTimeout(() => sendWindowEvent({ type: "open_settings" }), 1500);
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
  // Las zonas transparentes dejan pasar los clics por defecto.
  w.setIgnoreMouseEvents(true, { forward: true });

  // Al cargar (también tras recargar) el renderer necesita su diseño: ventana y posición del personaje.
  w.webContents.on("did-finish-load", () => applyLayout(charPos ?? defaultCharPos()));

  // Ocultar en vez de cerrar, salvo al salir de la app.
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    finishHide();
  });
  w.on("closed", () => {
    win = null;
  });

  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  w.once("ready-to-show", () => showLemo());
  if (process.argv.includes("--dev")) {
    w.webContents.openDevTools({ mode: "detach" });
  }

  w.loadFile(path.join(__dirname, "index.html")).catch((err: unknown) => {
    console.error("No pude cargar la interfaz:", errorMessage(err));
  });
}

function showLemo(): void {
  if (!win || win.isDestroyed()) return;
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  win.show();
  win.focus();
  visible = true;
  hiding = false;
  sendWindowEvent({ type: "appear" });
  bumpActivity();
}

function hideLemo(): void {
  if (!visible || hiding) return;
  hiding = true;
  sendWindowEvent({ type: "disappear" });
  hideTimer = setTimeout(finishHide, HIDE_FALLBACK_MS);
}

function finishHide(): void {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (win && !win.isDestroyed()) win.hide();
  visible = false;
  hiding = false;
}

function toggleLemo(): void {
  if (visible && !hiding) hideLemo();
  else showLemo();
}

function checkIdle(): void {
  const s = store.get();
  if (s.idleMinutes <= 0 || !visible || hiding) return;
  if (assistant.busy || pendingApprovals.size > 0) return;
  if (Date.now() - lastActivity > s.idleMinutes * 60_000) hideLemo();
}

// ---------- Aprobaciones y parada ----------

function requestApproval(summary: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (!visible) showLemo();
    const id = crypto.randomUUID();
    const finish = (approved: boolean): void => {
      clearTimeout(timer);
      if (pendingApprovals.delete(id)) resolve(approved);
    };
    const timer = setTimeout(() => finish(false), APPROVAL_TIMEOUT_MS);
    pendingApprovals.set(id, finish);
    emit({ type: "approval_request", id, summary });
  });
}

function stopAll(): void {
  assistant.stop();
  for (const finish of [...pendingApprovals.values()]) finish(false);
}

function newConversation(): void {
  bumpActivity();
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

function createTray(): void {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icon.png")
    : path.join(app.getAppPath(), "resources", "icon.png");
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip("Lemo");
  tray.on("click", () => toggleLemo());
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
      { type: "separator" },
      { label: "Salir", click: () => quitApp() },
    ]),
  );
}

// ---------- Control del equipo ----------

function setInteractive(interactive: boolean): void {
  const w = win;
  if (!w || w.isDestroyed() || computerActive) return;
  if (interactive) w.setIgnoreMouseEvents(false);
  else w.setIgnoreMouseEvents(true, { forward: true });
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
 * Permisos de la sesión por defecto. Solo se conceden el micrófono (solo audio, desde la ventana
 * de Lemo) y escribir en el portapapeles; el resto se deniega.
 */
function configurePermissions(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    let allow = false;
    if (isOwnWebContents(wc)) {
      if (permission === "media") {
        const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
        allow = types.includes("audio") && !types.includes("video");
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
    if (typeof text !== "string" || text.trim() === "") return;
    bumpActivity();
    // El historial guarda solo el texto del usuario (recorder); el modelo recibe la indicación de llamada.
    recorder.onUserMessage(text);
    const voiceCall =
      typeof options === "object" && options !== null && (options as SendOptions).voiceCall === true;
    const outgoing = voiceCall ? `${text}\n\n${VOICE_CALL_HINT}` : text;
    assistant.send(outgoing).catch((err: unknown) => emitError(errorMessage(err)));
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

  handleIpc(IPC.windowsListen, () => windowsSpeech.listen());
  onIpc(IPC.windowsStopListening, () => windowsSpeech.stop());

  onIpc(IPC.openWindowsSettings, (page) => {
    if (process.platform !== "win32") return;
    if (typeof page !== "string" || !Object.prototype.hasOwnProperty.call(WINDOWS_SETTINGS_URIS, page)) return;
    shell.openExternal(WINDOWS_SETTINGS_URIS[page as WindowsSettingsPage]).catch(() => undefined);
  });

  onIpc(IPC.stop, () => stopAll());
  onIpc(IPC.newConversation, () => newConversation());

  onIpc(IPC.respondApproval, (id, approved) => {
    if (typeof id !== "string") return;
    bumpActivity();
    pendingApprovals.get(id)?.(approved === true);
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
    hostManager.refresh();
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

  handleIpc(IPC.listModels, (provider) => listModels(parseProviderId(provider), secrets, store.get()));

  handleIpc(IPC.listMemories, () => memory.list());

  handleIpc(IPC.deleteMemory, async (id) => {
    if (typeof id !== "string" || id.trim() === "") throw new Error("Id de recuerdo no válido.");
    await memory.remove(id);
    return memory.list();
  });

  handleIpc(IPC.clearMemories, () => memory.clear());

  handleIpc(IPC.listSessions, () => sessionList());

  handleIpc(IPC.openSession, (id) => {
    const sid = parseSessionId(id);
    stopAll();
    const s = recorder.open(sid);
    assistant.loadHistory(s.messages);
    bumpActivity();
    return s;
  });

  handleIpc(IPC.deleteSession, async (id) => {
    const sid = parseSessionId(id);
    const wasCurrent = recorder.currentId === sid;
    await sessions.remove(sid);
    if (wasCurrent) {
      recorder.forget(sid);
      assistant.reset("Nueva conversación.");
    }
    return sessionList();
  });

  handleIpc(IPC.clearSessions, async () => {
    await sessions.clear();
    assistant.reset("Nueva conversación.");
  });

  // ---------- Lemo Host ----------

  handleIpc(IPC.pairHost, (address, code) => {
    if (typeof address !== "string" || typeof code !== "string") throw new Error("Datos de emparejamiento no válidos.");
    if (address.length > 300 || code.length > 64) throw new Error("Datos de emparejamiento no válidos.");
    bumpActivity();
    return hostManager.pair(address, code);
  });

  handleIpc(IPC.unpairHost, () => hostManager.unpair());
  handleIpc(IPC.getHostStatus, () => hostManager.getStatus());
  handleIpc(IPC.syncHostNow, () => hostManager.syncNow());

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

  onIpc(IPC.activity, () => bumpActivity());

  onIpc(IPC.setInteractive, (value) => {
    if (typeof value === "boolean") setInteractive(value);
  });

  // Se recibe en cada pointermove al arrastrar: sin registros ni trabajo extra.
  onIpc(IPC.moveCharacterTo, (x, y, live) => {
    if (typeof x !== "number" || typeof y !== "number") return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    applyLayout({ x, y }, live === true);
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
  hostManager.stop();
  globalShortcut.unregisterAll();
  assistant.stop();
  // El router libera también el Computer local (computer) que le pasamos.
  screenRouter.dispose();
  windowsSpeech.dispose();
  app.quit();
}
