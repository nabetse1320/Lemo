// Utilidades de Lemo Host: errores HTTP, rutas de datos, escritura atómica, colas y registro.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Versión del servicio (la reporta /v1/ping). */
export const HOST_VERSION = "0.1.0";

/** Error con estado HTTP y mensaje en español, pensado para devolverse tal cual al cliente. */
export class HostError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/** Carpeta de datos: LEMO_HOST_HOME o ~/.lemo-host. */
export function dataHome(): string {
  const env = process.env.LEMO_HOST_HOME?.trim();
  return env ? env : join(homedir(), ".lemo-host");
}

/** Crea la carpeta (y la deja solo para su dueño en sistemas POSIX). */
export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(path, 0o700);
}

/** Escribe un archivo de forma atómica (temporal + rename) con permisos 0600. */
export async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/** Borra un archivo si existe. */
export async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

/** Cola en serie: cada tarea empieza cuando acaba la anterior. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const p = this.tail.then(task);
    this.tail = p.catch(() => undefined);
    return p;
  }
}

/** Registro de una línea con marca de tiempo (lo recoge svlogd en el servidor). */
export function log(msg: string): void {
  console.log(`${new Date().toISOString()} ${msg}`);
}

export function logError(msg: string): void {
  console.error(`${new Date().toISOString()} ERROR ${msg}`);
}

/** Descripción corta y segura de un error (sin mensajes que puedan traer contenido). */
export function describeError(err: unknown): string {
  if (err instanceof HostError) return err.code;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.name : "error desconocido";
}
