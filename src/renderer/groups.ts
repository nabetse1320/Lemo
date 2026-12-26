// Grupos en la ventana: la ficha para crearlos y editarlos, y las sugerencias al escribir @.
import type { Bot } from "../shared/bots";
import { MAX_GROUP_INSTRUCTIONS, MAX_GROUP_NAME, MAX_MEMBERS, MIN_MEMBERS, type Group, type GroupDraft } from "../shared/groups";
import type { SessionList } from "../shared/types";
import { botFace, field, knownBots, loadBots, make } from "./bots";
import { remoteErrorText } from "./voice-local";

const CONFIRM_MS = 4000;

/** Las caras de sus bots, algo montadas. */
export function groupFaces(members: readonly Bot[]): HTMLSpanElement {
  const faces = make("span", "group-faces");
  faces.setAttribute("aria-hidden", "true");
  faces.append(...members.map((b) => botFace(b)));
  return faces;
}

/** «Ana, Luis y Eva». */
export function joinNames(members: readonly Bot[]): string {
  return new Intl.ListFormat("es").format(members.map((b) => b.name));
}

export interface GroupFormHooks {
  /** Se cerró. `list`: la lista al guardar o borrar. `created`: el grupo nuevo, para abrirlo. */
  onDone(list?: SessionList, created?: Group): void;
}

export class GroupForm {
  readonly el = make("form", "settings-form bot-form interactive");
  private readonly portrait = make("div", "portrait");
  private readonly name = make("input");
  private readonly members = make("div", "group-members");
  private readonly about = make("textarea");
  private readonly replies = make("select");
  private readonly status = make("p", "save-status");
  private readonly save = make("button", "btn btn-primary interactive", "Guardar");
  private readonly remove = make("button", "link-btn danger interactive", "Borrar grupo");
  private group: Group | null = null;
  /** Los elegidos, en el orden en que hablarán. */
  private chosen: string[] = [];
  private armed = 0;

  constructor(private readonly hooks: GroupFormHooks) {
    this.name.id = "lemo-group-name";
    this.name.type = "text";
    this.name.maxLength = MAX_GROUP_NAME;
    this.name.placeholder = "Casa";
    this.members.id = "lemo-group-members";
    this.members.setAttribute("role", "group");
    this.members.setAttribute("aria-label", "Bots del grupo");
    this.about.id = "lemo-group-about";
    this.about.rows = 4;
    this.about.maxLength = MAX_GROUP_INSTRUCTIONS;
    this.about.placeholder = "Los gastos y las tareas de casa.";
    this.replies.id = "lemo-group-replies";
    this.replies.append(new Option("Todos los que tengan algo que decir", "all"), new Option("Solo el último que habló", "named"));
    this.status.setAttribute("aria-live", "polite");
    this.save.type = "submit";
    this.remove.type = "button";
    const cancel = make("button", "btn interactive", "Cancelar");
    cancel.type = "button";
    cancel.addEventListener("click", () => this.hooks.onDone());
    const actions = make("div", "bot-actions");
    actions.append(this.save, cancel, this.remove);
    this.portrait.setAttribute("aria-hidden", "true");
    this.name.addEventListener("input", () => this.paintPortrait());
    const body = make("div", "bot-form-body");
    body.append(
      this.portrait,
      field("Nombre", this.name),
      field("Bots", this.members, `De ${MIN_MEMBERS} a ${MAX_MEMBERS}. Hablan en el orden en que los eliges.`),
      field("De qué va", this.about, "Opcional. Lo tienen presente todos."),
      field("Si no nombras a nadie, contesta", this.replies, "Con @ y un nombre contesta ese bot, y con @todos, todos. Cada uno que contesta es otra consulta a la IA."),
    );
    this.el.append(body, this.status, actions);
    this.remove.addEventListener("click", () => this.onRemove());
    this.el.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.run(async () => {
        const known = new Set((await window.lemo.listSessions()).groups.map((g) => g.group.id));
        const list = await window.lemo.saveGroup(this.draft(), this.group?.id);
        this.hooks.onDone(list, this.group ? undefined : list.groups.map((g) => g.group).find((g) => !known.has(g.id)));
      });
    });
  }

  /** Sin grupo, uno nuevo. */
  open(group: Group | null): void {
    this.group = group;
    this.disarm();
    this.say("");
    this.remove.hidden = group === null;
    this.name.value = group?.name ?? "";
    this.about.value = group?.instructions ?? "";
    this.replies.value = group?.replies ?? "all";
    this.chosen = (group?.members ?? []).filter((id) => knownBots().some((b) => b.id === id));
    this.members.replaceChildren(...knownBots().map((bot) => this.row(bot)));
    this.paintOrder();
    this.el.firstElementChild!.scrollTop = 0;
    this.name.focus({ preventScroll: true });
  }

  private row(bot: Bot): HTMLElement {
    const label = make("label", "group-member interactive");
    const box = make("input");
    box.type = "checkbox";
    box.value = bot.id;
    box.checked = this.chosen.includes(bot.id);
    box.addEventListener("change", () => {
      this.chosen = this.chosen.filter((id) => id !== bot.id);
      if (box.checked) this.chosen.push(bot.id);
      this.paintOrder();
    });
    label.append(box, botFace(bot), make("span", "group-member-name", bot.name), make("span", "group-member-order"));
    return label;
  }

  private paintPortrait(): void {
    const chosen = this.chosen.map((id) => knownBots().find((b) => b.id === id)).filter((b) => b !== undefined);
    this.portrait.style.setProperty("--blend", (chosen.length > 1 ? chosen : []).map((b) => b.color).join(", ") || "var(--c), var(--fill-end)");
    this.portrait.replaceChildren(groupFaces(chosen), make("strong", "", this.name.value.trim() || "Nuevo grupo"));
  }

  private paintOrder(): void {
    this.paintPortrait();
    for (const label of this.members.children) {
      const box = label.querySelector("input")!;
      const at = this.chosen.indexOf(box.value);
      label.querySelector(".group-member-order")!.textContent = at < 0 ? "" : `${at + 1}.º`;
      box.disabled = at < 0 && this.chosen.length >= MAX_MEMBERS;
    }
  }

  private draft(): GroupDraft {
    return { name: this.name.value, members: this.chosen, instructions: this.about.value, replies: this.replies.value === "named" ? "named" : "all" };
  }

  private async run(change: () => Promise<void>): Promise<void> {
    this.save.disabled = this.remove.disabled = true;
    this.say("");
    try {
      await change();
    } catch (err) {
      this.say(remoteErrorText(err), true);
    } finally {
      this.save.disabled = this.remove.disabled = false;
    }
  }

  private disarm(): void {
    window.clearTimeout(this.armed);
    this.armed = 0;
    this.remove.textContent = "Borrar grupo";
    this.remove.classList.remove("armed");
  }

  private onRemove(): void {
    const { group } = this;
    if (!group) return;
    if (!this.armed) {
      this.remove.textContent = "¿Borrar? Se va su conversación. Sus bots siguen";
      this.remove.classList.add("armed");
      this.armed = window.setTimeout(() => this.disarm(), CONFIRM_MS);
      return;
    }
    this.disarm();
    void this.run(async () => this.hooks.onDone(await window.lemo.deleteGroup(group.id)));
  }

  private say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.classList.toggle("error", error);
  }
}

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Al escribir @, a quién se llama en un grupo o de qué bot se habla en cualquier otra conversación. */
export class Mentions {
  readonly el = make("div", "attach-menu mentions interactive");
  /** Los del grupo. Vacío fuera de uno: ahí se habla de cualquier bot. */
  private members: readonly Bot[] = [];
  /** Con quién se está hablando. */
  private self?: string;
  private shown: string[] = [];
  private selected = 0;
  /** Dónde está la @ que se está completando. */
  private from = 0;

  constructor(private readonly input: HTMLTextAreaElement, private readonly changed: () => void) {
    this.el.id = "lemo-mentions";
    this.el.hidden = true;
    this.el.setAttribute("role", "listbox");
    this.el.setAttribute("aria-label", "Bots");
    input.addEventListener("input", () => {
      // Pudo crearse alguno desde la última vez.
      if (this.members.length === 0 && this.el.hidden && this.typing() !== undefined) void loadBots().then(() => this.refresh(), () => undefined);
      else this.refresh();
    });
    input.addEventListener("click", () => this.refresh());
    input.addEventListener("blur", () => this.hide());
  }

  /** `self`: con quién se habla, si es un bot. */
  setMembers(members: readonly Bot[], self?: string): void {
    this.members = members;
    this.self = self;
    this.hide();
  }

  /** Lo que se lleva escrito tras la @. */
  private typing(): string | undefined {
    const caret = this.input.selectionStart;
    if (caret !== this.input.selectionEnd) return undefined;
    return /(?:^|[^\p{L}\p{N}])@([\p{L}\p{N}][\p{L}\p{N} ]{0,39}|)$/u.exec(this.input.value.slice(0, caret))?.[1];
  }

  private refresh(): void {
    const typed = this.typing();
    if (typed === undefined) return this.hide();
    const inGroup = this.members.length > 0;
    const bots = inGroup ? this.members : knownBots().filter((b) => b.id !== this.self);
    const start = plain(typed);
    this.from = this.input.selectionStart - typed.length;
    this.shown = [...bots.map((b) => b.name), ...(inGroup ? ["todos"] : this.self ? ["Lemo"] : [])].filter((name) => plain(name).startsWith(start) && plain(name) !== start);
    if (this.shown.length === 0) return this.hide();
    this.selected = 0;
    this.el.replaceChildren(...this.shown.map((name, i) => {
      const option = make("div", "attach-menu-item mention");
      option.id = `lemo-mention-${i}`;
      option.setAttribute("role", "option");
      const bot = bots.find((b) => b.name === name);
      option.append(bot || !inGroup ? botFace(bot) : groupFaces(this.members), name);
      // Con el ratón, sin quitarle el foco a la caja.
      option.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.choose(i);
      });
      return option;
    }));
    this.el.hidden = false;
    this.input.setAttribute("aria-controls", this.el.id);
    this.mark();
  }

  private mark(): void {
    [...this.el.children].forEach((option, i) => option.setAttribute("aria-selected", String(i === this.selected)));
    this.input.setAttribute("aria-activedescendant", `lemo-mention-${this.selected}`);
    this.el.children[this.selected]?.scrollIntoView({ block: "nearest" });
  }

  private choose(index: number): void {
    const caret = this.input.selectionStart;
    const { value } = this.input;
    const name = `${this.shown[index]} `;
    this.input.value = value.slice(0, this.from) + name + value.slice(caret).replace(/^ /, "");
    this.input.setSelectionRange(this.from + name.length, this.from + name.length);
    this.hide();
    this.changed();
  }

  private hide(): void {
    this.el.hidden = true;
    this.input.removeAttribute("aria-activedescendant");
    this.input.removeAttribute("aria-controls");
  }

  /** true si la tecla era para la lista. */
  onKey(e: KeyboardEvent): boolean {
    if (this.el.hidden || e.isComposing) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) {
      this.selected = (this.selected + step + this.shown.length) % this.shown.length;
      this.mark();
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") this.choose(this.selected);
    else if (e.key === "Escape") this.hide();
    else return false;
    e.preventDefault();
    // Escape también cierra el chat.
    e.stopPropagation();
    return true;
  }
}
