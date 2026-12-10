// Herramientas del host: carpeta de trabajo, papelera propia y purga periódica. La lógica de archivos
// y comandos vive en src/hands-core; aquí solo se conecta con la configuración del host.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm, lstat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { ToolError, type ExecContext, type FsContext, type PathFlavor } from "../hands-core";
import { HOST_WORKSPACE_DIRNAME, type ToolsInfo } from "../shared/host-protocol";
import { readToolsEnabled, type HostPaths } from "./setup";
import { describeError, log, logError } from "./util";

/** Los elementos de la papelera se borran a los 30 días. */
const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Sistema de rutas del host: win32 si el host corre en Windows, posix en el resto. */
export function hostFlavor(): PathFlavor {
  return process.platform === "win32" ? "win32" : "posix";
}

/** Shell de run_command: PowerShell en Windows, bash en el resto. */
export function hostShell(): "bash" | "powershell" {
  return process.platform === "win32" ? "powershell" : "bash";
}

/** Carpeta de trabajo del host: ~/lemo. */
export function workspaceDir(): string {
  return join(homedir(), HOST_WORKSPACE_DIRNAME);
}

export function papeleraDir(paths: HostPaths): string {
  return join(paths.home, "papelera");
}

function currentUser(): string {
  try {
    return userInfo().username;
  } catch {
    return "desconocido";
  }
}

/**
 * Comprueba que las herramientas están activadas y crea la carpeta de trabajo.
 * Devuelve la ruta de la carpeta de trabajo. Lanza tools_disabled si están apagadas.
 */
export function requireToolsEnabled(paths: HostPaths): string {
  if (!readToolsEnabled(paths)) {
    throw new ToolError(
      "tools_disabled",
      "Las herramientas están desactivadas en este host. Un administrador debe ejecutar «lemo-host tools on».",
    );
  }
  const workspace = workspaceDir();
  mkdirSync(workspace, { recursive: true });
  return workspace;
}

export function toolsInfo(paths: HostPaths, hostName: string): ToolsInfo {
  return {
    enabled: readToolsEnabled(paths),
    workspace: workspaceDir(),
    home: homedir(),
    platform: process.platform,
    shell: hostShell(),
    user: currentUser(),
    hostName,
  };
}

function stamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Manda un elemento a la papelera: ~/.lemo-host/papelera/<AAAAMMDD-HHMMSS>-<4 caracteres>/<nombre>. */
export async function trashPath(paths: HostPaths, abs: string): Promise<string> {
  let suffix = "";
  for (const b of randomBytes(4)) suffix += RANDOM_ALPHABET[b % RANDOM_ALPHABET.length];
  const dir = join(papeleraDir(paths), `${stamp(new Date())}-${suffix}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dest = join(dir, basename(abs));
  try {
    await rename(abs, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(abs, dest, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
    await rm(abs, { recursive: true, force: true });
  }
  return dest;
}

/** Borra de la papelera los elementos con más de 30 días. Devuelve cuántos. */
export async function purgeTrash(paths: HostPaths, now: number = Date.now()): Promise<number> {
  const dir = papeleraDir(paths);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }
  let purged = 0;
  for (const name of names) {
    const full = join(dir, name);
    const st = await lstat(full).catch(() => undefined);
    if (!st || now - st.mtimeMs <= TRASH_TTL_MS) continue;
    await rm(full, { recursive: true, force: true });
    purged++;
  }
  return purged;
}

/** Purga al arrancar y cada 24 h. Devuelve la función que lo detiene. */
export function startTrashPurge(paths: HostPaths): () => void {
  const run = (): void => {
    purgeTrash(paths).then(
      (n) => {
        if (n > 0) log(`Papelera: ${n} elemento(s) con más de 30 días eliminados.`);
      },
      (err: unknown) => logError(`No se pudo purgar la papelera (${describeError(err)}).`),
    );
  };
  run();
  const timer = setInterval(run, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Contexto de archivos del host (carpeta personal = homedir). */
export function fsContextFor(paths: HostPaths, workspace: string): FsContext {
  return {
    workspace,
    home: homedir(),
    flavor: hostFlavor(),
    trash: (abs) => trashPath(paths, abs),
  };
}

export function execContextFor(workspace: string, signal: AbortSignal): ExecContext {
  return { shell: hostShell(), workspace, home: homedir(), flavor: hostFlavor(), signal };
}
