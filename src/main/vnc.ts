// Escritorio remoto: abre TigerVNC en este PC contra el servidor VNC del host. Un servidor local
// (solo 127.0.0.1) recibe la conexión de TigerVNC y la pasa por el túnel de HostClient (TLS fijado).
// Nunca registra datos VNC ni contraseñas.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { VncInfo } from "../shared/host-protocol";

export const NO_VIEWER_MESSAGE =
  "No encuentro TigerVNC en este PC. Instálalo o indica dónde está vncviewer.exe en Ajustes.";

/** Tiempo sin conexiones (o sin ninguna desde que se abrió) tras el que se cierra el servidor local. */
const IDLE_CLOSE_MS = 60_000;
const VIEWER_NAMES = ["vncviewer.exe", "vncviewer64.exe"];

/** Lo que usa el lanzador del cliente de Lemo Host (HostClient lo cumple). */
export interface VncHost {
  vncInfo(): Promise<VncInfo>;
  openVncTunnel(): Promise<net.Socket>;
}

export interface VncLauncherDeps {
  /** Cliente del host emparejado, o null si no hay host. */
  getClient(): VncHost | null;
  /** Ruta de vncviewer.exe configurada en Ajustes ("" = buscarlo). */
  getConfiguredPath(): string;
  /** Variables de entorno para buscar TigerVNC (por defecto, las del proceso). */
  env?: NodeJS.ProcessEnv;
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Ruta de vncviewer.exe: la configurada si existe; si no, PATH, las carpetas habituales de TigerVNC.
 * null si no hay ninguno.
 */
export function findVncViewer(configuredPath: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = configuredPath.trim();
  if (configured !== "" && isFile(configured)) return configured;

  const pathDirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter((dir) => dir !== "");
  const candidates: string[] = [];
  for (const dir of pathDirs) {
    for (const name of VIEWER_NAMES) candidates.push(path.join(dir, name));
  }
  if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, "TigerVNC", "vncviewer.exe"));
  if (env["ProgramFiles(x86)"]) candidates.push(path.join(env["ProgramFiles(x86)"], "TigerVNC", "vncviewer.exe"));
  if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, "Programs", "TigerVNC", "vncviewer.exe"));
  for (const file of candidates) {
    if (isFile(file)) return file;
  }

  // No se busca en Descargas ni en el Escritorio: un vncviewer*.exe cualquiera de ahí se ejecutaría
  // sin preguntar. Si TigerVNC está en otra carpeta, el usuario la elige en Ajustes.
  return null;
}

interface Session {
  stop(): void;
}

/**
 * Abre TigerVNC contra el escritorio del host. Una sesión a la vez: mientras el servidor local está
 * abierto, una nueva llamada no abre otro TigerVNC.
 */
export class VncLauncher {
  private session: Session | null = null;
  private opening = false;
  private readonly env: NodeJS.ProcessEnv;

  constructor(private readonly deps: VncLauncherDeps) {
    this.env = deps.env ?? process.env;
  }

  /**
   * Abre TigerVNC. Lanza Error en español; con code "no_viewer" si no está instalado. Devuelve
   * alreadyOpen = true si ya hay una sesión abierta (no se abre otra).
   */
  async open(): Promise<{ alreadyOpen: boolean }> {
    if (this.session !== null || this.opening) return { alreadyOpen: true };
    const client = this.deps.getClient();
    if (!client) throw new Error("Primero empareja un Lemo Host en Ajustes.");

    this.opening = true;
    try {
      const viewer = findVncViewer(this.deps.getConfiguredPath(), this.env);
      if (viewer === null) throw Object.assign(new Error(NO_VIEWER_MESSAGE), { code: "no_viewer" });
      const info = await client.vncInfo();
      if (!info.available) {
        throw new Error(info.reason ?? "El escritorio remoto del host no está disponible.");
      }
      await this.start(client, viewer);
      return { alreadyOpen: false };
    } finally {
      this.opening = false;
    }
  }

  /** Cierra el servidor local y sus conexiones. TigerVNC, si sigue abierto, no se cierra. */
  dispose(): void {
    this.session?.stop();
  }

  private start(client: VncHost, viewer: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const sockets = new Set<net.Socket>();
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let stopped = false;

      const clearIdle = (): void => {
        if (idleTimer !== null) clearTimeout(idleTimer);
        idleTimer = null;
      };
      const armIdle = (): void => {
        clearIdle();
        idleTimer = setTimeout(() => stop(), IDLE_CLOSE_MS);
      };
      const stop = (): void => {
        if (stopped) return;
        stopped = true;
        clearIdle();
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.close();
        if (this.session === handle) this.session = null;
      };
      const handle: Session = { stop };

      const accept = (socket: net.Socket): void => {
        if (stopped) {
          socket.destroy();
          return;
        }
        clearIdle();
        sockets.add(socket);
        socket.setNoDelay(true);
        socket.on("error", () => socket.destroy());

        let tunnel: net.Socket | null = null;
        // Cierra los dos extremos de esta conexión (si uno se cae, el otro también).
        const drop = (): void => {
          sockets.delete(socket);
          socket.destroy();
          tunnel?.destroy();
          if (sockets.size === 0 && !stopped) armIdle();
        };
        socket.on("close", drop);

        client.openVncTunnel().then(
          (remote) => {
            if (stopped || socket.destroyed) {
              remote.destroy();
              return;
            }
            tunnel = remote;
            remote.setNoDelay(true);
            remote.on("error", drop);
            remote.on("close", drop);
            socket.pipe(remote);
            remote.pipe(socket);
          },
          drop,
        );
      };

      const server = net.createServer(accept);
      server.on("error", (err) => {
        stop();
        reject(err);
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        let spawned = false;
        const child = spawn(viewer, [`127.0.0.1::${port}`], {
          detached: false,
          windowsHide: false,
          stdio: "ignore",
        });
        child.once("spawn", () => {
          spawned = true;
          // Al cerrar TigerVNC se cierra también el servidor local.
          child.once("exit", () => stop());
          // Si nadie se conecta, el servidor se cierra igualmente al cabo del margen.
          armIdle();
          this.session = handle;
          resolve();
        });
        child.once("error", (err) => {
          stop();
          if (!spawned) reject(new Error(`No pude abrir TigerVNC: ${err.message}`));
        });
      });
    });
  }
}
