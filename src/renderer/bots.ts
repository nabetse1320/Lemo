// Bots en la ventana: su nombre cuando solo se tiene su id, y la ficha para crearlos, editarlos y borrarlos.
import { BOT_COLORS, freeFace, isBotId, MAX_BOT_INSTRUCTIONS, MAX_BOT_NAME, type Bot, type BotDraft } from "../shared/bots";
import { FACES, faceFor, LEMO_COLOR } from "../shared/faces";
import { faceSvg } from "./face-svg";
import { getProvider, PROVIDERS, type Effort, type ModelInfo, type ProviderId, type PublicSettings, type SessionList } from "../shared/types";
import { EFFORTS, isProviderReady } from "./providers";
import { remoteErrorText } from "./voice-local";

const CONFIRM_MS = 4000;

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let known: readonly Bot[] = [];

export async function loadBots(): Promise<readonly Bot[]> {
  known = (await window.lemo.listSessions()).bots.map((b) => b.bot);
  return known;
}

/** Los que ya se cargaron con loadBots. */
export function knownBots(): readonly Bot[] {
  return known;
}

/** El proyecto de un recuerdo, tal como se enseña: el de un bot lleva su id. */
export function placeName(project: string): string {
  return isBotId(project) ? `Bot «${known.find((b) => b.id === project)?.name ?? "sin nombre"}»` : project;
}

export function botDot(color: string): HTMLSpanElement {
  const dot = make("span", "bot-dot");
  dot.style.background = color;
  dot.setAttribute("aria-hidden", "true");
  return dot;
}

/** Su cara, en pequeño, delante de su nombre. Sin bot, la de Lemo. */
export function botFace(bot?: Pick<Bot, "id" | "color" | "face">): HTMLSpanElement {
  const face = make("span", "bot-face");
  face.innerHTML = faceSvg(bot ? faceFor(bot) : FACES[0].id, bot?.color ?? LEMO_COLOR);
  return face;
}

export interface BotFormHooks {
  /** Se cerró. `list`: la lista al guardar o borrar. `created`: el bot nuevo, para abrirlo. */
  onDone(list?: SessionList, created?: Bot): void;
  /** Cambió su cara o su color, para probárselos. */
  onLook(look: Pick<Bot, "id" | "name" | "color" | "face">): void;
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLDivElement {
  const wrap = make("div", "field");
  const text = make("label", "field-label", label);
  text.htmlFor = control.id;
  wrap.append(text, control);
  if (hint) wrap.append(make("p", "hint", hint));
  return wrap;
}

export class BotForm {
  readonly el = make("form", "settings-form bot-form interactive");
  /** Cómo queda: su cara en su escenario, con su nombre. */
  private readonly portrait = make("div", "portrait");
  private readonly name = make("input");
  private readonly faces = make("div", "bot-faces");
  private readonly colors = make("div", "bot-colors");
  private readonly job = make("textarea");
  private readonly provider = make("select");
  private readonly model = make("input");
  private readonly modelList = make("datalist");
  private readonly modelField: HTMLElement;
  private readonly effort = make("select");
  private readonly status = make("p", "save-status");
  private readonly save = make("button", "btn btn-primary interactive", "Guardar");
  private readonly remove = make("button", "link-btn danger interactive", "Borrar bot");
  private bot: Bot | null = null;
  private settings: PublicSettings | null = null;
  private models: ModelInfo[] = [];
  private armed = 0;

  constructor(private readonly hooks: BotFormHooks) {
    this.name.id = "lemo-bot-name";
    this.name.type = "text";
    this.name.maxLength = MAX_BOT_NAME;
    this.name.placeholder = "Finanzas";
    this.job.id = "lemo-bot-job";
    this.job.rows = 7;
    this.job.maxLength = MAX_BOT_INSTRUCTIONS;
    this.job.placeholder = "Llevas mis facturas. Cuando te pase una, apunta la fecha, el proveedor y el importe, y avísame si falta algo.";
    this.faces.id = "lemo-bot-face";
    this.faces.setAttribute("role", "radiogroup");
    this.faces.setAttribute("aria-label", "Cara");
    this.portrait.setAttribute("aria-hidden", "true");
    this.name.addEventListener("input", () => this.paintPortrait());
    this.faces.addEventListener("change", () => this.preview());
    this.colors.addEventListener("change", () => {
      this.paintFaces(this.face());
      this.preview();
    });
    this.colors.id = "lemo-bot-color";
    this.colors.setAttribute("role", "radiogroup");
    this.colors.setAttribute("aria-label", "Color");
    this.provider.id = "lemo-bot-provider";
    this.model.id = "lemo-bot-model";
    this.model.type = "text";
    this.model.setAttribute("list", "lemo-bot-models");
    this.modelList.id = "lemo-bot-models";
    this.effort.id = "lemo-bot-effort";
    this.effort.append(new Option("El mismo que Lemo", ""), ...EFFORTS.map((e) => new Option(e.label, e.value)));
    this.modelField = field("Modelo", this.model);
    this.modelField.append(this.modelList);
    this.status.setAttribute("aria-live", "polite");
    this.save.type = "submit";
    this.remove.type = "button";
    const cancel = make("button", "btn interactive", "Cancelar");
    cancel.type = "button";
    cancel.addEventListener("click", () => this.hooks.onDone());
    const actions = make("div", "bot-actions");
    actions.append(this.save, cancel, this.remove);
    const body = make("div", "bot-form-body");
    body.append(
      this.portrait,
      field("Nombre", this.name),
      field("Cara", this.faces),
      field("Color", this.colors, "Lemo se pone esta cara y este color mientras hablas con él."),
      field("Su trabajo", this.job, "Qué hace, cómo debe hacerlo y qué no debe hacer. Lo tiene presente siempre."),
      field("Quién le da la IA", this.provider, "Con una propia, si un equipo no la tiene conectada, el bot no contesta ahí."),
      this.modelField,
      field("Razonamiento", this.effort),
    );
    this.el.append(body, this.status, actions);
    this.provider.addEventListener("change", () => {
      this.model.value = "";
      void this.showModels();
    });
    this.remove.addEventListener("click", () => this.onRemove());
    this.el.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.run(async () => {
        const list = await window.lemo.saveBot(this.draft(), this.bot?.id);
        this.hooks.onDone(list, this.bot ? undefined : list.bots.map((b) => b.bot).find((b) => !known.some((k) => k.id === b.id)));
      });
    });
  }

  /** Sin bot, uno nuevo. */
  async open(bot: Bot | null): Promise<void> {
    this.bot = bot;
    this.disarm();
    this.say("");
    this.remove.hidden = bot === null;
    this.name.value = bot?.name ?? "";
    this.job.value = bot?.instructions ?? "";
    this.effort.value = bot?.effort ?? "";
    this.model.value = bot?.model ?? "";
    this.paintColors(bot?.color ?? BOT_COLORS.reduce((a, b) => (this.uses(b) < this.uses(a) ? b : a)));
    this.paintFaces(bot ? faceFor(bot) : freeFace(known));
    this.preview();
    this.el.firstElementChild!.scrollTop = 0;
    this.name.focus({ preventScroll: true });
    try {
      this.settings = await window.lemo.getSettings();
    } catch (err) {
      this.say(remoteErrorText(err), true);
    }
    const s = this.settings;
    const ready = PROVIDERS.filter((p) => p.id === bot?.provider || (s && isProviderReady(p, s.auth[p.id], s.providers[p.id])));
    this.provider.replaceChildren(new Option("La misma que Lemo", ""), ...ready.map((p) => new Option(p.label, p.id)));
    this.provider.value = bot?.provider ?? "";
    await this.showModels();
  }

  private uses(color: string): number {
    return known.filter((b) => b.color === color).length;
  }

  private face(): string {
    return this.faces.querySelector<HTMLInputElement>("input:checked")?.value ?? FACES[0].id;
  }

  private color(): string {
    return this.colors.querySelector<HTMLInputElement>("input:checked")?.value ?? BOT_COLORS[0];
  }

  private preview(): void {
    this.paintPortrait();
    this.hooks.onLook({ id: this.bot?.id ?? "", name: this.name.value.trim() || "Nuevo bot", color: this.color(), face: this.face() });
  }

  private paintPortrait(): void {
    const face = make("span");
    face.innerHTML = faceSvg(this.face(), this.color());
    this.portrait.replaceChildren(face, make("strong", "", this.name.value.trim() || "Nuevo bot"));
  }

  /** Todas con el color elegido, para verlo como quedará. */
  private paintFaces(selected: string): void {
    this.faces.replaceChildren(...FACES.map((f) => {
      const label = make("label", "bot-face-option interactive");
      const input = make("input");
      input.type = "radio";
      input.name = "bot-face";
      input.value = f.id;
      input.checked = f.id === selected;
      const picture = make("span");
      picture.innerHTML = faceSvg(f.id, this.color());
      label.append(input, picture, make("span", "bot-face-name", f.label));
      return label;
    }));
  }

  private paintColors(selected: string): void {
    const colors = [...new Set([...BOT_COLORS, selected])];
    this.colors.replaceChildren(...colors.map((color, i) => {
      const label = make("label", "bot-color interactive");
      const input = make("input");
      input.type = "radio";
      input.name = "bot-color";
      input.value = color;
      input.checked = color === selected;
      input.setAttribute("aria-label", `Color ${i + 1}`);
      label.append(input, botDot(color));
      return label;
    }));
  }

  private async showModels(): Promise<void> {
    const provider = this.provider.value as ProviderId | "";
    this.modelField.hidden = provider === "";
    this.models = [];
    this.modelList.replaceChildren();
    if (provider === "") return;
    this.model.placeholder = this.settings?.providers[provider].model || getProvider(provider).defaultModel || "El que tenga elegido";
    try {
      const models = await window.lemo.listModels(provider);
      if (this.provider.value !== provider) return;
      this.models = models;
      this.modelList.replaceChildren(...models.map((m) => new Option(m.label, m.id)));
    } catch {
      // Sin la lista se puede escribir igual.
    }
  }

  private draft(): BotDraft {
    const provider = this.provider.value as ProviderId | "";
    const model = this.model.value.trim();
    const vision = this.models.find((m) => m.id === model)?.vision ?? (model === this.bot?.model ? this.bot.vision : undefined);
    return {
      name: this.name.value,
      color: this.color(),
      face: this.face(),
      instructions: this.job.value,
      ...(provider ? { provider, model } : {}),
      ...(provider && vision !== undefined ? { vision } : {}),
      ...(this.effort.value ? { effort: this.effort.value as Effort } : {}),
    };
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
    this.remove.textContent = "Borrar bot";
    this.remove.classList.remove("armed");
  }

  private onRemove(): void {
    const { bot } = this;
    if (!bot) return;
    if (!this.armed) {
      this.remove.textContent = "¿Borrar? Se van su conversación, su memoria y sus tareas";
      this.remove.classList.add("armed");
      this.armed = window.setTimeout(() => this.disarm(), CONFIRM_MS);
      return;
    }
    this.disarm();
    void this.run(async () => this.hooks.onDone(await window.lemo.deleteBot(bot.id)));
  }

  private say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.classList.toggle("error", error);
  }
}
