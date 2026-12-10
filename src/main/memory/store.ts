// Almacén cifrado de la memoria a largo plazo (main process). Nunca loguea el contenido de los recuerdos.
import { app, safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MemoryItem } from "../../shared/types";
import { TOMBSTONE_TTL_MS, wins, type IndexEntry } from "../../shared/host-protocol";
import { MAX_MEMORIES, MAX_MEMORY_TEXT, type IMemory } from "./types";

const FILE_VERSION = 1;
const LOCKED_MESSAGE = "No puedo leer la memoria guardada, así que no la sobrescribo.";
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** Recuerdos nuevos: "m" + 6 caracteres. Los antiguos ("m1", "m2"…) siguen siendo válidos. */
const NEW_ID_LENGTH = 6;
const MAX_ID_ATTEMPTS = 100;

type Raw = Record<string, unknown>;

interface Tombstone {
  id: string;
  deletedAt: number;
}

interface MemoryData {
  /** Contador de los ids antiguos ("m1", "m2"…). Ya no se usa para ids nuevos; se conserva por compatibilidad. */
  nextId: number;
  items: MemoryItem[];
  /** Recuerdos borrados recientemente, para que el borrado llegue al host. */
  tombstones: Tombstone[];
}

type Stored = { v: typeof FILE_VERSION; enc: string } | { v: typeof FILE_VERSION; plain: MemoryData };

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyData(): MemoryData {
  return { nextId: 1, items: [], tombstones: [] };
}

/** Copia solo las lápidas válidas y no caducadas (una por id, la más reciente). */
function sanitizeTombstones(value: unknown): Tombstone[] {
  if (!Array.isArray(value)) return [];
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  const byId = new Map<string, number>();
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const { id, deletedAt } = raw;
    if (typeof id !== "string" || id === "") continue;
    if (typeof deletedAt !== "number" || !Number.isFinite(deletedAt) || deletedAt < cutoff) continue;
    const prev = byId.get(id);
    if (prev === undefined || deletedAt > prev) byId.set(id, deletedAt);
  }
  return [...byId].map(([id, deletedAt]) => ({ id, deletedAt }));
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
  out.tombstones = sanitizeTombstones(value.tombstones);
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

/** Id nuevo, globalmente único en la práctica: "m" + 6 caracteres [a-z0-9]. No reutiliza ids vivos ni lápidas. */
function newMemoryId(data: MemoryData): string {
  const taken = new Set<string>([...data.items.map((m) => m.id), ...data.tombstones.map((t) => t.id)]);
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
    let id = "m";
    for (let i = 0; i < NEW_ID_LENGTH; i++) id += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
    if (!taken.has(id)) return id;
  }
  throw new Error("No pude crear un id para el recuerdo. Inténtalo de nuevo.");
}

/** Un recuerdo que llega del host: se comprueba antes de guardarlo. */
function isValidRemoteItem(value: unknown): value is MemoryItem {
  if (!isRecord(value)) return false;
  const { id, text, createdAt, updatedAt } = value;
  if (typeof id !== "string" || !/^m[a-z0-9]{1,40}$/.test(id)) return false;
  if (typeof text !== "string" || text.trim() === "" || text.trim().length > MAX_MEMORY_TEXT) return false;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return false;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return false;
  return true;
}

/** Entrada de sincronización de un id dentro de los datos (recuerdo vivo o lápida). */
function entryIn(data: MemoryData, id: string): IndexEntry | undefined {
  const live = data.items.find((m) => m.id === id);
  if (live) return { id, updatedAt: live.updatedAt };
  const tomb = data.tombstones.find((t) => t.id === id);
  return tomb ? { id, deletedAt: tomb.deletedAt } : undefined;
}

/** Añade o reemplaza la lápida de un id, conservando la más reciente. */
function setTombstone(data: MemoryData, id: string, deletedAt: number): void {
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  data.tombstones = data.tombstones.filter((t) => t.id !== id && t.deletedAt >= cutoff);
  if (deletedAt >= cutoff) data.tombstones.push({ id, deletedAt });
}

export class MemoryStore implements IMemory {
  private data: MemoryData = emptyData();
  /** true si el archivo cifrado no se pudo leer: no se sobrescribe para no perder datos. */
  private locked = false;
  /** Cola de escrituras: evita que add/update/remove concurrentes se pisen. */
  private queue: Promise<void> = Promise.resolve();
  /** Avisos de cambios locales (no los que llegan por sincronización). */
  private listeners: Array<() => void> = [];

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
      await this.mutate(() => ({ value: undefined, changed: true }), false).catch(() => undefined);
    }
  }

  list(): MemoryItem[] {
    return structuredClone(this.data.items);
  }

  /** Copia de un recuerdo por id, o undefined si no existe. */
  get(id: string): MemoryItem | undefined {
    const item = this.data.items.find((m) => m.id === id);
    return item ? structuredClone(item) : undefined;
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
      const item: MemoryItem = { id: newMemoryId(draft), text: clean, createdAt: now, updatedAt: now };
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
      setTombstone(draft, id, Date.now());
      return { value: undefined, changed: true };
    });
  }

  clear(): Promise<void> {
    return this.mutate((draft) => {
      const now = Date.now();
      for (const item of draft.items) setTombstone(draft, item.id, now);
      draft.items = [];
      return { value: undefined, changed: true };
    });
  }

  // ---------- Sincronización con Lemo Host ----------

  /** Índice para sincronizar: recuerdos (id y updatedAt) y borrados recientes (id y deletedAt). */
  index(): IndexEntry[] {
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    const out: IndexEntry[] = this.data.items.map((m) => ({ id: m.id, updatedAt: m.updatedAt }));
    for (const t of this.data.tombstones) {
      if (t.deletedAt >= cutoff) out.push({ id: t.id, deletedAt: t.deletedAt });
    }
    return out;
  }

  /**
   * Aplica un recuerdo que llegó del host si gana sobre lo local. Un recuerdo nuevo no entra si la
   * memoria ya está llena (se descarta con un aviso). Si la memoria está bloqueada, no escribe.
   */
  applyRemote(item: MemoryItem): Promise<void> {
    return this.mutate((draft) => {
      if (!isValidRemoteItem(item)) {
        console.warn("Un recuerdo recibido del host no es válido; lo ignoro.");
        return { value: undefined, changed: false };
      }
      if (!wins({ id: item.id, updatedAt: item.updatedAt }, entryIn(draft, item.id))) {
        return { value: undefined, changed: false };
      }
      const text = item.text.trim();
      const existing = draft.items.find((m) => m.id === item.id);
      if (!existing && draft.items.length >= MAX_MEMORIES) {
        console.warn("La memoria local está llena; no guardo un recuerdo recibido del host.");
        return { value: undefined, changed: false };
      }
      draft.tombstones = draft.tombstones.filter((t) => t.id !== item.id);
      if (existing) {
        existing.text = text;
        existing.createdAt = item.createdAt;
        existing.updatedAt = item.updatedAt;
      } else {
        draft.items.push({ id: item.id, text, createdAt: item.createdAt, updatedAt: item.updatedAt });
      }
      return { value: undefined, changed: true };
    }, false);
  }

  /**
   * Aplica un borrado que llegó del host: quita el recuerdo si lo local no es más reciente y guarda
   * la lápida. Si la memoria está bloqueada, no escribe.
   */
  applyRemoteDelete(id: string, deletedAt: number): Promise<void> {
    return this.mutate((draft) => {
      if (typeof id !== "string" || id === "" || !Number.isFinite(deletedAt)) {
        return { value: undefined, changed: false };
      }
      const live = draft.items.find((m) => m.id === id);
      if (live && live.updatedAt > deletedAt) return { value: undefined, changed: false };
      if (live) draft.items = draft.items.filter((m) => m.id !== id);
      const current = draft.tombstones.find((t) => t.id === id);
      if (current && current.deletedAt >= deletedAt && !live) return { value: undefined, changed: false };
      setTombstone(draft, id, deletedAt);
      return { value: undefined, changed: true };
    }, false);
  }

  /** Avisa después de cada cambio local (añadir, editar, borrar, vaciar). No se llama con los cambios del host. */
  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // Un oyente que falla no debe romper el almacén.
      }
    }
  }

  /**
   * Aplica un cambio sobre una copia de los datos y, si `changed`, lo guarda. Todo pasa por la
   * cola: las escrituras se ejecutan una a una y cada una parte del estado ya confirmado.
   * notifyLocal = true avisa a los oyentes de cambios locales (no para cambios del host).
   */
  private mutate<T>(
    fn: (draft: MemoryData) => { value: T; changed: boolean },
    notifyLocal = true,
  ): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.locked) throw new Error(LOCKED_MESSAGE);
      const draft = structuredClone(this.data);
      const { value, changed } = fn(draft);
      if (changed) {
        await this.persist(draft);
        this.data = draft;
        if (notifyLocal) this.notify();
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
