import type { SubagentView } from "../shared/types";

const MARK: Record<SubagentView["state"], string> = { waiting: "○", working: "", done: "✓", partial: "◐", failed: "✕", stopped: "■" };

/** Qué hace o cómo terminó, en una línea. */
function status(a: SubagentView): string {
  const acted = a.actions ? ` · ${a.actions === 1 ? "1 acción" : `${a.actions} acciones`}` : "";
  const steps = (a.steps === 0 ? "" : a.steps === 1 ? " · 1 paso" : ` · ${a.steps} pasos`) + acted;
  switch (a.state) {
    case "waiting":
      return "En cola";
    case "working":
      return (a.label || "Trabajando") + steps;
    case "done":
      return "Terminado" + steps;
    case "partial":
      return `Informe parcial${a.label ? `: ${a.label}` : ""}${steps}`;
    case "failed":
      return `No terminó${a.label ? `: ${a.label}` : ""}${acted}`;
    case "stopped":
      return "Detenido" + acted;
  }
}

/** Tarjeta de un reparto de subagentes: una fila por cada uno, que se actualiza en su sitio. */
export class SubagentsCard {
  readonly el = document.createElement("div");
  private readonly head = document.createElement("p");
  private readonly list = document.createElement("ul");

  constructor() {
    this.el.className = "msg-note subagents";
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", "Subagentes");
    // Cambia en cada paso: sin esto el lector de pantalla no pararía de hablar.
    this.el.setAttribute("aria-live", "off");
    this.head.className = "subagents-head";
    this.el.append(this.head, this.list);
  }

  update(agents: readonly SubagentView[]): void {
    const ended = agents.filter((a) => a.state !== "waiting" && a.state !== "working").length;
    this.head.textContent = ended < agents.length ? `Subagentes · ${ended} de ${agents.length} listos` : `Subagentes · ${agents.length === 1 ? "1 encargo" : `${agents.length} encargos`}`;
    while (this.list.children.length < agents.length) this.list.append(row());
    for (const [i, a] of agents.entries()) {
      const li = this.list.children[i] as HTMLLIElement;
      li.dataset.state = a.state;
      const [mark, title, model, text] = Array.from(li.querySelectorAll<HTMLElement>("span[data-part]"));
      mark.textContent = MARK[a.state];
      title.textContent = a.title;
      text.textContent = status(a);
      text.title = text.textContent;
      model.textContent = a.model ?? "";
      model.hidden = !a.model;
    }
  }
}

function row(): HTMLLIElement {
  const li = document.createElement("li");
  const part = (name: string): HTMLSpanElement => {
    const span = document.createElement("span");
    span.dataset.part = name;
    span.className = `subagent-${name}`;
    return span;
  };
  const mark = part("mark");
  mark.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "subagent-text";
  text.append(part("title"), part("model"), part("status"));
  li.append(mark, text);
  return li;
}
