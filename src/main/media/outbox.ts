// Carpeta propia de las imágenes que Lemo muestra en el chat. Solo se borran archivos que creó
// Lemo (se reconocen por el nombre) y solo dentro de ella.
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SharedFile } from "../../shared/types";
import { imageSize, MAX_CAPTION, sniffMedia } from "./sniff";

export const OUTBOX_MAX_FILES = 200;
export const OUTBOX_MAX_BYTES = 200 * 1024 * 1024;
/** Tope de una imagen suelta. */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/** lemo-<conversación>-<fecha>-<azar>.<ext>: la conversación va como huella, así cualquier id vale de nombre. */
const OWN_NAME = /^lemo-([0-9a-f]{16})-(\d{13})-[0-9a-f]{8}\.(jpg|png|gif|webp)$/;

const keyOf = (sessionId: string): string => createHash("sha256").update(sessionId).digest("hex").slice(0, 16);

interface Own { name: string; key: string; at: number; size: number }

export class ImageOutbox {
  /** Una operación detrás de otra: un borrado ve lo que se guardó antes. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    readonly dir: string,
    private readonly limits = { files: OUTBOX_MAX_FILES, bytes: OUTBOX_MAX_BYTES },
  ) {}

  /** Guarda la imagen tal como la recibió el modelo y devuelve la tarjeta para el chat. */
  save(
    sessionId: string,
    image: { data: string },
    opts: { caption?: string; machine: "host" | "pc"; hostName?: string; now?: number },
  ): Promise<SharedFile> {
    return this.run(async () => {
      const bytes = Buffer.from(image.data, "base64");
      const media = sniffMedia(bytes);
      if (!media || media.kind !== "image") throw new Error("Eso no es una imagen.");
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error("La imagen es demasiado grande.");
      const now = opts.now ?? Date.now();
      const name = `lemo-${keyOf(sessionId)}-${String(now).padStart(13, "0")}-${randomBytes(4).toString("hex")}.${media.ext}`;
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(join(this.dir, name), bytes, { flag: "wx", mode: 0o600 });
      await this.trim(name);
      const caption = opts.caption?.trim().slice(0, MAX_CAPTION);
      // Hora local, para que el nombre diga cuándo fue.
      const stamp = new Date(now - new Date(now).getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
      return {
        id: randomBytes(12).toString("base64url"),
        name: `imagen-${stamp}.${media.ext}`,
        size: bytes.length,
        machine: opts.machine,
        path: join(this.dir, name),
        ...(opts.hostName ? { hostName: opts.hostName } : {}),
        mime: media.mime,
        ...imageSize(bytes),
        ...(caption ? { caption } : {}),
      };
    });
  }

  /** Ruta real si es una imagen de esta carpeta (ni enlaces que salgan de ella ni otros archivos). */
  async owned(path: string): Promise<string | undefined> {
    try {
      const real = await realpath(path);
      if (!OWN_NAME.test(basename(real)) || dirname(real) !== (await realpath(this.dir))) return undefined;
      return (await lstat(real)).isFile() ? real : undefined;
    } catch {
      return undefined;
    }
  }

  removeSession(sessionId: string): Promise<void> {
    const key = keyOf(sessionId);
    return this.removeWhere((f) => f.key === key);
  }

  /** Al arrancar: fuera las imágenes de conversaciones que ya no existen. */
  prune(sessionIds: Iterable<string>): Promise<void> {
    const keep = new Set([...sessionIds].map(keyOf));
    return this.removeWhere((f) => !keep.has(f.key));
  }

  private removeWhere(match: (f: Own) => boolean): Promise<void> {
    return this.run(async () => {
      for (const file of await this.files()) if (match(file)) await unlink(join(this.dir, file.name)).catch(() => undefined);
    });
  }

  /** Las más viejas salen al pasar los topes; la recién guardada se queda. */
  private async trim(keep: string): Promise<void> {
    const files = (await this.files()).sort((a, b) => b.at - a.at || (a.name === keep ? -1 : b.name === keep ? 1 : 0));
    let count = 0;
    let total = 0;
    for (const file of files) {
      count++;
      total += file.size;
      if (file.name !== keep && (count > this.limits.files || total > this.limits.bytes)) {
        await unlink(join(this.dir, file.name)).catch(() => undefined);
      }
    }
  }

  /** Solo archivos normales con nombre de Lemo. */
  private async files(): Promise<Own[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const out: Own[] = [];
    for (const name of names) {
      const m = OWN_NAME.exec(name);
      if (!m) continue;
      const st = await lstat(join(this.dir, name)).catch(() => undefined);
      if (st?.isFile()) out.push({ name, key: m[1], at: Number(m[2]), size: st.size });
    }
    return out;
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
