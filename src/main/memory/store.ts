// Almacén cifrado de la memoria a largo plazo (main process). Nunca loguea el contenido de los recuerdos.
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { MemoryItem } from "../../shared/types";
import { MAX_MEMORIES, MAX_MEMORY_TEXT, type IMemory } from "./types";

const FILE_VERSION = 1;
const LOCKED_MESSAGE = "No puedo leer la memoria guardada, así que no la sobrescribo.";

type Raw = Record<string, unknown>;

interface MemoryData {
  /** Siguiente número para los ids ("m1", "m2"…). Nunca se reutiliza un id. */
  nextId: number;
  items: MemoryItem[];
}

type Stored = { v: typeof FILE_VERSION; enc: string } | { v: typeof FILE_VERSION; plain: MemoryData };

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyData(): MemoryData {
  return { nextId: 1, items: [] };
}

/** Copia solo los recuerdos válidos; descarta cualquier otra cosa del archivo. */
function sanitize(value: unknown): MemoryData {
  const out = emptyData();
  if (!isRecord(value)) return out;

  const seen = new Set<string>();
  let maxId = 0;
  if (Array.isArray(value.items)) {
    for (const raw of value.items) {
      if (!isRecord(raw)) continue;
      const { id, text, createdAt, updatedAt } = raw;
      if (typeof id !== "string" || id === "" || seen.has(id)) continue;
      if (typeof text !== "string" || typeof createdAt !== "number" || typeof updatedAt !== "number") continue;
      if (!Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) continue;
      const clean = text.trim();
      if (clean === "") continue;
      seen.add(id);
      out.items.push({ id, text: clean, createdAt, updatedAt });
      const match = /^m(\d+)$/.exec(id);
      if (match) maxId = Math.max(maxId, Number(match[1]));
    }
  }
  const storedNext =
    typeof value.nextId === "number" && Number.isInteger(value.nextId) && value.nextId > 0 ? value.nextId : 1;
  // Nunca reutilizar un id ya usado, aunque el contador guardado esté por detrás.
  out.nextId = Math.max(storedNext, maxId + 1);
  return out;
}

/** Quita espacios y valida el texto de un recuerdo. Lanza Error en español si no sirve. */
function validateText(text: string): string {
  const clean = text.trim();
  if (clean === "") throw new Error("El recuerdo está vacío.");
  if (clean.length > MAX_MEMORY_TEXT) {
    throw new Error(`El recuerdo es demasiado largo (máximo ${MAX_MEMORY_TEXT} caracteres).`);
  }
  return clean;
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class MemoryStore implements IMemory {
  private data: MemoryData = emptyData();
  /** true si el archivo cifrado no se pudo leer: no se sobrescribe para no perder datos. */
  private locked = false;
  /** Cola de escrituras: evita que add/update/remove concurrentes se pisen. */
  private queue: Promise<void> = Promise.resolve();

  private file(): string {
    return path.join(app.getPath("userData"), "memory.json");
  }

  /** Carga memory.json. Ausente = vacío; ilegible = bloqueado (no se sobrescribe). */
  async load(): Promise<void> {
    this.locked = false;
    const { data, reEncrypt } = await this.readFile();
    this.data = data;
    if (reEncrypt && !this.locked) {
      // Se guardó sin cifrado o con una clave antigua: se vuelve a guardar (mejor esfuerzo).
      await this.mutate(() => ({ value: undefined, changed: true })).catch(() => undefined);
    }
  }

  list(): MemoryItem[] {
    return structuredClone(this.data.items);
  }

  add(text: string): Promise<MemoryItem> {
    let clean: string;
    try {
      clean = validateText(text);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.mutate((draft) => {
      const same = draft.items.find((m) => sameText(m.text, clean));
      if (same) return { value: same, changed: false };
      if (draft.items.length >= MAX_MEMORIES) {
        throw new Error(`La memoria está llena (${MAX_MEMORIES} recuerdos). Borra alguno en Ajustes.`);
      }
      const now = Date.now();
      const item: MemoryItem = { id: `m${draft.nextId}`, text: clean, createdAt: now, updatedAt: now };
      draft.nextId++;
      draft.items.push(item);
      return { value: item, changed: true };
    });
  }

  update(id: string, text: string): Promise<MemoryItem> {
    let clean: string;
    try {
      clean = validateText(text);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.mutate((draft) => {
      const item = draft.items.find((m) => m.id === id);
      if (!item) throw new Error(`No existe el recuerdo ${id}.`);
      item.text = clean;
      item.updatedAt = Date.now();
      return { value: item, changed: true };
    });
  }

  remove(id: string): Promise<void> {
    return this.mutate((draft) => {
      const index = draft.items.findIndex((m) => m.id === id);
      if (index < 0) throw new Error(`No existe el recuerdo ${id}.`);
      draft.items.splice(index, 1);
      return { value: undefined, changed: true };
    });
  }

  clear(): Promise<void> {
    return this.mutate((draft) => {
      draft.items = [];
      return { value: undefined, changed: true };
    });
  }

  /**
   * Aplica un cambio sobre una copia de los datos y, si `changed`, lo guarda. Todo pasa por la
   * cola: las escrituras se ejecutan una a una y cada una parte del estado ya confirmado.
   */
  private mutate<T>(fn: (draft: MemoryData) => { value: T; changed: boolean }): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.locked) throw new Error(LOCKED_MESSAGE);
      const draft = structuredClone(this.data);
      const { value, changed } = fn(draft);
      if (changed) {
        await this.persist(draft);
        this.data = draft;
      }
      return structuredClone(value);
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readFile(): Promise<{ data: MemoryData; reEncrypt: boolean }> {
    const empty = { data: emptyData(), reEncrypt: false };
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.file(), "utf8").replace(/^﻿/, ""));
    } catch (err) {
      if (isNotFound(err)) return empty; // primera vez: no hay memoria guardada
      // Existe pero no se puede leer: no se sobrescribe.
      console.error("No pude leer memory.json; la memoria queda bloqueada hasta revisarlo.");
      this.locked = true;
      return empty;
    }
    if (!isRecord(raw) || raw.v !== FILE_VERSION) {
      console.error("memory.json tiene un formato desconocido; la memoria queda bloqueada.");
      this.locked = true;
      return empty;
    }

    if (typeof raw.enc === "string") {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) {
          console.error("No hay cifrado disponible para leer la memoria; queda bloqueada.");
          this.locked = true;
          return empty;
        }
        // decryptStringAsync también lee lo cifrado con la antigua encryptString.
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(raw.enc, "base64"));
        return { data: sanitize(JSON.parse(result)), reEncrypt: shouldReEncrypt };
      } catch {
        console.error("No pude descifrar la memoria guardada; queda bloqueada para no perderla.");
        this.locked = true;
        return empty;
      }
    }
    // En claro (sin cifrado disponible al guardarse): se cifra en cuanto sea posible.
    const data = sanitize(raw.plain);
    const canEncrypt = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
    return { data, reEncrypt: canEncrypt };
  }

  private async persist(data: MemoryData): Promise<void> {
    const body: Stored = (await safeStorage.isAsyncEncryptionAvailable())
      ? { v: FILE_VERSION, enc: (await safeStorage.encryptStringAsync(JSON.stringify(data))).toString("base64") }
      : { v: FILE_VERSION, plain: data };

    const file = this.file();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}
