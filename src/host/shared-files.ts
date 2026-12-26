// Archivos que Lemo compartió en cada conversación (evento file_shared). Van aparte de la conversación
// porque su formato sincronizado no admite campos nuevos. Un archivo cifrado por conversación.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_CAPTION } from "../main/media/sniff";
import type { SessionFileEntry } from "../shared/host-protocol";
import type { SharedFile } from "../shared/types";
import { SerialQueue, isRecord, removeIfExists, writeFileAtomic } from "./util";

/** Tope por conversación; al pasarlo salen los más antiguos. */
export const MAX_SHARED_FILES = 100;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Cifrado en reposo con la clave del host (sealJson/openJson de storage.ts). */
export interface Codec {
  seal(value: unknown): string;
  open(text: string): unknown;
}

function parseEntry(raw: unknown): SessionFileEntry | undefined {
  if (!isRecord(raw) || typeof raw.at !== "number" || !Number.isFinite(raw.at) || !isRecord(raw.file)) return undefined;
  const f = raw.file;
  if (typeof f.id !== "string" || typeof f.name !== "string" || typeof f.path !== "string") return undefined;
  return { file: copyOf(f as unknown as SharedFile), at: raw.at };
}

const isSide = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 100_000;

/** Solo los campos del contrato. */
function copyOf(f: SharedFile): SharedFile {
  return {
    id: f.id,
    name: f.name,
    size: typeof f.size === "number" && Number.isFinite(f.size) ? f.size : 0,
    machine: f.machine === "pc" ? "pc" : "host",
    path: f.path,
    ...(typeof f.hostName === "string" ? { hostName: f.hostName } : {}),
    ...(typeof f.mime === "string" && f.mime.length <= 100 ? { mime: f.mime } : {}),
    ...(isSide(f.width) && isSide(f.height) ? { width: f.width, height: f.height } : {}),
    ...(typeof f.caption === "string" && f.caption !== "" ? { caption: f.caption.slice(0, MAX_CAPTION) } : {}),
  };
}

export class SharedFileStore {
  /** Lecturas y escrituras en orden: una consulta ve lo que se apuntó antes. */
  private readonly queue = new SerialQueue();

  constructor(
    private readonly dir: string,
    private readonly codec: Codec,
  ) {}

  /** `exists` se comprueba dentro de la cola: si la conversación se borró entretanto, no se apunta nada. */
  add(sessionId: string, file: SharedFile, at: number, exists: () => boolean): Promise<void> {
    return this.queue.run(async () => {
      if (!ID_RE.test(sessionId) || !exists()) return;
      const items = (await this.read(sessionId)).filter((it) => it.file.id !== file.id);
      items.push({ file: copyOf(file), at });
      await writeFileAtomic(this.path(sessionId), this.codec.seal(items.slice(-MAX_SHARED_FILES)));
    });
  }

  list(sessionId: string): Promise<SessionFileEntry[]> {
    return this.queue.run(async () => (ID_RE.test(sessionId) ? this.read(sessionId) : []));
  }

  remove(sessionId: string): Promise<void> {
    return this.queue.run(async () => {
      if (ID_RE.test(sessionId)) await removeIfExists(this.path(sessionId));
    });
  }

  /** Al arrancar: quita lo de conversaciones que ya no están (p. ej. se apagó a mitad de un borrado). */
  prune(keep: ReadonlySet<string>): Promise<void> {
    return this.queue.run(async () => {
      let names: string[];
      try {
        names = await readdir(this.dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (!name.endsWith(".json") || keep.has(name.slice(0, -".json".length))) continue;
        await removeIfExists(join(this.dir, name));
      }
    });
  }

  private path(sessionId: string): string {
    return join(this.dir, `${sessionId}.json`);
  }

  /** Un archivo que falta o no se puede leer cuenta como vacío. */
  private async read(sessionId: string): Promise<SessionFileEntry[]> {
    try {
      const raw = this.codec.open(await readFile(this.path(sessionId), "utf8"));
      return Array.isArray(raw) ? raw.map(parseEntry).filter((e): e is SessionFileEntry => e !== undefined) : [];
    } catch {
      return [];
    }
  }
}
