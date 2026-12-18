import { getProvider, tokenUsageTotal, type HostStatus, type Session, type SessionList, type SessionSummary } from "../shared/types";

/** Vista de conversaciones guardadas dentro del panel de chat: lista, búsqueda y borrado. */

export interface SessionsHooks {
  /** El usuario pulsó "Volver". */
  onClose(): void;
  /** El usuario abrió una conversación guardada (main ya la ha cargado como la conversación en curso). */
  onOpen(session: Session): void;
  /** El usuario pidió empezar una conversación nueva. */
  onNew(): void;
}

const CONFIRM_MS = 4000;
const DAY_MS = 86_400_000;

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

/** "Hoy, 14:32", "Ayer, 09:10", "3 dic" o "3 dic 2025" (según la fecha respecto a ahora). */
function formatWhen(ms: number, now: Date): string {
  const d = new Date(ms);
  const startNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startNow - startDay) / DAY_MS);
  if (days === 0) return `Hoy, ${TIME_FMT.format(d)}`;
  if (days === 1) return `Ayer, ${TIME_FMT.format(d)}`;
  return d.getFullYear() === now.getFullYear() ? DAY_FMT.format(d) : DAY_YEAR_FMT.format(d);
}

export class SessionsPanel {
  readonly el: HTMLElement;
  private readonly hooks: SessionsHooks;
  private readonly searchInput: HTMLInputElement;
  private readonly listEl: HTMLDivElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly statusEl: HTMLElement;
  /** Conversaciones guardadas, de la más reciente a la más antigua. */
  private items: SessionSummary[] = [];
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
    this.el.hidden = true;

    const header = make("div", "settings-header");
    const back = make("button", "link-btn interactive", "← Volver");
    back.type = "button";
    back.setAttribute("aria-label", "Volver al chat");
    back.addEventListener("click", () => this.hooks.onClose());
    header.append(back, make("span", "settings-title", "Conversaciones"));

    const body = make("div", "sessions-body");

    this.hostLine = make("p", "hint sessions-host");
    this.hostLine.hidden = true;
    window.lemo.onHostStatus((s) => {
      this.hostStatus = s;
      this.renderHostLine();
    });

    const newBtn = make("button", "btn btn-primary sessions-new interactive", "+ Nueva conversación");
    newBtn.type = "button";
    newBtn.addEventListener("click", () => this.hooks.onNew());

    this.searchInput = make("input", "sessions-search interactive");
    this.searchInput.type = "text";
    this.searchInput.placeholder = "Buscar…";
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchInput.setAttribute("aria-label", "Buscar conversaciones");
    this.searchInput.addEventListener("input", () => this.render());

    this.listEl = make("div", "sessions-list interactive");

    this.statusEl = make("p", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");

    this.clearBtn = make("button", "link-btn danger interactive", "Borrar todo");
    this.clearBtn.type = "button";
    this.clearBtn.hidden = true;
    this.clearBtn.addEventListener("click", () => this.onClearClick());
    const footer = make("div", "sessions-footer");
    footer.append(this.clearBtn);

    body.append(this.hostLine, newBtn, this.searchInput, this.listEl, this.statusEl, footer);
    this.el.append(header, body);
  }

  /** Muestra la vista y carga las conversaciones guardadas. */
  async show(): Promise<void> {
    this.el.hidden = false;
    this.searchInput.value = "";
    this.setStatus("", false);
    void this.refreshHostLine();
    try {
      this.apply(await window.lemo.listSessions());
    } catch (err) {
      this.setStatus(`No se pudieron cargar las conversaciones: ${errorText(err)}`, true);
    }
  }

  hide(): void {
    this.el.hidden = true;
    this.disarmClear();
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
    if (s?.state === "online") text = `En tu host (${s.hostName || s.address || "host"})`;
    else if (s?.state === "offline" || s?.state === "error") text = "En este PC · host sin conexión";
    this.hostLine.textContent = text;
    this.hostLine.hidden = text === "";
  }

  // ---------- Datos ----------

  private apply(list: SessionList): void {
    this.currentId = list.currentId;
    this.items = [...list.items].sort((a, b) => b.updatedAt - a.updatedAt);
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
    const query = normalizeText(this.searchInput.value);
    const shown =
      query === "" ? this.items : this.items.filter((item) => normalizeText(item.title).includes(query));

    let nodes: Node[];
    if (this.items.length === 0) {
      nodes = [make("p", "hint sessions-empty", "Aún no hay conversaciones guardadas.")];
    } else if (shown.length === 0) {
      nodes = [make("p", "hint sessions-empty", "Ninguna conversación coincide.")];
    } else {
      nodes = shown.map((item) => this.row(item));
    }
    this.listEl.replaceChildren(...nodes);

    this.clearBtn.hidden = this.items.length === 0;
    if (this.items.length === 0) this.disarmClear();
  }

  private row(item: SessionSummary): Node {
    const isCurrent = item.id === this.currentId;
    const row = make("div", isCurrent ? "session-row current" : "session-row");

    const open = make("button", "session-open interactive");
    open.type = "button";
    if (isCurrent) open.setAttribute("aria-current", "true");
    open.addEventListener("click", () => void this.openItem(item.id));

    const count = `${item.messageCount} ${item.messageCount === 1 ? "mensaje" : "mensajes"}`;
    const parts = [formatWhen(item.updatedAt, new Date()), count];
    if (isCurrent) parts.unshift("En curso");
    open.append(
      make("span", "session-title", item.title || "Sin título"),
      make("span", "session-meta", parts.join(" · ")),
    );

    // Chip con el total de tokens gastados; al pulsarlo se despliega el detalle por proveedor.
    const total = tokenUsageTotal(item.tokenUsage);
    let usagePanel: HTMLElement | null = null;
    if (total > 0) {
      const chip = make("button", "session-tokens interactive", `⚡ ${TOKENS_FMT.format(total)}`);
      chip.type = "button";
      chip.title = "Ver cuántos tokens se gastaron en esta conversación";
      chip.setAttribute("aria-label", "Ver el gasto de tokens de esta conversación");
      chip.setAttribute("aria-expanded", this.expandedUsage.has(item.id) ? "true" : "false");
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.expandedUsage.has(item.id)) this.expandedUsage.delete(item.id);
        else this.expandedUsage.add(item.id);
        this.render();
      });
      row.append(open, chip);
      usagePanel = this.usageDetail(item);
    } else {
      row.append(open);
    }

    const del = make("button", "memory-forget session-delete interactive", "×");
    del.type = "button";
    del.title = "Borrar esta conversación";
    del.setAttribute("aria-label", "Borrar esta conversación");
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.deleteItem(item.id);
    });
    row.append(del);

    if (!usagePanel) return row;
    const wrap = make("div", "session-item");
    wrap.append(row);
    if (this.expandedUsage.has(item.id)) wrap.append(usagePanel);
    return wrap;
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
