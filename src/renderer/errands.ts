import { noticeEnd, noticeIcon, noticeName, type ErrandView, type Notice } from "../shared/notices";
import { MAIN_ID } from "../shared/main-thread";
import { renderMarkdown } from "./markdown";

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, label: string, run: () => void): HTMLButtonElement {
  const btn = make("button", "btn btn-small interactive", text);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", run);
  return btn;
}

const MARK: Record<ErrandView["state"], string> = { waiting: "○", working: "", asking: "!", done: "✓" };

export interface ErrandsBarHooks {
  open(id: string): void;
  stop(id: string, host: boolean): void;
}

/** Franja encima de la caja de escribir. En la principal y en la de un bot, sus encargos en marcha y lo que otros bots hacen para él. */
export class ErrandsBar {
  readonly el = make("section", "errands-bar");
  private readonly list = make("ul");
  private pc: readonly ErrandView[] = [];
  private host: readonly ErrandView[] = [];
  /** El hilo sin fin que se ve. */
  private thread: string | null = null;

  constructor(private readonly hooks: ErrandsBarHooks) {
    this.el.setAttribute("aria-label", "Encargos");
    // Cambia en cada paso: sin esto el lector de pantalla no pararía de hablar.
    this.el.setAttribute("aria-live", "off");
    this.el.append(this.list);
    this.render();
  }

  update(list: readonly ErrandView[], host: boolean): void {
    if (host) this.host = list;
    else this.pc = list;
    this.render();
  }

  place(thread: string | null): void {
    this.thread = thread;
    this.render();
  }

  /** Las conversaciones en las que se trabaja ahora, en los dos equipos. */
  threads(): Map<string, ErrandView["state"]> {
    return new Map([...this.pc, ...this.host].filter((e) => e.state !== "done").map((e) => [e.bot?.thread ?? e.id, e.state]));
  }

  private render(): void {
    const items = [...this.pc.map((e) => ({ e, host: false })), ...this.host.map((e) => ({ e, host: true }))]
      .filter(({ e }) => this.thread === (e.bot?.from ?? MAIN_ID));
    this.el.hidden = items.length === 0;
    // Cada fila se queda en su sitio para no perder el foco de un botón mientras cambia el texto.
    const rows = new Map([...this.list.children].map((li) => [(li as HTMLElement).dataset.id, li as HTMLElement]));
    const keep = items.map(({ e, host }) => {
      const id = `${host ? "host" : "pc"}:${e.id}`;
      const li = rows.get(id) ?? this.row(id, e, host);
      rows.delete(id);
      li.dataset.state = e.state;
      const [mark, title, status] = Array.from(li.querySelectorAll<HTMLElement>("[data-part]"));
      mark.textContent = MARK[e.state];
      title.textContent = e.title;
      status.textContent = host ? `En el portátil · ${e.label}` : e.label;
      status.title = status.textContent;
      const [open, stop] = Array.from(li.querySelectorAll("button"));
      open.hidden = !e.linked;
      stop.hidden = e.state === "done";
      return li;
    });
    for (const li of rows.values()) li.remove();
    keep.forEach((li, i) => {
      if (this.list.children[i] !== li) this.list.insertBefore(li, this.list.children[i] ?? null);
    });
  }

  private row(key: string, e: ErrandView, host: boolean): HTMLElement {
    const li = make("li");
    li.dataset.id = key;
    const part = (name: string): HTMLSpanElement => {
      const span = make("span", `errand-${name}`);
      span.dataset.part = name;
      return span;
    };
    const mark = part("mark");
    mark.setAttribute("aria-hidden", "true");
    const text = make("span", "errand-text");
    text.append(part("title"), part("status"));
    // El de un bot trabaja en su propia conversación, no en la de un bot.
    const what = e.bot && e.bot.thread !== e.id ? `lo que hace «${e.title}»` : `el encargo «${e.title}»`;
    li.append(
      mark, text,
      button("Ver", `Ver ${what}`, () => this.hooks.open(e.bot?.thread ?? e.id)),
      button("Detener", `Detener ${what}`, () => this.hooks.stop(e.id, host)),
    );
    return li;
  }
}

/** Un mensaje entre bots más largo se enseña recortado. */
const LONG_MESSAGE = 700;

/** Resultado de un encargo o de una tarea, o un mensaje entre bots. */
export function noticeCard(n: Notice, open: (id: string) => void): HTMLElement {
  const card = make("div", "msg-body notice-card");
  card.dataset.kind = n.kind;
  if (n.end) card.dataset.end = n.end;
  const head = make("div", "notice-card-head");
  const icon = make("span", "", noticeIcon(n));
  icon.setAttribute("aria-hidden", "true");
  head.append(icon, make("strong", "", noticeName(n)));
  if (n.end) head.append(make("span", "notice-card-end", noticeEnd(n)));
  const talk = n.kind === "sent" || n.kind === "message";
  if (n.sessionId) head.append(button("Ver", talk ? `Abrir la conversación de «${n.title}»` : `Ver «${n.title}» completo`, () => open(n.sessionId!)));
  const body = make("div");
  body.append(renderMarkdown(n.text));
  card.append(head, body);
  if (talk && n.text.length > LONG_MESSAGE) {
    body.className = "notice-card-long";
    const more = make("button", "link-btn interactive", "Ver todo");
    more.type = "button";
    more.addEventListener("click", () => {
      const all = body.classList.toggle("is-open");
      more.textContent = all ? "Ver menos" : "Ver todo";
    });
    card.append(more);
  }
  return card;
}
