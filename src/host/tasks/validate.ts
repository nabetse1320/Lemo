// Validación de TaskCreate y TaskPatch (tareas programadas). Los errores son BrainError 400 con
// mensajes en español, listos para mostrar. No guarda nada: solo devuelve valores normalizados.
import { isBotId } from "../../shared/bots";
import {
  MAX_TASK_PROMPT_CHARS,
  MAX_TASK_TITLE_CHARS,
  MAX_WATCH_TARGET_CHARS,
  MAX_WATCH_TEXT_CHARS,
  MIN_TASK_INTERVAL_MINUTES,
  MIN_WATCH_LOCAL_MINUTES,
  MIN_WATCH_WEB_MINUTES,
  type TaskCreate,
  type TaskNotify,
  type TaskPatch,
  type TaskSchedule,
  type WatchKind,
  type WatchSchedule,
  type WatchWhen,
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

/** `optional`: en una vigilancia puede faltar (entonces solo avisa). */
export function parsePrompt(raw: unknown, optional = false): string {
  if (optional && (raw === undefined || raw === null)) return "";
  if (typeof raw !== "string") throw bad("La instrucción de la tarea debe ser texto.");
  const prompt = raw.trim();
  if ((prompt.length < 1 && !optional) || prompt.length > MAX_TASK_PROMPT_CHARS) {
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
    case "watch":
      return parseWatch(raw);
    default:
      throw bad("El tipo de horario debe ser «once», «daily», «interval» o «watch».");
  }
}

/** Qué se puede esperar de cada cosa; lo primero es lo que se entiende si no se dice. */
const WATCH_WHEN: Record<WatchKind, readonly WatchWhen[]> = {
  web: ["changes", "appears", "disappears", "down", "up"],
  folder: ["appears"],
  file: ["changes", "appears", "disappears"],
  process: ["disappears"],
};
const DEFAULT_WATCH_WEB_MINUTES = 15;

function parseWatch(raw: Record<string, unknown>): WatchSchedule {
  const watch = raw.watch as WatchKind;
  if (typeof watch !== "string" || !Object.hasOwn(WATCH_WHEN, watch)) {
    throw bad("Lo que se vigila debe ser «web», «folder», «file» o «process».");
  }
  if (typeof raw.target !== "string" && typeof raw.target !== "number") throw bad("Falta qué vigilar (target).");
  let target = String(raw.target).trim();
  if (target === "" || target.length > MAX_WATCH_TARGET_CHARS || target.includes("\0")) throw bad("Lo que hay que vigilar (target) no es válido.");

  const allowed = WATCH_WHEN[watch];
  // En carpetas y procesos solo cabe una cosa: no hace falta acertar con el nombre.
  const when = allowed.length === 1 || raw.when === undefined || raw.when === null ? allowed[0] : (raw.when as WatchWhen);
  if (!allowed.includes(when)) throw bad(`En «${watch}», when debe ser ${allowed.map((w) => `«${w}»`).join(", ")}.`);

  let text: string | undefined;
  if (raw.text !== undefined && raw.text !== null && raw.text !== "") {
    if (typeof raw.text !== "string") throw bad("«text» debe ser texto.");
    text = raw.text.replace(/\s+/g, " ").trim();
    if (text.length > MAX_WATCH_TEXT_CHARS) throw bad(`«text» puede tener como mucho ${MAX_WATCH_TEXT_CHARS} caracteres.`);
  }

  if (watch === "web") {
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}`);
    } catch {
      throw bad("Esa dirección no es válida.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw bad("Solo puedo vigilar direcciones http o https.");
    if (url.username !== "" || url.password !== "") throw bad("La dirección no puede llevar usuario ni contraseña.");
    url.hash = "";
    target = url.href;
    if ((when === "appears" || when === "disappears") && !text) throw bad("Falta el texto que debe aparecer o desaparecer (text).");
    if (when === "down" || when === "up") text = undefined;
  } else if (watch === "process") {
    if (!/^\d{1,10}$/.test(target) && target.length < 3) throw bad("Indica el PID del proceso o al menos 3 letras de su comando.");
    text = undefined;
  } else if (watch === "file" && when !== "appears") {
    text = undefined;
  }

  const least = watch === "web" ? MIN_WATCH_WEB_MINUTES : MIN_WATCH_LOCAL_MINUTES;
  const minutes = raw.minutes ?? (watch === "web" ? DEFAULT_WATCH_WEB_MINUTES : least);
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < least || minutes > MAX_TASK_INTERVAL_MINUTES) {
    throw bad(`Cada cuánto mirar debe estar entre ${least} ${least === 1 ? "minuto" : "minutos"} y 7 días.`);
  }
  if (raw.once !== undefined && raw.once !== null && typeof raw.once !== "boolean") throw bad("«once» debe ser sí o no.");
  // Un proceso acaba una vez, y un archivo solo se crea o se borra una vez; lo demás puede repetirse.
  const once = raw.once ?? (watch === "process" || (watch === "file" && when !== "changes" && !text));
  return { kind: "watch", watch, target, when, ...(text ? { text } : {}), minutes, once: once as boolean };
}

export function parseNotify(raw: unknown): TaskNotify {
  if (raw === "auto" || raw === "always") return raw;
  throw bad("El aviso debe ser «auto» o «always».");
}

function parseEnabled(raw: unknown): boolean {
  if (typeof raw !== "boolean") throw bad("«enabled» debe ser sí o no.");
  return raw;
}

/** Que el bot exista lo comprueba el cerebro. */
function parseOwner(raw: unknown): string {
  if (raw === "" || raw === null) return "";
  if (typeof raw !== "string" || !isBotId(raw)) throw bad("El bot de la tarea no es válido.");
  return raw;
}

/** Cuerpo de creación completo, con los valores por defecto (notify auto, enabled true). */
export function parseTaskCreate(raw: unknown, now: number): Required<TaskCreate> {
  if (!isRecord(raw)) throw bad("El cuerpo debe ser un objeto JSON.");
  if (raw.schedule === undefined || raw.schedule === null) throw bad("Falta el horario.");
  const schedule = parseSchedule(raw.schedule, now);
  return {
    title: parseTitle(raw.title),
    prompt: parsePrompt(raw.prompt, schedule.kind === "watch"),
    schedule,
    notify: raw.notify === undefined || raw.notify === null ? "auto" : parseNotify(raw.notify),
    bot: raw.bot === undefined ? "" : parseOwner(raw.bot),
    enabled: raw.enabled === undefined || raw.enabled === null ? true : parseEnabled(raw.enabled),
  };
}

/** Cambios parciales. Solo se tocan las claves presentes; las demás se ignoran. */
export function parseTaskPatch(raw: unknown, now: number): TaskPatch {
  if (!isRecord(raw)) throw bad("El cuerpo debe ser un objeto JSON.");
  const patch: TaskPatch = {};
  if (raw.title !== undefined) patch.title = parseTitle(raw.title);
  // Si puede quedarse vacía depende del horario con el que acabe: lo comprueba el almacén.
  if (raw.prompt !== undefined) patch.prompt = parsePrompt(raw.prompt, true);
  if (raw.schedule !== undefined) patch.schedule = parseSchedule(raw.schedule, now);
  if (raw.notify !== undefined) patch.notify = parseNotify(raw.notify);
  if (raw.bot !== undefined) patch.bot = parseOwner(raw.bot);
  if (raw.enabled !== undefined) patch.enabled = parseEnabled(raw.enabled);
  if (Object.keys(patch).length === 0) throw bad("No hay nada que cambiar en la tarea.");
  return patch;
}
