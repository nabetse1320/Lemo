// Lógica de sincronización de una colección con Lemo Host. Pura: sin Electron ni red; el que la usa
// pone las funciones de acceso (local y remoto). Reglas en src/shared/host-protocol.ts (wins).
import { entryTime, isTombstone, wins, type IndexEntry, type PutResponse } from "../../shared/host-protocol";

type MaybePromise<T> = T | Promise<T>;

/** Lo que la sincronización necesita del almacén local de una colección. */
export interface LocalCollection<R> {
  index(): IndexEntry[];
  get(id: string): MaybePromise<R | undefined>;
  applyRemote(rec: R): MaybePromise<void>;
  applyRemoteDelete(id: string, deletedAt: number): MaybePromise<void>;
}

/**
 * Lo que la sincronización necesita del host para una colección. put devuelve lo que contestó el host
 * (o nada si no lo admitió) y del, si lo aplicó.
 */
export interface RemoteCollection<R> {
  index(): MaybePromise<IndexEntry[]>;
  get(id: string): MaybePromise<R | undefined>;
  put(rec: R): MaybePromise<PutResponse | undefined>;
  del(id: string, deletedAt: number): MaybePromise<boolean>;
}

export interface SyncResult {
  /** Cambios enviados al host (registros o borrados aplicados). */
  pushed: number;
  /** Cambios traídos del host. */
  pulled: number;
  /** Índice del host tras la sincronización (lo que se sabe que tiene). */
  remote: IndexEntry[];
}

/** Ids de un índice, con su entrada (si hay una sola por id). */
function byId(entries: readonly IndexEntry[]): Map<string, IndexEntry> {
  const out = new Map<string, IndexEntry>();
  for (const e of entries) out.set(e.id, e);
  return out;
}

/** ¿Son la misma versión? (mismo tiempo y mismo tipo: registro o lápida). */
function sameEntry(a: IndexEntry, b: IndexEntry): boolean {
  return entryTime(a) === entryTime(b) && isTombstone(a) === isTombstone(b);
}

/**
 * Sincroniza una colección: para cada id presente en cualquiera de los dos lados, gana la versión
 * más reciente (ver wins). Si gana la local se sube; si gana la del host se baja; si son iguales, no hace nada.
 * Las conversaciones, además, las junta quien las recibe (shared/merge-sessions.ts): así no se pierde lo
 * que se escribió en el otro equipo.
 */
export async function syncCollection<R extends { updatedAt: number }>(local: LocalCollection<R>, remote: RemoteCollection<R>): Promise<SyncResult> {
  const localIndex = byId(local.index());
  const remoteIndex = byId(await remote.index());
  const ids = new Set<string>([...localIndex.keys(), ...remoteIndex.keys()]);

  let pushed = 0;
  let pulled = 0;
  // Lo que sabemos que tiene el host tras esta pasada (se actualiza con cada subida aplicada).
  const known = new Map<string, IndexEntry>(remoteIndex);

  for (const id of ids) {
    const l = localIndex.get(id);
    const r = remoteIndex.get(id);
    if (l && r && sameEntry(l, r)) continue;

    const localWins = l !== undefined && wins(l, r);
    const remoteWins = r !== undefined && wins(r, l);

    if (localWins && l) {
      if (isTombstone(l)) {
        if (await remote.del(id, l.deletedAt)) {
          known.set(id, l);
          pushed++;
        }
      } else {
        const rec = await local.get(id);
        const res = rec === undefined ? undefined : await remote.put(rec);
        if (rec !== undefined && res?.applied === true) {
          known.set(id, res.current);
          pushed++;
          // El host tenía algo que faltaba aquí y guardó la unión: se trae ya.
          if (entryTime(res.current) > rec.updatedAt) {
            const merged = await remote.get(id);
            if (merged !== undefined) await local.applyRemote(merged);
          }
        }
      }
    } else if (remoteWins && r) {
      if (isTombstone(r)) {
        await local.applyRemoteDelete(id, r.deletedAt);
      } else {
        const rec = await remote.get(id);
        if (rec !== undefined) await local.applyRemote(rec);
      }
      pulled++;
    }
  }

  return { pushed, pulled, remote: [...known.values()] };
}

/**
 * Cuántas entradas locales no coinciden con el último índice conocido del host (cambios que aún no
 * llegaron). Con un índice remoto vacío o desconocido, cuenta todas las locales.
 */
export function countPending(localIndex: readonly IndexEntry[], remoteIndex: readonly IndexEntry[]): number {
  const remote = byId(remoteIndex);
  let pending = 0;
  for (const l of localIndex) {
    const r = remote.get(l.id);
    if (!r || !sameEntry(l, r)) pending++;
  }
  return pending;
}
