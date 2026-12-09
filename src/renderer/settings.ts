import { PROVIDERS, defaultProviderConfigs, getProvider } from "../shared/types";
import type {
  Effort,
  ModelInfo,
  ProviderAuthState,
  ProviderConfig,
  ProviderId,
  ProviderInfo,
  PublicSettings,
  SettingsPatch,
} from "../shared/types";
import { isProviderReady } from "./providers";

/** Vista de ajustes dentro del panel de chat. */

export interface SettingsHooks {
  /** El usuario pulsó "Volver". */
  onClose(): void;
  /** Se guardaron ajustes o cambió el estado de acceso (OAuth, claves). */
  onSaved(settings: PublicSettings): void;
}

const EFFORTS: ReadonlyArray<{ value: Effort; label: string }> = [
  { value: "low", label: "Bajo" },
  { value: "medium", label: "Medio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Muy alto" },
  { value: "max", label: "Máximo" },
];

const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
const CHATGPT_NOTICE_KEY = "lemo.chatgptNoticeShown";

/** Proveedores que dejan elegir la URL de la API. */
function hasBaseUrlField(id: ProviderId): boolean {
  return id === "ollama" || id === "custom";
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function textInput(id: string, type: "text" | "password" | "number"): HTMLInputElement {
  const input = document.createElement("input");
  input.id = id;
  input.type = type;
  input.autocomplete = "off";
  input.spellcheck = false;
  return input;
}

function checkbox(input: HTMLInputElement, text: string): HTMLLabelElement {
  input.type = "checkbox";
  const label = make("label", "check");
  label.append(input, make("span", "", text));
  return label;
}

function field(label: string, forId: string, ...content: Node[]): HTMLDivElement {
  const wrap = make("div", "field");
  const text = make("label", "field-label", label);
  text.htmlFor = forId;
  wrap.append(text, ...content);
  return wrap;
}

function section(title: string, ...children: Node[]): HTMLElement {
  const sec = make("section", "settings-section");
  sec.append(make("h3", "section-title", title), ...children);
  return sec;
}

function block(children: Node[]): HTMLDivElement {
  const wrap = make("div", "auth-block");
  wrap.append(...children);
  return wrap;
}

function toEffort(value: string): Effort {
  return EFFORTS.find((e) => e.value === value)?.value ?? "medium";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function copyConfigs(src: Readonly<Record<ProviderId, ProviderConfig>>): Record<ProviderId, ProviderConfig> {
  const out = defaultProviderConfigs();
  for (const p of PROVIDERS) out[p.id] = { ...src[p.id] };
  return out;
}

export class SettingsPanel {
  readonly el: HTMLElement;
  private readonly hooks: SettingsHooks;

  // Estado
  private state: PublicSettings | null = null;
  private selected: ProviderId = "anthropic";
  /** Valores de modelo/URL/visión por proveedor, tal como se ven en el formulario. */
  private drafts: Record<ProviderId, ProviderConfig> = defaultProviderConfigs();
  private readonly modelCache = new Map<ProviderId, ModelInfo[]>();
  private authBusy = false;
  private oauthProvider: ProviderId | null = null;
  /** Sube en cada inicio o cancelación de OAuth para descartar respuestas viejas. */
  private oauthSeq = 0;
  private noticeEl: HTMLElement | null = null;

  // Proveedor y su tarjeta
  private readonly providerSelect: HTMLSelectElement;
  private readonly card: HTMLDivElement;
  private readonly keyInput: HTMLInputElement;
  private readonly baseUrlInput: HTMLInputElement;
  private readonly baseUrlField: HTMLDivElement;
  private readonly modelInput: HTMLInputElement;
  private readonly modelList: HTMLDataListElement;
  private readonly loadModelsBtn: HTMLButtonElement;
  private readonly modelStatusEl: HTMLElement;
  private readonly modelField: HTMLDivElement;
  private readonly visionInput: HTMLInputElement;
  private readonly visionField: HTMLDivElement;
  private readonly effortSelect: HTMLSelectElement;
  private readonly effortField: HTMLDivElement;
  private readonly cardStatusEl: HTMLElement;

  // General
  private readonly hotkeyInput: HTMLInputElement;
  private readonly stopHotkeyInput: HTMLInputElement;
  private readonly idleInput: HTMLInputElement;
  private readonly voiceInput: HTMLInputElement;
  private readonly approvalInput: HTMLInputElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly statusEl: HTMLElement;

  constructor(hooks: SettingsHooks) {
    this.hooks = hooks;
    this.el = make("div", "settings-view");
    this.el.hidden = true;

    const header = make("div", "settings-header");
    const back = make("button", "link-btn interactive", "← Volver");
    back.type = "button";
    back.setAttribute("aria-label", "Volver al chat");
    back.addEventListener("click", () => this.hooks.onClose());
    header.append(back, make("span", "settings-title", "Ajustes"));

    const form = make("form", "settings-form interactive");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.save();
    });

    // Proveedor
    this.providerSelect = document.createElement("select");
    this.providerSelect.id = "lemo-provider";
    for (const p of PROVIDERS) this.providerSelect.add(new Option(p.label, p.id));
    this.providerSelect.addEventListener("change", () => this.onProviderSelect());

    this.card = make("div", "provider-card");
    this.card.setAttribute("role", "group");

    this.keyInput = textInput("lemo-key", "password");

    this.baseUrlInput = textInput("lemo-base-url", "text");
    this.baseUrlInput.spellcheck = false;
    this.baseUrlField = field("URL de la API", this.baseUrlInput.id, this.baseUrlInput);

    this.modelInput = textInput("lemo-model", "text");
    this.modelInput.placeholder = "Elige o escribe un modelo";
    this.modelInput.setAttribute("list", "lemo-model-list");
    this.modelInput.addEventListener("input", () => this.syncVisionFromModel());
    this.modelList = document.createElement("datalist");
    this.modelList.id = "lemo-model-list";
    this.loadModelsBtn = make("button", "btn interactive", "Cargar modelos");
    this.loadModelsBtn.type = "button";
    this.loadModelsBtn.addEventListener("click", () => void this.loadModels());
    const modelRow = make("div", "model-row");
    modelRow.append(this.modelInput, this.loadModelsBtn);
    this.modelStatusEl = make("p", "save-status");
    this.modelStatusEl.setAttribute("aria-live", "polite");
    this.modelField = field("Modelo", this.modelInput.id, modelRow, this.modelList, this.modelStatusEl);

    // Visión
    this.visionInput = document.createElement("input");
    this.visionInput.id = "lemo-vision";
    const visionCheck = checkbox(this.visionInput, "Puede ver la pantalla");
    const visionHelp = make(
      "p",
      "hint",
      "Actívalo solo si el modelo acepta imágenes; si no, Lemo solo conversará.",
    );
    this.visionField = make("div", "field");
    this.visionField.append(visionCheck, visionHelp);

    // Esfuerzo
    this.effortSelect = document.createElement("select");
    this.effortSelect.id = "lemo-effort";
    for (const e of EFFORTS) this.effortSelect.add(new Option(e.label, e.value));
    this.effortField = field("Esfuerzo", this.effortSelect.id, this.effortSelect);

    this.cardStatusEl = make("p", "save-status");
    this.cardStatusEl.setAttribute("aria-live", "polite");

    // General
    this.hotkeyInput = textInput("lemo-hotkey", "text");
    this.hotkeyInput.placeholder = "CommandOrControl+Shift+Space";
    this.stopHotkeyInput = textInput("lemo-stop-hotkey", "text");
    this.stopHotkeyInput.placeholder = "CommandOrControl+Shift+Backspace";
    this.idleInput = textInput("lemo-idle", "number");
    this.idleInput.min = "0";
    this.idleInput.max = "1440";
    this.idleInput.step = "1";
    this.voiceInput = document.createElement("input");
    this.voiceInput.id = "lemo-voice";
    this.approvalInput = document.createElement("input");
    this.approvalInput.id = "lemo-approval";
    const voiceRow = checkbox(this.voiceInput, "Leer respuestas en voz alta");
    const approvalRow = checkbox(this.approvalInput, "Pedir permiso antes de usar mouse y teclado");

    const aiSection = section(
      "Proveedor de IA",
      field("Proveedor", this.providerSelect.id, this.providerSelect),
      this.card,
    );
    const generalSection = section(
      "General",
      field("Atajo para mostrar/esconder", this.hotkeyInput.id, this.hotkeyInput),
      field("Atajo para detener", this.stopHotkeyInput.id, this.stopHotkeyInput),
      field("Esconderse tras (minutos, 0 = nunca)", this.idleInput.id, this.idleInput),
      voiceRow,
      approvalRow,
    );

    const footer = make("div", "settings-footer");
    this.statusEl = make("span", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");
    this.saveBtn = make("button", "btn btn-primary", "Guardar");
    this.saveBtn.type = "submit";
    footer.append(this.statusEl, this.saveBtn);

    form.append(aiSection, generalSection, footer);
    this.el.append(header, form);
  }

  /** Muestra la vista y carga los ajustes actuales. */
  async show(): Promise<void> {
    this.el.hidden = false;
    this.setStatus("", false);
    this.modelCache.clear();
    try {
      this.fill(await window.lemo.getSettings());
      this.autoLoadModels();
    } catch (err) {
      this.setStatus(`No se pudieron cargar los ajustes: ${errorText(err)}`, true);
    }
  }

  hide(): void {
    this.el.hidden = true;
  }

  // ---------- Carga y render ----------

  private fill(s: PublicSettings): void {
    this.state = s;
    this.drafts = copyConfigs(s.providers);
    this.selected = s.provider;
    this.providerSelect.value = s.provider;
    this.effortSelect.value = s.effort;
    this.hotkeyInput.value = s.hotkey;
    this.stopHotkeyInput.value = s.stopHotkey;
    this.idleInput.value = String(s.idleMinutes);
    this.voiceInput.checked = s.voice;
    this.approvalInput.checked = s.requireApproval;
    this.keyInput.value = "";
    this.setCardStatus("", false);
    this.loadControls();
    this.renderCard();
  }

  /** Vuelca el borrador del proveedor seleccionado en los controles de modelo, URL y visión. */
  private loadControls(): void {
    const cfg = this.drafts[this.selected];
    this.baseUrlInput.value = cfg.baseUrl;
    this.baseUrlInput.placeholder =
      this.selected === "ollama" ? "http://localhost:11434/v1" : "https://…/v1";
    this.modelInput.value = cfg.model;
    this.visionInput.checked = cfg.vision;
    this.loadModelsBtn.disabled = false;
    this.fillModelList(this.modelCache.get(this.selected) ?? []);
    this.setModelStatus("", false);
  }

  /** Guarda en el borrador lo que hay en los controles (antes de cambiar o guardar). */
  private captureCurrent(): void {
    const info = getProvider(this.selected);
    this.drafts[this.selected] = {
      model: this.modelInput.value.trim(),
      baseUrl: this.baseUrlInput.value.trim(),
      vision: info.id === "anthropic" ? true : this.visionInput.checked,
    };
  }

  /** Reconstruye el contenido de la tarjeta del proveedor seleccionado. */
  private renderCard(): void {
    const s = this.state;
    if (!s) return;
    const info = getProvider(this.selected);
    const auth = s.auth[this.selected];
    const locked = this.authBusy || this.oauthProvider !== null;
    this.card.setAttribute("aria-label", info.label);

    const nodes: Node[] = [];
    if (info.note) nodes.push(make("p", "hint provider-note", info.note));

    for (const method of info.auth) {
      if (method === "oauth") {
        nodes.push(info.id === "chatgpt" ? this.chatgptBlock(auth, locked) : this.openrouterBlock(info, auth, locked));
      } else if (method === "apikey" && !info.auth.includes("oauth")) {
        nodes.push(this.keyBlock(info, auth, locked));
      }
    }

    if (hasBaseUrlField(info.id)) nodes.push(this.baseUrlField);
    nodes.push(this.modelField);
    if (info.id !== "anthropic") nodes.push(this.visionField);
    if (info.effortStyle !== "none") nodes.push(this.effortField);
    nodes.push(this.cardStatusEl);
    this.card.replaceChildren(...nodes);
  }

  private keyBlock(info: ProviderInfo, auth: ProviderAuthState, locked: boolean): HTMLDivElement {
    this.keyInput.placeholder = auth.hasKey ? "•••••• guardada" : (info.keyPlaceholder ?? "Clave de API");
    const label = info.id === "custom" ? "Clave de API (opcional)" : "Clave de API";
    const keyField = field(label, this.keyInput.id, this.keyInput);
    const hint = make(
      "p",
      "hint",
      auth.hasKey ? "Guardada cifrada en este equipo." : "Se guarda cifrada en este equipo.",
    );
    const actions = make("div", "auth-actions");
    actions.append(this.actionButton("Guardar clave", "btn btn-primary", locked, () => void this.saveKey()));
    const keyUrl = info.keyUrl;
    if (keyUrl) {
      actions.append(
        this.actionButton("Conseguir una clave", "link-btn", false, () => window.lemo.openExternal(keyUrl)),
      );
    }
    if (auth.hasKey) {
      actions.append(this.actionButton("Borrar clave", "link-btn", locked, () => void this.clearKey()));
    }
    return block([keyField, hint, actions]);
  }

  private chatgptBlock(auth: ProviderAuthState, locked: boolean): HTMLDivElement {
    if (this.oauthProvider === "chatgpt") return block([this.waitingRow()]);

    if (!auth.connected) {
      return block([
        this.actionButton("Continuar con ChatGPT", "btn-pill", locked, () => void this.startOAuthFlow("chatgpt")),
      ]);
    }

    const children: Node[] = [make("p", "auth-line", auth.account ? `Conectado como ${auth.account}` : "Conectado")];
    if (auth.planUsage !== false) {
      children.push(make("span", "badge", "Usando tu plan de ChatGPT"));
    }
    const actions = make("div", "auth-actions");
    actions.append(
      this.actionButton("Gestionar uso", "link-btn", false, () => window.lemo.openExternal(CHATGPT_USAGE_URL)),
      this.actionButton("Cerrar sesión", "link-btn", locked, () =>
        void this.runAuth(() => window.lemo.logout("chatgpt"), "Sesión cerrada."),
      ),
    );
    children.push(actions);
    if (auth.planUsage === false) {
      children.push(make("p", "warn", "Tu cuenta no concedió el uso del plan; vuelve a conectarte."));
      children.push(
        this.actionButton("Volver a conectarse", "btn-pill", locked, () => void this.startOAuthFlow("chatgpt")),
      );
    }
    return block(children);
  }

  private openrouterBlock(info: ProviderInfo, auth: ProviderAuthState, locked: boolean): HTMLDivElement {
    if (auth.hasKey && auth.keyFromOAuth) {
      return block([
        make("p", "auth-line", "Conectado con tu cuenta de OpenRouter ✓"),
        this.actionButton("Desconectar", "link-btn", locked, () =>
          void this.runAuth(() => window.lemo.logout("openrouter"), "Desconectado."),
        ),
      ]);
    }
    const children: Node[] = [];
    if (this.oauthProvider === "openrouter") {
      children.push(this.waitingRow());
    } else {
      children.push(
        this.actionButton("Conectar con OpenRouter", "btn", locked, () => void this.startOAuthFlow("openrouter")),
      );
    }
    children.push(make("p", "hint", "o pega una clave:"), this.keyBlock(info, auth, locked));
    return block(children);
  }

  private waitingRow(): HTMLDivElement {
    const row = make("div", "auth-actions");
    const status = make("span", "auth-line", "Esperando al navegador…");
    status.setAttribute("role", "status");
    row.append(status, this.actionButton("Cancelar", "link-btn", false, () => this.cancelOAuth()));
    return row;
  }

  private actionButton(text: string, className: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
    const btn = make("button", `${className} interactive`, text);
    btn.type = "button";
    btn.disabled = disabled;
    btn.addEventListener("click", onClick);
    return btn;
  }

  private fillModelList(models: readonly ModelInfo[]): void {
    this.modelList.replaceChildren(...models.map((m) => new Option(m.label, m.id)));
  }

  // ---------- Proveedor ----------

  private onProviderSelect(): void {
    const next = PROVIDERS.find((p) => p.id === this.providerSelect.value);
    if (!next || !this.state || next.id === this.selected) return;
    this.captureCurrent();
    this.selected = next.id;
    this.keyInput.value = "";
    this.setCardStatus("", false);
    this.loadControls();
    this.renderCard();
    this.autoLoadModels();
  }

  /** Carga los modelos al abrir la tarjeta, si el proveedor ya tiene acceso y no están en caché. */
  private autoLoadModels(): void {
    const s = this.state;
    if (!s || this.modelCache.has(this.selected)) return;
    const info = getProvider(this.selected);
    if (isProviderReady(info, s.auth[this.selected], this.drafts[this.selected])) void this.loadModels();
  }

  private async loadModels(): Promise<void> {
    const provider = this.selected;
    this.loadModelsBtn.disabled = true;
    this.setModelStatus("Cargando…", false);
    try {
      const models = await window.lemo.listModels(provider);
      this.modelCache.set(provider, models);
      if (provider === this.selected) {
        this.fillModelList(models);
        this.setModelStatus(
          models.length > 0 ? `${models.length} modelos disponibles.` : "El proveedor no devolvió modelos.",
          false,
        );
      }
    } catch (err) {
      if (provider === this.selected) this.setModelStatus(errorText(err), true);
    } finally {
      if (provider === this.selected) this.loadModelsBtn.disabled = false;
    }
  }

  /** Si el modelo elegido se conoce y se sabe si ve imágenes, ajusta la casilla de visión. */
  private syncVisionFromModel(): void {
    const id = this.modelInput.value.trim();
    const found = (this.modelCache.get(this.selected) ?? []).find((m) => m.id === id);
    if (found?.vision !== undefined) this.visionInput.checked = found.vision;
  }

  // ---------- Acciones de acceso (actúan al momento) ----------

  private async saveKey(): Promise<void> {
    const value = this.keyInput.value.trim();
    if (!value) {
      this.setCardStatus("Escribe la clave antes de guardarla.", true);
      return;
    }
    const provider = this.selected;
    const ok = await this.runAuth(() => window.lemo.setApiKey(provider, value), "Clave guardada ✓");
    if (ok) this.keyInput.value = "";
  }

  private async clearKey(): Promise<void> {
    const provider = this.selected;
    await this.runAuth(() => window.lemo.setApiKey(provider, ""), "Clave borrada.");
  }

  private startOAuthFlow(provider: ProviderId): void {
    const seq = ++this.oauthSeq;
    this.oauthProvider = provider;
    this.setCardStatus("", false);
    this.renderCard();
    void this.awaitOAuth(provider, seq);
  }

  private async awaitOAuth(provider: ProviderId, seq: number): Promise<void> {
    try {
      const s = await window.lemo.startOAuth(provider);
      if (seq !== this.oauthSeq) return;
      this.oauthProvider = null;
      this.applyState(s);
      if (provider === "chatgpt" && s.auth.chatgpt.connected) this.showChatgptNotice();
    } catch (err) {
      if (seq !== this.oauthSeq) return;
      this.oauthProvider = null;
      this.setCardStatus(errorText(err), true);
    }
    this.renderCard();
  }

  private cancelOAuth(): void {
    this.oauthSeq += 1;
    this.oauthProvider = null;
    window.lemo.cancelOAuth();
    this.renderCard();
  }

  /** Ejecuta una acción de acceso mostrando el estado de carga. Devuelve true si tuvo éxito. */
  private async runAuth(action: () => Promise<PublicSettings>, okText: string): Promise<boolean> {
    this.authBusy = true;
    this.setCardStatus("", false);
    this.renderCard();
    let ok = false;
    try {
      this.applyState(await action());
      this.setCardStatus(okText, false);
      ok = true;
    } catch (err) {
      this.setCardStatus(errorText(err), true);
    } finally {
      this.authBusy = false;
      this.renderCard();
    }
    return ok;
  }

  /** Acepta el estado devuelto por main (sin secretos) sin tocar lo que el usuario está editando. */
  private applyState(s: PublicSettings): void {
    this.state = s;
    this.hooks.onSaved(s);
  }

  /** Aviso único tras la primera conexión con ChatGPT. */
  private showChatgptNotice(): void {
    if (this.noticeEl) return;
    try {
      if (localStorage.getItem(CHATGPT_NOTICE_KEY) === "1") return;
      localStorage.setItem(CHATGPT_NOTICE_KEY, "1");
    } catch {
      // Sin almacenamiento disponible: el aviso se muestra en esta sesión.
    }
    const overlay = make("div", "notice-overlay");
    const card = make("div", "notice-card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-labelledby", "lemo-notice-text");
    const text = make(
      "p",
      "notice-text",
      "Estás usando tu plan de ChatGPT. El uso de Lemo cuenta para los límites de tu plan.",
    );
    text.id = "lemo-notice-text";
    const ok = this.actionButton("Entendido", "btn btn-primary", false, () => this.dismissNotice());
    card.append(text, ok);
    overlay.append(card);
    this.el.append(overlay);
    this.noticeEl = overlay;
    ok.focus();
  }

  private dismissNotice(): void {
    this.noticeEl?.remove();
    this.noticeEl = null;
  }

  // ---------- Guardar ----------

  private async save(): Promise<void> {
    const s = this.state;
    if (!s) return;
    const hotkey = this.hotkeyInput.value.trim();
    const stopHotkey = this.stopHotkeyInput.value.trim();
    if (!hotkey || !stopHotkey) {
      this.setStatus("Los atajos no pueden estar vacíos.", true);
      return;
    }
    this.captureCurrent();
    const info = getProvider(this.selected);
    const cfg = this.drafts[this.selected];
    if (!cfg.model) {
      this.setStatus("Elige o escribe un modelo.", true);
      return;
    }
    if (hasBaseUrlField(info.id) && !/^https?:\/\//i.test(cfg.baseUrl)) {
      this.setStatus("La URL de la API debe empezar por http:// o https://", true);
      return;
    }

    // Se envía el proveedor seleccionado y los que el usuario cambió en esta sesión.
    const providers: Partial<Record<ProviderId, ProviderConfig>> = {};
    for (const p of PROVIDERS) {
      const d = this.drafts[p.id];
      const o = s.providers[p.id];
      const changed = d.model !== o.model || d.baseUrl !== o.baseUrl || d.vision !== o.vision;
      if (p.id === this.selected || changed) providers[p.id] = { ...d };
    }

    const patch: SettingsPatch = {
      provider: this.selected,
      providers,
      effort: toEffort(this.effortSelect.value),
      hotkey,
      stopHotkey,
      idleMinutes: Math.max(0, Math.round(Number(this.idleInput.value) || 0)),
      voice: this.voiceInput.checked,
      requireApproval: this.approvalInput.checked,
    };
    await this.persist(patch, "Guardado ✓");
  }

  private async persist(patch: SettingsPatch, okMessage: string): Promise<void> {
    this.saveBtn.disabled = true;
    try {
      const saved = await window.lemo.saveSettings(patch);
      this.fill(saved);
      this.setStatus(okMessage, false);
      this.hooks.onSaved(saved);
    } catch (err) {
      this.setStatus(`No se pudo guardar: ${errorText(err)}`, true);
    } finally {
      this.saveBtn.disabled = false;
    }
  }

  // ---------- Mensajes ----------

  private setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }

  private setCardStatus(text: string, isError: boolean): void {
    this.cardStatusEl.textContent = text;
    this.cardStatusEl.classList.toggle("error", isError);
  }

  private setModelStatus(text: string, isError: boolean): void {
    this.modelStatusEl.textContent = text;
    this.modelStatusEl.classList.toggle("error", isError);
  }
}
