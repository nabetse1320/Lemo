// Actualizaciones de Lemo instalado: lee el manifiesto que deja scripts/release.mjs en la carpeta de
// versiones (release/ del proyecto) y, si hay una versión más nueva, ejecuta su instalador.
import { app } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import type { UpdateStatus } from "../shared/types";

/** Nombre del manifiesto dentro de la carpeta de versiones (lo escribe scripts/release.mjs). */
export const UPDATE_MANIFEST = "lemo-update.json";

interface Manifest {
  version: string;
  /** Nombre del instalador dentro de la carpeta (sin rutas). */
  file: string;
  /** SHA-512 del instalador en hexadecimal. */
  sha512: string;
}

type Version = [number, number, number];

function parseVersion(text: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isNewer(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function parseManifest(raw: string): Manifest | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { version, file, sha512 } = data as Record<string, unknown>;
  if (typeof version !== "string" || !parseVersion(version)) return null;
  // Solo un nombre de archivo .exe de la misma carpeta: nada de rutas.
  if (typeof file !== "string" || path.basename(file) !== file || !/\.exe$/i.test(file)) return null;
  if (typeof sha512 !== "string" || !/^[0-9a-f]{128}$/i.test(sha512)) return null;
  return { version, file, sha512: sha512.toLowerCase() };
}

function sha512Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Carpeta de versiones. Instalado: la que release.mjs grabó en package.json (lemoUpdateDir).
 * LEMO_UPDATE_DIR la sustituye (pruebas). Sin instalar y sin esa variable: null (versión de desarrollo).
 */
function updateFolder(): string | null {
  const env = process.env.LEMO_UPDATE_DIR;
  if (env) return env;
  if (!app.isPackaged) return null;
  try {
    const pkg: unknown = JSON.parse(readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"));
    const dir = (pkg as { lemoUpdateDir?: unknown }).lemoUpdateDir;
    return typeof dir === "string" && dir ? dir : null;
  } catch {
    return null;
  }
}

export interface UpdaterDeps {
  /** Cada vez que cambia el estado (para la interfaz y la bandeja). */
  onChange: (status: UpdateStatus) => void;
  /** Cierra Lemo con normalidad tras lanzar el instalador. */
  quit: () => void;
}

export class Updater {
  private status: UpdateStatus;
  private installing = false;

  constructor(private readonly deps: UpdaterDeps) {
    const current = app.getVersion();
    this.status = updateFolder() ? { current, state: "current", latest: null } : { current, state: "dev", latest: null };
  }

  get(): UpdateStatus {
    return this.status;
  }

  async check(): Promise<UpdateStatus> {
    const current = app.getVersion();
    const folder = updateFolder();
    let next: UpdateStatus;
    if (!folder) {
      next = { current, state: "dev", latest: null };
    } else {
      const found = await this.readManifest(folder);
      if ("error" in found) {
        next = { current, state: "unavailable", latest: null, message: found.error };
      } else {
        const mine = parseVersion(current);
        const theirs = parseVersion(found.manifest.version);
        const newer = mine !== null && theirs !== null && isNewer(theirs, mine);
        next = { current, state: newer ? "available" : "current", latest: found.manifest.version };
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(this.status);
    this.status = next;
    if (changed) this.deps.onChange(next);
    return next;
  }

  /** Comprueba el instalador (versión y SHA-512), lo lanza en silencio y cierra Lemo. */
  async install(): Promise<void> {
    if (this.installing) return;
    const folder = updateFolder();
    if (!folder) throw new Error("Este Lemo no está instalado: se actualiza al reconstruirlo.");
    const found = await this.readManifest(folder);
    if ("error" in found) throw new Error(found.error);
    const mine = parseVersion(app.getVersion());
    const theirs = parseVersion(found.manifest.version);
    if (!mine || !theirs || !isNewer(theirs, mine)) throw new Error("Ya tienes la última versión.");

    const installer = path.join(folder, found.manifest.file);
    let digest: string;
    try {
      digest = await sha512Of(installer);
    } catch {
      throw new Error(`No encuentro el instalador ${found.manifest.file}.`);
    }
    if (digest !== found.manifest.sha512) {
      throw new Error("El instalador no coincide con el manifiesto; vuelve a generar la versión.");
    }

    this.installing = true;
    // /S: sin preguntas; --updated --force-run: al terminar vuelve a abrir Lemo.
    const child = spawn(installer, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (err) => reject(err));
    }).catch((err: unknown) => {
      this.installing = false;
      throw new Error(`No pude abrir el instalador: ${err instanceof Error ? err.message : String(err)}`);
    });
    child.unref();
    // El instalador espera a que Lemo se cierre antes de copiar los archivos.
    this.deps.quit();
  }

  private async readManifest(folder: string): Promise<{ manifest: Manifest } | { error: string }> {
    let raw: string;
    try {
      raw = await fs.readFile(path.join(folder, UPDATE_MANIFEST), "utf8");
    } catch {
      return { error: `No encuentro la carpeta de versiones (${folder}).` };
    }
    const manifest = parseManifest(raw);
    return manifest ? { manifest } : { error: "El manifiesto de versiones no es válido." };
  }
}
