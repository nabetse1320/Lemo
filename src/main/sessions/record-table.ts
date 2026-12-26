// Fichas pequeñas en la base de datos del PC, cifradas como los mensajes: los diarios, los bots y los grupos, cada cosa en
// su tabla. Una fila sin contenido es un borrado que aún puede faltarle al portátil.
import type { DatabaseSync } from "node:sqlite";
import { TOMBSTONE_TTL_MS, wins, type IndexEntry } from "../../shared/host-protocol";
import type { LocalCollection } from "../host/sync";

export interface RecordDatabase {
  /** undefined si no se pudo abrir: no hay nada y no se guarda nada. */
  open(): DatabaseSync | undefined;
  seal(value: unknown, identity: string): Buffer;
  unseal(value: Uint8Array, identity: string): unknown;
  /** Las escrituras van en la misma cola que las conversaciones. */
  enqueue(fn: () => void): Promise<void>;
  /** Hay algo que mandar al portátil. */
  changed(): void;
}

interface Row {
  id: string;
  updated_at: number;
  body: Uint8Array | null;
}

export class RecordTable<T extends { id: string; updatedAt: number }> implements LocalCollection<T> {
  constructor(
    private readonly base: RecordDatabase,
    private readonly table: "diary" | "bot_diary" | "bots" | "groups" | "group_diary",
    /** Comprueba lo guardado y lo que llega. undefined si no vale. */
    private readonly parse: (raw: unknown, id?: string) => T | undefined,
    /** Se borró una, aquí o en otro equipo. Dentro de la misma escritura. */
    private readonly gone: (id: string, at: number) => void = () => undefined,
  ) {}

  get schema(): string {
    return `CREATE TABLE IF NOT EXISTS ${this.table} (id TEXT PRIMARY KEY, updated_at REAL NOT NULL, body BLOB);`;
  }

  private row(id: string): Row | undefined {
    return this.base.open()?.prepare(`SELECT * FROM ${this.table} WHERE id = ?`).get(id) as unknown as Row | undefined;
  }

  private entryOf(id: string): IndexEntry | undefined {
    const row = this.row(id);
    return row && (row.body ? { id, updatedAt: row.updated_at } : { id, deletedAt: row.updated_at });
  }

  private read(row: Row): T | undefined {
    if (!row.body) return undefined;
    try {
      return this.parse(this.base.unseal(row.body, `${this.table}:${row.id}`), row.id);
    } catch {
      // Una ficha estropeada no debe esconder las demás.
      return undefined;
    }
  }

  list(): T[] {
    const rows = this.base.open()?.prepare(`SELECT * FROM ${this.table} WHERE body IS NOT NULL ORDER BY id`).all() ?? [];
    return (rows as unknown as Row[]).flatMap((row) => this.read(row) ?? []);
  }

  get(id: string): T | undefined {
    const row = this.row(id);
    return row && this.read(row);
  }

  deleted(id: string): boolean {
    const entry = this.entryOf(id);
    return entry !== undefined && "deletedAt" in entry;
  }

  private put(value: T): boolean {
    if (!wins({ id: value.id, updatedAt: value.updatedAt }, this.entryOf(value.id))) return false;
    this.base.open()?.prepare(`INSERT OR REPLACE INTO ${this.table} VALUES (?, ?, ?)`)
      .run(value.id, value.updatedAt, this.base.seal(value, `${this.table}:${value.id}`));
    return true;
  }

  write(value: T): Promise<void> {
    return this.base.enqueue(() => {
      if (this.put(value)) this.base.changed();
    });
  }

  remove(id: string): Promise<void> {
    return this.base.enqueue(() => {
      this.forget(id, Date.now());
      this.base.changed();
    });
  }

  clear(): Promise<void> {
    return this.base.enqueue(() => {
      const now = Date.now();
      for (const e of this.index()) if ("updatedAt" in e) this.forget(e.id, now);
      this.base.changed();
    });
  }

  /** Dentro de una escritura. También gana a lo que se escribió después: hablaba de lo borrado. */
  forget(id: string, at: number): void {
    const { changes } = this.base.open()?.prepare(`UPDATE ${this.table} SET body = NULL, updated_at = MAX(?, updated_at + 1) WHERE id = ? AND body IS NOT NULL`).run(at, id) ?? { changes: 0 };
    if (changes) this.gone(id, at);
  }

  prune(now: number): void {
    this.base.open()?.prepare(`DELETE FROM ${this.table} WHERE body IS NULL AND updated_at < ?`).run(now - TOMBSTONE_TTL_MS);
  }

  // ---------- Sincronización con Lemo Host ----------

  index(): IndexEntry[] {
    const rows = this.base.open()?.prepare(`SELECT id, updated_at, body IS NULL AS gone FROM ${this.table}`).all() ?? [];
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    return (rows as Array<{ id: string; updated_at: number; gone: number }>).flatMap((r): IndexEntry[] =>
      !r.gone ? [{ id: r.id, updatedAt: r.updated_at }] : r.updated_at >= cutoff ? [{ id: r.id, deletedAt: r.updated_at }] : []);
  }

  applyRemote(value: T): Promise<void> {
    return this.base.enqueue(() => {
      const clean = this.parse(value);
      if (clean) this.put(clean);
    });
  }

  applyRemoteDelete(id: string, deletedAt: number): Promise<void> {
    return this.base.enqueue(() => {
      if (!Number.isFinite(deletedAt) || !wins({ id, deletedAt }, this.entryOf(id))) return;
      this.base.open()?.prepare(`INSERT OR REPLACE INTO ${this.table} VALUES (?, ?, NULL)`).run(id, deletedAt);
      this.gone(id, deletedAt);
    });
  }
}
