// Pestaña «Tareas» de Ajustes: las tareas programadas que ejecuta el portátil (Lemo Host). Se crean
// hablando con Lemo; aquí se ven, se pausan, se ejecutan al momento o se borran.
import type { ScheduledTask, TaskRun, TaskSchedule, TasksResponse } from "../shared/host-protocol";
import { watchText } from "../shared/watch-text";
import { botFace, knownBots, loadBots } from "./bots";
import { tint } from "./theme";

const REFRESH_MS = 20_000;
/** Con el historial abierto y una ejecución en curso, se refresca más a menudo. */
const REFRESH_RUNNING_MS = 5_000;
/** Ejecuciones visibles antes de «Ver más». */
const RUNS_PREVIEW = 5;
/** Capturas en memoria (data URL); las imágenes no cambian, así que no caducan. */
const SHOT_CACHE_MAX = 60;
const DELETE_ARM_MS = 4_000;
const WEEKDAYS_PLURAL = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
const WEEKDAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const EXAMPLES = [
  "Todos los días a las 8 resúmeme las noticias de tecnología.",
  "Cada lunes a las 9 revisa el precio de los vuelos a Medellín y avísame si baja.",
  "Mañana a las 3 de la tarde recuérdame llamar al banco.",
  "Avísame si se cae mi web, o si cambia el precio de esta página.",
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
    case "interval":
      return everyText(s.minutes);
    case "watch": {
      const text = watchText(s);
      return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
    }
  }
}

function everyText(m: number): string {
  if (m % 1440 === 0) return m === 1440 ? "Cada día" : `Cada ${m / 1440} días`;
  if (m % 60 === 0) return m === 60 ? "Cada hora" : `Cada ${m / 60} h`;
  return `Cada ${m} min`;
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

function durationText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

const RUN_STATUS: Record<TaskRun["status"], string> = {
  running: "En curso",
  ok: "Bien",
  error: "Falló",
  skipped: "No se hizo",
};

interface ShotRef {
  taskId: string;
  runId: string;
  n: number;
  label: string;
  at: number;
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
  /** Tareas con el historial desplegado, y sus ejecuciones ya cargadas. */
  private readonly openHistory = new Set<string>();
  private readonly showAllRuns = new Set<string>();
  private readonly runs = new Map<string, TaskRun[] | "loading" | { error: string }>();
  private readonly shotCache = new Map<string, Promise<string>>();
  private viewer: { el: HTMLElement; shots: ShotRef[]; index: number; onKey: (e: KeyboardEvent) => void } | null = null;

  constructor(
    private readonly hooks: { goToPairing: () => void; openSession: (id: string) => void },
  ) {
    this.el = make("div", "tasks-panel");
    this.introEl = make("div", "tasks-intro");
    this.introEl.append(
      make("h3", "section-title", "Tareas programadas"),
      make(
        "p",
        "hint",
        "Pídeselas a Lemo en el chat. Se ejecutan en el portátil aunque este PC esté apagado, y los avisos te llegan al móvil. " +
          "Las de un bot las hace él, con su modelo y su memoria.",
      ),
    );
    this.unpairedEl = make("div", "tasks-empty");
    const goBtn = make("button", "btn interactive", "Emparejar el portátil");
    goBtn.type = "button";
    goBtn.addEventListener("click", () => this.hooks.goToPairing());
    this.unpairedEl.append(
      make("p", "tasks-empty-title", "Las tareas viven en el portátil"),
      make("p", "hint", "Empareja Lemo Host en Dispositivos → Portátil para programar tareas."),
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
    this.schedule();
  }

  hide(): void {
    this.visible = false;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.disarm();
    this.closeViewer();
  }

  /** Próximo refresco: cada 20 s, o cada 5 s si hay una ejecución en curso a la vista. */
  private schedule(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (!this.visible) return;
    const running = (this.data?.items ?? []).some((t) => t.running && this.openHistory.has(t.id));
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.refresh().finally(() => this.schedule());
    }, running ? REFRESH_RUNNING_MS : REFRESH_MS);
  }

  private async refresh(): Promise<void> {
    if (!this.paired) return;
    const seq = ++this.seq;
    try {
      const [data] = await Promise.all([window.lemo.listTasks(), loadBots().catch(() => undefined)]);
      if (seq !== this.seq) return;
      this.data = data;
      this.loaded = true;
      this.setStatus("", false);
      const ids = new Set(data.items.map((t) => t.id));
      for (const id of [...this.openHistory]) {
        if (ids.has(id)) void this.loadRuns(id);
        else this.openHistory.delete(id);
      }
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

    // Con la cara y el color de quien la hace.
    const bot = knownBots().find((b) => b.id === t.bot);
    card.classList.add("tinted");
    tint(card, bot?.color);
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
    head.append(botFace(bot), title, toggle);

    const watch = t.schedule.kind === "watch" ? t.schedule : null;
    const sched = make("p", "task-line", scheduleText(t.schedule));
    if (watch) sched.title = watch.target;
    const next = make("p", "task-line task-next");
    if (t.running) {
      next.classList.add("is-running");
      next.textContent = "Ejecutándose ahora…";
    } else if (watch && t.enabled) {
      const every = everyText(watch.minutes);
      next.textContent = t.watch?.error ? `No puede mirar: ${t.watch.error}` : `Vigilando · ${every.charAt(0).toLowerCase()}${every.slice(1)}`;
      next.classList.toggle("is-bad", t.watch?.error !== undefined);
    } else if (t.enabled && t.nextRunAt !== null) {
      next.textContent = `Próxima: ${whenText(t.nextRunAt)}`;
    } else if ((t.schedule.kind === "once" || watch?.once) && t.lastRunAt !== null) {
      next.textContent = "Hecha";
    } else {
      next.textContent = "En pausa";
    }
    const meta = make(
      "p",
      "task-line task-meta",
      t.prompt === "" ? "Solo avisa, sin usar la IA" : t.notify === "always" ? "Avisa siempre" : "Avisa si hay algo que contar",
    );

    const nodes: Node[] = [head, sched, next];
    if (t.lastRunAt !== null && t.lastStatus) {
      const last = make("p", "task-line task-last");
      const label = t.lastStatus === "ok" ? "bien" : t.lastStatus === "error" ? "falló" : "no se hizo";
      last.textContent = `Última: ${whenText(t.lastRunAt)} · ${label}${t.lastError && t.lastStatus !== "ok" ? `: ${t.lastError}` : ""}`;
      last.classList.toggle("is-bad", t.lastStatus !== "ok");
      nodes.push(last);
    }
    nodes.push(meta);
    const owner = this.owner(t, busy);
    if (owner) nodes.push(owner);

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
    const open = this.openHistory.has(t.id);
    const hist = make("button", `btn btn-small btn-ghost task-history-btn interactive${open ? " is-open" : ""}`, "Historial");
    hist.type = "button";
    hist.setAttribute("aria-expanded", String(open));
    hist.addEventListener("click", () => this.toggleHistory(t.id));
    // Una vigilancia que solo avisa no tiene nada que ejecutar.
    actions.append(...(t.prompt === "" ? [] : [run]), del, hist);
    nodes.push(actions);
    if (open) nodes.push(this.history(t));
    card.append(...nodes);
    return card;
  }

  /** Quién la hace. Sin bots no hay nada que elegir. */
  private owner(t: ScheduledTask, busy: boolean): HTMLElement | null {
    const bots = knownBots();
    if (bots.length === 0 && t.bot === undefined) return null;
    const bot = bots.some((b) => b.id === t.bot);
    const label = make("label", "task-line task-owner", "La hace");
    const select = make("select", "interactive");
    select.append(new Option("Lemo", ""), ...bots.map((b) => new Option(b.name, b.id)));
    if (t.bot !== undefined && !bot) select.append(new Option("Un bot que ya no está", t.bot));
    select.value = t.bot ?? "";
    select.disabled = busy;
    select.addEventListener("change", () => void this.setOwner(t, select.value));
    label.append(select);
    return label;
  }

  // ---------- Historial ----------

  private toggleHistory(id: string): void {
    if (this.openHistory.has(id)) {
      this.openHistory.delete(id);
      this.showAllRuns.delete(id);
    } else {
      this.openHistory.add(id);
      if (!this.runs.has(id)) this.runs.set(id, "loading");
      void this.loadRuns(id);
    }
    this.render();
    this.schedule();
  }

  private async loadRuns(id: string): Promise<void> {
    try {
      const res = await window.lemo.taskRuns(id);
      this.runs.set(id, res.items);
    } catch (err) {
      // Si ya había datos, se conservan: un fallo puntual no vacía el historial.
      if (!Array.isArray(this.runs.get(id))) this.runs.set(id, { error: errorText(err) });
    }
    if (this.openHistory.has(id)) this.render();
  }

  private history(t: ScheduledTask): HTMLElement {
    const box = make("div", "task-history");
    const data = this.runs.get(t.id);
    if (data === undefined || data === "loading") {
      box.append(make("p", "hint", "Cargando el historial…"));
      return box;
    }
    if (!Array.isArray(data)) {
      box.append(make("p", "hint is-bad", data.error));
      return box;
    }
    if (data.length === 0) {
      box.append(make("p", "hint", "Aún no se ha ejecutado. Pulsa «Ejecutar ahora» para probarla."));
      return box;
    }
    const all = this.showAllRuns.has(t.id);
    const visible = all ? data : data.slice(0, RUNS_PREVIEW);
    const list = make("ol", "run-list");
    list.setAttribute("aria-label", `Ejecuciones de «${t.title}»`);
    for (const r of visible) list.append(this.runItem(t, r));
    box.append(list);
    if (!all && data.length > RUNS_PREVIEW) {
      const more = make("button", "btn btn-small btn-ghost run-more interactive", `Ver las ${data.length} ejecuciones`);
      more.type = "button";
      more.addEventListener("click", () => {
        this.showAllRuns.add(t.id);
        this.render();
      });
      box.append(more);
    }
    return box;
  }

  private runItem(t: ScheduledTask, r: TaskRun): HTMLElement {
    const li = make("li", `run is-${r.status}`);
    const head = make("p", "run-head");
    const dot = make("span", "run-dot");
    dot.setAttribute("aria-hidden", "true");
    const status = make("span", "run-status", RUN_STATUS[r.status]);
    const bits = [whenText(r.startedAt)];
    if (r.trigger === "manual") bits.push("a mano");
    if (r.endedAt !== null && r.status !== "skipped") bits.push(durationText(r.endedAt - r.startedAt));
    if (r.notified) bits.push("te avisó");
    head.append(dot, status, make("span", "run-when", ` · ${bits.join(" · ")}`));
    li.append(head);

    if (r.summary) {
      const sum = make("p", "run-summary", r.summary);
      sum.title = r.summary;
      li.append(sum);
    } else if (r.status === "running") {
      li.append(make("p", "run-summary", r.actions.at(-1) ? `${r.actions.at(-1)}…` : "Empezando…"));
    }

    if (r.shots.length > 0) {
      const strip = make("div", "run-shots");
      const refs: ShotRef[] = r.shots.map((sh) => ({ taskId: t.id, runId: r.id, n: sh.n, label: sh.label, at: sh.at }));
      refs.forEach((ref, i) => {
        const btn = make("button", "run-shot interactive");
        btn.type = "button";
        btn.title = ref.label || "Ver captura";
        btn.setAttribute("aria-label", `Ver captura ${i + 1} de ${refs.length}${ref.label ? `: ${ref.label}` : ""}`);
        const img = make("img");
        img.alt = "";
        img.decoding = "async";
        btn.append(img);
        void this.shot(ref).then(
          (url) => {
            img.src = url;
            btn.classList.add("is-loaded");
          },
          () => btn.classList.add("is-broken"),
        );
        btn.addEventListener("click", () => this.openViewer(refs, i));
        strip.append(btn);
      });
      li.append(strip);
    }

    const foot = make("div", "run-foot");
    if (r.actions.length > 0) {
      const steps = make("details", "run-steps");
      const summary = make("summary", "interactive", r.actions.length === 1 ? "1 paso" : `${r.actions.length} pasos`);
      const ol = make("ol");
      for (const a of r.actions) ol.append(make("li", "", a));
      steps.append(summary, ol);
      foot.append(steps);
    }
    if (r.sessionId) {
      const id = r.sessionId;
      const link = make("button", "link-btn interactive", "Abrir conversación");
      link.type = "button";
      link.addEventListener("click", () => this.hooks.openSession(id));
      foot.append(link);
    }
    if (foot.childElementCount > 0) li.append(foot);
    return li;
  }

  private shot(ref: ShotRef): Promise<string> {
    const key = `${ref.taskId}/${ref.runId}/${ref.n}`;
    let p = this.shotCache.get(key);
    if (!p) {
      p = window.lemo.taskShot(ref.taskId, ref.runId, ref.n);
      p.catch(() => this.shotCache.delete(key));
      this.shotCache.set(key, p);
      while (this.shotCache.size > SHOT_CACHE_MAX) {
        const oldest = this.shotCache.keys().next().value;
        if (oldest === undefined) break;
        this.shotCache.delete(oldest);
      }
    }
    return p;
  }

  // ---------- Visor de capturas ----------

  private openViewer(shots: ShotRef[], index: number): void {
    this.closeViewer();
    const el = make("div", "shot-viewer interactive");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Captura de la ejecución");
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") this.closeViewer();
      else if (e.key === "ArrowLeft") this.stepViewer(-1);
      else if (e.key === "ArrowRight") this.stepViewer(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener("click", (e) => {
      if (e.target === el) this.closeViewer();
    });
    document.addEventListener("keydown", onKey, true);
    this.viewer = { el, shots, index, onKey };
    // Dentro de la tarjeta de Lemo (la ventana es transparente alrededor).
    (this.el.closest(".chat-panel") ?? document.body).append(el);
    this.paintViewer();
  }

  private stepViewer(delta: number): void {
    if (!this.viewer) return;
    const next = this.viewer.index + delta;
    if (next < 0 || next >= this.viewer.shots.length) return;
    this.viewer.index = next;
    this.paintViewer();
  }

  private paintViewer(): void {
    const v = this.viewer;
    if (!v) return;
    const ref = v.shots[v.index];
    if (!ref) return;
    const frame = make("div", "shot-frame");
    const img = make("img");
    img.alt = ref.label || "Captura";
    frame.append(img);
    void this.shot(ref).then(
      (url) => {
        if (this.viewer === v && v.shots[v.index] === ref) img.src = url;
      },
      () => frame.replaceChildren(make("p", "hint", "No se pudo cargar la captura.")),
    );
    const bar = make("div", "shot-bar");
    const prev = make("button", "btn btn-small btn-ghost interactive", "‹");
    prev.type = "button";
    prev.setAttribute("aria-label", "Anterior");
    prev.disabled = v.index === 0;
    prev.addEventListener("click", () => this.stepViewer(-1));
    const next = make("button", "btn btn-small btn-ghost interactive", "›");
    next.type = "button";
    next.setAttribute("aria-label", "Siguiente");
    next.disabled = v.index === v.shots.length - 1;
    next.addEventListener("click", () => this.stepViewer(1));
    const caption = make("p", "shot-caption");
    caption.append(
      make("span", "shot-label", ref.label || "Captura"),
      make("span", "shot-meta", ` · ${whenText(ref.at)} · ${v.index + 1}/${v.shots.length}`),
    );
    const close = make("button", "btn btn-small interactive", "Cerrar");
    close.type = "button";
    close.addEventListener("click", () => this.closeViewer());
    bar.append(prev, caption, next, close);
    v.el.replaceChildren(frame, bar);
    close.focus();
  }

  private closeViewer(): void {
    if (!this.viewer) return;
    document.removeEventListener("keydown", this.viewer.onKey, true);
    this.viewer.el.remove();
    this.viewer = null;
  }

  private async setEnabled(t: ScheduledTask, enabled: boolean): Promise<void> {
    await this.mutate(t.id, async () => {
      await window.lemo.updateTask(t.id, { enabled });
      this.setStatus(enabled ? `«${t.title}» activada.` : `«${t.title}» en pausa.`, false);
    });
  }

  private async setOwner(t: ScheduledTask, bot: string): Promise<void> {
    await this.mutate(t.id, async () => {
      await window.lemo.updateTask(t.id, { bot });
      this.setStatus(`«${t.title}» la hará ${knownBots().find((b) => b.id === bot)?.name ?? "Lemo"}, en una conversación nueva.`, false);
    });
  }

  private async runNow(t: ScheduledTask): Promise<void> {
    await this.mutate(t.id, async () => {
      await window.lemo.runTask(t.id);
      this.setStatus(`Ejecutando «${t.title}». Míralo en su historial.`, false);
      // Se despliega el historial para ver la ejecución en curso (con sus capturas al momento).
      this.openHistory.add(t.id);
      void this.loadRuns(t.id).finally(() => this.schedule());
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
      this.openHistory.delete(t.id);
      this.runs.delete(t.id);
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
