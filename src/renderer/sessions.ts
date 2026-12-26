import { getProvider, tokenUsageTotal, type HostStatus, type OpenedSession, type SessionList, type SessionSummary } from "../shared/types";
import { botIn, type Bot, type BotEntry } from "../shared/bots";
import { LEMO_COLOR } from "../shared/faces";
import type { ErrandView } from "../shared/notices";
import { membersOf, MIN_MEMBERS, type Group, type GroupEntry } from "../shared/groups";
import { MAIN_ID } from "../shared/main-thread";
import { botFace, BotForm, loadBots } from "./bots";
import type { Who } from "./chat";
import { groupFaces, GroupForm, joinNames } from "./groups";
import { backButton, EDIT_ICON, iconEl, PLUS_ICON, SEARCH_ICON } from "./icons";
import { tint } from "./theme";

/** El inicio, dentro del panel de chat: Lemo, su equipo de bots, los grupos y las conversaciones guardadas, con búsqueda y borrado. */

export interface SessionsHooks {
  /** El usuario pulsó "Volver". */
  onClose(): void;
  /** El usuario abrió una conversación guardada (main ya la ha cargado como la conversación en curso). */
  onOpen(session: OpenedSession): void;
  /** El usuario pidió empezar una conversación nueva. */
  onNew(): void;
  /** El personaje se prueba esa cara; sin ella, vuelve a la suya. `whole`: también el color de la ventana. */
  onLook(look?: Who, whole?: boolean): void;
}

const CONFIRM_MS = 4000;
const DAY_MS = 86_400_000;
/** Al pasar el ratón por encima de un bot, lo que tarda el personaje en ponerse su cara. */
const PEEK_MS = 140;

const TIME_FMT = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", hour12: false });
const DAY_FMT = new Intl.DateTimeFormat("es", { day: "numeric", month: "short" });
const DAY_YEAR_FMT = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" });
const TOKENS_FMT = new Intl.NumberFormat("es", { notation: "compact", maximumFractionDigits: 1 });
const TOKENS_FULL_FMT = new Intl.NumberFormat("es");

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Minúsculas y sin tildes: "cafe" encuentra "Café". */
function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** Días completos que han pasado: 0 es hoy. */
function daysAgo(ms: number, now: Date): number {
  const d = new Date(ms);
  return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY_MS);
}

/** "14:32" si es de hoy; si no, "Ayer", "3 dic" o "3 dic 2025". */
function formatWhen(ms: number, now: Date): string {
  const d = new Date(ms);
  const days = daysAgo(ms, now);
  if (days === 0) return TIME_FMT.format(d);
  if (days === 1) return "Ayer";
  return d.getFullYear() === now.getFullYear() ? DAY_FMT.format(d) : DAY_YEAR_FMT.format(d);
}

function period(ms: number, now: Date): string {
  const days = daysAgo(ms, now);
  return days <= 0 ? "Hoy" : days === 1 ? "Ayer" : days < 7 ? "Esta semana" : "Antes";
}

export function greeting(hour: number): string {
  return hour >= 5 && hour < 12 ? "Buenos días" : hour >= 12 && hour < 19 ? "Buenas tardes" : "Buenas noches";
}

/** El principio de un mensaje, sin las marcas de Markdown. */
function snippet(text: string | undefined): string {
  return (text ?? "").replace(/`{1,3}|\*\*|__|^#+\s|(^|\s)[*#>]+(?=\s)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();
}

/** «⏰ Copia» → «⏰» y «Copia»: el emoji va en su ficha. */
function splitEmoji(title: string): [string, string] {
  const m = /^(\p{Extended_Pictographic}[\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}\p{Extended_Pictographic}]*)\s+(.+)$/su.exec(title);
  return m ? [m[1], m[2]] : ["", title];
}

function wrapped(...nodes: Node[]): HTMLElement {
  const wrap = make("div", "stage-wrap");
  wrap.append(...nodes);
  return wrap;
}

/** Conversaciones que se ven al abrir el inicio y las que añade cada «Ver más» (como en Android). */
const FIRST = 10;
const MORE = 20;

export class SessionsPanel {
  readonly el: HTMLElement;
  private readonly hooks: SessionsHooks;
  private readonly searchInput: HTMLInputElement;
  private readonly listEl: HTMLDivElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly statusEl: HTMLElement;
  /** La principal y las normales, de la más reciente a la más antigua. */
  private items: SessionSummary[] = [];
  private visible = FIRST;
  private bots: BotEntry[] = [];
  private groups: GroupEntry[] = [];
  /** La ficha se abrió desde el chat: al cerrarla se vuelve a él. */
  private fromChat = false;
  private readonly body = make("div", "sessions-body");
  private readonly heading = make("span", "settings-title", greeting(new Date().getHours()));
  private working: ReadonlyMap<string, ErrandView["state"]> = new Map();
  private peekTimer = 0;
  private peeking = false;
  private readonly onLook = (look?: Who): void => this.hooks.onLook(look, true);
  private readonly onDone = (list?: SessionList, created?: { id: string }): void => {
    const back = this.fromChat;
    this.closeForm();
    if (list) this.apply(list);
    if (created) void this.openItem(created.id);
    else if (back) this.hooks.onClose();
  };
  private readonly form = new BotForm({ onDone: this.onDone, onLook: this.onLook });
  private readonly groupForm = new GroupForm({ onDone: this.onDone });
  private currentId: string | null = null;
  /** Hay una conversación abriéndose: se ignoran nuevos clics hasta que termine. */
  private opening = false;
  /** Conversaciones cuyo detalle de gasto de tokens está desplegado. */
  private expandedUsage = new Set<string>();
  /** True tras el primer clic en "Borrar todo", mientras dura la confirmación. */
  private clearArmed = false;
  private clearTimer: number | null = null;
  /** Dónde se guardan las conversaciones (Lemo Host), para la línea bajo el título. */
  private readonly hostLine: HTMLParagraphElement;
  private hostStatus: HostStatus | null = null;

  constructor(hooks: SessionsHooks) {
    this.hooks = hooks;
    this.el = make("div", "settings-view sessions-view");
    this.el.setAttribute("aria-label", "Conversaciones");
    this.el.hidden = true;

    const header = make("div", "settings-header");
    const back = backButton("Volver", () => {
      if (!this.body.hidden || this.fromChat) this.hooks.onClose();
      else this.closeForm();
    });
    this.hostLine = make("p", "sessions-host");
    this.hostLine.hidden = true;
    const title = make("div", "settings-heading");
    title.append(this.heading, this.hostLine);
    header.append(back, title);
    this.form.el.hidden = this.groupForm.el.hidden = true;

    window.lemo.onHostStatus((s) => {
      this.hostStatus = s;
      this.renderHostLine();
    });

    const newBtn = make("button", "btn btn-primary sessions-new interactive");
    newBtn.append(iconEl(PLUS_ICON), "Nueva");
    newBtn.title = "Nueva conversación";
    newBtn.setAttribute("aria-label", "Nueva conversación");
    newBtn.type = "button";
    newBtn.addEventListener("click", () => this.hooks.onNew());

    this.searchInput = make("input", "sessions-search interactive");
    this.searchInput.type = "text";
    this.searchInput.placeholder = "Buscar…";
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchInput.setAttribute("aria-label", "Buscar conversaciones");
    this.searchInput.addEventListener("input", () => this.render());

    this.listEl = make("div", "sessions-list");

    this.statusEl = make("p", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");

    this.clearBtn = make("button", "link-btn danger interactive", "Borrar todo");
    this.clearBtn.type = "button";
    this.clearBtn.hidden = true;
    this.clearBtn.addEventListener("click", () => this.onClearClick());
    const footer = make("div", "sessions-footer");
    footer.append(this.clearBtn);

    const scroll = make("div", "sessions-scroll interactive");
    scroll.append(this.listEl, footer);
    // Barra de abajo: buscar y empezar una conversación, siempre a mano.
    const search = make("label", "sessions-find");
    search.append(iconEl(SEARCH_ICON), this.searchInput);
    const dock = make("div", "sessions-dock");
    dock.append(search, newBtn);
    this.body.append(scroll, this.statusEl, dock);
    this.el.append(header, this.body, this.form.el, this.groupForm.el);
  }

  /** Muestra la vista y carga las conversaciones guardadas. */
  async show(): Promise<void> {
    this.el.hidden = false;
    this.searchInput.value = "";
    this.visible = FIRST;
    this.setStatus("", false);
    void this.refreshHostLine();
    await this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      this.apply(await window.lemo.listSessions());
    } catch (err) {
      this.setStatus(`No se pudieron cargar las conversaciones: ${errorText(err)}`, true);
    }
  }

  /** En qué conversaciones se trabaja ahora. */
  setWorking(threads: ReadonlyMap<string, ErrandView["state"]>): void {
    const key = (m: ReadonlyMap<string, string>): string => JSON.stringify([...m]);
    if (key(threads) === key(this.working)) return;
    this.working = threads;
    if (!this.el.hidden && !this.body.hidden) this.render();
  }

  hide(): void {
    this.el.hidden = true;
    this.peek();
    this.disarmClear();
    this.closeForm();
  }

  /** La ficha de un bot o, sin él, la de uno nuevo. */
  edit(bot: Bot | null, fromChat = false): void {
    this.fromChat = fromChat;
    this.heading.textContent = bot ? "Editar bot" : "Nuevo bot";
    this.showForm(this.form.el);
    void loadBots().catch(() => undefined).then(() => this.form.open(bot));
  }

  /** Lo mismo con un grupo. */
  editGroup(group: Group | null, fromChat = false): void {
    this.fromChat = fromChat;
    this.heading.textContent = group ? "Editar grupo" : "Nuevo grupo";
    this.showForm(this.groupForm.el);
    void loadBots().catch(() => undefined).then(() => this.groupForm.open(group));
  }

  private showForm(form: HTMLElement): void {
    this.peek();
    this.body.hidden = this.hostLine.hidden = true;
    form.hidden = false;
  }

  private closeForm(): void {
    this.fromChat = false;
    this.heading.textContent = greeting(new Date().getHours());
    if (!this.form.el.hidden) this.hooks.onLook(undefined, true);
    this.form.el.hidden = this.groupForm.el.hidden = true;
    this.body.hidden = false;
    this.renderHostLine();
  }

  /** El personaje se pone la cara del bot que se señala, para verlo antes de abrirlo. */
  private peek(bot?: Bot): void {
    window.clearTimeout(this.peekTimer);
    if (!bot && !this.peeking) return;
    this.peekTimer = window.setTimeout(() => {
      this.peeking = bot !== undefined;
      this.hooks.onLook(bot);
    }, bot ? PEEK_MS : 0);
  }

  // ---------- Dónde se guardan ----------

  private async refreshHostLine(): Promise<void> {
    try {
      this.hostStatus = await window.lemo.getHostStatus();
      this.renderHostLine();
    } catch {
      // Sin estado: la línea no se muestra.
    }
  }

  /** Solo con un host emparejado y usado: en línea, o avisa si está sin conexión. */
  private renderHostLine(): void {
    const s = this.hostStatus;
    let text = "";
    if (s?.state === "online") text = `Con ${s.hostName || s.address || "tu portátil"}`;
    else if (s?.state === "offline" || s?.state === "error") text = "Portátil sin conexión";
    this.hostLine.textContent = text;
    this.hostLine.title = s?.state === "online" ? "Las conversaciones se guardan también en tu portátil" : "Lo nuevo se guarda en este PC hasta que vuelva";
    this.hostLine.classList.toggle("is-off", s?.state !== "online");
    this.hostLine.hidden = text === "" || this.body.hidden;
  }

  // ---------- Datos ----------

  private apply(list: SessionList): void {
    this.currentId = list.currentId;
    // La principal, siempre arriba.
    this.items = [...list.items].sort((a, b) => Number(b.id === MAIN_ID) - Number(a.id === MAIN_ID) || b.updatedAt - a.updatedAt);
    this.bots = list.bots;
    this.groups = list.groups;
    this.render();
  }

  private async openItem(id: string): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    this.setStatus("", false);
    try {
      const session = await window.lemo.openSession(id);
      this.hooks.onOpen(session);
    } catch (err) {
      this.setStatus(`No se pudo abrir la conversación: ${errorText(err)}`, true);
    } finally {
      this.opening = false;
    }
  }

  private async deleteItem(id: string): Promise<void> {
    this.setStatus("", false);
    try {
      this.apply(await window.lemo.deleteSession(id));
    } catch (err) {
      this.setStatus(`No se pudo borrar la conversación: ${errorText(err)}`, true);
    }
  }

  // ---------- Render ----------

  private render(): void {
    const now = new Date();
    const query = normalizeText(this.searchInput.value);
    const matches = (title: string) => query === "" || normalizeText(title).includes(query);
    const main = this.items.find((item) => item.id === MAIN_ID);
    const others = this.items.filter((item) => item.id !== MAIN_ID && matches(item.title));
    const bots = this.bots.filter((b) => matches(b.bot.name));
    const groups = this.groups.filter((g) => matches(g.group.name));
    const nodes: Node[] = [];

    if (main && matches(main.title)) nodes.push(this.stage(main, now));
    if (query === "" || bots.length > 0) {
      nodes.push(this.section("Tu equipo"));
      const crew = make("div", "crew-grid");
      for (const { bot, session } of bots) crew.append(...this.botCard(bot, session, now));
      if (query === "") crew.append(this.newCard("Nuevo bot", () => this.edit(null)));
      if (this.bots.length === 0) crew.append(make("p", "hint crew-hint", "Cada bot se dedica a una cosa y tiene su propia conversación. Créalo aquí o pídeselo a Lemo."));
      nodes.push(crew);
    }
    // Hacen falta dos bots para el primero.
    if (query === "" ? this.bots.length >= MIN_MEMBERS || groups.length > 0 : groups.length > 0) {
      nodes.push(this.section("Grupos"));
      const grid = make("div", "crew-grid is-wide");
      for (const { group, session } of groups) grid.append(...this.groupCard(group, session, now));
      if (query === "") grid.append(this.newCard("Nuevo grupo", () => this.editGroup(null)));
      nodes.push(grid);
    }
    let last = "";
    // Al buscar salen todas las que coinciden.
    const shown = query === "" ? others.slice(0, this.visible) : others;
    for (const item of shown) {
      const when = period(item.updatedAt, now);
      if (when !== last) nodes.push(this.section((last = when)));
      nodes.push(...this.row(item, now));
    }
    if (shown.length < others.length) nodes.push(this.moreBtn());
    if (nodes.length === 0) nodes.push(make("p", "hint sessions-empty", "Nada coincide con lo que buscas."));
    this.listEl.replaceChildren(...nodes);

    const empty = [...this.items, ...this.bots.map((b) => b.session), ...this.groups.map((g) => g.session)].every((item) => item.messageCount === 0);
    this.clearBtn.hidden = empty;
    if (empty) this.disarmClear();
  }

  private moreBtn(): HTMLButtonElement {
    const btn = make("button", "btn sessions-more interactive", "Ver más");
    btn.type = "button";
    btn.addEventListener("click", () => {
      const from = this.visible;
      this.visible += MORE;
      this.render();
      // El botón se rehace: el foco sigue en la primera de las nuevas.
      this.listEl.querySelectorAll<HTMLElement>(".session-open")[from]?.focus({ preventScroll: true });
    });
    return btn;
  }

  private section(title: string): HTMLElement {
    return make("h3", "sessions-section", title);
  }

  /** El botón que abre una conversación. */
  private opener(item: SessionSummary, className: string): HTMLButtonElement {
    const open = make("button", `${className} interactive`);
    open.type = "button";
    if (item.id === this.currentId) open.setAttribute("aria-current", "true");
    open.title = item.messageCount > 0 ? `${item.messageCount} ${item.messageCount === 1 ? "mensaje" : "mensajes"}` : "Sin mensajes todavía";
    open.addEventListener("click", () => void this.openItem(item.id));
    return open;
  }

  /** Lo último que se dijo o, si anda en algo, en qué. `idle`: si aún no se ha hablado. */
  private says(item: SessionSummary, idle: string, className: string): HTMLElement {
    const state = this.working.get(item.id) ?? [...this.working].find(([id]) => botIn(id) === item.id)?.[1];
    const el = make("span", className);
    // En su propio elemento: así se corta por líneas sin llevarse el pico del bocadillo.
    el.append(make("span", "", state === "asking" ? "Te necesita" : state ? "Trabajando" : snippet(item.preview) || idle));
    if (state) el.dataset.state = state;
    return el;
  }

  /** Lemo en su escenario, con lo último de su conversación en un bocadillo. */
  private stage(item: SessionSummary, now: Date): HTMLElement {
    const el = make("div", "stage-card tinted");
    tint(el);
    const open = this.opener(item, "stage-open");
    const text = make("span", "stage-text");
    const head = make("span", "stage-head");
    head.append(make("strong", "", item.title), ...(item.messageCount > 0 ? [make("span", "", formatWhen(item.updatedAt, now))] : []));
    text.append(head, this.says(item, "Cuéntame, ¿en qué te ayudo?", "stage-says"));
    const face = botFace();
    face.classList.add("stage-face");
    open.append(text, face);
    el.append(open);
    const usage = this.usage(item, el);
    return usage ? wrapped(el, usage) : el;
  }

  private botCard(bot: Bot, item: SessionSummary, now: Date): HTMLElement[] {
    const card = make("div", "crew-card tinted");
    tint(card, bot.color);
    const open = this.opener(item, "crew-open");
    open.append(botFace(bot), make("span", "crew-name", bot.name), this.says(item, bot.instructions || "Sin mensajes todavía", "crew-says"));
    if (item.messageCount > 0) open.title += ` · ${formatWhen(item.updatedAt, now)}`;
    for (const [on, off] of [["pointerenter", "pointerleave"], ["focusin", "focusout"]]) {
      card.addEventListener(on, () => this.peek(bot));
      card.addEventListener(off, () => this.peek());
    }
    card.append(open, this.editor(`Editar el bot «${bot.name}»`, () => this.edit(bot)));
    return this.withUsage(card, item);
  }

  private groupCard(group: Group, item: SessionSummary, now: Date): HTMLElement[] {
    const members = membersOf(group, this.bots.map((b) => b.bot));
    const card = make("div", "crew-card tinted");
    tint(card);
    const colors = members.map((b) => b.color);
    card.style.setProperty("--blend", (colors.length > 1 ? colors : [LEMO_COLOR, LEMO_COLOR]).join(", "));
    const open = this.opener(item, "crew-open");
    open.append(groupFaces(members), make("span", "crew-name", group.name), this.says(item, joinNames(members), "crew-says"));
    if (item.messageCount > 0) open.title = `${joinNames(members)} · ${open.title} · ${formatWhen(item.updatedAt, now)}`;
    card.append(open, this.editor(`Editar el grupo «${group.name}»`, () => this.editGroup(group)));
    return this.withUsage(card, item);
  }

  private editor(label: string, run: () => void): HTMLButtonElement {
    const edit = make("button", "icon-btn crew-edit interactive");
    edit.type = "button";
    edit.innerHTML = EDIT_ICON;
    edit.title = label;
    edit.setAttribute("aria-label", label);
    edit.addEventListener("click", run);
    return edit;
  }

  /** El hueco para uno más. */
  private newCard(text: string, run: () => void): HTMLButtonElement {
    const btn = make("button", "crew-new interactive");
    btn.type = "button";
    btn.append(iconEl(PLUS_ICON), make("span", "", text));
    btn.addEventListener("click", run);
    return btn;
  }

  private row(item: SessionSummary, now: Date): HTMLElement[] {
    const row = make("div", "session-row" + (item.id === this.currentId ? " current" : ""));
    const [emoji, title] = splitEmoji(item.title || "Sin título");
    const bot = this.bots.find((b) => b.bot.id === botIn(item.id))?.bot;
    const icon = make("span", "session-icon", bot ? "" : emoji || [...title][0].toUpperCase());
    icon.setAttribute("aria-hidden", "true");
    if (bot) icon.append(botFace(bot));
    const state = this.working.get(item.id);
    const count = item.messageCount === 1 ? "1 mensaje" : `${item.messageCount} mensajes`;
    const text = make("span", "session-text");
    text.append(make("span", "session-title", title), make("span", "session-meta", state === "asking" ? "Te necesita" : state ? "Trabajando" : `${formatWhen(item.updatedAt, now)} · ${count}`));
    const open = this.opener(item, "session-open");
    open.append(icon, text);
    row.append(open);

    const del = make("button", "memory-forget session-delete interactive", "×");
    del.type = "button";
    del.title = "Borrar esta conversación";
    del.setAttribute("aria-label", "Borrar esta conversación");
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.deleteItem(item.id);
    });
    const nodes = this.withUsage(row, item);
    row.append(del);
    return nodes;
  }

  private withUsage(el: HTMLElement, item: SessionSummary): HTMLElement[] {
    const detail = this.usage(item, el);
    return detail ? [el, detail] : [el];
  }

  /** Añade a `el` un botón con los tokens gastados. Devuelve el detalle por proveedor si está desplegado. */
  private usage(item: SessionSummary, el: HTMLElement): HTMLElement | undefined {
    const total = tokenUsageTotal(item.tokenUsage);
    if (total === 0) return undefined;
    const open = this.expandedUsage.has(item.id);
    const chip = make("button", "session-tokens interactive", `⚡ ${TOKENS_FMT.format(total)}`);
    chip.type = "button";
    chip.title = "Ver cuántos tokens se gastaron en esta conversación";
    chip.setAttribute("aria-label", `Ver el gasto de tokens de «${item.title}»`);
    chip.setAttribute("aria-expanded", String(open));
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      if (open) this.expandedUsage.delete(item.id);
      else this.expandedUsage.add(item.id);
      this.render();
    });
    el.append(chip);
    return open ? this.usageDetail(item) : undefined;
  }

  /** Detalle del gasto de tokens: una línea por proveedor y el total entre todos. */
  private usageDetail(item: SessionSummary): HTMLElement {
    const panel = make("div", "session-usage");
    const list = item.tokenUsage ?? [];
    for (const u of list) {
      const line = make("div", "session-usage-line");
      const label = getProvider(u.provider).label + (u.model ? ` · ${u.model}` : "");
      line.append(
        make("span", "session-usage-provider", label),
        make(
          "span",
          "session-usage-numbers",
          `caché ${TOKENS_FULL_FMT.format(u.cache)} · entrada ${TOKENS_FULL_FMT.format(u.input)} · salida ${TOKENS_FULL_FMT.format(u.output)}`,
        ),
      );
      panel.append(line);
    }
    panel.append(
      make(
        "div",
        "session-usage-total",
        `Total: ${TOKENS_FULL_FMT.format(tokenUsageTotal(list))} tokens` +
          (list.length > 1 ? ` · ${list.length} proveedores` : ""),
      ),
    );
    return panel;
  }

  private setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }

  // ---------- Borrar todo ----------

  /** Primer clic: pide confirmación. Segundo clic dentro de la ventana: borra todo. */
  private onClearClick(): void {
    if (!this.clearArmed) {
      this.armClear();
      return;
    }
    this.disarmClear();
    void this.clearAll();
  }

  private armClear(): void {
    this.clearArmed = true;
    this.clearBtn.textContent = "¿Seguro? Pulsa otra vez para borrar todo";
    this.clearBtn.classList.add("armed");
    this.clearTimer = window.setTimeout(() => this.disarmClear(), CONFIRM_MS);
  }

  private disarmClear(): void {
    if (this.clearTimer !== null) window.clearTimeout(this.clearTimer);
    this.clearTimer = null;
    this.clearArmed = false;
    this.clearBtn.textContent = "Borrar todo";
    this.clearBtn.classList.remove("armed");
  }

  private async clearAll(): Promise<void> {
    this.clearBtn.disabled = true;
    this.setStatus("", false);
    try {
      await window.lemo.clearSessions();
      this.apply(await window.lemo.listSessions());
    } catch (err) {
      this.setStatus(`No se pudieron borrar las conversaciones: ${errorText(err)}`, true);
    } finally {
      this.clearBtn.disabled = false;
    }
  }
}
