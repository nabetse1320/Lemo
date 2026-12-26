// Una ronda en un grupo: el usuario escribe y van hablando sus bots, de uno en uno. Aquí está a quién le toca, cuándo se
// acaba y qué se ve de lo que hace cada uno; cada equipo (el PC y Lemo Host) pone cómo trabaja un bot con un motor nuevo.
import type { Bot } from "../../shared/bots";
import { calledIn, membersOf, type Group } from "../../shared/groups";
import { getProvider, runsAtHome, type AssistantEvent, type SessionTurn, type Settings } from "../../shared/types";
import type { EngineAttachment } from "../providers/attachments";
import { joinInterjections, type Interjection } from "../providers/interject";
import type { MainThread } from "../sessions/main-thread";
import { GroupReader, type GroupView, MAX_ROUND, PASS, turnPrompt, type Seat } from "./view";

export interface RoundDeps {
  /** undefined si se borró. */
  group(): Group | undefined;
  bots(): Bot[];
  thread(): Pick<MainThread, "days" | "day">;
  /** Los ajustes con los que trabaja ese bot. */
  settings(bot: Bot): Settings;
  /**
   * Le da la palabra con un motor nuevo: esos antecedentes, esa petición y esos adjuntos. Lo que emita el motor va a hear().
   */
  speak(bot: Bot, history: SessionTurn[], prompt: string, files: readonly EngineAttachment[]): Promise<void>;
  /** Le pasa al que habla lo que escribió el usuario. false si ya no puede leerlo. */
  interject(item: Interjection): boolean;
  /** Una tarjeta en el grupo. */
  ask(summary: string): Promise<boolean>;
  /** El usuario aceptó que lo de casa llegue a la nube. */
  share(): Promise<void>;
  /** Lo que ve el usuario y queda en el historial. */
  emit(e: AssistantEvent): void;
}

/** El que habla ahora. */
interface Speaking {
  bot: Bot;
  /** Lo que ha dicho antes de seguir trabajando. */
  parts: string[];
  /** El principio de lo que escribe, mientras aún puede ser que pase. */
  held: string;
  shown: boolean;
}

const letters = (text: string): string => text.replace(/[^\p{L}]/gu, "").toUpperCase();
const passes = (text: string): boolean => letters(text) === PASS;
const mayPass = (text: string): boolean => PASS.startsWith(letters(text)) && text.length < 40;

/** Algunos modelos ponen su nombre delante, como lo ven en los mensajes de los demás. */
function withoutName(text: string, name: string): string {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^\\s*(?:🗣 \\[[^\\]\\n]*\\]\\([^)\\n]*\\)\\s*|(?:\\*\\*|\\[)?${n}(?:\\*\\*|\\])?:(?:\\*\\*)?\\s+)`, "iu"), "").trim();
}

export class GroupRound {
  private readonly reader: GroupReader;
  private queue: Seat[] = [];
  private now?: Speaking;
  private files: EngineAttachment[] = [];
  /** Cuántos adjuntos tiene ya cada bot. */
  private readonly given = new Map<string, number>();
  /** Lo que escribió el usuario mientras no había quien lo leyera. */
  private late: Interjection[] = [];
  private said: Array<{ name: string; text: string }> = [];
  /** Mensajes desde lo último que escribió el usuario. */
  private count = 0;
  private error = "";
  private stopped = false;
  /** Bots que se quedan fuera de esta ronda. */
  private readonly out = new Set<string>();
  running = false;

  constructor(private readonly deps: RoundDeps) {
    this.reader = new GroupReader(() => deps.thread());
  }

  /** Quién habla. */
  get speaker(): Bot | undefined {
    return this.now?.bot;
  }

  /** Lo que se dijo en la última ronda, para un aviso. */
  get summary(): string {
    return this.said.map((s) => `${s.name}: ${s.text}`).join("\n\n");
  }

  private members(): Bot[] {
    const group = this.deps.group();
    return group ? membersOf(group, this.deps.bots()) : [];
  }

  /** Contesta a lo que ya está escrito en el grupo. `text`: lo que dijo el usuario. Nunca lanza. */
  async run(text: string, files: readonly EngineAttachment[] = []): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.files = [...files];
    this.queue = [];
    this.late = [];
    this.said = [];
    this.count = 0;
    this.error = "";
    this.given.clear();
    this.out.clear();
    try {
      this.call(text);
      if (this.queue.length === 0) this.error = "Este grupo se quedó sin bots. Edítalo desde la lista de conversaciones.";
      for (;;) {
        this.readLate();
        const seat = this.stopped ? undefined : this.queue.shift();
        if (!seat) break;
        if (this.count >= MAX_ROUND) {
          this.deps.emit({ type: "notice", text: `Ya van ${MAX_ROUND} mensajes con esta petición. Escribe algo si quieres que sigan.` });
          break;
        }
        await this.give(seat);
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : "Hubo un error inesperado.";
    }
    this.now = undefined;
    this.running = false;
    this.end();
  }

  private end(): void {
    this.dropLate();
    if (this.said.length === 0 && !this.stopped) {
      this.deps.emit(this.error ? { type: "error", message: this.error } : { type: "notice", text: "Nadie tenía nada que añadir." });
    }
    this.deps.emit({ type: "message_done", text: this.said.map((s) => `**${s.name}:** ${s.text}`).join("\n\n"), rest: "" });
    this.deps.emit({ type: "state", state: "idle" });
  }

  // ---------- A quién le toca ----------

  private add(bot: Bot, by?: Seat["by"]): void {
    const waiting = this.queue.find((s) => s.bot === bot.id);
    if (!waiting) this.queue.push({ bot: bot.id, by });
    else waiting.by ??= by;
  }

  /** Pone en la cola a quienes les toca contestar a lo que escribió el usuario. `reads`: el que ya lo va a leer. */
  private call(text: string, reads?: Bot): void {
    const group = this.deps.group();
    const members = this.members();
    const named = calledIn(text, members, true);
    if (named === "all" || named.length > 0) {
      for (const bot of named === "all" ? members : named) if (bot !== reads) this.add(bot, { user: true });
    } else if (group?.replies === "all") {
      for (const bot of members) if (bot.id !== reads?.id) this.add(bot);
    } else if (!reads && members.length > 0) this.add(this.reader.last(members) ?? members[0], { user: true });
  }

  /** El usuario escribió a mitad de la ronda: cuenta como otra petición. */
  say(item: Interjection): void {
    const speaker = this.now && this.members().find((b) => b.id === this.now!.bot.id);
    const named = calledIn(item.text, this.members(), true);
    // Si llama a otro, no es para el que habla.
    const reads = speaker && (named === "all" || named.length === 0 || named.includes(speaker)) && this.deps.interject(item) ? speaker : undefined;
    this.count = 0;
    this.files.push(...item.attachments);
    if (reads) this.given.set(reads.id, this.files.length);
    else this.late.push(item);
    this.call(item.text, reads);
  }

  /** Lo que se escribió entre uno y otro entra en el historial antes de que hable el siguiente. */
  private readLate(): void {
    const items = this.late.splice(0);
    if (items.length > 0) this.deps.emit({ type: "interjection_read", ids: items.map((i) => i.id), text: joinInterjections(items).record });
  }

  private dropLate(): void {
    const items = this.late.splice(0);
    if (items.length > 0) this.deps.emit({ type: "interjection_dropped", ids: items.map((i) => i.id) });
  }

  /** Se borró un bot. */
  forget(bot: string): void {
    this.queue = this.queue.filter((s) => s.bot !== bot);
  }

  /** No sigue nadie más. Quien habla lo detiene quien tenga su motor. */
  stop(): void {
    if (!this.running) return;
    this.stopped = true;
    this.queue = [];
    this.dropLate();
  }

  // ---------- Un turno ----------

  private async give(seat: Seat): Promise<void> {
    const group = this.deps.group();
    const bot = this.members().find((b) => b.id === seat.bot);
    if (!group || !bot || this.out.has(bot.id)) return;
    const { provider, providers } = this.deps.settings(bot);
    const atHome = runsAtHome(provider, providers[provider].baseUrl);
    const view = this.reader.read(bot.id, atHome);
    const leaves = atHome || group.shared ? undefined : this.leavesHome(bot, view.heard);
    if (leaves) {
      if (!(await this.deps.ask(leaves))) {
        this.out.add(bot.id);
        if (!this.stopped) this.deps.emit({ type: "notice", text: `${bot.name} se queda fuera de esta respuesta.` });
        return;
      }
      await this.deps.share();
      // Mientras decidía pudo escribir algo más.
      this.readLate();
      return this.stopped ? undefined : this.speak(seat, group, bot, this.reader.read(bot.id, atHome));
    }
    return this.speak(seat, group, bot, view);
  }

  private async speak(seat: Seat, group: Group, bot: Bot, view: GroupView): Promise<void> {
    const files = this.files.slice(this.given.get(bot.id) ?? 0);
    this.given.set(bot.id, this.files.length);
    this.now = { bot, parts: [], held: "", shown: false };
    this.deps.emit({ type: "speaker", bot: bot.id, name: bot.name, color: bot.color });
    const alone = this.queue.length === 0 && this.said.length === 0;
    try {
      await this.deps.speak(bot, view.history, turnPrompt(group, bot, view.now, seat, alone), files);
    } finally {
      this.now = undefined;
    }
  }

  /** Lo que dijo aquí un bot que trabaja en los equipos del usuario saldría hacia la nube. */
  private leavesHome(bot: Bot, heard: ReadonlySet<string>): string | undefined {
    const home = this.members().filter((b) => {
      const { provider, providers } = this.deps.settings(b);
      return heard.has(b.id) && runsAtHome(provider, providers[provider].baseUrl);
    });
    if (home.length === 0) return undefined;
    const { label } = getProvider(this.deps.settings(bot).provider);
    const names = home.map((b) => `«${b.name}»`).join(" y ");
    return `${names} ${home.length === 1 ? "trabaja" : "trabajan"} solo en tus equipos y «${bot.name}» usa ${label}. Si «${bot.name}» lee este grupo, lo que se ha dicho aquí sale hacia ${label}.`;
  }

  /** Lo que emite el motor del que habla. */
  hear(e: AssistantEvent): void {
    const { now } = this;
    if (!now) return this.deps.emit(e);
    switch (e.type) {
      case "state":
        // Sigue habiendo ronda hasta que acabe el último.
        if (e.state !== "idle" && e.state !== "error") this.deps.emit(e);
        return;
      case "error":
        this.error = `${now.bot.name} no pudo contestar: ${e.message}`;
        this.deps.emit({ type: "notice", text: this.error });
        return;
      case "text_delta":
        if (now.shown) return this.deps.emit(e);
        now.held += e.text;
        if (mayPass(now.held)) return;
        now.shown = true;
        return this.deps.emit({ ...e, text: now.held });
      case "message_part": {
        const text = withoutName(e.text, now.bot.name);
        Object.assign(now, { held: "", shown: false });
        if (text === "" || passes(text)) return;
        now.parts.push(text);
        return this.deps.emit({ ...e, text });
      }
      case "message_done": {
        const rest = withoutName(e.rest ?? e.text, now.bot.name);
        const last = passes(rest) ? "" : rest;
        const text = [...now.parts, last].filter(Boolean).join("\n\n");
        Object.assign(now, { parts: [], held: "", shown: false });
        if (text === "") return;
        this.count++;
        this.said.push({ name: now.bot.name, text });
        this.deps.emit({ type: "message_done", text, rest: last, more: true });
        const called = this.stopped ? [] : calledIn(text, this.members());
        // A todos solo los llama el usuario: un bot que repita su «@todos» los haría hablar otra vez.
        for (const bot of called === "all" ? [] : called) if (bot.id !== now.bot.id) this.add(bot, { name: now.bot.name });
        return;
      }
      default:
        this.deps.emit(e);
    }
  }
}
