// Planificador de tareas programadas: cada 30 s revisa las vencidas y las lanza en el cerebro.
// No conoce el cerebro: recibe un TaskRunner (lo implementa Brain), así no hay dependencias circulares.
// Nunca loguea textos de tareas ni de respuestas.
import type { ScheduledTask } from "../../shared/host-protocol";
import { BrainError } from "../brain/types";
import { computeNextRunAt } from "./schedule";
import type { TaskRunRecorder } from "./runs";
import type { TaskStore } from "./store";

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
  /** Hay una IA conectada para el cerebro. */
  isConfigured(): boolean;
  /**
   * Empieza la ejecución en la conversación de la tarea (la crea la primera vez). Lanza BrainError
   * busy si el cerebro está ocupado, o brain_not_configured.
   */
  startTask(task: ScheduledTask): Promise<TaskRunStart>;
  /** Publica un aviso para el móvil. */
  notify(sessionId: string, title: string, text: string, taskId?: string): void;
}

export interface TaskSchedulerOptions {
  store: TaskStore;
  runner: TaskRunner;
  log: (msg: string) => void;
  /** Historial de ejecuciones (opcional): registra cada ejecución y cada omisión. */
  runs?: TaskRunRecorder;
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
  if (task.schedule.kind === "once") {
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
    this.active.add(id);
    let started: TaskRunStart;
    try {
      started = await this.opts.runner.startTask(task);
    } catch (err) {
      this.active.delete(id);
      throw err;
    }
    this.attach(id, started, false);
    return { sessionId: started.sessionId };
  }

  /** Revisa las tareas vencidas. Lo llaman el temporizador y start(); público para las pruebas. */
  tick(): void {
    const now = this.now();
    for (const task of this.opts.store.list()) {
      if (!task.enabled || task.nextRunAt === null || task.running || this.active.has(task.id)) continue;
      if (task.nextRunAt > now) continue;
      if (now - task.nextRunAt > TASK_LATE_MS) {
        this.closeWithoutRun(task.id, "skipped", MSG_LATE, now);
        continue;
      }
      const retry = this.retries.get(task.id);
      if (retry && now < retry.nextTry) continue;
      if (!this.opts.runner.isConfigured()) {
        this.closeWithoutRun(task.id, "error", MSG_NOT_CONFIGURED, now);
        continue;
      }
      void this.launch(task, now);
    }
  }

  private async launch(task: ScheduledTask, now: number): Promise<void> {
    const id = task.id;
    this.active.add(id);
    let started: TaskRunStart;
    try {
      started = await this.opts.runner.startTask(task);
    } catch (err) {
      this.active.delete(id);
      if (err instanceof BrainError && err.code === "busy") {
        this.waitBusy(id, now);
        return;
      }
      this.closeWithoutRun(id, "error", MSG_START_FAILED, now);
      return;
    }
    this.retries.delete(id);
    this.attach(id, started, true);
  }

  /** El cerebro está ocupado: reintenta cada minuto y, pasados 10 minutos, omite la ejecución. */
  private waitBusy(id: string, now: number): void {
    const retry = this.retries.get(id) ?? { since: now, nextTry: now };
    if (now - retry.since >= TASK_BUSY_GIVE_UP_MS) {
      this.closeWithoutRun(id, "skipped", MSG_BUSY, now);
      return;
    }
    this.retries.set(id, { since: retry.since, nextTry: now + TASK_BUSY_RETRY_MS });
  }

  /** Marca la tarea como en curso y, al terminar el turno, registra el resultado y avisa si toca. */
  private attach(id: string, started: TaskRunStart, scheduled: boolean): void {
    const runId = this.opts.runs?.begin(id, scheduled ? "scheduled" : "manual", started.sessionId) ?? "";
    this.opts.store.mutate(id, (t) => {
      t.running = true;
      t.sessionId = started.sessionId;
    });
    void started.done.then(
      (outcome) => this.finish(id, outcome, scheduled, started.sessionId, runId),
      () => this.finish(id, { ok: false, reply: "", notified: false, error: MSG_FAILED }, scheduled, started.sessionId, runId),
    );
  }

  private finish(id: string, outcome: TaskRunOutcome, scheduled: boolean, sessionId: string, runId: string): void {
    const now = this.now();
    const error = outcome.ok ? undefined : (outcome.error ?? MSG_FAILED);
    const task = this.opts.store.mutate(id, (t) => {
      t.running = false;
      t.lastRunAt = now;
      t.lastStatus = outcome.ok ? "ok" : "error";
      setLastError(t, error);
      if (scheduled) reschedule(t, now);
    });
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

  /** Omite o da por fallida una ejecución programada que no llegó a empezar. Siempre avisa. */
  private closeWithoutRun(id: string, status: "skipped" | "error", reason: string, now: number): void {
    this.retries.delete(id);
    const task = this.opts.store.mutate(id, (t) => {
      t.lastStatus = status;
      setLastError(t, reason);
      reschedule(t, now);
    });
    this.opts.log(status === "skipped" ? "Tarea programada omitida." : "Tarea programada no pudo empezar.");
    if (!task) return;
    this.opts.runs?.skip(id, status, reason, task.sessionId);
    this.opts.runner.notify(task.sessionId ?? "", task.title, `No pude hacer la tarea «${task.title}»: ${lowerFirst(reason)}`, id);
  }
}
