// Tareas programadas para los motores: la herramienta scheduled_tasks (ver tool.ts) se ejecuta aquí.
// El cerebro del host y el escritorio (vía HostClient) implementan TasksBackend; el formato de los
// resultados es el mismo en los dos. Las horas se muestran en la zona horaria del host.
import type { ScheduledTask, TaskCreate, TaskPatch, TaskSchedule, TasksResponse } from "../../shared/host-protocol";

export interface ITasks {
  /** true si hay dónde programar tareas (el cerebro del host, o un Lemo Host emparejado). */
  isAvailable(): boolean;
  /** Etiqueta para la línea de estado: "Consultando tus tareas", "Programando una tarea"… */
  describe(input: Record<string, unknown>): string;
  /** Ejecuta una llamada. Nunca lanza: los errores vienen con isError. */
  run(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

/** Operaciones sobre las tareas del host (las valida el propio host). */
export interface TasksBackend {
  isAvailable(): boolean;
  list(): Promise<TasksResponse>;
  create(req: TaskCreate): Promise<ScheduledTask>;
  update(id: string, patch: TaskPatch): Promise<ScheduledTask>;
  remove(id: string): Promise<void>;
  run(id: string): Promise<{ sessionId: string }>;
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const LAST_LABEL: Record<NonNullable<ScheduledTask["lastStatus"]>, string> = {
  ok: "bien",
  error: "con error",
  skipped: "omitida",
};
const ERROR_PREFIX = "Error: ";
const DEFAULT_ERROR = "Error inesperado.";
const CREATE_KEYS = ["title", "prompt", "schedule", "notify", "enabled"] as const;

type Dict = Record<string, unknown>;

/** Copia solo las claves presentes (no undefined). */
function pick(input: Dict, keys: readonly string[]): Dict {
  const out: Dict = {};
  for (const key of keys) if (input[key] !== undefined) out[key] = input[key];
  return out;
}

interface Zoned {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

/** Fecha y hora de un instante en la zona indicada (la del host). */
function zoned(ms: number, zone: string): Zoned {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23",
      })
        .formatToParts(ms)
        .map((p) => [p.type, p.value]),
    );
    const year = Number(parts.year);
    const month = Number(parts.month);
    const day = Number(parts.day);
    return {
      year,
      month,
      day,
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
      weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    };
  } catch {
    const d = new Date(ms);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      weekday: d.getDay(),
    };
  }
}

const two = (n: number): string => String(n).padStart(2, "0");

/** "lunes 10/12 15:00" en la zona del host. */
function whenText(ms: number, zone: string): string {
  const z = zoned(ms, zone);
  return `${WEEKDAYS[z.weekday]} ${two(z.day)}/${two(z.month)} ${two(z.hour)}:${two(z.minute)}`;
}

/** Cabecera de todo resultado: la hora actual del host, para que el modelo calcule fechas relativas. */
function header(res: TasksResponse): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(res.now);
  const date = m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : res.now;
  return `Hora del host: ${WEEKDAYS[res.weekday] ?? ""} ${date} (${res.timeZone}).`;
}

function humanInterval(minutes: number): string {
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? "día" : "días"}`;
  }
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes} min`;
}

/** El horario en palabras: "una vez el 11/12 a las 15:00", "lunes y jueves a las 09:30", "cada 2 h". */
export function scheduleWords(schedule: TaskSchedule, nowYear: number): string {
  switch (schedule.kind) {
    case "once": {
      const [date, time] = schedule.at.split("T");
      const [year, month, day] = date.split("-");
      const dayText = Number(year) === nowYear ? `${day}/${month}` : `${day}/${month}/${year}`;
      return `una vez el ${dayText} a las ${time}`;
    }
    case "daily": {
      const days = schedule.days;
      if (!days || days.length === 7) return `cada día a las ${schedule.time}`;
      const names = [...days].sort((a, b) => a - b).map((d) => WEEKDAYS[d]);
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
      return `${list} a las ${schedule.time}`;
    }
    case "interval":
      return `cada ${humanInterval(schedule.minutes)}`;
  }
}

function taskLine(task: ScheduledTask, res: TasksResponse): string {
  const nowYear = Number(res.now.slice(0, 4));
  const next = task.running
    ? "ejecutándose ahora"
    : task.enabled && task.nextRunAt !== null
      ? `próxima ${whenText(task.nextRunAt, res.timeZone)}`
      : "sin próxima ejecución";
  let last = "sin ejecuciones";
  if (task.lastStatus !== null) {
    last = `última ${LAST_LABEL[task.lastStatus]}`;
    if (task.lastStatus !== "ok" && task.lastError) last += ` (${task.lastError})`;
  }
  const notify = task.notify === "always" ? "avisa siempre" : "avisa solo si la tarea lo pide";
  return (
    `${task.id} «${task.title}» · ${scheduleWords(task.schedule, nowYear)} · ${task.enabled ? "activa" : "pausada"} · ` +
    `${next} · ${last} · ${notify}`
  );
}

function ok(text: string): { text: string; isError: boolean } {
  return { text, isError: false };
}

function requireId(input: Dict): string {
  const id = input.id;
  if (typeof id !== "string" || id.trim() === "") throw new Error("Falta el id de la tarea (consulta list).");
  return id.trim();
}

export class HostTasks implements ITasks {
  constructor(private readonly backend: TasksBackend) {}

  isAvailable(): boolean {
    return this.backend.isAvailable();
  }

  describe(input: Dict): string {
    switch (input.action) {
      case "list":
        return "Consultando tus tareas";
      case "create":
        return "Programando una tarea";
      case "update":
        return "Cambiando una tarea programada";
      case "delete":
        return "Borrando una tarea programada";
      case "run_now":
        return "Ejecutando una tarea ahora";
      default:
        return "Usando tareas programadas";
    }
  }

  /** Todo resultado empieza por la hora del host; si el host no responde, el error va sin ella. */
  async run(input: Dict): Promise<{ text: string; isError: boolean }> {
    try {
      return await this.execute(input);
    } catch (err) {
      const message = err instanceof Error && err.message !== "" ? err.message : DEFAULT_ERROR;
      return { text: `${await this.headerLine()}${ERROR_PREFIX}${message}`, isError: true };
    }
  }

  private async headerLine(): Promise<string> {
    try {
      return `${header(await this.backend.list())}\n`;
    } catch {
      return "";
    }
  }

  private async execute(input: Dict): Promise<{ text: string; isError: boolean }> {
    switch (input.action) {
      case "list": {
        const res = await this.backend.list();
        const lines = res.items.map((t) => `- ${taskLine(t, res)}`);
        return ok([header(res), lines.length > 0 ? lines.join("\n") : "No hay tareas programadas."].join("\n"));
      }
      case "create": {
        const task = await this.backend.create(pick(input, CREATE_KEYS) as unknown as TaskCreate);
        const res = await this.backend.list();
        return ok(`${header(res)}\nTarea programada: ${taskLine(task, res)}.`);
      }
      case "update": {
        const id = requireId(input);
        const patch = pick(input, CREATE_KEYS) as TaskPatch;
        if (Object.keys(patch).length === 0) throw new Error("Indica qué cambiar en la tarea.");
        const task = await this.backend.update(id, patch);
        const res = await this.backend.list();
        return ok(`${header(res)}\nTarea actualizada: ${taskLine(task, res)}.`);
      }
      case "delete": {
        const id = requireId(input);
        await this.backend.remove(id);
        const res = await this.backend.list();
        return ok(`${header(res)}\nTarea ${id} borrada.`);
      }
      case "run_now": {
        const id = requireId(input);
        await this.backend.run(id);
        const res = await this.backend.list();
        const title = res.items.find((t) => t.id === id)?.title;
        const name = title ? `«${title}»` : id;
        return ok(`${header(res)}\nLanzada ahora ${name}: se ejecuta en segundo plano y te avisará si toca.`);
      }
      default:
        throw new Error("Acción no válida. Usa list, create, update, delete o run_now.");
    }
  }
}
