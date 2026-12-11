// Memoria a largo plazo del host: la misma semántica que el almacén de escritorio (dedupe, límites,
// ids "m" + 6 caracteres), sobre la colección "memories" de HostStorage. Nunca loguea el contenido.
import { randomInt } from "node:crypto";
import type { IMemory } from "../../main/memory/types";
import { MAX_MEMORIES, MAX_MEMORY_TEXT } from "../../main/memory/types";
import type { MemoryItem } from "../../shared/types";
import type { RecordCollection } from "../storage";
import { SerialQueue } from "../util";

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const NEW_ID_LENGTH = 6;
const MAX_ID_ATTEMPTS = 100;

function validateText(text: string): string {
  const clean = typeof text === "string" ? text.trim() : "";
  if (clean === "") throw new Error("El recuerdo está vacío.");
  if (clean.length > MAX_MEMORY_TEXT) {
    throw new Error(`El recuerdo es demasiado largo (máximo ${MAX_MEMORY_TEXT} caracteres).`);
  }
  return clean;
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isLive(rec: unknown): rec is MemoryItem {
  return typeof rec === "object" && rec !== null && "text" in rec;
}

function copyOf(item: MemoryItem): MemoryItem {
  return { id: item.id, text: item.text, createdAt: item.createdAt, updatedAt: item.updatedAt };
}

export class HostMemory implements IMemory {
  private readonly queue = new SerialQueue();

  constructor(
    private readonly col: RecordCollection,
    private readonly now: () => number = Date.now,
  ) {}

  /** Recuerdos vivos, del más antiguo al más reciente. */
  list(): MemoryItem[] {
    const out: MemoryItem[] = [];
    for (const entry of this.col.index(this.now())) {
      if (!("updatedAt" in entry)) continue;
      const rec = this.col.get(entry.id);
      if (isLive(rec)) out.push(copyOf(rec));
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  add(text: string): Promise<MemoryItem> {
    let clean: string;
    try {
      clean = validateText(text);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.queue.run(async () => {
      const current = this.list();
      const same = current.find((m) => sameText(m.text, clean));
      if (same) return same;
      if (current.length >= MAX_MEMORIES) {
        throw new Error(`La memoria está llena (${MAX_MEMORIES} recuerdos). Borra alguno desde la app.`);
      }
      const now = this.now();
      const item: MemoryItem = { id: this.newId(), text: clean, createdAt: now, updatedAt: now };
      const outcome = await this.col.put(item, item.id);
      if (!outcome.applied) throw new Error("No pude guardar el recuerdo. Inténtalo de nuevo.");
      return copyOf(item);
    });
  }

  update(id: string, text: string): Promise<MemoryItem> {
    let clean: string;
    try {
      clean = validateText(text);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.queue.run(async () => {
      const cur = this.live(id);
      if (!cur) throw new Error(`No existe el recuerdo ${id}.`);
      // Con el mismo milisegundo no gana el cambio (ver wins): se avanza como mínimo 1 ms.
      const next: MemoryItem = { ...copyOf(cur), text: clean, updatedAt: Math.max(this.now(), cur.updatedAt + 1) };
      const outcome = await this.col.put(next, id);
      if (!outcome.applied) throw new Error("No pude guardar el recuerdo. Inténtalo de nuevo.");
      return copyOf(next);
    });
  }

  /** Borra un recuerdo y deja su lápida (para que el borrado llegue a los demás dispositivos). */
  remove(id: string, deletedAt?: number): Promise<void> {
    return this.queue.run(async () => {
      const cur = this.live(id);
      if (!cur) throw new Error(`No existe el recuerdo ${id}.`);
      const at = Math.max(deletedAt ?? this.now(), cur.updatedAt + 1);
      const outcome = await this.col.remove(id, at);
      if (!outcome.applied) throw new Error("No pude borrar el recuerdo. Inténtalo de nuevo.");
    });
  }

  clear(): Promise<void> {
    return this.queue.run(async () => {
      const at = this.now();
      for (const item of this.list()) {
        await this.col.remove(item.id, Math.max(at, item.updatedAt + 1));
      }
    });
  }

  private live(id: string): MemoryItem | undefined {
    const rec = this.col.get(id);
    return isLive(rec) ? rec : undefined;
  }

  /** Id nuevo: "m" + 6 caracteres [a-z0-9], sin reutilizar vivos ni lápidas. */
  private newId(): string {
    const taken = new Set(this.col.index(this.now()).map((e) => e.id));
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
      let id = "m";
      for (let i = 0; i < NEW_ID_LENGTH; i++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
      if (!taken.has(id)) return id;
    }
    throw new Error("No pude crear un id para el recuerdo. Inténtalo de nuevo.");
  }
}
