// Almacén SQLite de conversaciones. Los textos y metadatos privados se cifran antes de guardarlos.
// Nunca loguea el texto de las conversaciones.
import { app, safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  PROVIDERS,
  SESSION_PREVIEW_MESSAGES,
  sanitizeTokenUsage,
  type Session,
  type SessionSummary,
  type SessionTurn,
} from "../../shared/types";
import { TOMBSTONE_TTL_MS, wins, type IndexEntry } from "../../shared/host-protocol";
import type { Checkpoint } from "../context/history";

/** Máximo de conversaciones guardadas; al superarlo se borran las más antiguas. */
export const MAX_SESSIONS = 200;

const FILE_VERSION = 1;
const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const NO_CIPHER_MESSAGE = "No hay cifrado disponible en este equipo, así que no guardo la conversación.";
/** Lápidas de borrados (solo ids y fechas, sin contenido). No empieza por id válido, así que load() lo ignora. */
const TOMBSTONES_FILE = "_tombstones.json";

type Raw = Record<string, unknown>;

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

function readCheckpoint(value: unknown, count: number): Checkpoint | undefined {
  if (!isRecord(value) || value.v !== 1) return;
  const { summary, through, retained } = value;
  if (typeof summary !== "string" || !summary.trim() || summary.length > 6500) return;
  if (typeof through !== "number" || !Number.isSafeInteger(through) || through < 0 || through > count) return;
  if (!Array.isArray(retained) || !retained.length || retained.length > 7) return;
  const turns = retained.map(sanitizeTurn);
  if (turns[0]?.role !== "user" || turns.some(t => !t || t.text.length > 16_384)) return;
  return { v: 1, summary, through, retained: turns as SessionTurn[] };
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
  const usage = sanitizeTokenUsage(value.tokenUsage);
  return {
    id,
    title,
    createdAt,
    updatedAt,
    messageCount: turns.length,
    provider: found.id,
    model,
    ...(usage ? { tokenUsage: usage } : {}),
    messages: turns,
  };
}


interface SessionRow {
  id: string;
  updated_at: number;
  message_count: number;
  details: Uint8Array;
  checkpoint: Uint8Array | null;
}

/** Posiciones que respaldan una vista abierta. Si el host sustituye el prefijo,
 * las lecturas de esa vista deben seguir viendo la misma versión hasta reabrirla. */
export interface SessionView {
  id: string;
  offset: number;
  initialCount: number;
  replacedPrefix?: SessionTurn[];
  deleted?: boolean;
}

function sameTurn(a: SessionTurn | undefined, b: SessionTurn | undefined): boolean {
  return !!a && !!b && a.at === b.at && a.role === b.role && a.text === b.text;
}

/** Conserva ambos lados si el chat se siguió en dos equipos durante una sincronización. */
function mergeTurns(saved: readonly SessionTurn[], incoming: readonly SessionTurn[]): SessionTurn[] {
  const counts = new Map<string, number>();
  const key = (t: SessionTurn) => JSON.stringify([t.at, t.role, t.text]);
  for (const t of saved) {
    const id = key(t);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const merged = [...saved];
  for (const t of incoming) {
    const id = key(t);
    const count = counts.get(id) ?? 0;
    if (count) counts.set(id, count - 1);
    else merged.push(t);
  }
  return merged.sort((a, b) => a.at - b.at);
}

import { RecoveryStore } from "../agent/recovery";
export class SessionStore {
  recovery() {
    if (!this.key) throw new Error(NO_CIPHER_MESSAGE);
    return new RecoveryStore(path.join(this.dir(),"pending"),this.key);
  }
  private db?: DatabaseSync;
  private active?: WeakRef<SessionView>;
  private key?: Buffer;
  private listeners: Array<() => void> = [];
  private queue: Promise<void> = Promise.resolve();

  private dir(): string {
    return path.join(app.getPath("userData"), "sessions");
  }

  private database(): DatabaseSync {
    if (!this.db || !this.key) throw new Error(NO_CIPHER_MESSAGE);
    return this.db;
  }

  async load(): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error(NO_CIPHER_MESSAGE);
    fs.mkdirSync(this.dir(), { recursive: true });
    const db = new DatabaseSync(path.join(this.dir(), "history.sqlite"));
    try {
      db.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY, updated_at REAL NOT NULL, message_count INTEGER NOT NULL,
          details BLOB NOT NULL, checkpoint BLOB
        );
        CREATE TABLE IF NOT EXISTS messages (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, body BLOB NOT NULL,
          PRIMARY KEY (session_id, position)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, deleted_at REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS imported (id TEXT PRIMARY KEY);
      `);
      const wrapped = db.prepare("SELECT value FROM settings WHERE name = 'key'").get()?.value as Uint8Array | undefined;
      if (wrapped) {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(wrapped));
        const key = Buffer.from(result, "base64");
        if (key.length !== 32) throw new Error(NO_CIPHER_MESSAGE);
        this.key = key;
        if (shouldReEncrypt) {
          const encrypted = await safeStorage.encryptStringAsync(result);
          db.prepare("UPDATE settings SET value = ? WHERE name = 'key'").run(encrypted);
        }
      } else {
        // No se sustituye una clave ausente si aún hay material cifrado.
        if (db.prepare("SELECT 1 FROM sessions LIMIT 1").get()) throw new Error(NO_CIPHER_MESSAGE);
        const key = crypto.randomBytes(32);
        const encrypted = await safeStorage.encryptStringAsync(key.toString("base64"));
        db.prepare("INSERT INTO settings (name, value) VALUES ('key', ?)").run(encrypted);
        this.key = key;
      }
      this.db = db;
    } catch (error) {
      db.close();
      this.key = undefined;
      throw error;
    }
    await this.migrate();
  }

  /** En SQLite solo quedan identificadores, fechas de sincronización, recuentos y datos cifrados. */
  private seal(value: unknown, identity: string): Buffer {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key!, iv);
    cipher.setAAD(Buffer.from(identity));
    const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  private unseal<T>(value: Uint8Array, identity: string): T {
    const buffer = Buffer.from(value);
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.key!, buffer.subarray(0, 12));
    decipher.setAAD(Buffer.from(identity));
    decipher.setAuthTag(buffer.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8")) as T;
  }

  private row(id: string): SessionRow | undefined {
    return this.db?.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as unknown as SessionRow | undefined;
  }

  private summary(row: SessionRow): SessionSummary {
    const details = this.unseal<Omit<SessionSummary, "id" | "updatedAt" | "messageCount">>(
      row.details,
      row.id + ":details",
    );
    return {
      ...details,
      // Las conversaciones antiguas no tienen gasto de tokens; si llega basura, se descarta.
      tokenUsage: sanitizeTokenUsage(details.tokenUsage),
      id: row.id,
      updatedAt: row.updated_at,
      messageCount: row.message_count,
    };
  }

  list(): SessionSummary[] {
    const rows = this.db?.prepare("SELECT id, updated_at, message_count, details FROM sessions ORDER BY updated_at DESC").all() ?? [];
    return (rows as unknown as SessionRow[]).map(row => this.summary(row));
  }

  /** Solo hay un grabador de escritorio. Cerrar la vista libera también cualquier copia temporal. */
  track(session: Session): SessionView {
    const view = { id: session.id, offset: session.messageCount - session.messages.length, initialCount: session.messageCount };
    this.active = new WeakRef(view);
    return view;
  }

  *readPrefix(view: SessionView, start: number, end: number, reverse = false): Generator<SessionTurn> {
    if (start >= end || view.deleted) return;
    if (!view.replacedPrefix) {
      yield* this.readMessages(view.id, start, end, reverse);
      return;
    }
    for (let i = start; i < end; i++) yield view.replacedPrefix[reverse ? end - 1 - (i - start) : i];
  }

  /** Intervalo de posiciones absolutas [start, end). Se descifra una fila por iteración. */
  private *readMessages(id: string, start: number, end: number, reverse = false): Generator<SessionTurn> {
    if (end <= start) return;
    const rows = this.database().prepare(`
      SELECT position, body FROM messages
      WHERE session_id = ? AND position >= ? AND position < ?
      ORDER BY position ${reverse ? "DESC" : "ASC"}`);
    let count = 0;
    for (const item of rows.iterate(id, start, end)) {
      count++;
      yield this.unseal<SessionTurn>(item.body as Uint8Array, id + ":" + item.position);
    }
    if (count !== end - start) throw new Error("Faltan mensajes de esta conversación. Vuelve a abrirla.");
  }

  /** La sincronización pide la sesión completa. La vista previa solo necesita el final. */
  get(id: string, limit?: number): Session | undefined {
    const row = this.row(id);
    if (!row) return;
    const start = limit === undefined ? 0 : Math.max(0, row.message_count - limit);
    const messages = Array.from(this.readMessages(id, start, row.message_count));
    return { ...this.summary(row), messages };
  }

  preview(id: string): Session | undefined {
    return this.get(id, SESSION_PREVIEW_MESSAGES);
  }

  checkpoint(id: string): Checkpoint | undefined {
    const row = this.row(id);
    if (!row?.checkpoint) return;
    try {
      return readCheckpoint(this.unseal(row.checkpoint, id + ":checkpoint"), row.message_count);
    } catch {
      // El resumen es desechable. Cada mensaje original se autentica por separado.
      console.warn("No pude recuperar el resumen. Usaré el historial de la conversación.");
      return;
    }
  }

  flush(): Promise<void> {
    return this.queue;
  }

  /** Captura el final de la sesión. El grabador solo añade al array y nunca cambia mensajes previos. */
  save(session: Session, checkpoint?: Checkpoint, view?: SessionView): Promise<void> {
    const offset = view?.offset ?? 0;
    const { messages, ...summary } = session;
    const end = offset + messages.length;
    const savedCheckpoint = readCheckpoint(checkpoint, end);
    return this.enqueue(() => {
      if (view?.deleted) return;
      const row = this.row(summary.id);
      const entry = row ? undefined : this.entryOf(summary.id);
      if (entry && !wins({ id: summary.id, updatedAt: summary.updatedAt }, entry)) return;
      const start = row?.message_count ?? 0;
      // Una sesión borrada mientras estaba abierta no se puede reconstruir solo con su final.
      if (!row && offset > 0) return;
      let incoming = { ...summary, messages, messageCount: end };
      let from = start;
      let base = offset;
      let saved = savedCheckpoint;

      const last = start ? this.database().prepare(
        "SELECT body FROM messages WHERE session_id = ? AND position = ?",
      ).get(summary.id, start - 1)?.body as Uint8Array | undefined : undefined;
      if (view?.replacedPrefix || start > end || (start <= offset && offset > 0) ||
          (last && !sameTurn(this.unseal(last, summary.id + ":" + (start - 1)), messages[start - offset - 1]))) {
        const original = this.get(summary.id)!;
        // Tras una sustitución solo se fusiona lo escrito aquí desde la apertura,
        // sin reinsertar la vista previa antigua ni restaurar su resumen obsoleto.
        const first = view ? view.initialCount - offset : 0;
        const merged = mergeTurns(original.messages, messages.slice(first, end - offset));
        incoming = { ...summary, messages: merged, messageCount: merged.length };
        from = 0;
        base = 0;
        saved = undefined;
      }
      if (row && (incoming.updatedAt < row.updated_at ||
          (incoming.updatedAt === row.updated_at && incoming.messageCount !== row.message_count))) {
        incoming.updatedAt = row.updated_at + 1;
      }
      this.transaction(() => {
        this.write(incoming, from, saved, base);
        this.prune();
      });
      this.notify();
    });
  }

  private write(session: Session, start: number, checkpoint?: Checkpoint, offset = 0): void {
    const db = this.database();
    const { id, updatedAt, messageCount, title, createdAt, provider, model, tokenUsage, messages } = session;
    const details = this.seal({ title, createdAt, provider, model, tokenUsage }, id + ":details");
    const compacted = checkpoint ? this.seal(checkpoint, id + ":checkpoint") : null;
    db.prepare(`
      INSERT INTO sessions VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, message_count = excluded.message_count,
        details = excluded.details, checkpoint = excluded.checkpoint
    `).run(id, updatedAt, messageCount, details, compacted);
    if (start === 0) db.prepare("DELETE FROM messages WHERE session_id = ?").run(id);
    const insert = db.prepare("INSERT INTO messages (session_id, position, body) VALUES (?, ?, ?)");
    for (let i = start; i < messageCount; i++) {
      insert.run(id, i, this.seal(messages[i - offset], id + ":" + i));
    }
    db.prepare("DELETE FROM tombstones WHERE id = ?").run(id);
  }

  remove(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) return Promise.reject(new Error("Id de conversación no válido."));
    return this.enqueue(() => {
      if (!this.row(id)) return;
      this.transaction(() => this.delete(id, Date.now()));
      this.notify();
    });
  }

  clear(): Promise<void> {
    return this.enqueue(() => {
      const rows = this.db?.prepare("SELECT id FROM sessions").all() ?? [];
      if (!rows.length) return;
      const now = Date.now();
      this.transaction(() => {
        for (const { id } of rows) this.delete(String(id), now);
      });
      this.notify();
    });
  }

  private delete(id: string, at: number): void {
    this.recovery().clear(id);
    const db = this.database();
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    db.prepare(`
      INSERT INTO tombstones VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)
    `).run(id, at);
    const active = this.active?.deref();
    if (active?.id === id) active.deleted = true;
  }

  index(): IndexEntry[] {
    if (!this.db) return [];
    const live = this.db.prepare("SELECT id, updated_at AS updatedAt FROM sessions").all();
    const tombstones = this.db.prepare("SELECT id, deleted_at AS deletedAt FROM tombstones WHERE deleted_at >= ?")
      .all(Date.now() - TOMBSTONE_TTL_MS);
    return [...live, ...tombstones] as IndexEntry[];
  }

  private entryOf(id: string): IndexEntry | undefined {
    const row = this.row(id);
    if (row) return { id, updatedAt: row.updated_at };
    const at = this.db?.prepare("SELECT deleted_at FROM tombstones WHERE id = ?").get(id)?.deleted_at;
    if (typeof at === "number") return { id, deletedAt: at };
  }

  applyRemote(value: Session): Promise<void> {
    return this.enqueue(() => {
      const clean = sanitizeSession(value);
      if (!clean || !wins({ id: clean.id, updatedAt: clean.updatedAt }, this.entryOf(clean.id))) return;
      const local = this.get(clean.id);
      const checkpoint = this.checkpoint(clean.id);
      let prefix = local?.messages.every((t, i) => sameTurn(t, clean.messages[i])) ?? false;
      // Un host antiguo puede enviar una versión reciente que solo contiene los últimos 1000.
      // Una copia recortada no debe sustituir el historial completo del PC.
      if (local && local.messageCount >= 1000 && clean.messageCount === 1000 && !prefix) {
        clean.messages = mergeTurns(local.messages, clean.messages);
        clean.messageCount = clean.messages.length;
        prefix = local.messages.every((t, i) => sameTurn(t, clean.messages[i]));
      }
      this.transaction(() => {
        this.write(clean, prefix ? local!.messageCount : 0, prefix ? checkpoint : undefined);
        this.prune();
      });
      const active = this.active?.deref();
      if (local && !prefix && active?.id === clean.id && !active.deleted) {
        active.replacedPrefix ??= local.messages.slice(0, active.offset);
      }
    });
  }

  applyRemoteDelete(id: string, deletedAt: number): Promise<void> {
    return this.enqueue(() => {
      if (!ID_PATTERN.test(id) || !Number.isFinite(deletedAt)) return;
      if (!wins({ id, deletedAt }, this.entryOf(id))) return;
      this.transaction(() => this.delete(id, deletedAt));
    });
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  private notify(): void {
    for (const cb of this.listeners) {
      try { cb(); } catch { /* Un oyente no debe romper el almacén. */ }
    }
  }

  private prune(): void {
    const db = this.database();
    const now = Date.now();
    const excess = db.prepare("SELECT id FROM sessions ORDER BY updated_at DESC, id LIMIT -1 OFFSET ?").all(MAX_SESSIONS);
    for (const { id } of excess) this.delete(String(id), now);
    db.prepare("DELETE FROM tombstones WHERE deleted_at < ?").run(now - TOMBSTONE_TTL_MS);
  }

  private transaction(fn: () => void): void {
    const db = this.database();
    db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private enqueue(fn: () => void): Promise<void> {
    const result = this.queue.then(fn, fn);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async migrate(): Promise<void> {
    const db = this.database();
    const dir = this.dir();
    const tombstones = path.join(dir, TOMBSTONES_FILE);
    try {
      const old: unknown = JSON.parse(fs.readFileSync(tombstones, "utf8").replace(/^\uFEFF/, ""));
      if (Array.isArray(old)) {
        for (const item of old) {
          if (!isRecord(item) || typeof item.id !== "string" || typeof item.deletedAt !== "number") continue;
          await this.applyRemoteDelete(item.id, item.deletedAt);
        }
        fs.unlinkSync(tombstones);
      }
    } catch (error) {
      if (!isNotFound(error)) console.error("No pude migrar los borrados de conversaciones.");
    }

    const imported = db.prepare("SELECT 1 FROM imported WHERE id = ?");
    const mark = db.prepare("INSERT INTO imported VALUES (?)");
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!ID_PATTERN.test(id)) continue;
      const file = path.join(dir, name);
      try {
        if (!imported.get(id)) {
          const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
          if (!isRecord(raw) || raw.v !== FILE_VERSION || typeof raw.enc !== "string") continue;
          const { result } = await safeStorage.decryptStringAsync(Buffer.from(raw.enc, "base64"));
          const data = JSON.parse(result);
          const session = sanitizeSession(data);
          if (!session || session.id !== id || session.messageCount !== data.messages.length) continue;
          const checkpoint = readCheckpoint(data.checkpoint, session.messageCount);
          this.transaction(() => {
            const entry = this.entryOf(id);
            // Una conversación ya guardada en SQLite tiene prioridad sobre su copia antigua.
            if (!this.row(id) && wins({ id, updatedAt: session.updatedAt }, entry)) {
              this.write(session, 0, checkpoint);
            }
            mark.run(id);
          });
        }
        // La copia anterior se retira solo después de confirmar la transacción.
        fs.unlinkSync(file);
      } catch {
        console.error("No pude migrar una conversación. Se conserva el archivo original.");
      }
    }
    this.transaction(() => this.prune());
  }
}
