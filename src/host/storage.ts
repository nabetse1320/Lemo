// Almacén de Lemo Host: conversaciones y recuerdos cifrados (AES-256-GCM) en la carpeta de datos.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readdir, readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { TOMBSTONE_TTL_MS, wins, type HostCollection, type IndexEntry } from "../shared/host-protocol";
import type { MemoryItem, Session, SessionTurn } from "../shared/types";
import { sanitizeTokenUsage } from "../shared/types";
import type { HostPaths } from "./setup";
import {
  HostError,
  SerialQueue,
  describeError,
  isNotFound,
  isRecord,
  log,
  logError,
  removeIfExists,
  writeFileAtomic,
} from "./util";

export const MAX_SESSIONS = 200;
export const MAX_MEMORIES = 200;
const MAX_TURN_TEXT = 200_000;
const MAX_TITLE = 200;
const MAX_FIELD = 100;
const MAX_MEMORY_TEXT = 500;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** El id "_tombstones" se usa para el archivo de lápidas de las conversaciones. */
const RESERVED_SESSION_ID = "_tombstones";
const TOMBSTONES_FILE = "_tombstones.json";
const DAY_MS = 24 * 60 * 60 * 1000;

export type StoredRecord = Session | MemoryItem;

export interface PutOutcome {
  applied: boolean;
  current: IndexEntry;
}

/** Vista de una colección para el servidor HTTP. */
export interface RecordCollection {
  readonly name: HostCollection;
  index(now: number): IndexEntry[];
  get(id: string): StoredRecord | undefined;
  put(raw: unknown, id: string): Promise<PutOutcome>;
  remove(id: string, deletedAt: number): Promise<PutOutcome>;
}

// ---------- Cifrado en reposo ----------

interface Envelope {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

export function sealJson(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const env: Envelope = {
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
  return JSON.stringify(env) + "\n";
}

export function openJson(key: Buffer, text: string): unknown {
  const env: unknown = JSON.parse(text);
  if (
    !isRecord(env) ||
    env.v !== 1 ||
    typeof env.iv !== "string" ||
    typeof env.tag !== "string" ||
    typeof env.data !== "string"
  ) {
    throw new Error("formato");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
  decipher.setAuthTag(Buffer.from(env.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(env.data, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

// ---------- Validación (400 con mensaje en español) ----------

const bad = (msg: string): HostError => new HostError(400, "registro_no_valido", msg);

function objectOf(v: unknown, what: string): Record<string, unknown> {
  if (!isRecord(v)) throw bad(`${what} debe ser un objeto JSON.`);
  return v;
}

function checkFields(o: Record<string, unknown>, fields: readonly string[], what: string, optional: readonly string[] = []): void {
  const extra = Object.keys(o).filter((k) => !fields.includes(k) && !optional.includes(k));
  if (extra.length > 0) throw bad(`${what} tiene campos no permitidos: ${extra.join(", ")}.`);
  const missing = fields.filter((k) => !optional.includes(k) && !(k in o));
  if (missing.length > 0) throw bad(`${what} no tiene los campos: ${missing.join(", ")}.`);
}

function idOf(v: unknown): string {
  if (typeof v !== "string" || !ID_RE.test(v)) {
    throw bad("El id no es válido (solo letras, números, guion y guion bajo; máximo 64 caracteres).");
  }
  return v;
}

function textOf(v: unknown, what: string, max: number, min = 0): string {
  if (typeof v !== "string" || v.length < min || v.length > max) {
    throw bad(`${what} debe ser texto de ${min} a ${max} caracteres.`);
  }
  return v;
}

function numberOf(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(`${what} debe ser un número.`);
  return v;
}

const SESSION_FIELDS = [
  "id",
  "title",
  "createdAt",
  "updatedAt",
  "messageCount",
  "provider",
  "model",
  "messages",
] as const;
const TURN_FIELDS = ["role", "text", "at"] as const;
const MEMORY_FIELDS = ["id", "text", "createdAt", "updatedAt"] as const;

function parseTurn(raw: unknown): SessionTurn {
  const o = objectOf(raw, "Cada mensaje");
  checkFields(o, TURN_FIELDS, "Un mensaje");
  const role = o.role;
  if (role !== "user" && role !== "assistant") {
    throw bad('El rol de un mensaje debe ser "user" o "assistant".');
  }
  return {
    role,
    text: textOf(o.text, "El texto de un mensaje", MAX_TURN_TEXT),
    at: numberOf(o.at, "La hora de un mensaje"),
  };
}

/** Valida una conversación completa. `expectedId`: id de la ruta o del nombre de archivo. */
export function parseSession(raw: unknown, expectedId?: string): Session {
  const o = objectOf(raw, "La conversación");
  // tokenUsage es opcional (gasto de tokens por proveedor); se conserva si trae entradas válidas.
  checkFields(o, SESSION_FIELDS, "La conversación", ["tokenUsage"]);
  const id = idOf(o.id);
  if (id === RESERVED_SESSION_ID) throw bad("El id «_tombstones» está reservado.");
  if (expectedId !== undefined && id !== expectedId) {
    throw bad("El id de la conversación no coincide con el de la ruta.");
  }
  const turns = o.messages;
  if (!Array.isArray(turns)) {
    throw bad("Los mensajes de la conversación deben ser una lista.");
  }
  const messageCount = numberOf(o.messageCount, "El número de mensajes");
  if (messageCount < 0) throw bad("El número de mensajes no puede ser negativo.");
  const tokenUsage = sanitizeTokenUsage(o.tokenUsage);
  return {
    id,
    title: textOf(o.title, "El título", MAX_TITLE),
    createdAt: numberOf(o.createdAt, "La fecha de creación"),
    updatedAt: numberOf(o.updatedAt, "La fecha de actualización"),
    messageCount,
    provider: textOf(o.provider, "El proveedor", MAX_FIELD) as Session["provider"],
    model: textOf(o.model, "El modelo", MAX_FIELD),
    ...(tokenUsage ? { tokenUsage } : {}),
    messages: turns.map(parseTurn),
  };
}

/** Valida un recuerdo. `expectedId`: id de la ruta, si la hay. */
export function parseMemory(raw: unknown, expectedId?: string): MemoryItem {
  const o = objectOf(raw, "El recuerdo");
  checkFields(o, MEMORY_FIELDS, "El recuerdo");
  const id = idOf(o.id);
  if (expectedId !== undefined && id !== expectedId) {
    throw bad("El id del recuerdo no coincide con el de la ruta.");
  }
  return {
    id,
    text: textOf(o.text, "El texto del recuerdo", MAX_MEMORY_TEXT, 1),
    createdAt: numberOf(o.createdAt, "La fecha de creación"),
    updatedAt: numberOf(o.updatedAt, "La fecha de actualización"),
  };
}

// ---------- Colección en memoria con persistencia ----------

type Rec = StoredRecord;

interface Snapshot<T> {
  items: Map<string, T>;
  tombs: Map<string, number>;
}

interface Backend<T> {
  /** Persiste `next`; `prev` es el estado anterior, para escribir solo lo que cambió. */
  save(next: Snapshot<T>, prev: Snapshot<T>): Promise<void>;
}

interface CollectionOptions<T> {
  name: HostCollection;
  parse(raw: unknown, id: string): T;
  max: number;
  /** evict: al pasar el límite se elimina la más antigua (sin lápida). reject: se rechaza el alta. */
  overflow: "evict" | "reject";
  fullMessage: string;
  backend: Backend<T>;
}

function sameTombs(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

function tombsToList(tombs: Map<string, number>): Array<{ id: string; deletedAt: number }> {
  return [...tombs].map(([id, deletedAt]) => ({ id, deletedAt }));
}

/**
 * Colección con "último cambio gana". Todas las escrituras pasan por una cola para que la
 * comprobación de `wins` y la aplicación no se mezclen. El estado en memoria solo cambia tras
 * persistir con éxito.
 */
class Collection<T extends Rec> implements RecordCollection {
  readonly name: HostCollection;
  private items = new Map<string, T>();
  private tombs = new Map<string, number>();
  private readonly queue = new SerialQueue();

  constructor(private readonly opts: CollectionOptions<T>) {
    this.name = opts.name;
  }

  load(items: T[], tombs: Array<[string, number]>): void {
    this.items = new Map(items.map((it): [string, T] => [it.id, it]));
    this.tombs = new Map(tombs);
  }

  count(): number {
    return this.items.size;
  }

  index(now: number): IndexEntry[] {
    const cutoff = now - TOMBSTONE_TTL_MS;
    const out: IndexEntry[] = [];
    for (const it of this.items.values()) out.push({ id: it.id, updatedAt: it.updatedAt });
    for (const [id, deletedAt] of this.tombs) {
      if (deletedAt >= cutoff) out.push({ id, deletedAt });
    }
    return out;
  }

  get(id: string): T | undefined {
    return this.items.get(id);
  }

  put(raw: unknown, id: string): Promise<PutOutcome> {
    return this.queue.run(async () => {
      const rec = this.opts.parse(raw, id);
      const entry: IndexEntry = { id: rec.id, updatedAt: rec.updatedAt };
      const cur = this.current(id);
      if (!wins(entry, cur)) return { applied: false, current: cur as IndexEntry };

      const isNew = !this.items.has(id);
      if (isNew && this.opts.overflow === "reject" && this.items.size >= this.opts.max) {
        throw new HostError(409, "coleccion_llena", this.opts.fullMessage);
      }

      const next = this.clone();
      next.items.set(id, rec as T);
      next.tombs.delete(id);
      if (this.opts.overflow === "evict") this.evictOldest(next, id);

      await this.opts.backend.save(next, { items: this.items, tombs: this.tombs });
      this.commit(next);
      return { applied: true, current: entry };
    });
  }

  remove(id: string, deletedAt: number): Promise<PutOutcome> {
    return this.queue.run(async () => {
      const entry: IndexEntry = { id, deletedAt: numberOf(deletedAt, "deletedAt") };
      const cur = this.current(id);
      if (!wins(entry, cur)) return { applied: false, current: cur as IndexEntry };

      const next = this.clone();
      next.items.delete(id);
      next.tombs.set(id, deletedAt);
      await this.opts.backend.save(next, { items: this.items, tombs: this.tombs });
      this.commit(next);
      return { applied: true, current: entry };
    });
  }

  /** Elimina lápidas más antiguas que TOMBSTONE_TTL_MS. Devuelve cuántas quitó. */
  purge(now: number): Promise<number> {
    return this.queue.run(async () => {
      const cutoff = now - TOMBSTONE_TTL_MS;
      const next = this.clone();
      let removed = 0;
      for (const [id, deletedAt] of next.tombs) {
        if (deletedAt < cutoff) {
          next.tombs.delete(id);
          removed++;
        }
      }
      if (removed > 0) {
        await this.opts.backend.save(next, { items: this.items, tombs: this.tombs });
        this.commit(next);
      }
      return removed;
    });
  }

  private current(id: string): IndexEntry | undefined {
    const it = this.items.get(id);
    if (it) return { id, updatedAt: it.updatedAt };
    const deletedAt = this.tombs.get(id);
    if (deletedAt !== undefined) return { id, deletedAt };
    return undefined;
  }

  private clone(): Snapshot<T> {
    return { items: new Map(this.items), tombs: new Map(this.tombs) };
  }

  private commit(next: Snapshot<T>): void {
    this.items = next.items;
    this.tombs = next.tombs;
  }

  private evictOldest(s: Snapshot<T>, keepId: string): void {
    while (s.items.size > this.opts.max) {
      let oldest: T | undefined;
      for (const it of s.items.values()) {
        if (it.id === keepId) continue;
        if (!oldest || it.updatedAt < oldest.updatedAt) oldest = it;
      }
      if (!oldest) break;
      s.items.delete(oldest.id);
    }
  }
}

// ---------- Persistencia ----------

class SessionFiles implements Backend<Session> {
  constructor(
    private readonly dir: string,
    private readonly key: Buffer,
  ) {}

  async save(next: Snapshot<Session>, prev: Snapshot<Session>): Promise<void> {
    for (const [id, s] of next.items) {
      if (prev.items.get(id) !== s) {
        await writeFileAtomic(join(this.dir, `${id}.json`), sealJson(this.key, s));
      }
    }
    for (const id of prev.items.keys()) {
      if (!next.items.has(id)) await removeIfExists(join(this.dir, `${id}.json`));
    }
    if (!sameTombs(next.tombs, prev.tombs)) {
      await writeFileAtomic(
        join(this.dir, TOMBSTONES_FILE),
        sealJson(this.key, tombsToList(next.tombs)),
      );
    }
  }
}

class MemoryFile implements Backend<MemoryItem> {
  constructor(
    private readonly file: string,
    private readonly key: Buffer,
  ) {}

  async save(next: Snapshot<MemoryItem>): Promise<void> {
    const body = { items: [...next.items.values()], tombstones: tombsToList(next.tombs) };
    await writeFileAtomic(this.file, sealJson(this.key, body));
  }
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if (isNotFound(err)) return [];
    throw err;
  }
}

/** Un archivo ilegible se aparta (no se borra) para que una escritura posterior no lo pise. */
async function setAside(path: string, err: unknown): Promise<void> {
  const aside = `${path}.ilegible-${Date.now()}`;
  try {
    await rename(path, aside);
    logError(`Archivo ilegible apartado (${describeError(err)}): ${basename(path)}`);
  } catch (e) {
    logError(`No se pudo apartar ${basename(path)} (${describeError(e)}).`);
  }
}

async function readSealed(path: string, key: Buffer): Promise<unknown | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
  try {
    return openJson(key, text);
  } catch (err) {
    await setAside(path, err);
    return undefined;
  }
}

function parseTombstoneList(raw: unknown): Array<[string, number]> {
  if (!Array.isArray(raw)) return [];
  const out: Array<[string, number]> = [];
  for (const t of raw) {
    if (
      isRecord(t) &&
      typeof t.id === "string" &&
      ID_RE.test(t.id) &&
      typeof t.deletedAt === "number" &&
      Number.isFinite(t.deletedAt)
    ) {
      out.push([t.id, t.deletedAt]);
    }
  }
  return out;
}

async function loadSessions(dir: string, key: Buffer): Promise<{ items: Session[]; tombs: Array<[string, number]> }> {
  const items: Session[] = [];
  for (const name of await listFiles(dir)) {
    if (!name.endsWith(".json") || name === TOMBSTONES_FILE) continue;
    const id = name.slice(0, -".json".length);
    if (!ID_RE.test(id) || id === RESERVED_SESSION_ID) {
      log(`Ignorado «${name}»: no es una conversación.`);
      continue;
    }
    const path = join(dir, name);
    try {
      const obj = openJson(key, await readFile(path, "utf8"));
      items.push(parseSession(obj, id));
    } catch (err) {
      await setAside(path, err);
    }
  }

  items.sort((a, b) => b.updatedAt - a.updatedAt);
  const extra = items.splice(MAX_SESSIONS);
  for (const s of extra) await removeIfExists(join(dir, `${s.id}.json`));
  if (extra.length > 0) log(`Se eliminaron ${extra.length} conversaciones antiguas por el límite de ${MAX_SESSIONS}.`);

  const tombsRaw = await readSealed(join(dir, TOMBSTONES_FILE), key);
  return { items, tombs: parseTombstoneList(tombsRaw) };
}

async function loadMemories(file: string, key: Buffer): Promise<{ items: MemoryItem[]; tombs: Array<[string, number]> }> {
  const raw = await readSealed(file, key);
  if (raw === undefined) return { items: [], tombs: [] };
  if (!isRecord(raw)) {
    await setAside(file, "formato");
    return { items: [], tombs: [] };
  }
  const items: MemoryItem[] = [];
  let skipped = 0;
  if (Array.isArray(raw.items)) {
    for (const it of raw.items) {
      try {
        items.push(parseMemory(it));
      } catch {
        skipped++;
      }
    }
  }
  if (skipped > 0) log(`Se ignoraron ${skipped} recuerdos no válidos.`);
  return { items, tombs: parseTombstoneList(raw.tombstones) };
}

/** Cuenta lo guardado sin modificar nada (para `lemo-host info`). */
export async function countStored(paths: HostPaths, key: Buffer): Promise<{ sessions: number; memories: number | undefined }> {
  let sessions = 0;
  for (const name of await listFiles(paths.sessionsDir)) {
    if (name.endsWith(".json") && name !== TOMBSTONES_FILE) sessions++;
  }
  let memories: number | undefined;
  try {
    const obj = openJson(key, await readFile(paths.memories, "utf8"));
    memories = isRecord(obj) && Array.isArray(obj.items) ? obj.items.length : 0;
  } catch (err) {
    memories = isNotFound(err) ? 0 : undefined;
  }
  return { sessions, memories };
}

// ---------- Almacén completo ----------

export class HostStorage {
  private purgeTimer: NodeJS.Timeout | undefined;

  private constructor(
    readonly sessions: Collection<Session>,
    readonly memories: Collection<MemoryItem>,
  ) {}

  /** Carga todo en memoria y purga lápidas caducadas. */
  static async open(paths: HostPaths, key: Buffer): Promise<HostStorage> {
    const sessions = new Collection<Session>({
      name: "sessions",
      parse: (raw, id) => parseSession(raw, id),
      max: MAX_SESSIONS,
      overflow: "evict",
      fullMessage: "",
      backend: new SessionFiles(paths.sessionsDir, key),
    });
    const memories = new Collection<MemoryItem>({
      name: "memories",
      parse: (raw, id) => parseMemory(raw, id),
      max: MAX_MEMORIES,
      overflow: "reject",
      fullMessage: "La memoria del host está llena.",
      backend: new MemoryFile(paths.memories, key),
    });

    const s = await loadSessions(paths.sessionsDir, key);
    sessions.load(s.items, s.tombs);
    const m = await loadMemories(paths.memories, key);
    memories.load(m.items, m.tombs);

    const storage = new HostStorage(sessions, memories);
    await storage.purgeTombstones();
    log(`Datos cargados: ${sessions.count()} conversaciones, ${memories.count()} recuerdos.`);
    return storage;
  }

  collection(name: HostCollection): RecordCollection {
    return name === "sessions" ? this.sessions : this.memories;
  }

  async purgeTombstones(now = Date.now()): Promise<number> {
    const a = await this.sessions.purge(now);
    const b = await this.memories.purge(now);
    return a + b;
  }

  /** Purga de lápidas cada 24 h. */
  startPurgeTimer(): void {
    this.purgeTimer = setInterval(() => {
      this.purgeTombstones().then(
        (n) => {
          if (n > 0) log(`Lápidas caducadas eliminadas: ${n}.`);
        },
        (err) => logError(`Purga de lápidas fallida (${describeError(err)}).`),
      );
    }, DAY_MS);
    this.purgeTimer.unref();
  }

  stop(): void {
    if (this.purgeTimer) clearInterval(this.purgeTimer);
  }
}
