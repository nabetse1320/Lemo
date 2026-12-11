// Pestaña «Tareas» de Ajustes: las tareas programadas que ejecuta el portátil (Lemo Host). Se crean
// hablando con Lemo; aquí se ven, se pausan, se ejecutan al momento o se borran.
import type { ScheduledTask, TaskSchedule, TasksResponse } from "../shared/host-protocol";

const REFRESH_MS = 20_000;
const DELETE_ARM_MS = 4_000;
const WEEKDAYS_PLURAL = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
const WEEKDAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const EXAMPLES = [
  "Todos los días a las 8 resúmeme las noticias de tecnología.",
  "Cada lunes a las 9 revisa el precio de los vuelos a Medellín y avísame si baja.",
  "Mañana a las 3 de la tarde recuérdame llamar al banco.",
];

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** «cada día a las 07:00», «lunes y jueves a las 09:30», «cada 2 h», «una vez el 11/12 a las 15:00». */
export function scheduleText(s: TaskSchedule): string {
  switch (s.kind) {
    case "once": {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(s.at);
      return m ? `Una vez, el ${m[3]}/${m[2]} a las ${m[4]}` : "Una vez";
    }
    case "daily": {
      const days = s.days && s.days.length > 0 && s.days.length < 7 ? [...s.days].sort((a, b) => a - b) : null;
      if (!days) return `Cada día a las ${s.time}`;
      if (days.join() === "1,2,3,4,5") return `De lunes a viernes a las ${s.time}`;
      if (days.join() === "0,6") return `Sábados y domingos a las ${s.time}`;
      const names = days.map((d) => WEEKDAYS_PLURAL[d] ?? "?");
      const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} y ${names[names.length - 1]}`;
      return `Los ${list} a las ${s.time}`;
    }
    case "interval": {
      const m = s.minutes;
      if (m % 1440 === 0) return m === 1440 ? "Cada día" : `Cada ${m / 1440} días`;
      if (m % 60 === 0) return m === 60 ? "Cada hora" : `Cada ${m / 60} h`;
      return `Cada ${m} min`;
    }
  }
}

/** «hoy 07:00», «mañana 07:00», «ayer 07:00» o «jue 11/12 07:00». */
function whenText(ms: number): string {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.round((day - today) / 86_400_000);
  if (diff === 0) return `hoy ${time}`;
  if (diff === 1) return `mañana ${time}`;
  if (diff === -1) return `ayer ${time}`;
  return `${WEEKDAYS_SHORT[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
}

export class TasksPanel {
  readonly el: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly introEl: HTMLElement;
  private readonly unpairedEl: HTMLElement;
  private data: TasksResponse | null = null;
  private loaded = false;
  private paired = false;
  private visible = false;
  private timer: number | null = null;
  private busy = new Set<string>();
  private armedDelete: string | null = null;
  private armTimer: number | null = null;
  private seq = 0;

  constructor(private readonly hooks: { goToStorage: () => void }) {
    this.el = make("div", "tasks-panel");
    this.introEl = make("div", "tasks-intro");
    this.introEl.append(
      make("p", "tasks-lead", "Pídeselas a Lemo en el chat."),
      make(
        "p",
        "hint",
        "Se ejecutan en el portátil aunque este PC esté apagado, y los avisos te llegan al móvil.",
      ),
    );
    this.unpairedEl = make("div", "tasks-empty");
    const goBtn = make("button", "btn interactive", "Emparejar el portátil");
    goBtn.type = "button";
    goBtn.addEventListener("click", () => this.hooks.goToStorage());
    this.unpairedEl.append(
      make("p", "tasks-empty-title", "Las tareas viven en el portátil"),
      make("p", "hint", "Empareja Lemo Host en Memoria → Dónde se guardan para programar tareas."),
      goBtn,
    );
    this.listEl = make("div", "tasks-list");
    this.listEl.setAttribute("role", "list");
    this.listEl.setAttribute("aria-label", "Tareas programadas");
    this.statusEl = make("p", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");
    // Estos controles actúan al momento: no deben marcar el formulario de Ajustes como pendiente.
    for (const type of ["input", "change"]) this.el.addEventListener(type, (e) => e.stopPropagation());
    this.el.append(this.introEl, this.unpairedEl, this.listEl, this.statusEl);
    this.render();
  }

  setHostPaired(paired: boolean): void {
    if (paired === this.paired) return;
    this.paired = paired;
    this.data = null;
    this.loaded = false;
    this.render();
    if (paired && this.visible) void this.refresh();
  }

  /** La pestaña se muestra: carga y se mantiene al día mientras esté visible. */
  show(): void {
    this.visible = true;
    void this.refresh();
    if (this.timer === null) this.timer = window.setInterval(() => void this.refresh(), REFRESH_MS);
  }

  hide(): void {
    this.visible = false;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.disarm();
  }

  private async refresh(): Promise<void> {
    if (!this.paired) return;
    const seq = ++this.seq;
    try {
      const data = await window.lemo.listTasks();
      if (seq !== this.seq) return;
      this.data = data;
      this.loaded = true;
      this.setStatus("", false);
    } catch (err) {
      if (seq !== this.seq) return;
      this.loaded = true;
      this.setStatus(errorText(err), true);
    }
    this.render();
  }

  private render(): void {
    this.unpairedEl.hidden = this.paired;
    this.introEl.hidden = !this.paired;
    this.listEl.hidden = !this.paired;
    if (!this.paired) {
      this.listEl.replaceChildren();
      return;
    }
    if (!this.loaded) {
      this.listEl.replaceChildren(make("p", "hint", "Cargando…"));
      return;
    }
    const items = this.data?.items ?? [];
    if (items.length === 0) {
      const empty = make("div", "tasks-empty");
      empty.append(make("p", "tasks-empty-title", "Aún no tienes tareas"), make("p", "hint", "Por ejemplo, dile a Lemo:"));
      const ul = make("ul", "tasks-examples");
      for (const ex of EXAMPLES) ul.append(make("li", "", `«${ex}»`));
      empty.append(ul);
      this.listEl.replaceChildren(empty);
      return;
    }
    // Activas primero (por próxima ejecución); luego las pausadas o terminadas.
    const sorted = [...items].sort((a, b) => {
      const ka = a.enabled && a.nextRunAt !== null ? a.nextRunAt : Number.MAX_SAFE_INTEGER;
      const kb = b.enabled && b.nextRunAt !== null ? b.nextRunAt : Number.MAX_SAFE_INTEGER;
      return ka - kb || b.updatedAt - a.updatedAt;
    });
    this.listEl.replaceChildren(...sorted.map((t) => this.card(t)));
  }

  private card(t: ScheduledTask): HTMLElement {
    const busy = this.busy.has(t.id);
    const card = make("div", "task-card");
    card.setAttribute("role", "listitem");
    card.classList.toggle("is-off", !t.enabled);

    const head = make("div", "task-head");
    const title = make("p", "task-title", t.title);
    const toggle = make("label", "switch");
    toggle.title = t.enabled ? "Pausar" : "Activar";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = t.enabled;
    input.disabled = busy || (t.schedule.kind === "once" && !t.enabled && t.lastRunAt !== null);
    input.setAttribute("aria-label", `${t.enabled ? "Pausar" : "Activar"} «${t.title}»`);
    input.addEventListener("change", () => void this.setEnabled(t, input.checked));
    toggle.append(input, make("span", "switch-track"));
    head.append(title, toggle);

    const sched = make("p", "task-line", scheduleText(t.schedule));
    const next = make("p", "task-line task-next");
    if (t.running) {
      next.classList.add("is-running");
      next.textContent = "Ejecutándose ahora…";
    } else if (t.enabled && t.nextRunAt !== null) {
      next.textContent = `Próxima: ${whenText(t.nextRunAt)}`;
    } else if (t.schedule.kind === "once" && t.lastRunAt !== null) {
      next.textContent = "Hecha";
    } else {
      next.textContent = "En pausa";
    }
    const meta = make("p", "task-line task-meta", t.notify === "always" ? "Avisa siempre" : "Avisa si hay algo que contar");

    const nodes: Node[] = [head, sched, next];
    if (t.lastRunAt !== null && t.lastStatus) {
      const last = make("p", "task-line task-last");
      const label = t.lastStatus === "ok" ? "bien" : t.lastStatus === "error" ? "falló" : "no se hizo";
      last.textContent = `Última: ${whenText(t.lastRunAt)} · ${label}${t.lastError && t.lastStatus !== "ok" ? `: ${t.lastError}` : ""}`;
      last.classList.toggle("is-bad", t.lastStatus !== "ok");
      nodes.push(last);
    }
    nodes.push(meta);

    const actions = make("div", "task-actions");
    const run = make("button", "btn btn-small interactive", t.running ? "Ejecutándose…" : "Ejecutar ahora");
    run.type = "button";
    run.disabled = busy || t.running;
    run.addEventListener("click", () => void this.runNow(t));
    const armed = this.armedDelete === t.id;
    const del = make("button", `btn btn-small interactive${armed ? " btn-danger" : ""}`, armed ? "¿Borrar? Pulsa otra vez" : "Borrar");
    del.type = "button";
    del.disabled = busy;
    del.addEventListener("click", () => this.onDelete(t));
    actions.append(run, del);
    nodes.push(actions);
    card.append(...nodes);
    return card;
  }

  private async setEnabled(t: ScheduledTask, enabled: boolean): Promise<void> {
    await this.mutate(t.id, async () => {
      await window.lemo.updateTask(t.id, { enabled });
      this.setStatus(enabled ? `«${t.title}» activada.` : `«${t.title}» en pausa.`, false);
    });
  }

  private async runNow(t: ScheduledTask): Promise<void> {
    await this.mutate(t.id, async () => {
      await window.lemo.runTask(t.id);
      this.setStatus(`Ejecutando «${t.title}». El resultado queda en su conversación.`, false);
    });
  }

  private onDelete(t: ScheduledTask): void {
    if (this.armedDelete !== t.id) {
      this.disarm();
      this.armedDelete = t.id;
      this.armTimer = window.setTimeout(() => {
        this.disarm();
        this.render();
      }, DELETE_ARM_MS);
      this.render();
      return;
    }
    this.disarm();
    void this.mutate(t.id, async () => {
      await window.lemo.deleteTask(t.id);
      this.setStatus(`«${t.title}» borrada. Su conversación se conserva.`, false);
    });
  }

  private disarm(): void {
    if (this.armTimer !== null) window.clearTimeout(this.armTimer);
    this.armTimer = null;
    this.armedDelete = null;
  }

  private async mutate(id: string, op: () => Promise<void>): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    this.render();
    try {
      await op();
    } catch (err) {
      this.setStatus(errorText(err), true);
    } finally {
      this.busy.delete(id);
    }
    await this.refresh();
  }

  private setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }
}
