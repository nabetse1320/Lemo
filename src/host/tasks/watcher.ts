// Vigilancias en marcha: qué se recuerda de cada una (~/.lemo-host/watches/<id>.json), cuándo toca volver a
// mirar y lo que ha pasado y aún no se ha atendido. Las comprobaciones están en watch.ts y quien lanza la
// tarea o el aviso es el planificador (scheduler.ts). Nunca registra direcciones, rutas ni contenidos.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MAX_WATCH_FIRES_PER_DAY, type ScheduledTask, type TaskSchedule, type WatchSchedule, type WatchStatus } from "../../shared/host-protocol";
import { resolveToolPath } from "../../hands-core";
import { BrainError } from "../brain/types";
import { SerialQueue, removeIfExists, writeFileAtomic } from "../util";
import { WatchError, checkWatch, defaultWatchDeps, startWatch, type WatchDeps, type WatchEvent, type WatchState } from "./watch";

const DAY_MS = 24 * 60 * 60_000;
/** Si lleva este rato sin poder mirar (y al menos tres intentos), se avisa una vez. */
const FAIL_WARN_MS = 60 * 60_000;
const FAIL_WARN_TRIES = 3;
/** Comprobaciones a la vez, para no cargar un portátil modesto. */
const MAX_AT_ONCE = 4;
const DETAIL_MAX = 6_000;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

interface SavedWatch {
  state: WatchState;
  /** Pasó algo y todavía no se ha lanzado la tarea (cerebro ocupado, reinicio…). */
  pending?: WatchEvent;
  /** Activaciones de las últimas 24 h. */
  fires: number[];
  /** Ya se avisó de que no se puede mirar, o de que se activa demasiado. */
  warned?: "failing" | "often";
}

interface Entry {
  saved: SavedWatch | null;
  checkedAt: number | null;
  /** Referencia para la próxima mirada, también si la última falló. */
  lastTry: number | null;
  error?: string;
  failingSince: number | null;
  tries: number;
}

export interface TaskWatcherOptions {
  dir: string;
  log: (msg: string) => void;
  /** Carpeta de trabajo; lanza si las herramientas de archivos están apagadas en el host. */
  workspace: () => string;
  deps?: Partial<WatchDeps>;
}

/** Lo que el planificador tiene que contar al usuario tras una comprobación. */
export interface WatchCheck {
  /** Hay algo pendiente de atender. */
  fired: boolean;
  /** Aviso puntual: no puede mirar desde hace rato. */
  warning?: string;
}

export class TaskWatcher {
  private readonly entries = new Map<string, Entry>();
  private readonly checking = new Set<string>();
  private readonly queue = new SerialQueue();
  private readonly deps: WatchDeps;

  constructor(private readonly opts: TaskWatcherOptions) {
    this.deps = { ...defaultWatchDeps(), ...opts.deps };
  }

  /**
   * Vigilancia recién pedida: resuelve la ruta y mira por primera vez. Lanza BrainError 400 con el motivo
   * si no se puede vigilar (no existe, ya se cumple…), para que quien la pide lo sepa al momento.
   */
  async prepare(schedule: WatchSchedule): Promise<{ schedule: WatchSchedule; state: WatchState }> {
    try {
      const resolved = this.resolve(schedule);
      return { schedule: resolved, state: await startWatch(resolved, this.deps) };
    } catch (err) {
      throw new BrainError("bad_request", 400, err instanceof WatchError ? err.message : "No pude empezar a vigilar eso.");
    }
  }

  /** Empieza (o vuelve a empezar) desde el estado de prepare(). */
  begin(id: string, state: WatchState): void {
    const fires = this.entry(id).saved?.fires ?? [];
    const now = this.deps.now();
    this.entries.set(id, { saved: { state, fires }, checkedAt: now, lastTry: now, failingSince: null, tries: 0 });
    this.save(id);
  }

  forget(id: string): void {
    this.entries.delete(id);
    if (ID_RE.test(id)) this.queue.run(() => removeIfExists(this.file(id))).catch(() => undefined);
  }

  status(id: string): WatchStatus {
    const { checkedAt, error } = this.entry(id);
    return { checkedAt, ...(error ? { error } : {}) };
  }

  /** Cuándo toca volver a mirar. */
  nextAt(id: string, schedule: WatchSchedule): number {
    const { lastTry } = this.entry(id);
    return lastTry === null ? this.deps.now() : lastTry + schedule.minutes * 60_000;
  }

  /** Lo que ha pasado y sigue sin atender. */
  pending(id: string): WatchEvent | undefined {
    return this.entry(id).saved?.pending;
  }

  /** Demasiadas activaciones en 24 h: lo pendiente espera. */
  tooOften(id: string): boolean {
    const saved = this.entry(id).saved;
    if (!saved) return false;
    const since = this.deps.now() - DAY_MS;
    saved.fires = saved.fires.filter((at) => at > since);
    return saved.fires.length >= MAX_WATCH_FIRES_PER_DAY;
  }

  /** true la primera vez que hay que avisar de que se activa demasiado. */
  warnOften(id: string): boolean {
    const saved = this.entry(id).saved;
    if (!saved || saved.warned === "often") return false;
    saved.warned = "often";
    this.save(id);
    return true;
  }

  /** Lo pendiente ya se atendió (o se avisó de que no se pudo). */
  settle(id: string): void {
    const saved = this.entry(id).saved;
    if (!saved?.pending) return;
    delete saved.pending;
    delete saved.warned;
    saved.fires.push(this.deps.now());
    this.save(id);
  }

  isDue(task: ScheduledTask, schedule: WatchSchedule): boolean {
    return !this.checking.has(task.id) && this.checking.size < MAX_AT_ONCE && this.nextAt(task.id, schedule) <= this.deps.now();
  }

  /** Mira y guarda la novedad como pendiente. Nunca lanza. */
  async check(id: string, schedule: WatchSchedule): Promise<WatchCheck> {
    const entry = this.entry(id);
    this.checking.add(id);
    entry.lastTry = this.deps.now();
    try {
      if (schedule.watch !== "web") this.opts.workspace();
      if (!entry.saved) {
        // Se perdió lo guardado: se empieza de nuevo desde lo que hay ahora.
        entry.saved = { state: await startWatch(schedule, this.deps), fires: [] };
        if (this.entries.get(id) === entry) this.save(id);
      } else {
        const probe = await checkWatch(schedule, entry.saved.state, this.deps);
        // Mientras miraba la borraron, la pausaron o la cambiaron: ya no vale.
        if (this.entries.get(id) !== entry) return { fired: false };
        entry.saved.state = probe.state;
        if (probe.event) entry.saved.pending = join2(entry.saved.pending, probe.event);
        if (entry.saved.warned === "failing") delete entry.saved.warned;
        if (probe.changed) this.save(id);
      }
      entry.checkedAt = this.deps.now();
      delete entry.error;
      entry.failingSince = null;
      entry.tries = 0;
      return { fired: entry.saved.pending !== undefined };
    } catch (err) {
      const now = this.deps.now();
      entry.error = err instanceof WatchError || (err as { code?: string })?.code === "tools_disabled" ? (err as Error).message : "No pude mirar.";
      entry.failingSince ??= now;
      entry.tries++;
      const warn = entry.tries >= FAIL_WARN_TRIES && now - entry.failingSince >= FAIL_WARN_MS && entry.saved && !entry.saved.warned;
      if (!warn || !entry.saved || this.entries.get(id) !== entry) return { fired: false };
      entry.saved.warned = "failing";
      this.save(id);
      return { fired: false, warning: entry.error };
    } finally {
      this.checking.delete(id);
    }
  }

  private resolve(schedule: WatchSchedule): WatchSchedule {
    if (schedule.watch === "web") return schedule;
    let workspace: string;
    try {
      workspace = this.opts.workspace();
    } catch (err) {
      throw new WatchError(err instanceof Error ? err.message : "Las herramientas de archivos están apagadas en el portátil.");
    }
    if (schedule.watch === "process") return schedule;
    return { ...schedule, target: resolveToolPath(schedule.target, { workspace, home: homedir() }, process.platform === "win32" ? "win32" : "posix") };
  }

  private file(id: string): string {
    return join(this.opts.dir, `${id}.json`);
  }

  private entry(id: string): Entry {
    let entry = this.entries.get(id);
    if (entry) return entry;
    entry = { saved: null, checkedAt: null, lastTry: null, failingSince: null, tries: 0 };
    if (ID_RE.test(id)) {
      try {
        const raw = JSON.parse(readFileSync(this.file(id), "utf8")) as SavedWatch;
        if (typeof raw?.state?.kind === "string") {
          entry.saved = {
            state: raw.state,
            fires: Array.isArray(raw.fires) ? raw.fires.filter((n) => typeof n === "number") : [],
            ...(typeof raw.pending?.headline === "string" ? { pending: raw.pending } : {}),
            ...(raw.warned === "failing" || raw.warned === "often" ? { warned: raw.warned } : {}),
          };
        }
      } catch {
        // Sin estado (o dañado): la primera comprobación lo vuelve a crear.
      }
    }
    this.entries.set(id, entry);
    return entry;
  }

  private save(id: string): void {
    const saved = this.entries.get(id)?.saved;
    if (!saved || !ID_RE.test(id)) return;
    const text = JSON.stringify(saved);
    this.queue.run(() => writeFileAtomic(this.file(id), text)).catch(() => this.opts.log("No pude guardar una vigilancia."));
  }
}

/** Dos novedades sin atender se cuentan juntas. */
function join2(old: WatchEvent | undefined, event: WatchEvent): WatchEvent {
  if (!old) return event;
  const detail = [old.headline, old.detail, event.headline, event.detail].filter(Boolean).join("\n");
  return { headline: event.headline, detail: detail.length > DETAIL_MAX ? `…${detail.slice(-DETAIL_MAX)}` : detail };
}

export function watchOf(schedule: TaskSchedule): WatchSchedule | null {
  return schedule.kind === "watch" ? schedule : null;
}
