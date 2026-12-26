// Cumple las reglas de la placa: vigila lo que piden (y nada más), y hace lo suyo en la placa o en el PC.
// No usa la IA. Con el PC apagado o Lemo cerrado no hay reglas; los programas de la placa siguen por su cuenta.
import fs from "node:fs";
import path from "node:path";
import type { BoardRule, BoardRuleView, BoardTrigger } from "../../shared/types";
import { boardCommand, describeRule, exeName, MAX_RULES, parseRule, RuleError } from "./rule";
import type { PcEvent, PcEvents } from "./pc-events";

/** Algo que ha pasado. `detail` es lo que reciben los programas de la placa. */
export type Happening =
  | { type: "notification"; app: string; id: string }
  | { type: "lemo"; state: string }
  | { type: "program"; name: string; change: "opened" | "closed" }
  | { type: "pc"; event: string; percent?: number }
  | { type: "board"; event: string; program?: string; value?: unknown };

export interface RuleDeps {
  file: string;
  /** Manda una orden a la placa. Lanza con el motivo si no se puede. */
  board(command: Record<string, unknown>): Promise<void>;
  /** Hace una acción del PC. Lanza con el motivo si no se puede. */
  pc(action: { type: "notify" | "lemo"; text: string } | { type: "open"; target: string } | { type: "lock" }): Promise<void> | void;
  events: Pick<PcEvents, "watch" | "media" | "close">;
  /** Identificador de Lemo en Windows: sus propios avisos no cuentan. */
  appId: string;
  now?: () => number;
}

interface State { last?: number; error?: string; busy?: boolean; low?: boolean }

const FILE_QUIET_MS = 700;

export class BoardRules {
  private rules: BoardRule[] = [];
  private readonly states = new Map<string, State>();
  private watchers: fs.FSWatcher[] = [];
  private readonly clock: NodeJS.Timeout;
  private minute = "";
  private denied?: string;

  constructor(private readonly deps: RuleDeps) {
    this.rules = this.load();
    this.clock = setInterval(() => this.tick(), 5000);
    this.clock.unref?.();
    this.refresh();
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }
  private state(name: string): State {
    let state = this.states.get(name);
    if (!state) this.states.set(name, state = {});
    return state;
  }

  // ---------- Guardado ----------

  private load(): BoardRule[] {
    let saved: unknown;
    try { saved = JSON.parse(fs.readFileSync(this.deps.file, "utf8")); } catch { return []; }
    const rules = saved && typeof saved === "object" && "rules" in saved && Array.isArray(saved.rules) ? saved.rules as unknown[] : [];
    return rules.flatMap(rule => { try { return [parseRule(rule)]; } catch { return []; } }).slice(0, MAX_RULES);
  }

  private store(rules: BoardRule[]): void {
    const tmp = this.deps.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, rules }, null, 2));
    fs.renameSync(tmp, this.deps.file);
    this.rules = rules;
    this.refresh();
  }

  list(): readonly BoardRule[] { return this.rules; }
  get(name: string): BoardRule | undefined { return this.rules.find(r => r.name === name); }

  view(): BoardRuleView[] {
    return this.rules.map(rule => {
      const { last, error } = this.state(rule.name);
      const blocked = rule.enabled && rule.when.type === "notification" ? this.denied : undefined;
      const problem = blocked ?? error;
      return { name: rule.name, text: describeRule(rule), enabled: rule.enabled, ...(last ? { last } : {}), ...(problem ? { error: problem } : {}) };
    });
  }

  save(rule: BoardRule): void {
    const others = this.rules.filter(r => r.name !== rule.name);
    if (others.length >= MAX_RULES) throw new RuleError(`Ya hay ${MAX_RULES} reglas: borra alguna.`);
    this.states.delete(rule.name);
    this.store([...others, rule]);
  }

  toggle(name: string, on: boolean): boolean {
    const rule = this.get(name);
    if (!rule) return false;
    this.store(this.rules.map(r => r === rule ? { ...r, enabled: on } : r));
    return true;
  }

  remove(name: string): boolean {
    if (!this.get(name)) return false;
    this.states.delete(name);
    this.store(this.rules.filter(r => r.name !== name));
    return true;
  }

  // ---------- Vigilancia ----------

  private active(): BoardRule[] { return this.rules.filter(r => r.enabled); }
  private wants(type: BoardTrigger["type"]): boolean { return this.active().some(r => r.when.type === type); }
  /** ¿Hay que estar pendiente de los avisos de la placa? */
  get needsBoard(): boolean { return this.wants("board"); }

  private refresh(): void {
    this.deps.events.watch({
      notify: this.wants("notification"),
      programs: this.wants("program"),
      power: this.active().some(r => r.when.type === "pc" && r.when.event === "battery_low"),
    });
    if (!this.wants("notification")) this.denied = undefined;
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    for (const rule of this.active()) if (rule.when.type === "file") this.watchFile(rule, rule.when);
    for (const rule of this.active()) if (rule.when.type === "every") this.state(rule.name).last ??= this.now();
  }

  private watchFile(rule: BoardRule, when: Extract<BoardTrigger, { type: "file" }>): void {
    try {
      const folder = fs.statSync(when.path, { throwIfNoEntry: false })?.isDirectory() ?? false;
      const base = folder ? when.path : path.dirname(when.path);
      const only = folder ? undefined : path.basename(when.path).toLowerCase();
      const known = new Set(fs.readdirSync(base).map(n => n.toLowerCase()));
      const waiting = new Map<string, NodeJS.Timeout>();
      const watcher = fs.watch(base, (_event, name) => {
        const key = name?.toLowerCase();
        if (!name || !key || (only && key !== only)) return;
        // Guardar un archivo da varios avisos seguidos: se espera a que se calme.
        clearTimeout(waiting.get(key));
        waiting.set(key, setTimeout(() => {
          waiting.delete(key);
          const there = fs.existsSync(path.join(base, name));
          const before = known.has(key);
          if (there) known.add(key); else known.delete(key);
          const change = there ? (before ? "changed" : "created") : before ? "deleted" : undefined;
          if (change && this.get(rule.name) === rule && (when.change === "any" || when.change === change)) {
            this.fire(rule, { path: path.join(base, name), change });
          }
        }, FILE_QUIET_MS));
      });
      const fail = () => { this.state(rule.name).error = `No puedo vigilar «${when.path}».`; };
      watcher.on("error", fail);
      watcher.on("close", () => { for (const timer of waiting.values()) clearTimeout(timer); });
      this.watchers.push(watcher);
      this.state(rule.name).error = undefined;
    } catch {
      this.state(rule.name).error = `No encuentro «${when.path}».`;
    }
  }

  private tick(): void {
    const date = new Date(this.now());
    const at = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    const fresh = at !== this.minute;
    this.minute = at;
    for (const rule of this.active()) {
      const when = rule.when;
      if (when.type === "time" && fresh && when.at === at && (!when.days || when.days.includes(date.getDay() || 7))) this.fire(rule, { time: at });
      if (when.type === "every" && this.now() - (this.state(rule.name).last ?? 0) >= when.minutes * 60_000) this.fire(rule, { time: at });
    }
  }

  /** Sucesos del ayudante de Windows. */
  windows(event: PcEvent): void {
    if (event.type === "access") {
      this.denied = event.status === "Allowed" ? undefined
        : "Windows no deja ver las notificaciones: actívalo en Configuración → Privacidad y seguridad → Notificaciones.";
    } else if (event.type === "power") this.happened({ type: "pc", event: "battery_low", percent: event.plugged ? 100 : event.percent });
    else this.happened(event);
  }

  happened(what: Happening): void {
    for (const rule of this.active()) if (this.matches(rule, what)) this.fire(rule, detail(what));
  }

  private matches(rule: BoardRule, what: Happening): boolean {
    const when = rule.when;
    if (when.type === "notification" && what.type === "notification") {
      // Un aviso de Lemo no cuenta: una regla que muestra avisos se llamaría a sí misma.
      if (what.id === this.deps.appId) return false;
      return !when.app || plain(what.app).includes(plain(when.app)) || plain(what.id).includes(plain(when.app));
    }
    if (when.type === "lemo" && what.type === "lemo") return when.state === what.state;
    if (when.type === "program" && what.type === "program") return when.change === what.change && when.name === exeName(what.name);
    if (when.type === "board" && what.type === "board") return when.event === what.event && (!when.program || when.program === what.program);
    if (when.type === "pc" && what.type === "pc" && when.event === what.event) {
      if (when.event !== "battery_low") return true;
      // Una vez por bajada, no en cada medida.
      const state = this.state(rule.name);
      const low = (what.percent ?? 100) < (when.below ?? 20);
      const first = low && !state.low;
      state.low = low;
      return first;
    }
    return false;
  }

  // ---------- Cumplirlas ----------

  private fire(rule: BoardRule, detail: unknown): void {
    const state = this.state(rule.name);
    if (state.busy || (state.last !== undefined && rule.when.type !== "every" && this.now() - state.last < rule.cooldown * 1000)) return;
    void this.perform(rule, detail);
  }

  /** Hace las acciones de una regla, en orden. Devuelve el primer fallo, si lo hay. */
  async perform(rule: BoardRule, detail: unknown = {}): Promise<string | undefined> {
    const state = this.state(rule.name);
    state.busy = true;
    state.last = this.now();
    let error: string | undefined;
    for (const action of rule.do) {
      try {
        const command = boardCommand(action, detail);
        if (command) await this.deps.board(command);
        else if (action.type === "media") {
          if (!this.deps.events.media(action.key)) throw new Error("No pude pulsar la tecla multimedia.");
        } else await this.deps.pc(action as Parameters<RuleDeps["pc"]>[0]);
      } catch (err) { error ??= err instanceof Error ? err.message : "No se pudo hacer."; }
    }
    state.error = error;
    state.busy = false;
    return error;
  }

  close(): void {
    clearInterval(this.clock);
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    this.deps.events.close();
  }
}

/** Sin mayúsculas ni tildes: «whatsapp» encuentra «WhatsApp». */
function plain(text: string): string { return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(); }

function detail(what: Happening): unknown {
  switch (what.type) {
    case "notification": return { app: what.app };
    case "lemo": return { state: what.state };
    case "program": return { name: what.name, change: what.change };
    case "pc": return { event: what.event, ...(what.percent === undefined ? {} : { percent: what.percent }) };
    case "board": return { event: what.event, ...(what.value === undefined ? {} : { value: what.value }) };
  }
}
