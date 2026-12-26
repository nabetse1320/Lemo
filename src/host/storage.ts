// Almacén de Lemo Host: conversaciones, recuerdos y diario cifrados (AES-256-GCM) en la carpeta de datos.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readdir, readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { ImageOutbox } from "../main/media/outbox";
import { agentImagesDir } from "./inbox";
import { SharedFileStore } from "./shared-files";
import { TOMBSTONE_TTL_MS, wins, type HostCollection, type IndexEntry } from "../shared/host-protocol";
import { botIn, MAX_BOTS, readBot, type Bot } from "../shared/bots";
import { isGroupId, MAX_GROUPS, readGroup, type Group } from "../shared/groups";
import { diaryId, diaryOf, MAX_DIARY_DAYS, readDiaryEntry, type DiaryEntry } from "../shared/diary";
import { isSegment, MAIN_ID, segmentOf, threadOf } from "../shared/main-thread";
import { ownerOf } from "../main/memory/view";
import { mergeSessions } from "../shared/merge-sessions";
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
export const MAX_MEMORIES = 1_000;
const MAX_TURN_TEXT = 200_000;
const MAX_TITLE = 200;
const MAX_FIELD = 100;
const MAX_MEMORY_TEXT = 500;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** El id "_tombstones" se usa para el archivo de lápidas de las conversaciones. */
const RESERVED_SESSION_ID = "_tombstones";
const TOMBSTONES_FILE = "_tombstones.json";
const DAY_MS = 24 * 60 * 60 * 1000;

export type StoredRecord = Session | MemoryItem | DiaryEntry | Bot | Group;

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
  if (threadOf(id) === id) throw bad("Esa conversación se guarda por días.");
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

function parseDiary(raw: unknown, expectedId?: string): DiaryEntry {
  const entry = readDiaryEntry(raw, expectedId);
  if (!entry) throw bad("La entrada del diario no es válida.");
  return entry;
}

function parseBot(raw: unknown, expectedId?: string): Bot {
  const bot = readBot(raw, expectedId);
  if (!bot) throw bad("El bot no es válido.");
  return bot;
}

function parseGroup(raw: unknown, expectedId?: string): Group {
  const group = readGroup(raw, expectedId);
  if (!group) throw bad("El grupo no es válido.");
  return group;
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
  /** Une lo que ya había con lo que llega. Sin ella, gana entero el más reciente. */
  merge?(saved: T, incoming: T): T;
  max: number;
  /** evict: al pasar el límite se elimina la más antigua (sin lápida). reject: se rechaza el alta. */
  overflow: "evict" | "reject";
  /** Registros que no cuentan para el límite ni se eliminan por antiguos. */
  exempt?(id: string): boolean;
  fullMessage: string;
  backend: Backend<T>;
  /** Registros que dejaron de existir (borrados o descartados por el límite), ya persistido el cambio. */
  onRemoved?: (ids: string[]) => Promise<void>;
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
 * Colección con "último cambio gana" (las conversaciones, además, se juntan). Todas las escrituras pasan por una cola para que la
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
      const incoming = this.opts.parse(raw, id) as T;
      const saved = this.items.get(id);
      const rec = saved && this.opts.merge ? this.opts.merge(saved, incoming) : incoming;
      const entry: IndexEntry = { id: rec.id, updatedAt: rec.updatedAt };
      const cur = this.current(id);
      if (!wins(entry, cur)) return { applied: false, current: cur as IndexEntry };

      const isNew = !this.items.has(id);
      if (isNew && this.opts.overflow === "reject" && this.items.size >= this.opts.max) {
        throw new HostError(409, "coleccion_llena", this.opts.fullMessage);
      }

      const next = this.clone();
      next.items.set(id, rec);
      next.tombs.delete(id);
      if (this.opts.overflow === "evict") this.evictOldest(next, id);

      await this.opts.backend.save(next, { items: this.items, tombs: this.tombs });
      await this.commit(next);
      return { applied: true, current: entry };
    });
  }

  remove(id: string, deletedAt: number): Promise<PutOutcome> {
    return this.removeAt(id, () => numberOf(deletedAt, "deletedAt"));
  }

  /** Con una fecha que gana a la suya: también se borra lo que se escribió después o esperaba para escribirse. */
  async drop(id: string): Promise<void> {
    if (this.items.has(id)) await this.removeAt(id, () => Math.max(Date.now(), (this.items.get(id)?.updatedAt ?? 0) + 1));
  }

  private removeAt(id: string, when: () => number): Promise<PutOutcome> {
    return this.queue.run(async () => {
      const deletedAt = when();
      const entry: IndexEntry = { id, deletedAt };
      const cur = this.current(id);
      if (!wins(entry, cur)) return { applied: false, current: cur as IndexEntry };

      const next = this.clone();
      next.items.delete(id);
      next.tombs.set(id, deletedAt);
      await this.opts.backend.save(next, { items: this.items, tombs: this.tombs });
      await this.commit(next);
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
        await this.commit(next);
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

  private async commit(next: Snapshot<T>): Promise<void> {
    const gone = [...this.items.keys()].filter((id) => !next.items.has(id));
    this.items = next.items;
    this.tombs = next.tombs;
    if (gone.length > 0) await this.opts.onRemoved?.(gone);
  }

  private evictOldest(s: Snapshot<T>, keepId: string): void {
    const counted = [...s.items.values()].filter((it) => !this.opts.exempt?.(it.id));
    for (let excess = counted.length - this.opts.max; excess > 0; excess--) {
      let oldest: T | undefined;
      for (const it of counted) {
        if (it.id === keepId || !s.items.has(it.id)) continue;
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

/** Toda la colección en un archivo: recuerdos, diarios, bots y grupos. */
class SingleFile<T> implements Backend<T> {
  constructor(
    private readonly file: string,
    private readonly key: Buffer,
  ) {}

  async save(next: Snapshot<T>): Promise<void> {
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
  const extra = items.filter((s) => !isSegment(s.id)).slice(MAX_SESSIONS);
  if (extra.length > 0) items.splice(0, items.length, ...items.filter((s) => !extra.includes(s)));
  for (const s of extra) await removeIfExists(join(dir, `${s.id}.json`));
  if (extra.length > 0) log(`Se eliminaron ${extra.length} conversaciones antiguas por el límite de ${MAX_SESSIONS}.`);

  const tombsRaw = await readSealed(join(dir, TOMBSTONES_FILE), key);
  return { items, tombs: parseTombstoneList(tombsRaw) };
}

async function loadSingle<T>(file: string, key: Buffer, parse: (raw: unknown) => T): Promise<{ items: T[]; tombs: Array<[string, number]> }> {
  const raw = await readSealed(file, key);
  if (raw === undefined) return { items: [], tombs: [] };
  if (!isRecord(raw)) {
    await setAside(file, "formato");
    return { items: [], tombs: [] };
  }
  const items: T[] = [];
  let skipped = 0;
  if (Array.isArray(raw.items)) {
    for (const it of raw.items) {
      try {
        items.push(parse(it));
      } catch {
        skipped++;
      }
    }
  }
  if (skipped > 0) log(`Se ignoraron ${skipped} registros no válidos de ${basename(file)}.`);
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
  private readonly removedListeners: Array<(id: string) => void>;

  private constructor(
    readonly sessions: Collection<Session>,
    readonly memories: Collection<MemoryItem>,
    /** El de la conversación principal. */
    readonly diary: Collection<DiaryEntry>,
    readonly bots: Collection<Bot>,
    /** Los de los bots, cada entrada con el id del suyo. */
    readonly botDiary: Collection<DiaryEntry>,
    readonly groups: Collection<Group>,
    readonly groupDiary: Collection<DiaryEntry>,
    /** Archivos compartidos por conversación; se borran con ella. */
    readonly sharedFiles: SharedFileStore,
    /** Imágenes que Lemo mostró en el chat; las de una conversación se borran con ella. */
    readonly images: ImageOutbox,
    removedListeners: Array<(id: string) => void>,
    private readonly botListeners: Array<(id: string) => void>,
    private readonly groupListeners: Array<(id: string) => void>,
  ) {
    this.removedListeners = removedListeners;
  }

  /** Avisa de cada bot borrado, aquí o desde otro equipo, antes de borrar su conversación, su diario y sus recuerdos. */
  onBotRemoved(cb: (id: string) => void): void {
    this.botListeners.push(cb);
  }

  /** Lo mismo con un grupo. */
  onGroupRemoved(cb: (id: string) => void): void {
    this.groupListeners.push(cb);
  }

  /** El diario en el que escribe un hilo. */
  diaryOf(thread: string): Collection<DiaryEntry> {
    return thread === MAIN_ID ? this.diary : isGroupId(thread) ? this.groupDiary : this.botDiary;
  }

  /** Avisa de cada conversación que deja de existir (borrada aquí o desde otro equipo). */
  onSessionRemoved(cb: (id: string) => void): void {
    this.removedListeners.push(cb);
  }

  /** Carga todo en memoria y purga lápidas caducadas. */
  static async open(paths: HostPaths, key: Buffer): Promise<HostStorage> {
    const sharedFiles = new SharedFileStore(join(paths.dataDir, "shared-files"), {
      seal: (value) => sealJson(key, value),
      open: (text) => openJson(key, text),
    });
    const images = new ImageOutbox(agentImagesDir());
    const removedListeners: Array<(id: string) => void> = [];
    const botListeners: Array<(id: string) => void> = [];
    const groupListeners: Array<(id: string) => void> = [];
    const removeFrom = async (col: { drop(id: string): Promise<void> }, id: string): Promise<void> => {
      await col.drop(id).catch((err) => logError(`No pude borrar algo que iba con lo borrado (${describeError(err)}).`));
    };
    const sessions = new Collection<Session>({
      name: "sessions",
      parse: (raw, id) => parseSession(raw, id),
      merge: mergeSessions,
      max: MAX_SESSIONS,
      overflow: "evict",
      exempt: isSegment,
      fullMessage: "",
      backend: new SessionFiles(paths.sessionsDir, key),
      onRemoved: async (ids) => {
        for (const id of ids) {
          // El diario de un día borrado hablaba de lo borrado.
          const segment = segmentOf(id);
          if (segment) await removeFrom(segment.thread === MAIN_ID ? diary : isGroupId(segment.thread) ? groupDiary : botDiary, diaryId(segment.thread, segment.day));
          for (const cb of removedListeners) cb(id);
          await sharedFiles.remove(id).catch((err) => logError(`No pude borrar los archivos apuntados (${describeError(err)}).`));
          await images.removeSession(id).catch((err) => logError(`No pude borrar las imágenes de una conversación (${describeError(err)}).`));
        }
      },
    });
    const memories = new Collection<MemoryItem>({
      name: "memories",
      parse: (raw, id) => parseMemory(raw, id),
      max: MAX_MEMORIES,
      overflow: "reject",
      fullMessage: "La memoria del host está llena.",
      backend: new SingleFile(paths.memories, key),
    });
    const diaryIn = (name: "diary" | "bot-diary" | "group-diary", file: string, max: number) => new Collection<DiaryEntry>({
      name,
      parse: parseDiary,
      max,
      overflow: "reject",
      fullMessage: "El diario del host está lleno.",
      backend: new SingleFile(file, key),
    });
    const diary = diaryIn("diary", paths.diary, MAX_DIARY_DAYS);
    const botDiary = diaryIn("bot-diary", paths.botDiary, MAX_DIARY_DAYS * 4);
    const groupDiary = diaryIn("group-diary", paths.groupDiary, MAX_DIARY_DAYS * 4);
    /** Lo que se dijo en un hilo que ya no existe. */
    const removeThread = async (thread: string, col: Collection<DiaryEntry>): Promise<void> => {
      const now = Date.now();
      for (const { id } of sessions.index(now)) if ((segmentOf(id)?.thread ?? botIn(id)) === thread) await removeFrom(sessions, id);
      for (const { id } of col.index(now)) if (diaryOf(id)?.thread === thread) await removeFrom(col, id);
    };
    const groups = new Collection<Group>({
      name: "groups",
      parse: parseGroup,
      max: MAX_GROUPS,
      overflow: "reject",
      fullMessage: `Ya hay ${MAX_GROUPS} grupos, que es el máximo.`,
      backend: new SingleFile(paths.groups, key),
      onRemoved: async (ids) => {
        for (const group of ids) {
          for (const cb of groupListeners) cb(group);
          await removeThread(group, groupDiary);
        }
      },
    });
    const bots = new Collection<Bot>({
      name: "bots",
      parse: parseBot,
      max: MAX_BOTS,
      overflow: "reject",
      fullMessage: `Ya hay ${MAX_BOTS} bots, que es el máximo.`,
      backend: new SingleFile(paths.bots, key),
      onRemoved: async (ids) => {
        for (const bot of ids) {
          for (const cb of botListeners) cb(bot);
          await removeThread(bot, botDiary);
          for (const { id } of memories.index(Date.now())) {
            const item = memories.get(id);
            if (item && ownerOf(item) === bot) await removeFrom(memories, id);
          }
        }
      },
    });

    const s = await loadSessions(paths.sessionsDir, key);
    sessions.load(s.items, s.tombs);
    const m = await loadSingle(paths.memories, key, (raw) => parseMemory(raw));
    memories.load(m.items, m.tombs);
    const d = await loadSingle(paths.diary, key, (raw) => parseDiary(raw));
    diary.load(d.items, d.tombs);
    const bd = await loadSingle(paths.botDiary, key, (raw) => parseDiary(raw));
    botDiary.load(bd.items, bd.tombs);
    const b = await loadSingle(paths.bots, key, (raw) => parseBot(raw));
    bots.load(b.items, b.tombs);
    const gd = await loadSingle(paths.groupDiary, key, (raw) => parseDiary(raw));
    groupDiary.load(gd.items, gd.tombs);
    const g = await loadSingle(paths.groups, key, (raw) => parseGroup(raw));
    groups.load(g.items, g.tombs);

    await sharedFiles.prune(new Set(s.items.map((it) => it.id)));
    await images.prune(s.items.map((it) => it.id));

    const storage = new HostStorage(sessions, memories, diary, bots, botDiary, groups, groupDiary, sharedFiles, images, removedListeners, botListeners, groupListeners);
    await storage.purgeTombstones();
    log(`Datos cargados: ${sessions.count()} conversaciones, ${memories.count()} recuerdos.`);
    return storage;
  }

  collection(name: HostCollection): RecordCollection {
    return {
      sessions: this.sessions, memories: this.memories, diary: this.diary, bots: this.bots, "bot-diary": this.botDiary, groups: this.groups, "group-diary": this.groupDiary,
    }[name];
  }

  async purgeTombstones(now = Date.now()): Promise<number> {
    let purged = 0;
    for (const col of [this.sessions, this.memories, this.diary, this.bots, this.botDiary, this.groups, this.groupDiary]) purged += await col.purge(now);
    return purged;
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
