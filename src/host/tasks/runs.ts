// Historial de ejecuciones de las tareas programadas: ~/.lemo-host/task-runs/<taskId>.json y las
// capturas en ~/.lemo-host/task-runs/<taskId>/<runId>-<n>.jpg. Escritura atómica (tmp + rename, modo
// 0600) y todo el disco en una cola en orden. Nunca guarda ni loguea textos de respuestas, de tareas
// ni imágenes: solo el resumen corto que pide el protocolo y las etiquetas de acción.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { MAX_RUN_SHOTS, MAX_TASK_RUNS, type TaskRun, type TaskRunShot } from "../../shared/host-protocol";
import { BrainError } from "../brain/types";
import { isRecord, removeIfExists, SerialQueue, writeFileAtomic } from "../util";

const FILE_VERSION = 1;
/** Tamaño máximo de una captura (JPEG decodificado). */
export const MAX_SHOT_BYTES = 2 * 1024 * 1024;
/** Una captura nueva se guarda si pasó al menos este tiempo desde la última guardada de la ejecución. */
export const SHOT_MIN_GAP_MS = 1_500;
/** Etiquetas de acción por ejecución (se conservan las últimas). */
export const MAX_RUN_ACTIONS = 30;
const MAX_LABEL_CHARS = 200;
const MAX_SUMMARY_CHARS = 400;
const EMPTY_SUMMARY = "He terminado la tarea.";
const MSG_INTERRUPTED = "Se interrumpió (el portátil o Lemo Host se reinició).";
const SHOT_PREFIX = "data:image/jpeg;base64,";
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const STATUSES: readonly TaskRun["status"][] = ["running", "ok", "error", "skipped"];

/** Lo que usa el planificador para registrar sus ejecuciones (lo implementa TaskRunLog). */
export interface TaskRunRecorder {
  /** Registra el inicio. Devuelve el id de la ejecución ("" si el id de tarea no es válido). */
  begin(taskId: string, trigger: TaskRun["trigger"], sessionId: string): string;
  /** Cierra una ejecución registrada con begin. */
  finish(taskId: string, runId: string, outcome: { status: "ok" | "error"; summary: string; notified: boolean }): void;
  /** Registra una ejecución que no llegó a empezar (omitida o fallida), con inicio y fin ahora. */
  skip(taskId: string, status: "skipped" | "error", summary: string, sessionId: string | null): void;
}

export interface TaskRunLogOptions {
  /** Reloj (epoch ms). Por defecto Date.now; las pruebas lo cambian. */
  now?: () => number;
  /** Generador de ids de ejecución (pruebas). */
  newId?: () => string;
  /** Avisa de cada cambio que afecta al historial (inicio y fin de ejecución). */
  onChange?: () => void;
}

interface PendingShot {
  buf: Buffer;
  width: number;
  height: number;
  label: string;
  at: number;
}

interface ActiveRun {
  taskId: string;
  run: TaskRun;
  /** Última etiqueta de acción vista. */
  label: string;
  /** Instante de la última captura guardada (0 si ninguna). */
  lastShotAt: number;
  /** Captura más reciente que quedó fuera del intervalo mínimo; se guarda al terminar la ejecución. */
  pending: PendingShot | null;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Resumen de la ejecución: texto con espacios colapsados, máx. 400 caracteres. */
export function normalizeSummary(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat === "" ? EMPTY_SUMMARY : clip(flat, MAX_SUMMARY_CHARS);
}

/** Ids seguros para usar en rutas de archivo (sin separadores ni puntos). */
export function isSafeRunId(id: string): boolean {
  return ID_RE.test(id);
}

/**
 * Decodifica un data URL «data:image/jpeg;base64,…». Devuelve null si no es JPEG, si no es base64 válido,
 * si pasa de MAX_SHOT_BYTES o si los bytes no empiezan como un JPEG.
 */
export function decodeShot(dataUrl: unknown): Buffer | null {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(SHOT_PREFIX)) return null;
  const b64 = dataUrl.slice(SHOT_PREFIX.length);
  if (b64.length > Math.ceil((MAX_SHOT_BYTES * 4) / 3) + 4) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0 || buf.length > MAX_SHOT_BYTES) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  return buf;
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
}

function parseShot(item: unknown): TaskRunShot | null {
  if (!isRecord(item) || typeof item.n !== "number" || !Number.isInteger(item.n) || item.n < 0) return null;
  return {
    n: item.n,
    at: count(item.at),
    label: typeof item.label === "string" ? item.label : "",
    width: count(item.width),
    height: count(item.height),
  };
}

function parseRun(item: unknown, taskId: string): TaskRun | null {
  if (!isRecord(item) || typeof item.id !== "string" || !isSafeRunId(item.id)) return null;
  const trigger = item.trigger === "scheduled" || item.trigger === "manual" || item.trigger === "event" ? item.trigger : null;
  const status = STATUSES.find((s) => s === item.status);
  if (trigger === null || status === undefined || typeof item.startedAt !== "number") return null;
  return {
    id: item.id,
    taskId,
    trigger,
    startedAt: item.startedAt,
    endedAt: typeof item.endedAt === "number" ? item.endedAt : null,
    status,
    summary: typeof item.summary === "string" ? item.summary : "",
    notified: item.notified === true,
    sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
    actions: Array.isArray(item.actions)
      ? item.actions.filter((a): a is string => typeof a === "string").slice(-MAX_RUN_ACTIONS)
      : [],
    shots: Array.isArray(item.shots)
      ? item.shots.map(parseShot).filter((s): s is TaskRunShot => s !== null)
      : [],
  };
}

export class TaskRunLog implements TaskRunRecorder {
  /** Historial por tarea, más reciente primero. Es la fuente de verdad; el disco se escribe en cola. */
  private readonly histories = new Map<string, TaskRun[]>();
  /** Ejecuciones en curso, por conversación (sessionId). */
  private readonly active = new Map<string, ActiveRun>();
  private readonly queue = new SerialQueue();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly onChange: (() => void) | undefined;

  constructor(
    private readonly dir: string,
    private readonly log: (msg: string) => void,
    options: TaskRunLogOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => randomBytes(9).toString("base64url"));
    this.onChange = options.onChange;
  }

  /** Carga los historiales. Una ejecución que seguía «running» al apagarse se marca como fallida. */
  load(): void {
    if (!existsSync(this.dir)) return;
    let interrupted = 0;
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".json")) continue;
      const taskId = name.slice(0, -".json".length);
      if (!isSafeRunId(taskId)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
      } catch {
        this.log("El historial de una tarea estaba dañado; lo ignoro.");
        continue;
      }
      const raw = isRecord(parsed) && Array.isArray(parsed.runs) ? parsed.runs : [];
      const runs: TaskRun[] = [];
      for (const item of raw) {
        const run = parseRun(item, taskId);
        if (!run) continue;
        if (run.status === "running") {
          run.status = "error";
          run.summary = MSG_INTERRUPTED;
          run.endedAt = run.endedAt ?? this.now();
          interrupted++;
        }
        runs.push(run);
      }
      const kept = runs.slice(0, MAX_TASK_RUNS);
      this.histories.set(taskId, kept);
      if (interrupted > 0 || kept.length !== raw.length) this.save(taskId);
    }
    if (interrupted > 0) this.log(`Ejecuciones de tareas interrumpidas: ${interrupted}.`);
  }

  /** Historial de una tarea (copia), más reciente primero. */
  list(taskId: string): TaskRun[] {
    return structuredClone(this.histories.get(taskId) ?? []);
  }

  /** Lee los bytes de una captura. 404 (not_found) si la ejecución o la captura no existen. */
  async readShot(taskId: string, runId: string, n: number): Promise<Buffer> {
    const run = isSafeRunId(taskId) && isSafeRunId(runId) ? this.findRun(taskId, runId) : undefined;
    if (!run || !run.shots.some((s) => s.n === n)) throw notFoundShot();
    try {
      return await readFile(this.shotPath(taskId, runId, n));
    } catch {
      throw notFoundShot();
    }
  }

  begin(taskId: string, trigger: TaskRun["trigger"], sessionId: string): string {
    if (!isSafeRunId(taskId)) {
      this.log("Ejecución de tarea sin id válido; no se registra.");
      return "";
    }
    const run: TaskRun = {
      id: this.newId(),
      taskId,
      trigger,
      startedAt: this.now(),
      endedAt: null,
      status: "running",
      summary: "",
      notified: false,
      sessionId: sessionId === "" ? null : sessionId,
      actions: [],
      shots: [],
    };
    this.insert(taskId, run);
    if (sessionId !== "") this.active.set(sessionId, { taskId, run, label: "", lastShotAt: 0, pending: null });
    this.save(taskId);
    this.changed();
    return run.id;
  }

  finish(taskId: string, runId: string, outcome: { status: "ok" | "error"; summary: string; notified: boolean }): void {
    const run = this.findRun(taskId, runId);
    for (const [sessionId, a] of this.active) {
      if (a.run.id !== runId || a.taskId !== taskId) continue;
      if (a.pending) this.keepShot(a, a.pending);
      a.pending = null;
      this.active.delete(sessionId);
    }
    if (!run) return; // La tarea se borró mientras corría.
    run.status = outcome.status;
    run.endedAt = this.now();
    run.summary = normalizeSummary(outcome.summary);
    run.notified = outcome.notified;
    this.save(taskId);
    this.changed();
  }

  skip(taskId: string, status: "skipped" | "error", summary: string, sessionId: string | null): void {
    if (!isSafeRunId(taskId)) return;
    const now = this.now();
    this.insert(taskId, {
      id: this.newId(),
      taskId,
      trigger: "scheduled",
      startedAt: now,
      endedAt: now,
      status,
      summary: normalizeSummary(summary),
      notified: true,
      sessionId,
      actions: [],
      shots: [],
    });
    this.save(taskId);
    this.changed();
  }

  /**
   * Recibe cada evento que publica el cerebro (con su conversación). Solo interesan «action» y
   * «remote_screen» de las conversaciones con una ejecución en curso. Nunca lanza.
   */
  observe(sessionId: string, event: { type: string; [k: string]: unknown }): void {
    const a = sessionId === "" ? undefined : this.active.get(sessionId);
    if (!a) return;
    if (event.type === "action") {
      const label = typeof event.label === "string" ? clip(event.label.replace(/\s+/g, " ").trim(), MAX_LABEL_CHARS) : "";
      if (label === "") return;
      a.label = label;
      a.run.actions = [...a.run.actions, label].slice(-MAX_RUN_ACTIONS);
      return;
    }
    if (event.type !== "remote_screen") return;
    const buf = decodeShot(event.dataUrl);
    if (!buf) return;
    const frame: PendingShot = {
      buf,
      width: count(event.width),
      height: count(event.height),
      label: a.label,
      at: this.now(),
    };
    if (a.lastShotAt !== 0 && frame.at - a.lastShotAt < SHOT_MIN_GAP_MS) {
      a.pending = frame;
      return;
    }
    a.pending = null;
    this.keepShot(a, frame);
  }

  /** Borra el historial y las capturas de una tarea (al borrarla). */
  forget(taskId: string): void {
    if (!isSafeRunId(taskId)) return;
    this.histories.delete(taskId);
    for (const [sessionId, a] of this.active) {
      if (a.taskId === taskId) this.active.delete(sessionId);
    }
    this.enqueue(async () => {
      await rm(this.fileOf(taskId), { force: true });
      await rm(join(this.dir, taskId), { recursive: true, force: true });
    });
  }

  /** Espera a que se escriba todo lo pendiente en disco (pruebas y cierre). */
  flush(): Promise<void> {
    return this.queue.run(async () => undefined);
  }

  // ---------- Internos ----------

  private findRun(taskId: string, runId: string): TaskRun | undefined {
    return this.histories.get(taskId)?.find((r) => r.id === runId);
  }

  /** Añade una ejecución al principio y descarta las más antiguas (con sus capturas). */
  private insert(taskId: string, run: TaskRun): void {
    let runs = this.histories.get(taskId);
    if (!runs) {
      runs = [];
      this.histories.set(taskId, runs);
    }
    runs.unshift(run);
    for (const old of runs.splice(MAX_TASK_RUNS)) {
      for (const s of old.shots) this.removeShotFile(taskId, old.id, s.n);
    }
  }

  /** Guarda una captura de la ejecución. Si ya hay MAX_RUN_SHOTS, se descarta la segunda (se conservan la primera y las últimas). */
  private keepShot(a: ActiveRun, frame: PendingShot): void {
    const { taskId, run } = a;
    const n = run.shots.length === 0 ? 0 : run.shots[run.shots.length - 1].n + 1;
    run.shots.push({ n, at: frame.at, label: frame.label, width: frame.width, height: frame.height });
    if (run.shots.length > MAX_RUN_SHOTS) {
      const victim = run.shots.splice(run.shots.length > 1 ? 1 : 0, 1)[0];
      if (victim) this.removeShotFile(taskId, run.id, victim.n);
    }
    a.lastShotAt = frame.at;
    this.enqueue(async () => {
      if (!this.histories.has(taskId)) return;
      try {
        await writeFileAtomic(this.shotPath(taskId, run.id, n), frame.buf);
      } catch {
        run.shots = run.shots.filter((s) => s.n !== n);
        this.log("No pude guardar una captura de una tarea.");
      }
      this.save(taskId);
    });
  }

  private removeShotFile(taskId: string, runId: string, n: number): void {
    this.enqueue(() => removeIfExists(this.shotPath(taskId, runId, n)));
  }

  /** Escribe el historial de la tarea con su estado en el momento de escribir (las escrituras van en orden). */
  private save(taskId: string): void {
    this.enqueue(async () => {
      const runs = this.histories.get(taskId);
      if (!runs) return;
      await writeFileAtomic(this.fileOf(taskId), `${JSON.stringify({ version: FILE_VERSION, runs }, null, 2)}\n`);
    });
  }

  private enqueue(task: () => Promise<unknown>): void {
    this.queue.run(task).catch(() => this.log("No pude guardar el historial de tareas."));
  }

  private changed(): void {
    try {
      this.onChange?.();
    } catch {
      // Un suscriptor que falla no debe romper el registro.
    }
  }

  private fileOf(taskId: string): string {
    return join(this.dir, `${taskId}.json`);
  }

  private shotPath(taskId: string, runId: string, n: number): string {
    if (!isSafeRunId(taskId) || !isSafeRunId(runId) || !Number.isInteger(n) || n < 0) {
      throw new Error("Id de captura no válido.");
    }
    return join(this.dir, taskId, `${runId}-${n}.jpg`);
  }
}

function notFoundShot(): BrainError {
  return new BrainError("not_found", 404, "No encontré esa captura.");
}

