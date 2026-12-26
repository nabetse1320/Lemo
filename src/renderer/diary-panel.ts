import { diaryOf, MAX_DIARY_TEXT, type DiaryEntry } from "../shared/diary";
import { dayLabel, MAIN_ID, MAIN_TITLE } from "../shared/main-thread";
import { loadBots } from "./bots";
import { remoteErrorText } from "./voice-local";

/** Ajustes > Memoria > Diario: lo que se apuntó cada día de la conversación principal o de la de un bot. Se puede corregir y borrar. */

/** Tras pulsar «Borrar», tiempo para confirmarlo. */
const CONFIRM_MS = 4000;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, onClick: () => void, className = "link-btn"): HTMLButtonElement {
  const btn = make("button", `${className} interactive`, text);
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
}

function labelOf(entry: DiaryEntry): string {
  return dayLabel(diaryOf(entry.id)?.day ?? entry.id);
}

export class DiaryPanel {
  readonly el = make("div", "diary-panel");
  /** De qué conversación. Solo se ve si hay bots. */
  private readonly thread = make("select", "interactive");
  private readonly count = make("span", "memory-count");
  private readonly clear = this.confirmed("Borrar todo", "¿Seguro? Pulsa otra vez para borrar todo", () => void this.run(window.lemo.deleteDiary(this.thread.value)));
  private readonly list = make("div", "memory-list diary-list");
  private readonly status = make("p", "save-status");
  /** Mientras se corrige un día no se repinta la lista. */
  private editing = false;

  constructor() {
    this.status.setAttribute("aria-live", "polite");
    const header = make("div", "memory-header");
    header.append(this.count, this.clear);
    this.thread.setAttribute("aria-label", "Diario de");
    this.thread.add(new Option(MAIN_TITLE, MAIN_ID));
    this.thread.hidden = true;
    // Los Ajustes se guardan solos con cada cambio de sus campos: este no es uno de ellos.
    for (const type of ["input", "change"]) this.thread.addEventListener(type, (e) => e.stopPropagation());
    this.thread.addEventListener("change", () => void this.run(window.lemo.listDiary(this.thread.value)));
    this.el.append(this.thread, header, this.list, this.status);
  }

  async load(): Promise<void> {
    if (this.editing) return;
    const bots = await loadBots().catch(() => []);
    const { value } = this.thread;
    this.thread.replaceChildren(new Option(MAIN_TITLE, MAIN_ID), ...bots.map((b) => new Option(`Bot «${b.name}»`, b.id)));
    this.thread.value = bots.some((b) => b.id === value) ? value : MAIN_ID;
    this.thread.hidden = bots.length === 0;
    await this.run(window.lemo.listDiary(this.thread.value));
  }

  private async run(change: Promise<DiaryEntry[]>): Promise<void> {
    try {
      this.render(await change);
      this.say("");
    } catch (err) {
      this.say(remoteErrorText(err), true);
    }
  }

  private say(text: string, error = false): void {
    this.status.textContent = text;
    this.status.classList.toggle("error", error);
  }

  private confirmed(text: string, question: string, run: () => void): HTMLButtonElement {
    let timer = 0;
    const disarm = (): void => {
      window.clearTimeout(timer);
      timer = 0;
      btn.textContent = text;
      btn.classList.remove("armed");
    };
    const btn = button(text, () => {
      if (timer) {
        disarm();
        run();
        return;
      }
      btn.textContent = question;
      btn.classList.add("armed");
      timer = window.setTimeout(disarm, CONFIRM_MS);
    }, "link-btn danger");
    return btn;
  }

  private render(items: readonly DiaryEntry[]): void {
    this.editing = false;
    this.count.textContent = `Días (${items.length})`;
    this.clear.hidden = items.length === 0;
    this.list.replaceChildren(
      ...(items.length > 0 ? items.map((e) => this.row(e)) : [make("p", "hint memory-empty", "Aún no hay ningún día. Lemo apunta cada uno al día siguiente.")]),
    );
  }

  private row(entry: DiaryEntry): HTMLElement {
    const row = make("div", "diary-row");
    const head = make("div", "diary-head");
    const day = labelOf(entry);
    const edit = button("Corregir", () => this.edit(row, entry));
    edit.setAttribute("aria-label", `Corregir el diario: ${day}`);
    const remove = this.confirmed("Borrar", "¿Borrar?", () => void this.run(window.lemo.deleteDiary(this.thread.value, entry.id)));
    remove.title = "Borra lo apuntado. Los mensajes de ese día siguen en la conversación.";
    head.append(make("strong", "", day), edit, remove);
    row.append(head, ...entry.text.split("\n").map((line) => make("p", "memory-text", line)));
    return row;
  }

  private edit(row: HTMLElement, entry: DiaryEntry): void {
    if (this.editing) return;
    this.editing = true;
    const input = make("textarea", "diary-input interactive");
    input.value = entry.text;
    input.maxLength = MAX_DIARY_TEXT;
    input.rows = Math.max(3, entry.text.split("\n").length + 1);
    input.setAttribute("aria-label", `Diario: ${labelOf(entry)}`);
    // Los Ajustes se guardan solos con cada cambio de sus campos: este no es uno de ellos.
    for (const type of ["input", "change"]) input.addEventListener(type, (e) => e.stopPropagation());
    const cancel = (): void => {
      this.editing = false;
      row.replaceWith(this.row(entry));
    };
    const actions = make("div", "diary-actions");
    actions.append(
      button("Guardar", () => void this.run(window.lemo.saveDiary(entry.id, input.value)), "btn btn-small"),
      button("Cancelar", cancel),
    );
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      cancel();
    });
    row.replaceChildren(make("strong", "", labelOf(entry)), input, actions);
    input.focus();
  }
}
