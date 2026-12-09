import { MODELS } from "../shared/types";
import type { Effort, PublicSettings, Settings } from "../shared/types";

/** Vista de ajustes dentro del panel de chat. */

export interface SettingsHooks {
  /** El usuario pulsó "Volver". */
  onClose(): void;
  /** Se guardaron los ajustes. */
  onSaved(settings: PublicSettings): void;
}

const EFFORTS: ReadonlyArray<{ value: Effort; label: string }> = [
  { value: "low", label: "Bajo" },
  { value: "medium", label: "Medio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Muy alto" },
  { value: "max", label: "Máximo" },
];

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

function field(label: string, control: HTMLElement): HTMLDivElement {
  const wrap = make("div", "field");
  const text = make("label", "field-label", label);
  if (control.id) text.htmlFor = control.id;
  wrap.append(text, control);
  return wrap;
}

function toEffort(value: string): Effort {
  return EFFORTS.find((e) => e.value === value)?.value ?? "medium";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class SettingsPanel {
  readonly el: HTMLElement;
  private readonly hooks: SettingsHooks;
  private readonly keyInput: HTMLInputElement;
  private readonly clearKeyBtn: HTMLButtonElement;
  private readonly modelSelect: HTMLSelectElement;
  private readonly effortSelect: HTMLSelectElement;
  private readonly hotkeyInput: HTMLInputElement;
  private readonly stopHotkeyInput: HTMLInputElement;
  private readonly idleInput: HTMLInputElement;
  private readonly voiceInput: HTMLInputElement;
  private readonly approvalInput: HTMLInputElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly statusEl: HTMLElement;
  private hasKey = false;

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

    // Clave de API
    this.keyInput = textInput("lemo-key", "password");
    this.keyInput.placeholder = "sk-ant-…";
    this.clearKeyBtn = make("button", "link-btn interactive", "Borrar clave");
    this.clearKeyBtn.type = "button";
    this.clearKeyBtn.addEventListener("click", () => void this.clearKey());
    const keyHint = make("p", "hint", "Se guarda cifrada en este equipo. Consíguela en console.anthropic.com.");
    const keyRow = make("div", "hint-row");
    keyRow.append(keyHint, this.clearKeyBtn);
    const keyField = field("Clave de API de Anthropic", this.keyInput);
    keyField.append(keyRow);

    // Modelo
    this.modelSelect = document.createElement("select");
    this.modelSelect.id = "lemo-model";
    for (const m of MODELS) this.modelSelect.add(new Option(m.label, m.id));

    // Esfuerzo
    this.effortSelect = document.createElement("select");
    this.effortSelect.id = "lemo-effort";
    for (const e of EFFORTS) this.effortSelect.add(new Option(e.label, e.value));

    // Atajos
    this.hotkeyInput = textInput("lemo-hotkey", "text");
    this.hotkeyInput.placeholder = "CommandOrControl+Shift+Space";
    this.stopHotkeyInput = textInput("lemo-stop-hotkey", "text");
    this.stopHotkeyInput.placeholder = "CommandOrControl+Shift+Backspace";

    // Inactividad
    this.idleInput = textInput("lemo-idle", "number");
    this.idleInput.min = "0";
    this.idleInput.max = "1440";
    this.idleInput.step = "1";

    // Casillas
    this.voiceInput = document.createElement("input");
    this.voiceInput.id = "lemo-voice";
    this.approvalInput = document.createElement("input");
    this.approvalInput.id = "lemo-approval";
    const voiceRow = checkbox(this.voiceInput, "Leer respuestas en voz alta");
    const approvalRow = checkbox(this.approvalInput, "Pedir permiso antes de usar mouse y teclado");

    const footer = make("div", "settings-footer");
    this.statusEl = make("span", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");
    this.saveBtn = make("button", "btn btn-primary", "Guardar");
    this.saveBtn.type = "submit";
    footer.append(this.statusEl, this.saveBtn);

    form.append(
      keyField,
      field("Modelo", this.modelSelect),
      field("Esfuerzo", this.effortSelect),
      field("Atajo para mostrar/esconder", this.hotkeyInput),
      field("Atajo para detener", this.stopHotkeyInput),
      field("Esconderse tras (minutos, 0 = nunca)", this.idleInput),
      voiceRow,
      approvalRow,
      footer,
    );

    this.el.append(header, form);
  }

  /** Muestra la vista y carga los ajustes actuales. */
  async show(): Promise<void> {
    this.el.hidden = false;
    this.setStatus("", false);
    try {
      this.fill(await window.lemo.getSettings());
    } catch (err) {
      this.setStatus(`No se pudieron cargar los ajustes: ${errorText(err)}`, true);
    }
  }

  hide(): void {
    this.el.hidden = true;
  }

  private fill(s: PublicSettings): void {
    this.hasKey = s.hasApiKey;
    this.keyInput.placeholder = s.hasApiKey ? "•••••• guardada" : "sk-ant-…";
    this.clearKeyBtn.disabled = !s.hasApiKey;
    this.modelSelect.value = s.model;
    this.effortSelect.value = s.effort;
    this.hotkeyInput.value = s.hotkey;
    this.stopHotkeyInput.value = s.stopHotkey;
    this.idleInput.value = String(s.idleMinutes);
    this.voiceInput.checked = s.voice;
    this.approvalInput.checked = s.requireApproval;
  }

  private async save(): Promise<void> {
    const hotkey = this.hotkeyInput.value.trim();
    const stopHotkey = this.stopHotkeyInput.value.trim();
    if (!hotkey || !stopHotkey) {
      this.setStatus("Los atajos no pueden estar vacíos.", true);
      return;
    }
    const patch: Partial<Settings> = {
      model: this.modelSelect.value,
      effort: toEffort(this.effortSelect.value),
      hotkey,
      stopHotkey,
      idleMinutes: Math.max(0, Math.round(Number(this.idleInput.value) || 0)),
      voice: this.voiceInput.checked,
      requireApproval: this.approvalInput.checked,
    };
    const key = this.keyInput.value.trim();
    // Si el campo está vacío se conserva la clave actual.
    if (key) patch.apiKey = key;
    await this.persist(patch, "Guardado ✓");
  }

  private async clearKey(): Promise<void> {
    await this.persist({ apiKey: "" }, "Clave borrada.");
  }

  private async persist(patch: Partial<Settings>, okMessage: string): Promise<void> {
    this.saveBtn.disabled = true;
    this.clearKeyBtn.disabled = true;
    try {
      const saved = await window.lemo.saveSettings(patch);
      this.keyInput.value = "";
      this.fill(saved);
      this.setStatus(okMessage, false);
      this.hooks.onSaved(saved);
    } catch (err) {
      this.setStatus(`No se pudo guardar: ${errorText(err)}`, true);
    } finally {
      this.saveBtn.disabled = false;
      this.clearKeyBtn.disabled = !this.hasKey;
    }
  }

  private setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }
}
