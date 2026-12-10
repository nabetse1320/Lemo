// Almacén cifrado de las conversaciones guardadas (main process). Un archivo cifrado por conversación.
// Nunca loguea el texto de las conversaciones.
import { app, safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PROVIDERS,
  type Session,
  type SessionSummary,
  type SessionTurn,
} from "../../shared/types";
import { TOMBSTONE_TTL_MS, wins, type IndexEntry } from "../../shared/host-protocol";

/** Máximo de conversaciones guardadas; al superarlo se borran las más antiguas. */
export const MAX_SESSIONS = 200;
/** Máximo de mensajes por conversación; se descartan los más antiguos. */
export const MAX_SESSION_MESSAGES = 1000;

const FILE_VERSION = 1;
const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const INVALID_ID_MESSAGE = "Id de conversación no válido.";
const NO_CIPHER_MESSAGE = "No hay cifrado disponible en este equipo, así que no guardo la conversación.";
/** Lápidas de borrados (solo ids y fechas, sin contenido). No empieza por id válido, así que load() lo ignora. */
const TOMBSTONES_FILE = "_tombstones.json";

type Raw = Record<string, unknown>;

interface StoredFile {
  v: typeof FILE_VERSION;
  /** Contenido de la conversación (JSON) cifrado con safeStorage, en base64. */
  enc: string;
}

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

/** Id nuevo: marca de tiempo en base 36 y 6 caracteres aleatorios. */
export function newSessionId(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
  return `${Date.now().toString(36)}-${suffix}`;
}

/** Copia solo los mensajes válidos. */
function sanitizeTurn(value: unknown): SessionTurn | null {
  if (!isRecord(value)) return null;
  const { role, text, at } = value;
  if (role !== "user" && role !== "assistant") return null;
  if (typeof text !== "string" || text.trim() === "") return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { role, text, at };
}

/** Copia solo los datos válidos de una conversación. Devuelve null si no sirve. */
function sanitizeSession(value: unknown): Session | null {
  if (!isRecord(value)) return null;
  const { id, title, createdAt, updatedAt, provider, model, messages } = value;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  if (typeof title !== "string") return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return null;
  const found = PROVIDERS.find((p) => p.id === provider);
  if (!found) return null;
  if (typeof model !== "string") return null;
  if (!Array.isArray(messages)) return null;

  const list: unknown[] = messages;
  const turns: SessionTurn[] = [];
  for (const raw of list) {
    const turn = sanitizeTurn(raw);
    if (turn) turns.push(turn);
  }
  const kept = turns.slice(-MAX_SESSION_MESSAGES);
  return {
    id,
    title,
    createdAt,
    updatedAt,
    messageCount: kept.length,
    provider: found.id,
    model,
    messages: kept,
  };
}

function summaryOf(s: Session): SessionSummary {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: s.messageCount,
    provider: s.provider,
    model: s.model,
  };
}

export class SessionStore {
  private sessions = new Map<string, Session>();
  /** Borrados recientes: id -> deletedAt. Se usan para que el borrado llegue al host. */
  private tombstones = new Map<string, number>();
  /** Avisos de cambios locales (no de los que llegan por sincronización). */
  private listeners: Array<() => void> = [];
  /** Cola de escrituras y borrados: se ejecutan uno a uno, en orden. */
  private queue: Promise<void> = Promise.resolve();

  private dir(): string {
    return path.join(app.getPath("userData"), "sessions");
  }

  private fileFor(id: string): string {
    return path.join(this.dir(), `${id}.json`);
  }

  /**
   * Carga todas las conversaciones. Ausente = vacío. Las ilegibles o no válidas se ignoran
   * (y no se borran), así que nunca se pierden datos por un fallo de lectura.
   */
  async load(): Promise<void> {
    this.sessions.clear();
    let changed = this.loadTombstones();

    let names: string[];
    try {
      names = fs.readdirSync(this.dir());
    } catch (err) {
      if (!isNotFound(err)) throw err;
      names = [];
    }

    const reEncrypt: Session[] = [];
    for (const name of names) {
      if (name === TOMBSTONES_FILE || !name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      if (!ID_PATTERN.test(id)) continue;
      const read = await this.readFile(id);
      if (!read) continue;
      this.sessions.set(id, read.session);
      if (read.reEncrypt) reEncrypt.push(read.session);
    }

    // Si una conversación y su lápida coexisten, gana la más reciente (misma regla que el host).
    for (const [id, deletedAt] of [...this.tombstones]) {
      const live = this.sessions.get(id);
      if (!live) continue;
      changed = true;
      if (live.updatedAt > deletedAt) {
        this.tombstones.delete(id);
      } else {
        fs.rmSync(this.fileFor(id), { force: true });
        this.sessions.delete(id);
      }
    }
    if (changed) this.saveTombstonesQuietly();

    // Cifrada con una clave antigua: se vuelve a guardar (mejor esfuerzo).
    for (const session of reEncrypt) {
      await this.enqueue(() => this.writeFile(session)).catch(() => undefined);
    }
  }

  /** Resúmenes de las conversaciones, de la más reciente a la más antigua. Sin mensajes. */
  list(): SessionSummary[] {
    return [...this.sessions.values()].map(summaryOf).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Copia completa de una conversación, o undefined si no existe. */
  get(id: string): Session | undefined {
    if (!ID_PATTERN.test(id)) return undefined;
    const s = this.sessions.get(id);
    return s ? structuredClone(s) : undefined;
  }

  /** Guarda (o reemplaza) una conversación y aplica el límite de MAX_SESSIONS. */
  save(session: Session): Promise<void> {
    const clean = sanitizeSession(session);
    if (!clean) return Promise.reject(new Error("La conversación no es válida."));
    return this.enqueue(async () => {
      await this.writeFile(clean);
      this.sessions.set(clean.id, clean);
      if (this.tombstones.delete(clean.id)) this.saveTombstones();
      await this.prune();
      this.notify();
    });
  }

  /** Borra una conversación guardada por Lemo. Las que no se pudieron leer no se tocan. */
  remove(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) return Promise.reject(new Error(INVALID_ID_MESSAGE));
    return this.enqueue(async () => {
      if (!this.sessions.has(id)) return;
      fs.rmSync(this.fileFor(id), { force: true });
      this.sessions.delete(id);
      this.tombstones.set(id, Date.now());
      this.saveTombstones();
      this.notify();
    });
  }

  /** Borra todas las conversaciones que se cargaron o se crearon. */
  clear(): Promise<void> {
    return this.enqueue(async () => {
      if (this.sessions.size === 0) return;
      const now = Date.now();
      for (const id of [...this.sessions.keys()]) {
        fs.rmSync(this.fileFor(id), { force: true });
        this.sessions.delete(id);
        this.tombstones.set(id, now);
      }
      this.saveTombstones();
      this.notify();
    });
  }

  // ---------- Sincronización con Lemo Host ----------

  /**
   * Índice para sincronizar: las conversaciones (id y updatedAt) y los borrados recientes
   * (id y deletedAt). Las lápidas más antiguas que TOMBSTONE_TTL_MS no se incluyen.
   */
  index(): IndexEntry[] {
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    const out: IndexEntry[] = [];
    for (const s of this.sessions.values()) out.push({ id: s.id, updatedAt: s.updatedAt });
    for (const [id, deletedAt] of this.tombstones) {
      if (deletedAt >= cutoff) out.push({ id, deletedAt });
    }
    return out;
  }

  /**
   * Aplica una conversación que llegó del host. Solo se escribe si gana sobre lo local (una lápida
   * más reciente la impide). No avisa de cambios locales.
   */
  applyRemote(value: Session): Promise<void> {
    return this.enqueue(async () => {
      const clean = sanitizeSession(value);
      if (!clean) {
        console.warn("Una conversación recibida del host no es válida; la ignoro.");
        return;
      }
      if (!wins({ id: clean.id, updatedAt: clean.updatedAt }, this.entryOf(clean.id))) return;
      await this.writeFile(clean);
      this.sessions.set(clean.id, clean);
      if (this.tombstones.delete(clean.id)) this.saveTombstones();
      await this.prune();
    });
  }

  /**
   * Aplica un borrado que llegó del host: quita la conversación si lo local no es más reciente y
   * guarda la lápida. No avisa de cambios locales.
   */
  applyRemoteDelete(id: string, deletedAt: number): Promise<void> {
    return this.enqueue(async () => {
      if (!ID_PATTERN.test(id) || !Number.isFinite(deletedAt)) return;
      const live = this.sessions.get(id);
      if (live && live.updatedAt > deletedAt) return; // se editó después del borrado: vuelve

      let changed = false;
      if (live) {
        fs.rmSync(this.fileFor(id), { force: true });
        this.sessions.delete(id);
        changed = true;
      }
      const current = this.tombstones.get(id);
      const fresh = deletedAt >= Date.now() - TOMBSTONE_TTL_MS;
      if (fresh && (current === undefined || deletedAt > current)) {
        this.tombstones.set(id, deletedAt);
        changed = true;
      }
      if (changed) this.saveTombstones();
    });
  }

  /** Avisa después de cada cambio local (guardar, borrar, vaciar). No se llama con los cambios del host. */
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

  /** Entrada actual de un id (conversación viva o lápida), o undefined. */
  private entryOf(id: string): IndexEntry | undefined {
    const live = this.sessions.get(id);
    if (live) return { id, updatedAt: live.updatedAt };
    const deletedAt = this.tombstones.get(id);
    return deletedAt === undefined ? undefined : { id, deletedAt };
  }

  /** Carga las lápidas (sin las caducadas). Devuelve true si el archivo debe reescribirse. */
  private loadTombstones(): boolean {
    this.tombstones.clear();
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(this.dir(), TOMBSTONES_FILE), "utf8").replace(/^﻿/, ""));
    } catch (err) {
      if (!isNotFound(err)) console.error("No pude leer las lápidas de conversaciones; las ignoro.");
      return false;
    }
    if (!Array.isArray(raw)) return false;
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const { id, deletedAt } = item;
      if (typeof id !== "string" || !ID_PATTERN.test(id)) continue;
      if (typeof deletedAt !== "number" || !Number.isFinite(deletedAt) || deletedAt < cutoff) continue;
      this.tombstones.set(id, deletedAt);
    }
    return this.tombstones.size !== raw.length;
  }

  private saveTombstones(): void {
    const list = [...this.tombstones].map(([id, deletedAt]) => ({ id, deletedAt }));
    fs.mkdirSync(this.dir(), { recursive: true });
    const file = path.join(this.dir(), TOMBSTONES_FILE);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  private saveTombstonesQuietly(): void {
    try {
      this.saveTombstones();
    } catch {
      console.error("No pude guardar las lápidas de conversaciones.");
    }
  }

  /**
   * Borra las más antiguas (por updatedAt) que superen MAX_SESSIONS. Se llama dentro de la cola.
   * Cada una deja lápida, así no vuelve a bajar del host y el límite se propaga igual en todos los equipos.
   */
  private async prune(): Promise<void> {
    const excess = this.sessions.size - MAX_SESSIONS;
    if (excess <= 0) return;
    const oldest = [...this.sessions.values()]
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(0, excess);
    const now = Date.now();
    for (const s of oldest) {
      fs.rmSync(this.fileFor(s.id), { force: true });
      this.sessions.delete(s.id);
      this.tombstones.set(s.id, now);
    }
    this.saveTombstones();
  }

  /** Ejecuta fn después de las operaciones anteriores. Un fallo no bloquea las siguientes. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Lee y descifra un archivo. Devuelve null (sin borrar nada) si no se puede usar. */
  private async readFile(id: string): Promise<{ session: Session; reEncrypt: boolean } | null> {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.fileFor(id), "utf8").replace(/^﻿/, ""));
    } catch {
      console.error("No pude leer una conversación guardada; la ignoro.");
      return null;
    }
    if (!isRecord(raw) || raw.v !== FILE_VERSION || typeof raw.enc !== "string") {
      console.error("Una conversación guardada tiene un formato desconocido; la ignoro.");
      return null;
    }
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        console.error("No hay cifrado disponible para leer las conversaciones; las ignoro.");
        return null;
      }
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(raw.enc, "base64"));
      const session = sanitizeSession(JSON.parse(result));
      if (!session || session.id !== id) {
        console.error("Una conversación guardada no es válida; la ignoro.");
        return null;
      }
      return { session, reEncrypt: shouldReEncrypt };
    } catch {
      console.error("No pude descifrar una conversación guardada; la ignoro.");
      return null;
    }
  }

  /** Escribe el archivo cifrado de forma atómica (tmp + rename), con permisos solo del usuario. */
  private async writeFile(session: Session): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error(NO_CIPHER_MESSAGE);
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(session));
    const body: StoredFile = { v: FILE_VERSION, enc: enc.toString("base64") };
    fs.mkdirSync(this.dir(), { recursive: true });
    const file = this.fileFor(session.id);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }
}
