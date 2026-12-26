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
  type SharedFile,
} from "../../shared/types";
import { TOMBSTONE_TTL_MS, wins, type IndexEntry, type SessionFileEntry } from "../../shared/host-protocol";
import { mergeSessions, mergeTurns, sameTurn } from "../../shared/merge-sessions";
import { botIn, readBot, type Bot } from "../../shared/bots";
import { isGroupId, readGroup, type Group } from "../../shared/groups";
import { diaryId, diaryOf, readDiaryEntry, type DiaryEntry } from "../../shared/diary";
import { MAIN_ID, segmentOf } from "../../shared/main-thread";
import { RecordTable, type RecordDatabase } from "./record-table";
import type { Checkpoint } from "../context/history";

/** Máximo de conversaciones guardadas; al superarlo se borran las más antiguas. */
export const MAX_SESSIONS = 200;
/** Archivos que se recuerdan por conversación. */
const MAX_SHARED_FILES = 100;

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

import { RecoveryStore } from "../agent/recovery";
export class SessionStore {
  recovery() {
    if (!this.key) throw new Error(NO_CIPHER_MESSAGE);
    return new RecoveryStore(path.join(this.dir(),"pending"),this.key);
  }
  private db?: DatabaseSync;
  /** Conversaciones abiertas: la que está delante y las de los encargos. */
  private readonly active = new Set<WeakRef<SessionView>>();
  private key?: Buffer;
  private listeners: Array<() => void> = [];
  private removedListeners: Array<(id: string) => void> = [];
  private segmentListeners: Array<(id: string, removed: boolean) => void> = [];
  private botListeners: Array<(gone: readonly string[]) => void> = [];
  private goneBots: string[] = [];
  private removed: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private readonly base: RecordDatabase = {
    open: () => this.db,
    seal: (value, identity) => this.seal(value, identity),
    unseal: (value, identity) => this.unseal(value, identity),
    enqueue: (fn) => this.enqueue(fn),
    changed: () => this.notify(),
  };
  /** El de la conversación principal. */
  readonly diary = new RecordTable<DiaryEntry>(this.base, "diary", readDiaryEntry);
  /** Los de los bots, cada entrada con el id del suyo. */
  readonly botDiary = new RecordTable<DiaryEntry>(this.base, "bot_diary", readDiaryEntry);
  readonly bots = new RecordTable<Bot>(
    { ...this.base, enqueue: (fn) => this.enqueue(fn).then(() => this.tellBots()) },
    "bots", readBot, (id, at) => this.forgetBot(id, at),
  );
  readonly groupDiary = new RecordTable<DiaryEntry>(this.base, "group_diary", readDiaryEntry);
  readonly groups = new RecordTable<Group>(
    { ...this.base, enqueue: (fn) => this.enqueue(fn).then(() => this.tellBots()) },
    "groups", readGroup, (id, at) => this.forgetBot(id, at),
  );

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
        -- Archivos que Lemo puso en el chat. Van aparte: el formato sincronizado no admite campos nuevos.
        CREATE TABLE IF NOT EXISTS shared_files (
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          id TEXT NOT NULL, at REAL NOT NULL, body BLOB NOT NULL,
          PRIMARY KEY (session_id, id)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS imported (id TEXT PRIMARY KEY);
        ${this.diary.schema}
        ${this.botDiary.schema}
        ${this.bots.schema}
        ${this.groupDiary.schema}
        ${this.groups.schema}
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

  // ---------- La conversación principal, las de los bots y las de los grupos (ver shared/main-thread.ts) ----------

  segments(thread = MAIN_ID): Array<{ id: string; count: number }> {
    const rows = this.db?.prepare("SELECT id, message_count AS count FROM sessions WHERE id LIKE ?").all(`${thread}-%`) ?? [];
    return (rows as Array<{ id: string; count: number }>).filter((row) => segmentOf(row.id)?.thread === thread);
  }

  /** Cambió la lista de bots o la de grupos, aquí o en otro equipo. `gone`: los que se borraron. */
  onBots(cb: (gone: readonly string[]) => void): void {
    this.botListeners.push(cb);
  }

  private tellBots(): void {
    const gone = this.goneBots.splice(0);
    for (const cb of this.botListeners) {
      try { cb(gone); } catch { /* Un oyente no debe romper el almacén. */ }
    }
  }

  /** El diario en el que escribe un hilo. */
  diaryOf(thread: string): RecordTable<DiaryEntry> {
    return thread === MAIN_ID ? this.diary : isGroupId(thread) ? this.groupDiary : this.botDiary;
  }

  /** Con el bot o el grupo se van su hilo, su diario y las conversaciones de sus tareas. Sus recuerdos los borra quien escucha onBots. */
  private forgetBot(id: string, at: number): void {
    this.goneBots.push(id);
    this.transaction(() => {
      for (const chat of this.ids()) if ((segmentOf(chat)?.thread ?? botIn(chat)) === id) this.delete(chat, at);
      const diary = this.diaryOf(id);
      for (const e of diary.index()) if (diaryOf(e.id)?.thread === id) diary.forget(e.id, at);
    });
  }

  readSegment(id: string, from: number, to: number): SessionTurn[] {
    return Array.from(this.readMessages(id, from, to));
  }

  /** Nombre con el que este PC escribe sus tramos. Propio de cada uno: puede haber varios con el mismo portátil. */
  writer(): string {
    const db = this.db;
    // Sin base de datos no se guarda nada y el nombre da igual.
    if (!db) return "pc";
    const saved = db.prepare("SELECT value FROM settings WHERE name = 'writer'").get()?.value as Uint8Array | undefined;
    if (saved) return Buffer.from(saved).toString("utf8");
    let name = "pc";
    for (let i = 0; i < 4; i++) name += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
    db.prepare("INSERT INTO settings (name, value) VALUES ('writer', ?)").run(Buffer.from(name));
    return name;
  }

  threadCheckpoint(thread: string): unknown {
    const saved = this.db?.prepare("SELECT value FROM settings WHERE name = ?").get(thread)?.value as Uint8Array | undefined;
    if (!saved) return undefined;
    try {
      return this.unseal(saved, `${thread}:checkpoint`);
    } catch {
      console.warn("No pude recuperar el resumen de una conversación.");
      return undefined;
    }
  }

  saveThreadCheckpoint(thread: string, value: unknown): Promise<void> {
    return this.enqueue(() => {
      this.database().prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)")
        .run(thread, this.seal(value, `${thread}:checkpoint`));
    });
  }

  /** Encargos sin terminar y los últimos terminados (main/errands). */
  openWork(kind: "encargos" | "mensajes"): unknown {
    const saved = this.db?.prepare("SELECT value FROM settings WHERE name = ?").get(kind)?.value as Uint8Array | undefined;
    if (!saved) return undefined;
    try {
      return this.unseal(saved, kind);
    } catch {
      console.warn(`No pude leer los ${kind} guardados.`);
      return undefined;
    }
  }

  /** undefined: borra lo que hubiera. */
  saveOpenWork(kind: "encargos" | "mensajes", value: unknown): Promise<void> {
    return this.enqueue(() => {
      const db = this.database();
      if (value === undefined) db.prepare("DELETE FROM settings WHERE name = ?").run(kind);
      else db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)").run(kind, this.seal(value, kind));
    });
  }

  has(id: string): boolean {
    return this.row(id) !== undefined;
  }

  /** Avisa de cada tramo que cambió desde fuera (llegó del otro equipo) o que se borró. */
  onSegment(cb: (id: string, removed: boolean) => void): void {
    this.segmentListeners.push(cb);
  }

  private tellSegment(id: string, removed: boolean): void {
    if (!segmentOf(id)) return;
    for (const cb of this.segmentListeners) {
      try { cb(id, removed); } catch { /* Un oyente no debe romper el almacén. */ }
    }
  }

  /** Cerrar la vista libera también cualquier copia temporal. */
  track(session: Session): SessionView {
    const view = { id: session.id, offset: session.messageCount - session.messages.length, initialCount: session.messageCount };
    this.active.add(new WeakRef(view));
    return view;
  }

  /** Las vistas abiertas de una conversación. */
  private views(id: string): SessionView[] {
    const found: SessionView[] = [];
    for (const ref of this.active) {
      const view = ref.deref();
      if (!view) this.active.delete(ref);
      else if (view.id === id) found.push(view);
    }
    return found;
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
    db.prepare("DELETE FROM messages WHERE session_id = ? AND position >= ?").run(id, start);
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

  /** Apunta un archivo en una conversación ya guardada (si no lo está, no hace nada). */
  addSharedFile(sessionId: string, file: SharedFile, at: number): Promise<void> {
    return this.enqueue(() => {
      if (!this.row(sessionId)) return;
      const db = this.database();
      db.prepare("INSERT OR REPLACE INTO shared_files VALUES (?, ?, ?, ?)")
        .run(sessionId, file.id, at, this.seal(file, sessionId + ":file:" + file.id));
      db.prepare(`DELETE FROM shared_files WHERE session_id = ? AND id IN (
        SELECT id FROM shared_files WHERE session_id = ? ORDER BY at DESC LIMIT -1 OFFSET ?)`)
        .run(sessionId, sessionId, MAX_SHARED_FILES);
    });
  }

  async sharedFiles(sessionId: string): Promise<SessionFileEntry[]> {
    await this.queue;
    const rows = this.db?.prepare("SELECT id, at, body FROM shared_files WHERE session_id = ? ORDER BY at").all(sessionId) ?? [];
    const out: SessionFileEntry[] = [];
    for (const row of rows) {
      try {
        out.push({ file: this.unseal<SharedFile>(row.body as Uint8Array, sessionId + ":file:" + String(row.id)), at: Number(row.at) });
      } catch {
        // Una fila estropeada no debe esconder las demás.
      }
    }
    return out;
  }

  ids(): string[] {
    return (this.db?.prepare("SELECT id FROM sessions").all() ?? []).map((row) => String(row.id));
  }

  /** Avisa de cada conversación borrada (para quitar lo que guarda fuera de la base). */
  onRemoved(cb: (id: string) => void): void {
    this.removedListeners.push(cb);
  }

  private delete(id: string, at: number): void {
    const segment = segmentOf(id);
    this.recovery().clear(segment?.thread ?? id);
    const db = this.database();
    // El resumen del hilo y el diario de ese día podían hablar de lo borrado.
    if (segment) {
      db.prepare("DELETE FROM settings WHERE name = ?").run(segment.thread);
      this.diaryOf(segment.thread).forget(diaryId(segment.thread, segment.day), at);
    }
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    this.removed.push(id);
    db.prepare(`
      INSERT INTO tombstones VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)
    `).run(id, at);
    for (const view of this.views(id)) view.deleted = true;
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

  /**
   * Aplica la versión del host. Lo que solo tenía este PC se conserva: una versión más reciente
   * puede no traerlo (se siguió el chat en los dos sitios, o un host antiguo mandó solo los últimos 1000).
   */
  applyRemote(value: Session): Promise<void> {
    return this.enqueue(() => {
      const clean = sanitizeSession(value);
      if (!clean) return;
      const local = this.get(clean.id);
      const next = local ? mergeSessions(local, clean) : clean;
      if (!wins({ id: next.id, updatedAt: next.updatedAt }, this.entryOf(next.id))) return;
      // Hasta aquí no cambia nada de lo que ya había.
      let common = 0;
      while (local && sameTurn(local.messages[common], next.messages[common])) common++;
      const checkpoint = this.checkpoint(next.id);
      this.transaction(() => {
        this.write(next, common, checkpoint && checkpoint.through <= common ? checkpoint : undefined);
        this.prune();
      });
      if (local && common < local.messageCount) {
        for (const view of this.views(next.id)) if (!view.deleted) view.replacedPrefix ??= local.messages.slice(0, view.offset);
      }
      this.tellSegment(next.id, false);
      // El host aún no tiene lo de aquí: hay que mandarle la unión.
      if (next.updatedAt > clean.updatedAt) this.notify();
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
    // Los tramos de los hilos sin fin no cuentan ni se borran por antiguos.
    const excess = db.prepare("SELECT id FROM sessions WHERE id NOT GLOB 'principal-[0-9]*' AND id NOT GLOB 'bot-??????-[0-9]*' AND id NOT GLOB 'grupo-??????-[0-9]*' ORDER BY updated_at DESC, id LIMIT -1 OFFSET ?").all(MAX_SESSIONS);
    for (const { id } of excess) this.delete(String(id), now);
    db.prepare("DELETE FROM tombstones WHERE deleted_at < ?").run(now - TOMBSTONE_TTL_MS);
    for (const table of [this.diary, this.botDiary, this.bots, this.groupDiary, this.groups]) table.prune(now);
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
    const run = () => {
      this.removed = [];
      fn();
      // Solo si todo fue bien: si la transacción se deshizo, la conversación sigue y sus imágenes también.
      for (const id of this.removed) {
        for (const cb of this.removedListeners) cb(id);
        this.tellSegment(id, true);
      }
    };
    const result = this.queue.then(run, run);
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
