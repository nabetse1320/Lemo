// La placa ESP32 vista por Lemo: pines, programas guardados en ella y reglas. Contrato de IBoard para los motores
// y panel de Ajustes. Las órdenes viajan por channel.ts; las reglas las cumple rules.ts.
import type { BoardPanel, BoardPanelCommand, BoardProgramView, RequestApproval } from "../../shared/types";
import { BoardError, type BoardChannel, type BoardReply } from "./channel";
import { describeAction, describeRule, freePin, parseRule, ruleName, RuleError } from "./rule";
import type { BoardRules } from "./rules";
import { BOARD_GUIDE } from "./tool";

export interface BoardLink { channel: BoardChannel; connected(): boolean }

export interface BoardRunResult { text: string; isError: boolean }

export interface IBoard {
  /** ¿Hay una placa vinculada? Sin ella no se ofrece la herramienta. */
  isAvailable(): boolean;
  /** Nunca lanza. Pide su propio permiso. */
  run(input: Record<string, unknown>, signal: AbortSignal): Promise<BoardRunResult>;
  /** Etiqueta en español para el chat. */
  describe(input: Record<string, unknown>): string;
}

export interface BoardDeps {
  link(): BoardLink | undefined;
  requestApproval: RequestApproval;
  /** Conversación en curso: un permiso para un pin o un programa vale hasta que cambia. */
  conversation(): string;
  rules: BoardRules;
}

const OFFLINE = "La placa no está conectada ahora. Comprueba que tenga corriente y mira su estado en Ajustes → Dispositivos.";
const CODE_SHOWN = 1500;
const DENIED = "El usuario no dio permiso.";

type Input = Record<string, unknown>;
type Pin = { p: number; modo: string; valor: number; programa?: number };
type Program = { n: string; d: string; auto: boolean; seg: number; pines: number[]; estado: string; error?: string };

function text(input: Input, key: string): string { return typeof input[key] === "string" ? input[key] as string : ""; }
function timed(input: Input): Record<string, unknown> {
  return {
    ...(typeof input.ms === "number" ? { ms: input.ms } : {}),
    ...(typeof input.times === "number" ? { veces: input.times } : {}),
    ...(typeof input.gap_ms === "number" ? { hueco: input.gap_ms } : {}),
  };
}
function during(input: Input): string {
  if (typeof input.ms !== "number") return "";
  return ` durante ${input.ms} ms${typeof input.times === "number" && input.times > 1 ? `, ${input.times} veces` : ""}`;
}

export class Board implements IBoard {
  private allowed = { conversation: "", pins: new Set<number>(), programs: new Set<string>() };

  constructor(private readonly deps: BoardDeps) {}

  isAvailable(): boolean { return this.deps.link() !== undefined; }

  /** Una conversación nueva vuelve a pedir permiso. */
  forget(): void { this.allowed = { conversation: this.deps.conversation(), pins: new Set(), programs: new Set() }; }

  private grants(): { pins: Set<number>; programs: Set<string> } {
    if (this.allowed.conversation !== this.deps.conversation()) this.forget();
    return this.allowed;
  }

  /** Orden suelta a la placa. Lanza con el motivo. */
  async send(command: Record<string, unknown>, signal?: AbortSignal): Promise<Extract<BoardReply, { ok: true }>> {
    const link = this.deps.link();
    if (!link?.connected()) throw new BoardError(OFFLINE);
    const reply = await link.channel.send(command, signal);
    if (!reply.ok) throw new BoardError(reply.error);
    return reply;
  }

  describe(input: Input): string {
    const pin = typeof input.pin === "number" ? input.pin : "?";
    const name = text(input, "name");
    switch (input.action) {
      case "status": return "Mirando la placa";
      case "guide": return "Consultando cómo se programa la placa";
      case "pin_write": return `Placa: ${input.on === false ? "apagando" : "encendiendo"} el pin ${pin}${input.on === false ? "" : during(input)}`;
      case "pin_pwm": return `Placa: pin ${pin} al ${input.percent ?? "?"} %${during(input)}`;
      case "pin_servo": return `Placa: servo del pin ${pin} a ${input.degrees ?? "?"}°`;
      case "pin_tone": return `Placa: tono en el pin ${pin}`;
      case "pin_mode": return `Placa: configurando el pin ${pin}`;
      case "pin_read": return `Placa: leyendo el pin ${pin}`;
      case "program_save": return `Placa: guardando el programa «${name}»`;
      case "program_run": return `Placa: ejecutando «${name}»`;
      case "program_stop": return name ? `Placa: parando «${name}»` : "Placa: parando los programas";
      case "program_show": case "program_output": return `Placa: mirando «${name}»`;
      case "program_autostart": return `Placa: arranque automático de «${name}»`;
      case "program_delete": return `Placa: borrando «${name}»`;
      case "event_send": return `Placa: enviando «${text(input, "event")}»`;
      case "rule_save": return `Guardando la regla «${name}»`;
      case "rule_test": return `Probando la regla «${name}»`;
      case "rule_toggle": return `${input.on === false ? "Desactivando" : "Activando"} la regla «${name}»`;
      case "rule_delete": return `Borrando la regla «${name}»`;
      default: return "Usando la placa";
    }
  }

  async run(input: Input, signal: AbortSignal): Promise<BoardRunResult> {
    try {
      return { text: await this.act(input, signal), isError: false };
    } catch (err) {
      if (err instanceof BoardError || err instanceof RuleError) return { text: err.message, isError: true };
      return { text: "No pude hacerlo en la placa.", isError: true };
    }
  }

  private async ask(summary: string): Promise<void> {
    if (!(await this.deps.requestApproval(summary))) throw new BoardError(DENIED);
  }

  /** Permiso para mover un pin: una vez por pin y conversación. */
  private async askPin(pin: number, what: string): Promise<void> {
    if (this.grants().pins.has(pin)) return;
    await this.ask(`Placa ESP32: ${what}.\nEn esta conversación no volveré a preguntar por el pin ${pin}.`);
    this.grants().pins.add(pin);
  }

  private async act(input: Input, signal: AbortSignal): Promise<string> {
    const { action } = input;
    const rules = this.deps.rules;
    switch (action) {
      case "guide": return BOARD_GUIDE;
      case "status": return this.status(signal);
      case "pin_read": {
        const pin = freePin(input.pin);
        const analog = input.analog === true;
        const reply = await this.send({ o: "leer", p: pin, ...(analog ? { a: 1 } : {}) }, signal);
        return analog ? `Pin ${pin}: ${reply.mv} mV.` : `Pin ${pin}: ${reply.v} (${reply.v ? "alto" : "bajo"}).`;
      }
      case "pin_write": case "pin_pwm": case "pin_servo": case "pin_tone": case "pin_mode": return this.movePin(action, input, signal);
      case "program_save": return this.saveProgram(input, signal);
      case "program_run": {
        const name = ruleName(input.name);
        const program = await this.program(name, signal);
        if (!this.grants().programs.has(name)) {
          await this.ask(`Ejecutar en la placa ESP32 el programa «${name}»: ${program.d || "sin descripción"}.\n${pinsText(program.pines)}`);
          this.grants().programs.add(name);
        }
        await this.send({ o: "correr", n: name, ...(input.data === undefined ? {} : { dato: input.data }) }, signal);
        await new Promise(done => setTimeout(done, 400)); // Un error suele salir al empezar.
        return this.outcome(name, signal);
      }
      case "program_stop": {
        const name = input.name === undefined ? undefined : ruleName(input.name);
        await this.send({ o: "parar", ...(name ? { n: name } : {}) }, signal);
        return name ? `«${name}» parado. Lo que tenía encendido se apagó.` : "Todos los programas parados.";
      }
      case "program_show": return String((await this.send({ o: "ver", n: ruleName(input.name) }, signal)).c);
      case "program_output": return this.outcome(ruleName(input.name), signal);
      case "program_autostart": {
        const name = ruleName(input.name);
        const on = input.on !== false;
        if (on) await this.ask(`Que el programa «${name}» arranque solo cada vez que se encienda la placa ESP32.`);
        await this.send({ o: "auto", n: name, v: on }, signal);
        return on ? `«${name}» arrancará solo al encender la placa.` : `«${name}» ya no arrancará solo.`;
      }
      case "program_delete": {
        const name = ruleName(input.name);
        await this.program(name, signal);
        const used = rules.list().filter(r => r.do.some(a => (a.type === "run" || a.type === "stop") && a.program === name)).map(r => r.name);
        await this.ask(`Borrar de la placa ESP32 el programa «${name}». No se puede deshacer.${used.length ? `\nLo usan estas reglas, que dejarán de funcionar: ${used.join(", ")}.` : ""}`);
        await this.send({ o: "borrar", n: name }, signal);
        return `Programa «${name}» borrado de la placa.`;
      }
      case "event_send": {
        const reply = await this.send({ o: "suceso", n: ruleName(input.event), ...(input.data === undefined ? {} : { dato: input.data }) }, signal);
        return reply.llegados ? `Suceso recibido por ${reply.llegados} programa(s).` : "No hay ningún programa corriendo que lo reciba.";
      }
      case "rule_save": {
        const rule = parseRule({ name: input.name, when: input.when, do: input.do, cooldown: input.cooldown });
        const missing = await this.missingPrograms(rule.do.flatMap(a => a.type === "run" ? [a.program] : []), signal);
        const old = rules.get(rule.name);
        await this.ask(`${old ? "Cambiar" : "Crear"} la regla «${rule.name}» de la placa ESP32:\n${describeRule(rule)}\nSe cumplirá sola, sin volver a preguntar, mientras Lemo esté abierto.`);
        rules.save(rule);
        const problem = rules.view().find(r => r.name === rule.name)?.error;
        return `Regla guardada y activa. ${describeRule(rule)}` + (problem ? `\nProblema: ${problem}` : "") +
          (missing.length ? `\nAviso: la placa no tiene estos programas: ${missing.join(", ")}.` : "") + "\nPuedes probarla ahora con rule_test.";
      }
      case "rule_toggle": {
        const name = ruleName(input.name);
        const on = input.on !== false;
        const rule = rules.get(name);
        if (!rule) throw new BoardError("No hay ninguna regla con ese nombre.");
        if (on && !rule.enabled) await this.ask(`Volver a activar la regla «${name}» de la placa ESP32:\n${describeRule(rule)}`);
        rules.toggle(name, on);
        return on ? `Regla «${name}» activada.` : `Regla «${name}» desactivada.`;
      }
      case "rule_test": {
        const rule = rules.get(ruleName(input.name));
        if (!rule) throw new BoardError("No hay ninguna regla con ese nombre.");
        const error = await rules.perform(rule);
        if (error) throw new BoardError(`La regla no se pudo cumplir: ${error}`);
        return `Hecho: ${rule.do.map(describeAction).join("; ")}.`;
      }
      case "rule_delete": {
        const name = ruleName(input.name);
        if (!rules.remove(name)) throw new BoardError("No hay ninguna regla con ese nombre.");
        return `Regla «${name}» borrada.`;
      }
      default: throw new BoardError("Acción no válida.");
    }
  }

  private async movePin(action: string, input: Input, signal: AbortSignal): Promise<string> {
    const pin = freePin(input.pin);
    let command: Record<string, unknown>;
    let what: string;
    if (action === "pin_write") {
      if (typeof input.on !== "boolean") throw new BoardError("Falta «on»: true para encender, false para apagar.");
      command = { o: "poner", p: pin, v: input.on, ...(input.on ? timed(input) : {}) };
      what = input.on ? `encender el pin ${pin}${during(input)}` : `apagar el pin ${pin}`;
    } else if (action === "pin_pwm") {
      command = { o: "pwm", p: pin, v: input.percent, ...(typeof input.hz === "number" ? { hz: input.hz } : {}), ...timed(input) };
      what = `poner el pin ${pin} al ${input.percent} %${during(input)}`;
    } else if (action === "pin_servo") {
      command = { o: "servo", p: pin, v: input.degrees };
      what = `mover el servo del pin ${pin} a ${input.degrees}°`;
    } else if (action === "pin_tone") {
      command = { o: "tono", p: pin, hz: input.hz, ...timed(input) };
      what = `hacer sonar el pin ${pin} a ${input.hz} Hz${during(input)}`;
    } else {
      command = { o: "modo", p: pin, m: input.mode };
      what = `configurar el pin ${pin} como ${input.mode}`;
    }
    // Configurar una entrada o soltar el pin no enciende nada.
    if (action !== "pin_mode" || input.mode === "output") await this.askPin(pin, what);
    await this.send(command, signal);
    return `Hecho: ${what}.${action === "pin_write" && input.on && typeof input.ms !== "number" ? " Se queda encendido hasta que lo apagues o se reinicie la placa." : ""}`;
  }

  private async saveProgram(input: Input, signal: AbortSignal): Promise<string> {
    const name = ruleName(input.name);
    const code = text(input, "code");
    if (!code.trim()) throw new BoardError("Falta el código del programa.");
    if (Buffer.byteLength(code) > 16 * 1024) throw new BoardError("El programa pasa de 16 KB.");
    const pins = Array.isArray(input.pins) ? [...new Set(input.pins.map(freePin))].sort((a, b) => a - b) : [];
    const description = text(input, "description").trim().slice(0, 150);
    const autostart = input.autostart === true;
    const seconds = typeof input.seconds === "number" ? Math.max(0, Math.round(input.seconds)) : 0;
    if (!this.deps.link()?.connected()) throw new BoardError(OFFLINE);
    const shown = code.length > CODE_SHOWN ? `${code.slice(0, CODE_SHOWN)}\n… (${code.length - CODE_SHOWN} caracteres más)` : code;
    await this.ask(
      `Guardar en la placa ESP32 el programa «${name}»: ${description || "sin descripción"}.\n${pinsText(pins)} ` +
      `${autostart ? "Arrancará solo al encender la placa." : "No arranca solo."} ${seconds ? `Como mucho ${seconds} s cada vez.` : "Sin límite de tiempo."}\n\n${shown}`);
    await this.send({ o: "guardar", n: name, d: description, auto: autostart, pines: pins, seg: seconds, c: code }, signal);
    this.grants().programs.add(name);
    return `Programa «${name}» guardado en la placa. Aún no está corriendo: usa program_run para probarlo.`;
  }

  // ---------- Estado ----------

  private async programs(signal?: AbortSignal): Promise<{ list: Program[]; safe: boolean }> {
    const reply = await this.send({ o: "programas" }, signal);
    return { list: Array.isArray(reply.programas) ? reply.programas as Program[] : [], safe: reply.seguro === true };
  }

  private async program(name: string, signal?: AbortSignal): Promise<Program> {
    const found = (await this.programs(signal)).list.find(p => p.n === name);
    if (!found) throw new BoardError("No hay ningún programa con ese nombre en la placa.");
    return found;
  }

  private async missingPrograms(names: string[], signal?: AbortSignal): Promise<string[]> {
    if (!names.length || !this.deps.link()?.connected()) return [];
    const have = new Set((await this.programs(signal)).list.map(p => p.n));
    return names.filter(n => !have.has(n));
  }

  private async outcome(name: string, signal: AbortSignal): Promise<string> {
    const program = await this.program(name, signal);
    const output = String((await this.send({ o: "salida", n: name }, signal)).salida ?? "").trimEnd();
    return `«${name}»: ${stateText(program)}.${output ? `\nSalida:\n${output}` : "\nNo ha impreso nada."}`;
  }

  private async status(signal: AbortSignal): Promise<string> {
    const lines: string[] = [];
    try {
      const state = await this.send({ o: "estado" }, signal);
      const pins = Array.isArray(state.pines) ? state.pines as Pin[] : [];
      lines.push(`Placa ${state.placa} conectada. Encendida hace ${state.segundos} s.`);
      lines.push(pins.length ? `Pines en uso: ${pins.map(p => `${p.p} (${p.modo}, ${p.valor}${p.programa ? ", de un programa" : ""})`).join("; ")}.` : "Ningún pin en uso.");
      if (typeof state.aviso === "string") lines.push(state.aviso + ".");
      else {
        const { list, safe } = await this.programs(signal);
        lines.push(list.length ? `Programas guardados:\n${list.map(p => `- ${p.n}: ${p.d || "sin descripción"}. ${stateText(p)}. ${pinsText(p.pines)}${p.auto ? " Arranca solo." : ""}`).join("\n")}` : "Sin programas guardados.");
        if (safe) lines.push(SAFE);
      }
    } catch (err) { lines.push(err instanceof BoardError ? err.message : OFFLINE); }
    const rules = this.deps.rules.view();
    lines.push(rules.length ? `Reglas de este PC:\n${rules.map(r => `- ${r.name}${r.enabled ? "" : " (desactivada)"}: ${r.text}${r.error ? ` Último fallo: ${r.error}` : ""}`).join("\n")}` : "Sin reglas.");
    return lines.join("\n");
  }

  // ---------- Ajustes ----------

  /** Panel de Ajustes. El clic del usuario es su permiso. */
  async panel(command?: BoardPanelCommand): Promise<BoardPanel> {
    if (command) await this.press(command);
    const connected = this.deps.link()?.connected() ?? false;
    let programs: BoardProgramView[] = [];
    let note: string | undefined;
    if (connected) {
      try {
        const { list, safe } = await this.programs();
        programs = list.map(p => ({
          name: p.n, description: p.d, pins: p.pines, autostart: p.auto, running: p.estado === "corriendo", state: p.estado,
          ...(p.error ? { error: p.error } : {}),
        }));
        if (safe) note = SAFE;
      } catch (err) { note = err instanceof Error ? err.message : OFFLINE; }
    }
    return { connected, programs, rules: this.deps.rules.view(), ...(note ? { note } : {}) };
  }

  private async press(command: BoardPanelCommand): Promise<void> {
    const name = ruleName(command.name);
    switch (command.action) {
      case "program_run": await this.send({ o: "correr", n: name }); break;
      case "program_stop": await this.send({ o: "parar", n: name }); break;
      case "program_delete": await this.send({ o: "borrar", n: name }); break;
      case "program_autostart": await this.send({ o: "auto", n: name, v: command.on === true }); break;
      case "rule_toggle": this.deps.rules.toggle(name, command.on === true); break;
      case "rule_delete": this.deps.rules.remove(name); break;
      case "rule_test": {
        const rule = this.deps.rules.get(name);
        if (rule) await this.deps.rules.perform(rule);
        break;
      }
      default: throw new BoardError("Acción no válida.");
    }
  }
}

const SAFE = "La placa se reinició varias veces seguidas y no arranca sola ningún programa. Volverá a hacerlo cuando guardes un programa corregido o la desenchufes.";

function pinsText(pins: readonly number[]): string {
  return pins.length ? `Usa ${pins.length === 1 ? "el pin" : "los pines"} ${pins.join(", ")} y ninguno más.` : "No usa pines.";
}
function stateText(p: Program): string {
  const base = new Map(Object.entries({
    nunca: "no se ha ejecutado desde que se encendió la placa", corriendo: "corriendo", terminado: "terminó bien", parado: "parado", fallo: "falló",
  })).get(p.estado) ?? p.estado;
  return p.error ? `${base}: ${p.error}` : base;
}
