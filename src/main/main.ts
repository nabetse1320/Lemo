// Proceso main de Lemo: ventana flotante, bandeja, atajos globales, inactividad y puente IPC.

import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
  type WebContents,
} from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IPC, type AssistantEvent, type Settings, type WindowEvent } from "../shared/types";
import { Computer } from "./computer/computer";
import { Assistant } from "./agent/assistant";
import { SettingsStore } from "./settings";

const WINDOW_WIDTH = 420;
const WINDOW_HEIGHT = 600;
const MARGIN = 12;
const HIDE_FALLBACK_MS = 2500;
const IDLE_CHECK_MS = 10_000;
const APPROVAL_TIMEOUT_MS = 5 * 60_000;

app.setAppUserModelId("co.lemo.app");

let store: SettingsStore;
let computer: Computer;
let assistant: Assistant;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

let visible = false;
let hiding = false;
let lastActivity = Date.now();
let computerActive = false;
let quitting = false;

/** Aprobaciones pendientes: id -> resuelve la promesa (true = aprobado). */
const pendingApprovals = new Map<string, (approved: boolean) => void>();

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
  store = new SettingsStore();
  store.load();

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

  assistant = new Assistant({
    getSettings: () => store.get(),
    computer,
    emit,
    requestApproval,
    onWorkingChange: (working: boolean) => {
      if (working) return;
      computerActive = false;
      if (win && !win.isDestroyed()) {
        win.setFocusable(true);
        win.setIgnoreMouseEvents(true, { forward: true });
      }
    },
  });

  registerIpc();
  createWindow();
  createTray();
  registerHotkeys(store.get());

  screen.on("display-metrics-changed", () => keepOnScreen());
  screen.on("display-removed", () => keepOnScreen());
  idleTimer = setInterval(checkIdle, IDLE_CHECK_MS);
}

// ---------- Utilidades de envío al renderer ----------

function sendToRenderer(channel: string, payload: unknown): void {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  if (wc.isDestroyed()) return;
  if (wc.isLoading()) {
    // Si la página aún carga, el mensaje se entrega al terminar la carga.
    wc.once("did-finish-load", () => {
      if (!wc.isDestroyed()) wc.send(channel, payload);
    });
    return;
  }
  wc.send(channel, payload);
}

function sendWindowEvent(e: WindowEvent): void {
  sendToRenderer(IPC.windowEvent, e);
}

function emit(e: AssistantEvent): void {
  bumpActivity();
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

/** Devuelve la posición (x, y) ajustada para que la ventana quede dentro de su área de trabajo. */
function clampToWorkArea(x: number, y: number, w: number, h: number): { x: number; y: number } {
  const area = screen.getDisplayMatching({ x, y, width: w, height: h }).workArea;
  return {
    x: Math.min(Math.max(x, area.x), area.x + area.width - w),
    y: Math.min(Math.max(y, area.y), area.y + area.height - h),
  };
}

function keepOnScreen(): void {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const p = clampToWorkArea(b.x, b.y, b.width, b.height);
  if (p.x !== b.x || p.y !== b.y) win.setPosition(p.x, p.y);
}

function createWindow(): void {
  const area = screen.getPrimaryDisplay().workArea;
  const w = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    x: area.x + area.width - WINDOW_WIDTH - MARGIN,
    y: area.y + area.height - WINDOW_HEIGHT - MARGIN,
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
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win = w;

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
  }
  // Las zonas transparentes dejan pasar los clics por defecto.
  w.setIgnoreMouseEvents(true, { forward: true });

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

// ---------- Atajos globales ----------

function registerHotkeys(s: Settings): void {
  globalShortcut.unregisterAll();
  registerShortcut(s.hotkey, toggleLemo);
  registerShortcut(s.stopHotkey, stopAll);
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

function registerIpc(): void {
  onIpc(IPC.sendMessage, (text) => {
    if (typeof text !== "string" || text.trim() === "") return;
    bumpActivity();
    assistant.send(text).catch((err: unknown) => emitError(errorMessage(err)));
  });

  onIpc(IPC.stop, () => stopAll());
  onIpc(IPC.newConversation, () => newConversation());

  onIpc(IPC.respondApproval, (id, approved) => {
    if (typeof id !== "string") return;
    bumpActivity();
    pendingApprovals.get(id)?.(approved === true);
  });

  handleIpc(IPC.getSettings, () => store.toPublic());

  handleIpc(IPC.saveSettings, (patch) => {
    if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      throw new Error("Ajustes no válidos.");
    }
    const before = store.get();
    const after = store.update(patch as Partial<Settings>);
    if (before.hotkey !== after.hotkey || before.stopHotkey !== after.stopHotkey) {
      registerHotkeys(after);
    }
    return store.toPublic();
  });

  onIpc(IPC.activity, () => bumpActivity());

  onIpc(IPC.setInteractive, (value) => {
    if (typeof value === "boolean") setInteractive(value);
  });

  onIpc(IPC.moveWindowBy, (dx, dy) => {
    const w = win;
    if (!w || w.isDestroyed() || typeof dx !== "number" || typeof dy !== "number") return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const b = w.getBounds();
    const p = clampToWorkArea(b.x + Math.round(dx), b.y + Math.round(dy), b.width, b.height);
    w.setPosition(p.x, p.y);
  });

  onIpc(IPC.hideDone, () => {
    if (hiding) finishHide();
  });
  onIpc(IPC.requestHide, () => hideLemo());
  onIpc(IPC.quit, () => quitApp());
}

// ---------- Salida ----------

function quitApp(): void {
  if (quitting) return;
  quitting = true;
  if (idleTimer) clearInterval(idleTimer);
  globalShortcut.unregisterAll();
  assistant.stop();
  computer.dispose();
  app.quit();
}
