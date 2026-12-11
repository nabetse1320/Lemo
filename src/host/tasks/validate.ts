// Validación de TaskCreate y TaskPatch (tareas programadas). Los errores son BrainError 400 con
// mensajes en español, listos para mostrar. No guarda nada: solo devuelve valores normalizados.
import {
  MAX_TASK_PROMPT_CHARS,
  MAX_TASK_TITLE_CHARS,
  MIN_TASK_INTERVAL_MINUTES,
  type TaskCreate,
  type TaskNotify,
  type TaskPatch,
  type TaskSchedule,
} from "../../shared/host-protocol";
import { BrainError } from "../brain/types";
import { MAX_TASK_INTERVAL_MINUTES, parseLocalStamp } from "./schedule";

const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseTitle(raw: unknown): string {
  if (typeof raw !== "string") throw bad("El título debe ser texto.");
  const title = raw.trim();
  if (title.length < 1 || title.length > MAX_TASK_TITLE_CHARS) {
    throw bad(`El título debe tener entre 1 y ${MAX_TASK_TITLE_CHARS} caracteres.`);
  }
  return title;
}

export function parsePrompt(raw: unknown): string {
  if (typeof raw !== "string") throw bad("La instrucción de la tarea debe ser texto.");
  const prompt = raw.trim();
  if (prompt.length < 1 || prompt.length > MAX_TASK_PROMPT_CHARS) {
    throw bad(`La instrucción de la tarea debe tener entre 1 y ${MAX_TASK_PROMPT_CHARS} caracteres.`);
  }
  return prompt;
}

/** Horario. Las fechas «once» deben ser futuras respecto a `now` (epoch ms). */
export function parseSchedule(raw: unknown, now: number): TaskSchedule {
  if (!isRecord(raw)) throw bad("El horario no es válido.");
  switch (raw.kind) {
    case "once": {
      const at = raw.at;
      if (typeof at !== "string" || !STAMP_RE.test(at)) {
        throw bad("La fecha debe tener el formato AAAA-MM-DDTHH:MM (hora local del portátil).");
      }
      const ms = parseLocalStamp(at);
      if (ms === null) throw bad("Esa fecha no existe.");
      if (ms <= now) throw bad("Esa fecha y hora ya pasaron. Elige una futura.");
      return { kind: "once", at };
    }
    case "daily": {
      const time = raw.time;
      if (typeof time !== "string" || !TIME_RE.test(time)) {
        throw bad("La hora debe tener el formato HH:MM (24 horas).");
      }
      if (raw.days === undefined || raw.days === null) return { kind: "daily", time };
      const days = raw.days;
      if (!Array.isArray(days) || days.length === 0) {
        throw bad("Los días deben ser una lista con al menos un día (0 = domingo … 6 = sábado).");
      }
      const seen = new Set<number>();
      for (const d of days) {
        if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 6 || seen.has(d)) {
          throw bad("Los días deben ser números del 0 (domingo) al 6 (sábado), sin repetir.");
        }
        seen.add(d);
      }
      return { kind: "daily", time, days: [...seen].sort((a, b) => a - b) };
    }
    case "interval": {
      const minutes = raw.minutes;
      if (typeof minutes !== "number" || !Number.isInteger(minutes)) {
        throw bad("El intervalo debe ser un número entero de minutos.");
      }
      if (minutes < MIN_TASK_INTERVAL_MINUTES || minutes > MAX_TASK_INTERVAL_MINUTES) {
        throw bad(`El intervalo debe estar entre ${MIN_TASK_INTERVAL_MINUTES} minutos y 7 días.`);
      }
      return { kind: "interval", minutes };
    }
    default:
      throw bad("El tipo de horario debe ser «once», «daily» o «interval».");
  }
}

export function parseNotify(raw: unknown): TaskNotify {
  if (raw === "auto" || raw === "always") return raw;
  throw bad("El aviso debe ser «auto» o «always».");
}

function parseEnabled(raw: unknown): boolean {
  if (typeof raw !== "boolean") throw bad("«enabled» debe ser sí o no.");
  return raw;
}

/** Cuerpo de creación completo, con los valores por defecto (notify auto, enabled true). */
export function parseTaskCreate(raw: unknown, now: number): Required<TaskCreate> {
  if (!isRecord(raw)) throw bad("El cuerpo debe ser un objeto JSON.");
  if (raw.schedule === undefined || raw.schedule === null) throw bad("Falta el horario.");
  return {
    title: parseTitle(raw.title),
    prompt: parsePrompt(raw.prompt),
    schedule: parseSchedule(raw.schedule, now),
    notify: raw.notify === undefined || raw.notify === null ? "auto" : parseNotify(raw.notify),
    enabled: raw.enabled === undefined || raw.enabled === null ? true : parseEnabled(raw.enabled),
  };
}

/** Cambios parciales. Solo se tocan las claves presentes; las demás se ignoran. */
export function parseTaskPatch(raw: unknown, now: number): TaskPatch {
  if (!isRecord(raw)) throw bad("El cuerpo debe ser un objeto JSON.");
  const patch: TaskPatch = {};
  if (raw.title !== undefined) patch.title = parseTitle(raw.title);
  if (raw.prompt !== undefined) patch.prompt = parsePrompt(raw.prompt);
  if (raw.schedule !== undefined) patch.schedule = parseSchedule(raw.schedule, now);
  if (raw.notify !== undefined) patch.notify = parseNotify(raw.notify);
  if (raw.enabled !== undefined) patch.enabled = parseEnabled(raw.enabled);
  if (Object.keys(patch).length === 0) throw bad("No hay nada que cambiar en la tarea.");
  return patch;
}
