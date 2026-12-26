// Gestor de Lemo Host (main process): emparejamiento, sincronización automática y estado para la UI.
// Nunca registra tokens ni contenido de conversaciones o recuerdos.
import os from "node:os";
import type { HostStatus, MemoryItem, Session } from "../../shared/types";
import type { HostCollection, IndexEntry } from "../../shared/host-protocol";
import type { HostPairing, ISecretStore } from "../auth/types";
import type { SettingsStore } from "../settings";
import type { SessionStore } from "../sessions/store";
import type { MemoryStore } from "../memory/store";
import {
  HostApiError,
  HostAuthError,
  HostCertError,
  HostClient,
  HostNetworkError,
  displayAddress,
} from "./client";
import {
  countPending,
  syncCollection,
  type LocalCollection,
  type RemoteCollection,
} from "./sync";

/** Espera tras el último cambio local antes de sincronizar. */
const DEBOUNCE_MS = 2_000;
/** Sincronización periódica (si hay host y no está bloqueada). */
const PERIODIC_MS = 60_000;
/** Reintentos tras un fallo: 5 s, 15 s, 30 s y después 60 s. */
const BACKOFF_MS = [5_000, 15_000, 30_000, 60_000] as const;

export interface HostManagerDeps {
  secrets: ISecretStore;
  settings: SettingsStore;
  sessions: SessionStore;
  memory: MemoryStore;
  onStatus: (status: HostStatus) => void;
}

type RemoteIndexes = Record<HostCollection, IndexEntry[]>;

function emptyRemote(): RemoteIndexes {
  return { sessions: [], memories: [], diary: [], bots: [], "bot-diary": [], groups: [], "group-diary": [] };
}

function sessionsLocal(store: SessionStore): LocalCollection<Session> {
  return {
    index: () => store.index(),
    get: (id) => store.get(id),
    applyRemote: (rec) => store.applyRemote(rec),
    applyRemoteDelete: (id, at) => store.applyRemoteDelete(id, at),
  };
}

function memoryLocal(store: MemoryStore): LocalCollection<MemoryItem> {
  return {
    index: () => store.index(),
    get: (id) => store.get(id),
    applyRemote: (rec) => store.applyRemote(rec),
    applyRemoteDelete: (id, at) => store.applyRemoteDelete(id, at),
  };
}

function remoteOf<R extends { id: string; updatedAt: number }>(client: HostClient, collection: HostCollection): RemoteCollection<R> {
  return {
    index: () => client.index(collection),
    get: (id) => client.get<R>(collection, id),
    put: async (rec) => {
      try {
        return await client.put(collection, rec);
      } catch (err) {
        // Un host anterior admite menos recuerdos: los que no caben se quedan aquí y el resto sigue.
        if (collection === "memories" && err instanceof HostApiError && err.code === "coleccion_llena") return undefined;
        throw err;
      }
    },
    del: (id, deletedAt) => client.del(collection, id, deletedAt),
  };
}

export class HostManager {
  private status: HostStatus = { state: "unpaired", pending: 0 };
  /** Último índice conocido del host por colección (para calcular los cambios pendientes). */
  private remoteKnown: RemoteIndexes = emptyRemote();
  private lastSyncAt: number | undefined;
  /** Cambia en cada emparejamiento/desvinculación: las sincronizaciones en curso no escriben estado viejo. */
  private epoch = 0;
  /** true tras un error de autenticación o de certificado: no se sincroniza solo (sí a mano). */
  private blocked = false;
  private backoffIndex = 0;
  private stopped = false;
  /** Sincronización en curso (solo una a la vez), o null. */
  private running: Promise<void> | null = null;
  /** Hubo cambios mientras sincronizaba: se repite una pasada al terminar. */
  private again = false;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private periodic: ReturnType<typeof setInterval> | null = null;
  /** Cliente del emparejamiento actual (uno por emparejamiento) y su clave. */
  private client: HostClient | null = null;
  private clientKey = "";

  constructor(private readonly deps: HostManagerDeps) {
    deps.sessions.onChange(() => this.onLocalChange());
    deps.memory.onChange(() => this.onLocalChange());
  }

  /** Arranca los temporizadores y hace la primera sincronización (si hay host). */
  start(): void {
    if (this.stopped) return;
    this.periodic = setInterval(() => {
      if (!this.blocked) void this.run();
    }, PERIODIC_MS);
    void this.run();
  }

  /** Para los temporizadores (al salir de la app). */
  stop(): void {
    this.stopped = true;
    this.clearDebounce();
    this.clearRetry();
    if (this.periodic) clearInterval(this.periodic);
    this.periodic = null;
  }

  /** Estado actual, con los cambios pendientes al día. */
  getStatus(): HostStatus {
    const s = { ...this.status };
    if (s.state !== "unpaired") s.pending = this.computePending();
    return s;
  }

  /**
   * Los ajustes cambiaron (p. ej. storageTarget). Si cambia si se usa el host, sincroniza ya;
   * si no, solo actualiza el estado. Desbloquea la sincronización automática.
   */
  refresh(): void {
    if (this.stopped) return;
    this.blocked = false;
    this.backoffIndex = 0;
    const wantsHost = this.isPaired() && this.deps.settings.get().storageTarget === "host";
    const usesHost = this.status.state !== "paused" && this.status.state !== "unpaired";
    if (wantsHost !== usesHost) void this.run();
    else this.scheduleSync();
  }

  /**
   * Cliente del emparejamiento actual, o null si no hay host. Se reutiliza mientras el emparejamiento
   * no cambie (dirección, puerto, token o huella).
   */
  getClient(): HostClient | null {
    const pairing = this.deps.secrets.get().host;
    if (!pairing) {
      this.client = null;
      this.clientKey = "";
      return null;
    }
    const key = `${pairing.address}|${pairing.port}|${pairing.token}|${pairing.fingerprint256}`;
    if (!this.client || this.clientKey !== key) {
      this.client = new HostClient(pairing);
      this.clientKey = key;
    }
    return this.client;
  }

  /** Nombre del host emparejado, o undefined si no hay ninguno. */
  hostName(): string | undefined {
    return this.deps.secrets.get().host?.hostName;
  }

  /** Sincroniza ahora (a petición del usuario). Resuelve con el estado al terminar. */
  async syncNow(): Promise<HostStatus> {
    this.clearDebounce();
    await this.run();
    return this.getStatus();
  }

  /**
   * Empareja con un Lemo Host: comprueba el código, guarda el emparejamiento, pone storageTarget
   * en "host" y sincroniza. Lanza Error en español si no se pudo emparejar.
   */
  async pair(address: string, code: string): Promise<HostStatus> {
    const pairing = await HostClient.pair(address, code, os.hostname());
    await this.deps.secrets.update((data) => {
      data.host = pairing;
    });
    this.epoch++;
    this.blocked = false;
    this.backoffIndex = 0;
    this.lastSyncAt = undefined;
    this.remoteKnown = emptyRemote();
    this.deps.settings.update({ storageTarget: "host" });
    this.setStatus(this.build("connecting", pairing));
    await this.run();
    return this.getStatus();
  }

  /**
   * Olvida el host: revoca el token si responde (2 s máximo), borra el emparejamiento y vuelve a
   * almacenar solo en local. Los datos locales se conservan.
   */
  async unpair(): Promise<HostStatus> {
    const pairing = this.deps.secrets.get().host;
    if (pairing) {
      try {
        await new HostClient(pairing).unpair();
      } catch {
        // Sin respuesta: el host conserva el token hasta que se revoque a mano. No es un error para el usuario.
      }
    }
    await this.deps.secrets.update((data) => {
      delete data.host;
    });
    this.epoch++;
    this.blocked = false;
    this.backoffIndex = 0;
    this.lastSyncAt = undefined;
    this.remoteKnown = emptyRemote();
    this.clearDebounce();
    this.clearRetry();
    this.deps.settings.update({ storageTarget: "local" });
    this.setStatus({ state: "unpaired", pending: 0 });
    return this.getStatus();
  }

  // ---------- Programación ----------

  private isPaired(): boolean {
    return this.deps.secrets.get().host !== undefined;
  }

  /** ¿Debe sincronizarse solo ahora? (hay host, se usa, y no está bloqueado por un error). */
  private eligible(): boolean {
    return !this.stopped && !this.blocked && this.isPaired() && this.deps.settings.get().storageTarget === "host";
  }

  private onLocalChange(): void {
    if (this.stopped) return;
    if (this.status.state !== "unpaired") this.setStatus({ ...this.status, pending: this.computePending() });
    this.scheduleSync();
  }

  /** Hay algo nuevo en el host: no se espera a la siguiente ronda. */
  syncSoon(): void {
    this.scheduleSync();
  }

  private scheduleSync(): void {
    if (!this.eligible()) return;
    this.clearDebounce();
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.run();
    }, DEBOUNCE_MS);
  }

  private scheduleRetry(): void {
    if (this.stopped || this.blocked) return;
    const delay = BACKOFF_MS[Math.min(this.backoffIndex, BACKOFF_MS.length - 1)];
    this.backoffIndex++;
    this.clearRetry();
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.run();
    }, delay);
  }

  private clearDebounce(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
  }

  private clearRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** Ejecuta una sincronización, o la repite una vez más si hubo cambios mientras tanto. Nunca dos a la vez. */
  private run(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.clearRetry();
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.doSync();
        } while (this.again && !this.stopped);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  // ---------- Sincronización ----------

  private async doSync(): Promise<void> {
    if (this.stopped) return;
    const epoch = this.epoch;
    const pairing = this.deps.secrets.get().host;
    if (!pairing) {
      this.setStatus({ state: "unpaired", pending: 0 });
      return;
    }
    if (this.deps.settings.get().storageTarget !== "host") {
      this.setStatus(this.build("paused", pairing));
      return;
    }
    if (this.status.state !== "online") this.setStatus(this.build("connecting", pairing));

    try {
      const client = new HostClient(pairing);
      /** Un portátil anterior no conoce estas (404): se quedan en este PC y no cuentan como pendientes. */
      const newer = async <R extends { id: string; updatedAt: number }>(name: HostCollection, local: LocalCollection<R>): Promise<void> => {
        const result = await syncCollection(local, remoteOf<R>(client, name)).catch((err: unknown) => {
          if (err instanceof HostApiError && err.status === 404) return undefined;
          throw err;
        });
        if (epoch === this.epoch) this.remoteKnown[name] = result?.remote ?? local.index();
      };
      // Primero los bots y los grupos: con uno borrado se va también lo que tenga aquí. Después las conversaciones y la memoria.
      await newer("bots", this.deps.sessions.bots);
      if (epoch !== this.epoch || this.stopped) return;
      await newer("groups", this.deps.sessions.groups);
      if (epoch !== this.epoch || this.stopped) return;
      const sessions = await syncCollection(sessionsLocal(this.deps.sessions), remoteOf<Session>(client, "sessions"));
      if (epoch !== this.epoch || this.stopped) return;
      this.remoteKnown.sessions = sessions.remote;

      const memories = await syncCollection(memoryLocal(this.deps.memory), remoteOf<MemoryItem>(client, "memories"));
      if (epoch !== this.epoch || this.stopped) return;
      this.remoteKnown.memories = memories.remote;

      await newer("diary", this.deps.sessions.diary);
      if (epoch !== this.epoch || this.stopped) return;
      await newer("bot-diary", this.deps.sessions.botDiary);
      if (epoch !== this.epoch || this.stopped) return;
      await newer("group-diary", this.deps.sessions.groupDiary);
      if (epoch !== this.epoch || this.stopped) return;

      this.lastSyncAt = Date.now();
      this.backoffIndex = 0;
      this.blocked = false;
      this.setStatus(this.build("online", pairing));
    } catch (err) {
      if (epoch !== this.epoch || this.stopped) return;
      this.onFailure(err, pairing);
    }
  }

  private onFailure(err: unknown, pairing: HostPairing): void {
    if (err instanceof HostAuthError || err instanceof HostCertError) {
      // No se reintenta sola: el token o el certificado tienen que arreglarse (volver a emparejar).
      this.blocked = true;
      this.setStatus(this.build("error", pairing, err.message));
      return;
    }
    const offline = err instanceof HostNetworkError || err instanceof HostApiError;
    const message = err instanceof Error ? err.message : "No pude sincronizar con el host.";
    this.setStatus(this.build(offline ? "offline" : "error", pairing, message));
    this.scheduleRetry();
  }

  // ---------- Estado ----------

  /** Cambios locales que aún no están confirmados por el host (según el último índice conocido). */
  private computePending(): number {
    return (
      countPending(this.deps.sessions.index(), this.remoteKnown.sessions) +
      countPending(this.deps.memory.index(), this.remoteKnown.memories) +
      countPending(this.deps.sessions.diary.index(), this.remoteKnown.diary) +
      countPending(this.deps.sessions.bots.index(), this.remoteKnown.bots) +
      countPending(this.deps.sessions.botDiary.index(), this.remoteKnown["bot-diary"]) +
      countPending(this.deps.sessions.groups.index(), this.remoteKnown.groups) +
      countPending(this.deps.sessions.groupDiary.index(), this.remoteKnown["group-diary"])
    );
  }

  private build(state: HostStatus["state"], pairing: HostPairing | null, message?: string): HostStatus {
    const status: HostStatus = {
      state,
      pending: state === "unpaired" ? 0 : this.computePending(),
    };
    if (pairing) {
      status.address = displayAddress(pairing.address, pairing.port);
      status.hostName = pairing.hostName;
      status.fingerprint = pairing.fingerprint256;
    }
    if (this.lastSyncAt !== undefined) status.lastSyncAt = this.lastSyncAt;
    if (message) status.message = message;
    return status;
  }

  /** Guarda el estado y avisa solo si cambió. */
  private setStatus(next: HostStatus): void {
    if (this.stopped) return;
    const before = JSON.stringify(this.status);
    this.status = next;
    if (JSON.stringify(next) === before) return;
    try {
      this.deps.onStatus({ ...next });
    } catch {
      // Un fallo al avisar a la interfaz no debe parar la sincronización.
    }
  }
}
