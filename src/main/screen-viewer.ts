// Ventana «Pantalla de <host>»: la pantalla que controla Lemo en el host (capturas del computer use y
// del navegador) a buen tamaño, fuera del chat. Se abre desde el chat («Ver en grande»); mientras está
// abierta se actualiza sola. Recuerda su tamaño, posición y si va siempre encima.
import { BrowserWindow, app, ipcMain, screen, type Rectangle } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { ViewerUpdate } from "../shared/types";
import { VIEWER_IPC } from "../shared/types";

interface SavedState {
  bounds?: Rectangle;
  pinned?: boolean;
}

export interface ScreenViewerDeps {
  /** «Tomar el control»: abre TigerVNC contra el host. Lanza Error en español si no se puede. */
  takeControl: () => Promise<void>;
  iconPath: string;
}

const DEFAULT_SIZE = { width: 760, height: 480 };
const MIN_SIZE = { width: 360, height: 240 };

export class ScreenViewer {
  private win: BrowserWindow | null = null;
  private state: ViewerUpdate = { hostName: "", dataUrl: null, width: 0, height: 0, status: "", busy: false };
  private readonly statePath = path.join(app.getPath("userData"), "screen-viewer.json");
  private saved: SavedState = this.load();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: ScreenViewerDeps) {
    ipcMain.handle(VIEWER_IPC.takeControl, async (e) => {
      if (!this.isViewer(e.sender)) throw new Error("No permitido.");
      await this.deps.takeControl();
    });
    ipcMain.on(VIEWER_IPC.setPinned, (e, pinned: unknown) => {
      if (!this.isViewer(e.sender) || typeof pinned !== "boolean") return;
      this.saved.pinned = pinned;
      this.win?.setAlwaysOnTop(pinned, "floating");
      this.scheduleSave();
      this.push();
    });
    ipcMain.on(VIEWER_IPC.ready, (e) => {
      if (this.isViewer(e.sender)) this.push();
    });
  }

  /** Abre la ventana (o la trae delante si ya está abierta). */
  open(): void {
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return;
    }
    const bounds = this.initialBounds();
    const w = new BrowserWindow({
      ...bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: this.title(),
      icon: this.deps.iconPath,
      backgroundColor: "#0b1018",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "viewer-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.win = w;
    w.setMenu(null);
    if (this.saved.pinned) w.setAlwaysOnTop(true, "floating");
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    // El título lo pone main («Pantalla de <host> · Lemo»), no el <title> de la página.
    w.on("page-title-updated", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.on("resize", () => this.rememberBounds());
    w.on("move", () => this.rememberBounds());
    w.on("closed", () => {
      if (this.win === w) this.win = null;
    });
    w.once("ready-to-show", () => w.show());
    void w.loadFile(path.join(__dirname, "screen-view.html"));
  }

  isOpen(): boolean {
    return !!this.win && !this.win.isDestroyed();
  }

  /** Nueva captura del host. */
  frame(dataUrl: string, hostName: string, width: number, height: number): void {
    this.state = { ...this.state, dataUrl, hostName, width, height };
    this.push();
  }

  /** Lo que hace Lemo ahora («Abriendo example.com»). */
  status(text: string): void {
    this.state = { ...this.state, status: text };
    this.push();
  }

  busy(on: boolean): void {
    if (this.state.busy === on) return;
    this.state = { ...this.state, busy: on };
    this.push();
  }

  /** Nueva conversación: se olvida la última imagen. */
  reset(): void {
    this.state = { ...this.state, dataUrl: null, width: 0, height: 0, status: "" };
    this.push();
  }

  dispose(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.save();
    }
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private isViewer(sender: Electron.WebContents): boolean {
    return !!this.win && !this.win.isDestroyed() && sender.id === this.win.webContents.id;
  }

  private title(): string {
    return this.state.hostName ? `Pantalla de ${this.state.hostName} · Lemo` : "Pantalla del portátil · Lemo";
  }

  private push(): void {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    w.setTitle(this.title());
    const update: ViewerUpdate = { ...this.state, pinned: !!this.saved.pinned };
    w.webContents.send(VIEWER_IPC.update, update);
  }

  /** La posición guardada si sigue dentro de alguna pantalla; si no, centrada en la principal. */
  private initialBounds(): Rectangle {
    const b = this.saved.bounds;
    if (b && screen.getAllDisplays().some((d) => intersects(d.workArea, b))) return b;
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(DEFAULT_SIZE.width, area.width);
    const height = Math.min(DEFAULT_SIZE.height, area.height);
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    };
  }

  private rememberBounds(): void {
    const w = this.win;
    if (!w || w.isDestroyed() || w.isMinimized() || w.isMaximized()) return;
    this.saved.bounds = w.getBounds();
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 500);
  }

  private load(): SavedState {
    try {
      const data: unknown = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      if (typeof data !== "object" || data === null) return {};
      const { bounds, pinned } = data as Record<string, unknown>;
      const out: SavedState = {};
      if (isRect(bounds)) out.bounds = bounds;
      if (typeof pinned === "boolean") out.pinned = pinned;
      return out;
    } catch {
      return {};
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.statePath, JSON.stringify(this.saved));
    } catch {
      // Sin guardar: la próxima vez se abre centrada.
    }
  }
}

function isRect(v: unknown): v is Rectangle {
  if (typeof v !== "object" || v === null) return false;
  const { x, y, width, height } = v as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    (width as number) >= MIN_SIZE.width && (height as number) >= MIN_SIZE.height;
}

function intersects(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width - 40 && b.x + 40 < a.x + a.width && a.y < b.y + b.height - 40 && b.y + 40 < a.y + a.height;
}
