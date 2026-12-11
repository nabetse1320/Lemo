// Almacén de tareas programadas (~/.lemo-host/tasks.json). Escritura atómica (tmp + rename, modo 0600).
// Todo cambio avisa a los suscriptores (el cerebro publica tasks_changed). Nunca guarda nada que no
// sea el horario y la instrucción de la tarea: los textos de las conversaciones viven en el almacén de sesiones.
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync, renameSync } from "node:fs";
import { MAX_TASKS, type ScheduledTask, type TaskPatch } from "../../shared/host-protocol";
import { BrainError } from "../brain/types";
import { writeFileAtomic, SerialQueue } from "../util";
import { computeNextRunAt } from "./schedule";
import { parseTaskCreate, parseTaskPatch } from "./validate";

const FILE_VERSION = 1;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function notFound(): BrainError {
  return new BrainError("not_found", 404, "No encontré esa tarea.");
}

export interface TaskStoreOptions {
  /** Reloj (epoch ms). Por defecto Date.now; las pruebas lo cambian. */
  now?: () => number;
  /** Generador de ids (pruebas). */
  newId?: () => string;
}

export class TaskStore {
  private tasks: ScheduledTask[] = [];
  private readonly queue = new SerialQueue();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(
    private readonly file: string,
    private readonly log: (msg: string) => void,
    options: TaskStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => randomBytes(8).toString("base64url"));
  }

  /** Carga el archivo. Una ejecución que estaba en curso al apagarse ya no está: se marca como parada. */
  load(): void {
    if (!existsSync(this.file)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      // Se aparta el archivo dañado para no perder lo que quede en él, y se empieza vacío.
      const backup = `${this.file}.corrupto-${Date.now()}`;
      try {
        renameSync(this.file, backup);
      } catch {
        // Si no se puede apartar, se sobrescribirá en el próximo cambio.
      }
      this.log("El archivo de tareas programadas estaba dañado; lo aparté y empiezo vacío.");
      return;
    }
    const raw = isRecord(parsed) && Array.isArray(parsed.tasks) ? parsed.tasks : [];
    const kept: ScheduledTask[] = [];
    for (const item of raw) {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.title !== "string") continue;
      if (typeof item.prompt !== "string" || !isRecord(item.schedule)) continue;
      kept.push({
        ...(item as unknown as ScheduledTask),
        running: false,
        sessionId: typeof item.sessionId === "string" ? item.sessionId : null,
      });
    }
    this.tasks = kept;
    if (kept.length !== raw.length) this.log("Se descartaron tareas programadas no válidas al cargar.");
  }

  list(): ScheduledTask[] {
    return structuredClone(this.tasks);
  }

  /** Una tarea (copia), o not_found. */
  find(id: string): ScheduledTask {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw notFound();
    return structuredClone(task);
  }

  /** Una tarea (copia) o undefined si no existe. */
  get(id: string): ScheduledTask | undefined {
    const task = this.tasks.find((t) => t.id === id);
    return task ? structuredClone(task) : undefined;
  }

  /** Suscripción a los cambios (crear, editar, borrar, marcar ejecución). Devuelve la función para quitarla. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async create(raw: unknown): Promise<ScheduledTask> {
    const now = this.now();
    const req = parseTaskCreate(raw, now);
    if (this.tasks.length >= MAX_TASKS) {
      throw new BrainError("bad_request", 400, `Ya tienes ${MAX_TASKS} tareas. Borra alguna antes de crear otra.`);
    }
    const task: ScheduledTask = {
      id: this.newId(),
      title: req.title,
      prompt: req.prompt,
      schedule: req.schedule,
      notify: req.notify,
      enabled: req.enabled,
      createdAt: now,
      updatedAt: now,
      nextRunAt: req.enabled ? computeNextRunAt(req.schedule, now) : null,
      lastRunAt: null,
      lastStatus: null,
      sessionId: null,
      running: false,
    };
    this.tasks.push(task);
    await this.save();
    this.changed();
    return structuredClone(task);
  }

  async update(id: string, raw: unknown): Promise<ScheduledTask> {
    const index = this.tasks.findIndex((t) => t.id === id);
    if (index < 0) throw notFound();
    const now = this.now();
    const patch: TaskPatch = parseTaskPatch(raw, now);
    const current = this.tasks[index];
    const next: ScheduledTask = { ...current, ...patch, updatedAt: now };
    // Horario nuevo o reactivada: se recalcula la próxima ejecución desde ahora.
    const reschedule = patch.schedule !== undefined || (patch.enabled === true && !current.enabled);
    if (!next.enabled) {
      next.nextRunAt = null;
    } else if (reschedule) {
      next.nextRunAt = computeNextRunAt(next.schedule, now);
      if (next.nextRunAt === null) {
        throw new BrainError("bad_request", 400, "Ese horario ya no tiene próxima ejecución; cambia la fecha.");
      }
    }
    this.tasks[index] = next;
    await this.save();
    this.changed();
    return structuredClone(next);
  }

  async remove(id: string): Promise<void> {
    const index = this.tasks.findIndex((t) => t.id === id);
    if (index < 0) throw notFound();
    this.tasks.splice(index, 1);
    await this.save();
    this.changed();
  }

  /**
   * Cambio interno (ejecuciones del planificador): sin validar, publica el cambio y guarda en segundo
   * plano. Devuelve la tarea ya cambiada, o undefined si ya no existe.
   */
  mutate(id: string, change: (task: ScheduledTask) => void): ScheduledTask | undefined {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return undefined;
    change(task);
    task.updatedAt = this.now();
    this.save().catch(() => this.log("No pude guardar las tareas programadas."));
    this.changed();
    return structuredClone(task);
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Un suscriptor que falla no debe romper los demás.
      }
    }
  }

  /** Escribe el estado actual. Las escrituras van en orden y cada una lleva el estado de su momento. */
  private save(): Promise<void> {
    const snapshot = `${JSON.stringify({ version: FILE_VERSION, tasks: this.tasks }, null, 2)}\n`;
    return this.queue.run(() => writeFileAtomic(this.file, snapshot));
  }
}
