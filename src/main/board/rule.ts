// Reglas «cuando pase esto, haz esto» de la placa: sus tipos, cómo se validan y cómo se cuentan en español.
// Las escribe Lemo una vez, con permiso del usuario; después se cumplen solas, sin IA (rules.ts).
import path from "node:path";
import type { BoardAction, BoardRule, BoardTrigger } from "../../shared/types";

type Raw = Record<string, unknown>;

/** Los pines libres de la ESP32-S3-N16R8. Los mismos que Pines.h, que es quien manda. */
export const FREE_PINS: readonly number[] = [1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42, 47];
export const NAME = /^[a-z0-9_-]{1,24}$/;
export const MAX_RULES = 40;
const MAX_ACTIONS = 8;
const LEMO_COOLDOWN = 60;

export class RuleError extends Error {}

const LEMO = new Map(Object.entries({
  done: "Lemo termine de responder", approval: "Lemo pida permiso", error: "Lemo tenga un error", talking: "Lemo empiece a hablar",
  listening: "Lemo empiece a escuchar", thinking: "Lemo empiece a pensar", working: "Lemo empiece a trabajar", idle: "Lemo se quede en reposo",
}));
const PC = new Map(Object.entries({
  lock: "se bloquee el PC", unlock: "se desbloquee el PC", suspend: "se suspenda el PC", resume: "el PC vuelva de la suspensión",
  plugged: "se enchufe el cargador", unplugged: "se desenchufe el cargador", battery_low: "la batería baje del",
}));
const FILE = new Map(Object.entries({ created: "aparezca algo en", changed: "cambie", deleted: "se borre algo de", any: "cambie, aparezca o se borre algo en" }));
const MEDIA = new Map(Object.entries({
  play_pause: "reproducir o pausar", next: "siguiente canción", previous: "canción anterior", stop: "detener la música",
  mute: "silenciar", volume_down: "bajar el volumen", volume_up: "subir el volumen",
}));
const DAYS = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

function fail(text: string): never { throw new RuleError(text); }
function record(value: unknown, what: string): Raw {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Raw : fail(`Falta ${what}.`);
}
function text(raw: Raw, key: string, max: number, needed = true): string {
  const value = typeof raw[key] === "string" ? (raw[key] as string).trim() : "";
  if (!value && needed) fail(`Falta «${key}».`);
  if (value.length > max) fail(`«${key}» es demasiado largo (máximo ${max}).`);
  return value;
}
function number(raw: Raw, key: string, min: number, max: number, missing?: number): number {
  const value = raw[key] ?? missing;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) fail(`«${key}» va de ${min} a ${max}.`);
  return value;
}
function whole(raw: Raw, key: string, min: number, max: number, missing?: number): number {
  return Math.round(number(raw, key, min, max, missing));
}
function choice(raw: Raw, key: string, options: Map<string, string>): string {
  const value = raw[key];
  return typeof value === "string" && options.has(value) ? value : fail(`«${key}» puede ser: ${[...options.keys()].join(", ")}.`);
}
export function ruleName(value: unknown): string {
  return typeof value === "string" && NAME.test(value) ? value : fail("El nombre lleva de 1 a 24 letras minúsculas, números o guiones.");
}
export function freePin(value: unknown): number {
  return typeof value === "number" && FREE_PINS.includes(value) ? value : fail(`Ese pin no se puede usar. Libres: ${FREE_PINS.join(", ")}.`);
}
/** Nombre de un programa sin ruta ni «.exe». */
export function exeName(value: string): string { return path.win32.basename(value).replace(/\.exe$/i, "").toLowerCase(); }

function trigger(value: unknown): BoardTrigger {
  const raw = record(value, "«when» (cuándo)");
  switch (raw.type) {
    case "notification": {
      const app = text(raw, "app", 80, false);
      return { type: "notification", ...(app ? { app } : {}) };
    }
    case "lemo": return { type: "lemo", state: choice(raw, "state", LEMO) as never };
    case "program": return {
      type: "program", name: exeName(text(raw, "name", 120)),
      change: raw.change === "opened" || raw.change === "closed" ? raw.change : fail("«change» puede ser: opened, closed."),
    };
    case "pc": {
      const event = choice(raw, "event", PC) as never;
      return { type: "pc", event, ...(event === "battery_low" ? { below: whole(raw, "below", 1, 99, 20) } : {}) };
    }
    case "file": {
      const file = text(raw, "path", 260);
      if (!path.win32.isAbsolute(file) && !path.posix.isAbsolute(file)) fail("«path» tiene que ser una ruta completa.");
      return { type: "file", path: file, change: choice(raw, "change", FILE) as never };
    }
    case "time": {
      const at = text(raw, "at", 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) fail("«at» es una hora como 08:30.");
      const days = raw.days;
      if (days === undefined) return { type: "time", at };
      if (!Array.isArray(days) || !days.length || days.some(d => !Number.isInteger(d) || d < 1 || d > 7)) fail("«days» lleva números del 1 (lunes) al 7 (domingo).");
      return { type: "time", at, days: [...new Set(days as number[])].sort() };
    }
    case "every": return { type: "every", minutes: whole(raw, "minutes", 1, 1440) };
    case "board": {
      const program = raw.program === undefined ? undefined : ruleName(raw.program);
      return { type: "board", event: ruleName(raw.event), ...(program ? { program } : {}) };
    }
    default: return fail("«when.type» puede ser: notification, lemo, program, pc, file, time, every, board.");
  }
}

function repeat(raw: Raw): { times?: number; gap_ms?: number } {
  const times = whole(raw, "times", 1, 20, 1);
  return times > 1 ? { times, gap_ms: whole(raw, "gap_ms", 10, 60_000, 150) } : {};
}
function payload(raw: Raw): { data?: unknown } {
  if (raw.data === undefined) return {};
  if (JSON.stringify(raw.data).length > 1000) fail("«data» es demasiado largo.");
  return { data: raw.data };
}

function action(value: unknown): BoardAction {
  const raw = record(value, "cada acción de «do»");
  switch (raw.type) {
    case "pulse": return {
      type: "pulse", pin: freePin(raw.pin), ms: whole(raw, "ms", 10, 600_000),
      ...(raw.percent === undefined ? {} : { percent: number(raw, "percent", 1, 100) }), ...repeat(raw),
    };
    case "write": return { type: "write", pin: freePin(raw.pin), on: typeof raw.on === "boolean" ? raw.on : fail("Falta «on» (true o false).") };
    case "pwm": return { type: "pwm", pin: freePin(raw.pin), percent: number(raw, "percent", 0, 100), ...(raw.hz === undefined ? {} : { hz: whole(raw, "hz", 10, 40_000) }) };
    case "servo": return { type: "servo", pin: freePin(raw.pin), degrees: number(raw, "degrees", 0, 180) };
    case "tone": return { type: "tone", pin: freePin(raw.pin), hz: whole(raw, "hz", 20, 20_000), ms: whole(raw, "ms", 10, 600_000), ...repeat(raw) };
    case "run": return { type: "run", program: ruleName(raw.program), ...payload(raw) };
    case "stop": return { type: "stop", program: ruleName(raw.program) };
    case "event": return { type: "event", event: ruleName(raw.event), ...payload(raw) };
    case "notify": return { type: "notify", text: text(raw, "text", 300) };
    case "open": {
      const target = text(raw, "target", 500);
      if (!/^https?:\/\/\S+$/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) fail("«target» es una dirección http(s) o la ruta completa de un archivo o programa.");
      return { type: "open", target };
    }
    case "lock": return { type: "lock" };
    case "media": return { type: "media", key: choice(raw, "key", MEDIA) as never };
    case "lemo": return { type: "lemo", text: text(raw, "text", 1000) };
    default: return fail("«do[].type» puede ser: pulse, write, pwm, servo, tone, run, stop, event, notify, open, lock, media, lemo.");
  }
}

/** Regla válida a partir de lo que mandó el modelo o de lo guardado. Lanza RuleError. */
export function parseRule(value: unknown): BoardRule {
  const raw = record(value, "la regla");
  const name = ruleName(raw.name);
  const when = trigger(raw.when);
  if (!Array.isArray(raw.do) || !raw.do.length) fail("Falta «do»: qué hacer.");
  if ((raw.do as unknown[]).length > MAX_ACTIONS) fail(`Como mucho ${MAX_ACTIONS} acciones.`);
  const actions = (raw.do as unknown[]).map(action);
  const own = actions.some(a => a.type === "lemo");
  // Lemo contestaría a su propia respuesta sin parar.
  if (own && when.type === "lemo") fail("Una regla que depende de Lemo no puede encargarle otra cosa a Lemo.");
  const least = own ? LEMO_COOLDOWN : 0;
  const cooldown = Math.max(least, number(raw, "cooldown", 0, 86_400, own ? LEMO_COOLDOWN : when.type === "notification" ? 2 : 1));
  return { name, when, do: actions, cooldown, enabled: raw.enabled !== false };
}

export function describeTrigger(when: BoardTrigger): string {
  switch (when.type) {
    case "notification": return when.app ? `llegue una notificación de «${when.app}»` : "llegue cualquier notificación de Windows";
    case "lemo": return LEMO.get(when.state)!;
    case "program": return `se ${when.change === "opened" ? "abra" : "cierre"} el programa «${when.name}»`;
    case "pc": return when.event === "battery_low" ? `${PC.get(when.event)} ${when.below ?? 20} %` : PC.get(when.event)!;
    case "file": return `${FILE.get(when.change)} «${when.path}»`;
    case "time": return `sean las ${when.at}${when.days ? ` (${when.days.map(d => DAYS[d]).join(", ")})` : ""}`;
    case "every": return when.minutes === 1 ? "pase un minuto, siempre" : `pasen ${when.minutes} minutos, siempre`;
    case "board": return `la placa avise de «${when.event}»${when.program ? ` (programa «${when.program}»)` : ""}`;
  }
}

function lasting(ms: number): string { return ms % 1000 ? `${ms} ms` : ms === 1000 ? "1 segundo" : `${ms / 1000} segundos`; }
function again(a: { times?: number }): string { return a.times ? `, ${a.times} veces` : ""; }

export function describeAction(a: BoardAction): string {
  switch (a.type) {
    case "pulse": return `encender el pin ${a.pin}${a.percent === undefined ? "" : ` al ${a.percent} %`} durante ${lasting(a.ms)}${again(a)}`;
    case "write": return `${a.on ? "encender" : "apagar"} el pin ${a.pin}${a.on ? " y dejarlo encendido" : ""}`;
    case "pwm": return `poner el pin ${a.pin} al ${a.percent} %`;
    case "servo": return `mover el servo del pin ${a.pin} a ${a.degrees}°`;
    case "tone": return `pitar en el pin ${a.pin} a ${a.hz} Hz durante ${lasting(a.ms)}${again(a)}`;
    case "run": return `ejecutar el programa «${a.program}» de la placa`;
    case "stop": return `parar el programa «${a.program}» de la placa`;
    case "event": return `avisar de «${a.event}» a los programas de la placa`;
    case "notify": return `mostrar el aviso «${a.text}»`;
    case "open": return `abrir ${a.target}`;
    case "lock": return "bloquear el PC";
    case "media": return `${MEDIA.get(a.key)} en el PC`;
    case "lemo": return `pedirle a Lemo «${a.text}» (gasta tokens cada vez)`;
  }
}

export function describeRule(rule: BoardRule): string {
  return `Cuando ${describeTrigger(rule.when)}: ${rule.do.map(describeAction).join("; ")}.`;
}

/** Orden para la placa (Ordenes.h), o undefined si la acción es del PC. `detail`: lo que se sabe del suceso. */
export function boardCommand(a: BoardAction, detail: unknown): Record<string, unknown> | undefined {
  const train = "times" in a && a.times ? { veces: a.times, hueco: a.gap_ms } : {};
  switch (a.type) {
    case "pulse": return a.percent === undefined
      ? { o: "poner", p: a.pin, v: 1, ms: a.ms, ...train } : { o: "pwm", p: a.pin, v: a.percent, ms: a.ms, ...train };
    case "write": return { o: "poner", p: a.pin, v: a.on ? 1 : 0 };
    case "pwm": return { o: "pwm", p: a.pin, v: a.percent, ...(a.hz ? { hz: a.hz } : {}) };
    case "servo": return { o: "servo", p: a.pin, v: a.degrees };
    case "tone": return { o: "tono", p: a.pin, hz: a.hz, ms: a.ms, ...train };
    case "run": return { o: "correr", n: a.program, dato: a.data ?? detail };
    case "stop": return { o: "parar", n: a.program };
    case "event": return { o: "suceso", n: a.event, dato: a.data ?? detail };
    default: return undefined;
  }
}
