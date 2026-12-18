// Indicador de contexto del chat: un anillo junto a la caja de escribir que se llena según cuánto
// contexto ocupa la conversación y, al pulsarlo, un panel con el desglose (como /context en Claude
// Code): instrucciones, herramientas, mensajes, resultados de herramientas, imágenes… y lo libre.
import { CONTEXT_LIMIT_CHOICES, type ContextPartId, type ContextUsage } from "../shared/types";

const LABELS: Record<ContextPartId, string> = {
  system: "Instrucciones del sistema",
  memory: "Memoria",
  tools: "Herramientas",
  mcp: "Servicios conectados (MCP)",
  messages: "Mensajes",
  tool_use: "Uso de herramientas",
  files: "Imágenes y archivos",
  thinking: "Razonamiento",
};

const HINTS: Record<ContextPartId, string> = {
  system: "Prompt de sistema de Lemo: pantalla, manos, navegador, tareas…",
  memory: "Recuerdos que Lemo carga al empezar la conversación",
  tools: "Definiciones de las herramientas que puede usar",
  mcp: "Herramientas e instrucciones de los servicios conectados",
  messages: "Lo que escribes tú y lo que responde Lemo",
  tool_use: "Llamadas a herramientas y sus resultados (comandos, archivos, web…)",
  files: "Capturas de pantalla y archivos adjuntos",
  thinking: "Razonamiento del modelo que sigue en el historial",
};

const RING_R = 7.5;
const RING_LEN = 2 * Math.PI * RING_R;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const NUMBER = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });

/** 850 · 45,2k · 1,05M */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${NUMBER.format(tokens / 1000)}k`;
  return `${new Intl.NumberFormat("es", { maximumFractionDigits: 2 }).format(tokens / 1_000_000)}M`;
}

function formatPercent(fraction: number): string {
  const pct = fraction * 100;
  if (pct > 0 && pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

export class ContextMeter {
  /** Botón con el anillo (va en la fila de escribir). */
  readonly button: HTMLButtonElement;
  /** Panel con el desglose (va encima de la fila de escribir). */
  readonly panel: HTMLElement;
  private readonly ring: SVGCircleElement;
  private readonly summary: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly note: HTMLElement;
  private readonly limitSelect: HTMLSelectElement;
  private usage: ContextUsage | null = null;
  /** Settings.contextLimit (0 = el máximo del modelo). */
  private limitSetting = 0;

  /**
   * onLimitChange guarda el nuevo tope (Settings.contextLimit) y lanza Error si no se pudo.
   */
  constructor(
    private readonly onLayoutChange: () => void,
    private readonly onLimitChange: (tokens: number) => Promise<void>,
  ) {
    this.button = make("button", "mic-btn context-btn interactive");
    this.button.type = "button";
    this.button.hidden = true;
    this.button.setAttribute("aria-haspopup", "dialog");
    this.button.setAttribute("aria-expanded", "false");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("aria-hidden", "true");
    const track = document.createElementNS(NS, "circle");
    track.setAttribute("class", "context-ring-track");
    this.ring = document.createElementNS(NS, "circle");
    this.ring.setAttribute("class", "context-ring-fill");
    for (const c of [track, this.ring]) {
      c.setAttribute("cx", "10");
      c.setAttribute("cy", "10");
      c.setAttribute("r", String(RING_R));
    }
    this.ring.setAttribute("stroke-dasharray", `0 ${RING_LEN}`);
    svg.append(track, this.ring);
    this.button.append(svg);
    this.button.addEventListener("click", () => this.toggle());

    this.panel = make("div", "context-panel interactive");
    this.panel.hidden = true;
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-label", "Uso de contexto");
    const head = make("div", "context-head");
    head.append(make("span", "context-title", "Contexto"));
    this.summary = make("span", "context-summary");
    // Cerrar desde el propio panel: con poco sitio el anillo de la caja de escribir puede quedar lejos.
    const closeBtn = make("button", "context-close interactive");
    closeBtn.type = "button";
    closeBtn.title = "Cerrar";
    closeBtn.setAttribute("aria-label", "Cerrar el contexto");
    closeBtn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    closeBtn.addEventListener("click", () => this.close());
    head.append(this.summary, closeBtn);
    this.bar = make("div", "context-bar");
    this.bar.setAttribute("aria-hidden", "true");
    this.rows = make("ul", "context-rows");
    this.note = make("p", "context-note");
    const limitRow = make("label", "context-limit");
    limitRow.append(make("span", "context-limit-label", "Tamaño del contexto"));
    this.limitSelect = make("select", "context-limit-select interactive");
    this.limitSelect.title = "Con un tope menor Lemo resume antes la conversación y cada mensaje gasta menos tokens. Nunca pasa del máximo del modelo.";
    this.limitSelect.addEventListener("change", () => void this.changeLimit(Number(this.limitSelect.value)));
    limitRow.append(this.limitSelect);
    this.panel.append(head, this.bar, this.rows, limitRow, this.note);

    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !this.panel.hidden) {
          // Antes que el Escape del chat (que escondería a Lemo o detendría la tarea).
          e.stopImmediatePropagation();
          this.close();
        }
      },
      { capture: true },
    );
    document.addEventListener("pointerdown", (e) => {
      if (this.panel.hidden) return;
      const target = e.target as Node | null;
      if (target && (this.panel.contains(target) || this.button.contains(target))) return;
      this.close();
    });
  }

  /** Nuevo uso de contexto tras una respuesta del modelo. */
  set(usage: ContextUsage): void {
    this.usage = usage;
    this.applyLimit();
    if (!this.panel.hidden) this.render();
    this.onLayoutChange();
  }

  private paintRing(): void {
    const usage = this.usage;
    if (!usage) return;
    const fraction = Math.min(1, usage.used / usage.limit);
    this.button.hidden = false;
    this.ring.setAttribute("stroke-dasharray", `${(fraction * RING_LEN).toFixed(2)} ${RING_LEN.toFixed(2)}`);
    this.button.classList.toggle("is-warn", fraction >= 0.7 && fraction < 0.9);
    this.button.classList.toggle("is-full", fraction >= 0.9);
    const approx = usage.estimated || !usage.limitKnown ? "≈ " : "";
    const label = `Contexto: ${approx}${formatPercent(fraction)} usado (${formatTokens(usage.used)} de ${formatTokens(usage.limit)} tokens)`;
    this.button.title = label;
    this.button.setAttribute("aria-label", label);
  }

  /** Ajuste guardado del tope de contexto (al cargar o guardar Ajustes). */
  setLimitSetting(tokens: number): void {
    this.limitSetting = tokens > 0 ? tokens : 0;
    if (this.usage) this.applyLimit();
    if (!this.panel.hidden) this.render();
  }

  /** Ventana máxima del modelo de la última respuesta. */
  private modelMax(u: ContextUsage): number {
    return u.modelLimit ?? u.limit;
  }

  /** Recalcula la ventana en uso con el ajuste actual (sin esperar a la próxima respuesta). */
  private applyLimit(): void {
    const u = this.usage;
    if (!u) return;
    const max = this.modelMax(u);
    const limit = this.limitSetting > 0 ? Math.min(this.limitSetting, max) : max;
    const { modelLimit: _old, ...rest } = u;
    this.usage = { ...rest, limit, ...(limit < max ? { modelLimit: max } : {}) };
    this.paintRing();
  }

  private async changeLimit(tokens: number): Promise<void> {
    const before = this.limitSetting;
    this.limitSetting = tokens;
    this.applyLimit();
    this.render();
    try {
      await this.onLimitChange(tokens);
    } catch {
      this.limitSetting = before;
      this.applyLimit();
      this.render();
      this.note.textContent = "No pude guardar el tamaño del contexto. Inténtalo de nuevo.";
    }
  }

  private renderLimit(u: ContextUsage): void {
    const max = this.modelMax(u);
    const values = CONTEXT_LIMIT_CHOICES.filter((n) => n < max);
    if (this.limitSetting > 0 && this.limitSetting < max && !values.includes(this.limitSetting)) {
      values.push(this.limitSetting);
      values.sort((a, b) => a - b);
    }
    const options = [make("option", "", `Máximo del modelo (${formatTokens(max)})`)];
    options[0].value = "0";
    for (const n of values) {
      const opt = make("option", "", `${formatTokens(n)} tokens`);
      opt.value = String(n);
      options.push(opt);
    }
    this.limitSelect.replaceChildren(...options);
    this.limitSelect.value = this.limitSetting > 0 && this.limitSetting < max ? String(this.limitSetting) : "0";
  }

  /** Conversación nueva o cargada: se oculta hasta la próxima respuesta. */
  clear(): void {
    this.usage = null;
    this.close();
    this.button.hidden = true;
    this.onLayoutChange();
  }

  close(): void {
    if (this.panel.hidden) return;
    this.panel.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    this.onLayoutChange();
  }

  private toggle(): void {
    if (!this.panel.hidden) {
      this.close();
      return;
    }
    if (!this.usage) return;
    this.render();
    this.panel.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    this.onLayoutChange();
  }

  private render(): void {
    const u = this.usage;
    if (!u) return;
    const free = Math.max(0, u.limit - u.used);
    const approx = u.estimated || !u.limitKnown ? "≈ " : "";
    this.summary.textContent = `${approx}${formatTokens(u.used)} / ${formatTokens(u.limit)} tokens · ${formatPercent(Math.min(1, u.used / u.limit))}`;

    const segments: HTMLElement[] = [];
    const rows: HTMLElement[] = [];
    for (const part of u.parts) {
      const seg = make("span", `context-seg ctx-${part.id}`);
      seg.style.width = `${Math.min(100, (part.tokens / u.limit) * 100)}%`;
      segments.push(seg);
      rows.push(this.row(`ctx-${part.id}`, LABELS[part.id], part.tokens, part.tokens / u.limit, HINTS[part.id]));
    }
    rows.push(this.row("ctx-free", "Libre", free, free / u.limit, "Espacio que queda antes de llenar la ventana"));
    this.bar.replaceChildren(...segments);
    this.rows.replaceChildren(...rows);

    this.renderLimit(u);
    const notes = [`Modelo: ${u.model}.`];
    if (u.modelLimit) notes.push(`Tope de ${formatTokens(u.limit)} de los ${formatTokens(u.modelLimit)} que admite el modelo: Lemo resume antes.`);
    if (!u.limitKnown) notes.push("El tamaño de la ventana es aproximado (el proveedor no lo indica).");
    notes.push(
      u.estimated
        ? "El proveedor no devolvió el uso: todo es una estimación."
        : "El total es el que dio el proveedor; el reparto por categorías es aproximado.",
    );
    if (u.used / u.limit >= 0.8) notes.push("Queda poco espacio: empieza una conversación nueva para seguir con soltura.");
    this.note.textContent = notes.join(" ");
  }

  private row(colorClass: string, label: string, tokens: number, fraction: number, hint: string): HTMLElement {
    const li = make("li", "context-row");
    li.title = hint;
    const dot = make("span", `context-dot ${colorClass}`);
    dot.setAttribute("aria-hidden", "true");
    li.append(
      dot,
      make("span", "context-label", label),
      make("span", "context-tokens", formatTokens(tokens)),
      make("span", "context-pct", formatPercent(fraction)),
    );
    return li;
  }
}
