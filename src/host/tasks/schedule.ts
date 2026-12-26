// Horarios de las tareas programadas: próxima ejecución y hora local del host. Usa los getters
// locales de Date (la zona horaria del proceso), así que sirve en cualquier zona sin depender de UTC.
import type { TaskSchedule } from "../../shared/host-protocol";

/** Mayor intervalo permitido: 7 días. */
export const MAX_TASK_INTERVAL_MINUTES = 7 * 24 * 60;

export const WEEKDAY_NAMES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;

const pad = (n: number): string => String(n).padStart(2, "0");

/** "YYYY-MM-DDTHH:MM" de un instante en la hora local del proceso. */
export function localStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "DD/MM/YYYY HH:MM" de un instante en la hora local del proceso (para el texto de las tareas). */
export function localDateTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Zona horaria del host (IANA), p. ej. America/Bogota. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Hora local actual en el formato de TasksResponse: "YYYY-MM-DDTHH:MM" y día de la semana (0 = domingo). */
export function localClock(ms: number): { now: string; weekday: number } {
  return { now: localStamp(ms), weekday: new Date(ms).getDay() };
}

/**
 * Convierte "YYYY-MM-DDTHH:MM" (hora local) en epoch ms. null si el texto no es una fecha real
 * (p. ej. 31 de febrero o una hora que no existe por un cambio de horario).
 */
export function parseLocalStamp(stamp: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(stamp);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  const real =
    d.getFullYear() === year &&
    d.getMonth() === month - 1 &&
    d.getDate() === day &&
    d.getHours() === hour &&
    d.getMinutes() === minute;
  return real ? d.getTime() : null;
}

/**
 * Próxima ejecución del horario, estrictamente posterior a `after` (epoch ms):
 * - once: su instante si aún no ha pasado; null si ya pasó.
 * - daily: el siguiente día (de days, si los hay) a esa hora local; nunca el mismo instante.
 * - interval: `after` + N minutos.
 * Devuelve null si el horario no tiene próxima ejecución.
 */
export function computeNextRunAt(schedule: TaskSchedule, after: number): number | null {
  switch (schedule.kind) {
    case "once": {
      const at = parseLocalStamp(schedule.at);
      return at !== null && at > after ? at : null;
    }
    case "daily": {
      const [hour, minute] = schedule.time.split(":").map(Number);
      const base = new Date(after);
      // Hasta 8 días: con un solo día de la semana, el siguiente válido cae dentro de 7.
      for (let offset = 0; offset <= 8; offset++) {
        const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute, 0, 0);
        if (candidate.getTime() <= after) continue;
        if (schedule.days && !schedule.days.includes(candidate.getDay())) continue;
        return candidate.getTime();
      }
      return null;
    }
    case "interval":
      return after + schedule.minutes * 60_000;
    case "watch":
      // No tiene hora: la lleva watcher.ts.
      return null;
  }
}
