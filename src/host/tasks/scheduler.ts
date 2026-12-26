// Planificador de tareas programadas: cada 30 s revisa las vencidas y las lanza en el cerebro. También
// lleva las vigilancias: pide a watcher.ts que mire y, si ha pasado algo, lanza la tarea o solo avisa.
// No conoce el cerebro: recibe un TaskRunner (lo implementa Brain), así no hay dependencias circulares.
// Nunca loguea textos de tareas ni de respuestas.
import type { ScheduledTask } from "../../shared/host-protocol";
import { BrainError } from "../brain/types";
import { computeNextRunAt } from "./schedule";
import type { TaskRunRecorder } from "./runs";
import type { TaskStore } from "./store";
import type { WatchEvent } from "./watch";
import { watchOf, type TaskWatcher } from "./watcher";

export interface TaskRunOutcome {
  ok: boolean;
  /** Texto final de la respuesta (para el aviso «always»). */
  reply: string;
  /** true si la IA llamó a notify_user durante la ejecución. */
  notified: boolean;
  /** Motivo genérico en español si ok es false. */
  error?: string;
}

export interface TaskRunStart {
  sessionId: string;
  /** Se resuelve cuando termina el turno (nunca lanza). */
  done: Promise<TaskRunOutcome>;
}

export interface TaskRunner {
  /** Hay una IA conectada para quien hace esa tarea. */
  isConfigured(task: ScheduledTask): boolean;
  /**
   * Empieza la ejecución en la conversación de la tarea (la crea la primera vez). Lanza BrainError
   * busy si el cerebro está ocupado, o brain_not_configured. `event`: lo que activó una vigilancia.
   */
  startTask(task: ScheduledTask, event?: WatchEvent): Promise<TaskRunStart>;
  /** Publica un aviso para el móvil. */
  notify(sessionId: string, title: string, text: string, taskId?: string): void;
}

export interface TaskSchedulerOptions {
  store: TaskStore;
  runner: TaskRunner;
  log: (msg: string) => void;
  /** Historial de ejecuciones (opcional): registra cada ejecución y cada omisión. */
  runs?: TaskRunRecorder;
  /** Vigilancias (opcional): sin él, esas tareas no hacen nada. */
  watcher?: TaskWatcher;
  /** Reloj (epoch ms). Por defecto Date.now; las pruebas lo cambian. */
  now?: () => number;
}

export const TASK_TICK_MS = 30_000;
/** Una ejecución que llega más de esto tarde (portátil apagado o dormido) se omite. */
export const TASK_LATE_MS = 60 * 60_000;
export const TASK_BUSY_RETRY_MS = 60_000;
/** Si el cerebro sigue ocupado tanto tiempo, la ejecución se omite. */
export const TASK_BUSY_GIVE_UP_MS = 10 * 60_000;

const MSG_LATE = "El portátil estaba apagado o dormido a esa hora.";
const MSG_BUSY = "Lemo estuvo ocupado demasiado tiempo y no pudo hacerla.";
const MSG_NOT_CONFIGURED = "El cerebro no tiene una IA conectada. Conéctala desde Lemo en tu PC.";
const MSG_FAILED = "Falló la ejecución. Revisa la conexión con la IA en Ajustes.";
const MSG_START_FAILED = "No se pudo empezar la ejecución.";
const NOTIFY_REPLY_MAX = 300;
/** Elementos de la lista (archivos, líneas) que caben en un aviso. */
const NOTIFY_ITEMS = 5;

type Trigger = "scheduled" | "manual" | "event";

interface Retry {
  since: number;
  nextTry: number;
}

function setLastError(task: ScheduledTask, message: string | undefined): void {
  if (message === undefined) delete task.lastError;
  else task.lastError = message;
}

/** Reprograma tras una ejecución o una omisión. Las de «una vez» quedan desactivadas. */
function reschedule(task: ScheduledTask, now: number): void {
  if (task.schedule.kind === "once" || (task.schedule.kind === "watch" && task.schedule.once)) {
    task.enabled = false;
    task.nextRunAt = null;
    return;
  }
  task.nextRunAt = task.enabled ? computeNextRunAt(task.schedule, now) : null;
}

function summarize(reply: string): string {
  const flat = reply.replace(/\s+/g, " ").trim();
  if (flat === "") return "He terminado la tarea.";
  return flat.length > NOTIFY_REPLY_MAX ? `${flat.slice(0, NOTIFY_REPLY_MAX - 1)}…` : flat;
}

/** Lo que pasó, para un aviso: la frase y, si son varias cosas, las primeras. */
function eventText(event: WatchEvent): string {
  const items = (event.detail ?? "").split("\n").filter((line) => line.startsWith("- "));
  if (items.length < 2) return event.headline;
  const more = items.length > NOTIFY_ITEMS ? [`… y ${items.length - NOTIFY_ITEMS} más`] : [];
  return [event.headline, ...items.slice(0, NOTIFY_ITEMS).map((l) => (l.length > 90 ? `${l.slice(0, 89)}…` : l)), ...more].join("\n");
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

export class TaskScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Tareas con una ejecución en curso (programada o manual). */
  private readonly active = new Set<string>();
  /** Ejecuciones programadas aplazadas porque el cerebro estaba ocupado. */
  private readonly retries = new Map<string, Retry>();
  private readonly now: () => number;

  constructor(private readonly opts: TaskSchedulerOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Arranca: revisa enseguida (las vencidas recientes se ejecutan ya) y luego cada 30 s. */
  start(): void {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), TASK_TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Ejecución manual («ejecutar ahora»): no cambia el horario. Resuelve en cuanto empieza. */
  async runNow(id: string): Promise<{ sessionId: string }> {
    const task = this.opts.store.find(id);
    if (task.running || this.active.has(id)) {
      throw new BrainError("busy", 409, "Esa tarea ya se está ejecutando.");
    }
    if (task.prompt === "") {
      throw new BrainError("bad_request", 400, "Esa vigilancia solo avisa cuando pasa algo: no tiene nada que ejecutar.");
    }
    this.active.add(id);
    let started: TaskRunStart;
    try {
      started = await this.opts.runner.startTask(task);
    } catch (err) {
      this.active.delete(id);
      throw err;
    }
    this.attach(id, started, "manual");
    return { sessionId: started.sessionId };
  }

  /** Revisa las tareas vencidas. Lo llaman el temporizador y start(); público para las pruebas. */
  tick(): void {
    const now = this.now();
    for (const task of this.opts.store.list()) {
      if (!task.enabled || task.running || this.active.has(task.id)) continue;
      if (task.schedule.kind === "watch") {
        this.tickWatch(task);
        continue;
      }
      if (task.nextRunAt === null) continue;
      if (task.nextRunAt > now) continue;
      if (now - task.nextRunAt > TASK_LATE_MS) {
        this.closeWithoutRun(task.id, "skipped", MSG_LATE, now);
        continue;
      }
      const retry = this.retries.get(task.id);
      if (retry && now < retry.nextTry) continue;
      if (!this.opts.runner.isConfigured(task)) {
        this.closeWithoutRun(task.id, "error", MSG_NOT_CONFIGURED, now);
        continue;
      }
      void this.launch(task, now);
    }
  }

  /** Una vigilancia: si hay algo sin atender, se atiende; si no, se mira cuando toca. */
  private tickWatch(task: ScheduledTask): void {
    const watcher = this.opts.watcher;
    const watch = watchOf(task.schedule);
    if (!watcher || !watch) return;
    if (watcher.pending(task.id)) {
      this.fire(task);
      return;
    }
    if (!watcher.isDue(task, watch)) return;
    void watcher.check(task.id, watch).then(({ fired, warning }) => {
      const current = this.opts.store.get(task.id);
      if (!current?.enabled) return;
      if (warning) {
        this.opts.runner.notify(current.sessionId ?? "", current.title, `Llevo un rato sin poder mirarlo: ${lowerFirst(warning)} Lo sigo intentando.`, task.id);
      }
      if (fired && !current.running && !this.active.has(task.id)) this.fire(current);
    });
  }

  /** Ha pasado lo que se esperaba: solo avisa (sin instrucción) o lanza la tarea contándole qué fue. */
  private fire(task: ScheduledTask): void {
    const watcher = this.opts.watcher;
    const event = watcher?.pending(task.id);
    if (!watcher || !event) return;
    const now = this.now();
    if (watcher.tooOften(task.id)) {
      if (watcher.warnOften(task.id)) {
        this.opts.runner.notify(
          task.sessionId ?? "",
          task.title,
          "Se ha activado demasiadas veces en un día, así que espero antes de seguir. Pídele a Lemo que vigile solo la parte que te interesa.",
          task.id,
        );
      }
      return;
    }
    if (task.prompt === "") {
      this.announce(task, event, now);
      return;
    }
    const retry = this.retries.get(task.id);
    if (retry && now < retry.nextTry) return;
    if (!this.opts.runner.isConfigured(task)) {
      this.closeWithoutRun(task.id, "error", MSG_NOT_CONFIGURED, now, event);
      return;
    }
    void this.launch(task, now, event);
  }

  /** Vigilancia sin instrucción: el aviso es todo lo que hay que hacer. */
  private announce(task: ScheduledTask, event: WatchEvent, now: number): void {
    const text = eventText(event);
    const runId = this.opts.runs?.begin(task.id, "event", "") ?? "";
    this.opts.runs?.finish(task.id, runId, { status: "ok", summary: text, notified: true });
    const after = this.opts.store.mutate(task.id, (t) => {
      t.lastRunAt = now;
      t.lastStatus = "ok";
      setLastError(t, undefined);
      reschedule(t, now);
    });
    this.attended(task.id, after);
    this.opts.log("Vigilancia activada: aviso enviado.");
    this.opts.runner.notify(task.sessionId ?? "", task.title, text, task.id);
  }

  /** Lo que activó la vigilancia ya está atendido; si era de una sola vez, deja de mirar. */
  private attended(id: string, task: ScheduledTask | undefined): void {
    this.opts.watcher?.settle(id);
    if (task && !task.enabled) this.opts.watcher?.forget(id);
  }

  private async launch(task: ScheduledTask, now: number, event?: WatchEvent): Promise<void> {
    const id = task.id;
    this.active.add(id);
    let started: TaskRunStart;
    try {
      started = await this.opts.runner.startTask(task, event);
    } catch (err) {
      this.active.delete(id);
      if (err instanceof BrainError && err.code === "busy") {
        this.waitBusy(id, now, event);
        return;
      }
      this.closeWithoutRun(id, "error", err instanceof BrainError ? err.message : MSG_START_FAILED, now, event);
      return;
    }
    this.retries.delete(id);
    if (event) this.opts.watcher?.settle(id);
    this.attach(id, started, event ? "event" : "scheduled");
  }

  /** El cerebro está ocupado: reintenta cada minuto y, pasados 10 minutos, omite la ejecución. */
  private waitBusy(id: string, now: number, event?: WatchEvent): void {
    const retry = this.retries.get(id) ?? { since: now, nextTry: now };
    if (now - retry.since >= TASK_BUSY_GIVE_UP_MS) {
      this.closeWithoutRun(id, "skipped", MSG_BUSY, now, event);
      return;
    }
    this.retries.set(id, { since: retry.since, nextTry: now + TASK_BUSY_RETRY_MS });
  }

  /** Marca la tarea como en curso y, al terminar el turno, registra el resultado y avisa si toca. */
  private attach(id: string, started: TaskRunStart, trigger: Trigger): void {
    const runId = this.opts.runs?.begin(id, trigger, started.sessionId) ?? "";
    this.opts.store.mutate(id, (t) => {
      t.running = true;
      t.sessionId = started.sessionId;
    });
    void started.done.then(
      (outcome) => this.finish(id, outcome, trigger, started.sessionId, runId),
      () => this.finish(id, { ok: false, reply: "", notified: false, error: MSG_FAILED }, trigger, started.sessionId, runId),
    );
  }

  private finish(id: string, outcome: TaskRunOutcome, trigger: Trigger, sessionId: string, runId: string): void {
    const now = this.now();
    const error = outcome.ok ? undefined : (outcome.error ?? MSG_FAILED);
    const task = this.opts.store.mutate(id, (t) => {
      t.running = false;
      t.lastRunAt = now;
      t.lastStatus = outcome.ok ? "ok" : "error";
      setLastError(t, error);
      if (trigger !== "manual") reschedule(t, now);
    });
    if (trigger === "event" && task && !task.enabled) this.opts.watcher?.forget(id);
    this.active.delete(id);
    this.opts.log(outcome.ok ? "Tarea programada completada." : "Tarea programada con error.");
    // Avisa el planificador si envía un aviso en esta ejecución (fallo, o «siempre» sin aviso de la IA).
    const sendsNotice = task !== undefined && (!outcome.ok || (task.notify === "always" && !outcome.notified));
    this.opts.runs?.finish(id, runId, {
      status: outcome.ok ? "ok" : "error",
      summary: outcome.ok ? outcome.reply : (error ?? MSG_FAILED),
      notified: outcome.notified || sendsNotice,
    });
    if (!task) return;
    if (!outcome.ok) {
      this.opts.runner.notify(sessionId, task.title, `No pude hacer la tarea «${task.title}»: ${lowerFirst(error ?? MSG_FAILED)}`, id);
    } else if (task.notify === "always" && !outcome.notified) {
      this.opts.runner.notify(sessionId, task.title, summarize(outcome.reply), id);
    }
  }

  /**
   * Omite o da por fallida una ejecución programada que no llegó a empezar. Siempre avisa; si venía de
   * una vigilancia, cuenta también lo que ha pasado, que es lo que se estaba esperando.
   */
  private closeWithoutRun(id: string, status: "skipped" | "error", reason: string, now: number, event?: WatchEvent): void {
    this.retries.delete(id);
    const task = this.opts.store.mutate(id, (t) => {
      t.lastStatus = status;
      setLastError(t, reason);
      reschedule(t, now);
    });
    if (event) this.attended(id, task);
    this.opts.log(status === "skipped" ? "Tarea programada omitida." : "Tarea programada no pudo empezar.");
    if (!task) return;
    this.opts.runs?.skip(id, status, event ? `${event.headline} ${reason}` : reason, task.sessionId);
    const failed = `No pude hacer la tarea «${task.title}»: ${lowerFirst(reason)}`;
    this.opts.runner.notify(task.sessionId ?? "", task.title, event ? `${eventText(event)}\n${failed}` : failed, id);
  }
}
