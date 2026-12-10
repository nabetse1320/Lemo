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

/** Máximo de conversaciones guardadas; al superarlo se borran las más antiguas. */
export const MAX_SESSIONS = 200;
/** Máximo de mensajes por conversación; se descartan los más antiguos. */
export const MAX_SESSION_MESSAGES = 1000;

const FILE_VERSION = 1;
const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const INVALID_ID_MESSAGE = "Id de conversación no válido.";
const NO_CIPHER_MESSAGE = "No hay cifrado disponible en este equipo, así que no guardo la conversación.";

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
    let names: string[];
    try {
      names = fs.readdirSync(this.dir());
    } catch (err) {
      if (isNotFound(err)) return;
      throw err;
    }

    const reEncrypt: Session[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      if (!ID_PATTERN.test(id)) continue;
      const read = await this.readFile(id);
      if (!read) continue;
      this.sessions.set(id, read.session);
      if (read.reEncrypt) reEncrypt.push(read.session);
    }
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
      await this.prune();
    });
  }

  /** Borra una conversación guardada por Lemo. Las que no se pudieron leer no se tocan. */
  remove(id: string): Promise<void> {
    if (!ID_PATTERN.test(id)) return Promise.reject(new Error(INVALID_ID_MESSAGE));
    return this.enqueue(async () => {
      if (!this.sessions.has(id)) return;
      fs.rmSync(this.fileFor(id), { force: true });
      this.sessions.delete(id);
    });
  }

  /** Borra todas las conversaciones que se cargaron o se crearon. */
  clear(): Promise<void> {
    return this.enqueue(async () => {
      for (const id of [...this.sessions.keys()]) {
        fs.rmSync(this.fileFor(id), { force: true });
        this.sessions.delete(id);
      }
    });
  }

  /** Borra las más antiguas (por updatedAt) que superen MAX_SESSIONS. Se llama dentro de la cola. */
  private async prune(): Promise<void> {
    const excess = this.sessions.size - MAX_SESSIONS;
    if (excess <= 0) return;
    const oldest = [...this.sessions.values()]
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(0, excess);
    for (const s of oldest) {
      fs.rmSync(this.fileFor(s.id), { force: true });
      this.sessions.delete(s.id);
    }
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
