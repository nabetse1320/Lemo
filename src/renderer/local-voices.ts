import { localVoiceName, type CatalogVoice, type LocalVoice, type LocalVoicesState } from "../shared/local-voice";
import { remoteErrorText } from "./voice-local";

/** Ajustes > Voz > Voces de Lemo: descargar voces, importar las del usuario y borrarlas. */

const EMPTY: LocalVoicesState = { available: false, voices: [], catalog: [] };
/** Tras pulsar «Borrar», tiempo para confirmarlo. */
const CONFIRM_MS = 4000;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, label: string, onClick: () => void, className = "btn interactive"): HTMLButtonElement {
  const btn = make("button", className, text);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

const LANGUAGES = new Intl.DisplayNames(["es"], { type: "language", fallback: "none" });

/** «es-419» → «español latinoamericano»; si no se reconoce, el código tal cual. */
export function languageName(code: string): string {
  try {
    return LANGUAGES.of(code) ?? code;
  } catch {
    return code;
  }
}

const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`;

export interface LocalVoicesHooks {
  /** Cambiaron las voces instaladas. */
  onVoices(voices: readonly LocalVoice[]): void;
  /** Deja elegida esta voz en el formulario; con `test`, además la prueba. */
  onChoose(voiceName: string, test: boolean): void;
  /** Se borró una voz: si era la elegida, Lemo vuelve a la automática. */
  onRemoved(id: string): void;
}

export class LocalVoicesPanel {
  readonly el = make("section", "settings-section local-voices");
  private readonly list = make("div", "local-voice-list");
  /** Las que se pueden descargar: plegadas en cuanto ya hay alguna instalada. */
  private readonly more = make("details", "local-voices-more");
  private readonly moreTitle = make("summary", "interactive");
  private readonly moreList = make("div", "local-voice-list");
  private readonly importBtn = button("Importar voz…", "Importar una voz desde un archivo", () => void this.importVoice());
  private readonly status = make("p", "save-status");
  private state = EMPTY;
  private confirming = "";
  private confirmTimer?: ReturnType<typeof setTimeout>;
  private importing = false;

  constructor(private readonly hooks: LocalVoicesHooks) {
    this.status.setAttribute("aria-live", "polite");
    const head = make("div", "section-head");
    head.append(
      make("h3", "section-title", "Voces de Lemo"),
      make("p", "hint", "Suenan más naturales que las de Windows y funcionan en tu equipo, sin internet. Al descargar una queda elegida."),
    );
    this.el.setAttribute("aria-label", "Voces de Lemo");
    this.el.append(
      head,
      this.status,
      this.list,
      this.more,
      this.importBtn,
      make(
        "p",
        "hint",
        "Puedes importar cualquier voz en formato Piper: un archivo .onnx con su .onnx.json al lado. Usa solo voces que tengas permiso para usar.",
      ),
    );
    this.more.append(this.moreTitle, this.moreList);
    this.more.open = true;
    this.el.hidden = true;
    window.lemo.onLocalVoices((state) => this.apply(state));
    void this.refresh();
  }

  get voices(): readonly LocalVoice[] {
    return this.state.voices;
  }

  async refresh(): Promise<void> {
    const first = this.state === EMPTY;
    this.apply(await window.lemo.localVoices().catch(() => EMPTY));
    if (first && this.state.voices.length > 0) this.more.open = false;
  }

  private apply(state: LocalVoicesState): void {
    const before = JSON.stringify(this.state.voices);
    this.state = state;
    this.el.hidden = !state.available;
    this.render();
    if (JSON.stringify(state.voices) !== before) this.hooks.onVoices(state.voices);
  }

  private render(): void {
    // El avance llega varias veces por segundo: se conserva el foco del botón que lo tuviera.
    const focused = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? document.activeElement.ariaLabel : null;
    const pending = this.state.catalog.filter((c) => !c.installed);
    this.list.replaceChildren(...this.state.voices.map((v) => this.installedRow(v)));
    this.moreList.replaceChildren(...pending.map((c) => this.catalogRow(c)));
    this.moreTitle.textContent = `Voces para descargar (${pending.length})`;
    this.more.hidden = pending.length === 0;
    this.importBtn.disabled = this.importing;
    if (focused) [...this.el.querySelectorAll("button")].find((b) => b.ariaLabel === focused)?.focus();
  }

  private row(name: string, detail: string, ...buttons: HTMLElement[]): HTMLElement {
    const text = make("div", "local-voice-text");
    text.append(make("span", "local-voice-name", name), make("span", "local-voice-detail", detail));
    const row = make("div", "local-voice");
    const actions = make("div", "local-voice-actions");
    actions.append(...buttons);
    row.append(text, actions);
    return row;
  }

  private installedRow(v: LocalVoice): HTMLElement {
    const known = this.state.catalog.find((c) => c.id === v.id);
    const armed = this.confirming === v.id;
    const remove = button(armed ? "¿Borrar?" : "Borrar", armed ? `Confirmar: borrar ${v.name}` : `Borrar ${v.name}`, () => void this.remove(v), "link-btn danger interactive");
    remove.classList.toggle("armed", armed);
    const test = button("Probar", `Probar ${v.name}`, () => this.hooks.onChoose(localVoiceName(v.id), true), "link-btn interactive");
    const parts = [v.imported ? "Importada" : "Instalada", languageName(v.lang), megabytes(v.bytes)];
    if (v.speakers.length > 1) parts.push(`${v.speakers.length} voces`);
    if (known) parts.push(known.license);
    return this.row(v.name, parts.join(" · "), test, remove);
  }

  private catalogRow(c: CatalogVoice): HTMLElement {
    if (c.progress === null) {
      const size = megabytes(c.bytes);
      return this.row(c.name, `${c.detail} ${size} · Licencia ${c.license}.`, button("Descargar", `Descargar ${c.name}, ${size}`, () => void this.download(c)));
    }
    const percent = Math.round(c.progress * 100);
    const row = this.row(
      c.name,
      percent < 100 ? `Descargando… ${percent} %` : "Comprobando que funciona…",
      button("Cancelar", `Cancelar la descarga de ${c.name}`, () => window.lemo.cancelLocalVoiceDownload(c.id), "link-btn interactive"),
    );
    const fill = make("span", "progress-fill");
    fill.style.width = `${percent}%`;
    const bar = make("div", "progress");
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", `Descarga de ${c.name}`);
    bar.setAttribute("aria-valuenow", String(percent));
    bar.append(fill);
    row.append(bar);
    return row;
  }

  private setStatus(text: string, error = false): void {
    this.status.textContent = text;
    this.status.classList.toggle("error", error);
  }

  private async download(c: CatalogVoice): Promise<void> {
    this.setStatus("");
    try {
      await this.added(await window.lemo.downloadLocalVoice(c.id));
    } catch (err) {
      this.setStatus(remoteErrorText(err), true);
    }
  }

  private async importVoice(): Promise<void> {
    if (this.importing) return;
    this.importing = true;
    this.setStatus("Importando la voz…");
    this.render();
    try {
      const voice = await window.lemo.importLocalVoice();
      if (voice) await this.added(voice);
      else this.setStatus("");
    } catch (err) {
      this.setStatus(remoteErrorText(err), true);
    } finally {
      this.importing = false;
      this.render();
    }
  }

  private async added(voice: LocalVoice): Promise<void> {
    await this.refresh();
    this.hooks.onChoose(localVoiceName(voice.id), false);
    this.el.scrollIntoView({ block: "start" });
    this.setStatus(`${voice.name} está lista. Pruébala y pulsa Guardar para usarla.`);
  }

  private async remove(v: LocalVoice): Promise<void> {
    clearTimeout(this.confirmTimer);
    if (this.confirming !== v.id) {
      this.confirming = v.id;
      this.confirmTimer = setTimeout(() => {
        this.confirming = "";
        this.render();
      }, CONFIRM_MS);
      this.render();
      this.list.querySelector<HTMLButtonElement>(".armed")?.focus();
      return;
    }
    this.confirming = "";
    try {
      await window.lemo.removeLocalVoice(v.id);
      this.hooks.onRemoved(v.id);
      this.setStatus(`${v.name} se borró.`);
    } catch (err) {
      this.setStatus(remoteErrorText(err), true);
    }
    await this.refresh();
  }
}
