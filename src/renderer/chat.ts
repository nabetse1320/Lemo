import { renderMarkdown } from "./markdown";
import { SettingsPanel } from "./settings";
import { isProviderReady, shortProviderLabel } from "./providers";
import { getProvider } from "../shared/types";
import type { PublicSettings } from "../shared/types";
import { computePanelPlacement, getStage } from "./layout";
import type { Rect } from "./layout";

/** Panel de chat de Lemo: mensajes, entrada, estado, aprobaciones y ajustes. */

export interface ChatHooks {
  /** Rectángulo del personaje en coordenadas locales a la ventana (para colocar el panel). */
  getAnchor(): Rect;
  /** El campo de texto gana (true) o pierde (false) el foco. */
  onInputFocusChange(focused: boolean): void;
  /** El usuario envió un mensaje. */
  onSend(): void;
  /** El usuario pulsó detener. */
  onStop(): void;
  /** Se guardaron ajustes desde el panel. */
  onSettingsSaved(settings: PublicSettings): void;
}

const MAX_MESSAGES = 60;

const SEND_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 11.6 20.2 4 15 20.5l-3.6-6.7z" fill="currentColor"/></svg>';
const STOP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor"/></svg>';

const KEY_LABELS: Record<string, string> = {
  CommandOrControl: "Ctrl",
  CmdOrCtrl: "Ctrl",
  Control: "Ctrl",
  Ctrl: "Ctrl",
  Command: "Cmd",
  Cmd: "Cmd",
  Super: "Win",
  Meta: "Win",
  Alt: "Alt",
  Option: "Alt",
  Shift: "Shift",
  Space: "Espacio",
  Backspace: "Retroceso",
  Enter: "Intro",
  Tab: "Tab",
  Escape: "Esc",
  Delete: "Supr",
};

/** Formatea un acelerador de Electron para mostrarlo: "CommandOrControl+Shift+Space" -> "Ctrl+Shift+Espacio". */
export function formatAccelerator(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => {
      const key = part.trim();
      return KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
    })
    .join("+");
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(symbol: string, label: string): HTMLButtonElement {
  const btn = make("button", "icon-btn interactive", symbol);
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  return btn;
}

export class ChatPanel {
  readonly el: HTMLElement;
  private readonly hooks: ChatHooks;
  private readonly mainView: HTMLElement;
  private readonly list: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly spinner: HTMLElement;
  private readonly statusText: HTMLElement;
  private readonly approvalEl: HTMLElement;
  private readonly approvalText: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly subtitle: HTMLElement;
  private readonly settings: SettingsPanel;
  private busy = false;
  private settingsVisible = false;
  private statusMessage = "";
  private approvalId: string | null = null;
  /** Burbuja de Lemo que se está escribiendo en streaming. */
  private streamBody: HTMLElement | null = null;
  private streamText = "";
  /** Último valor de colocación aplicado, para no tocar el estilo sin cambios. */
  private lastPlacement = "";
  private frame = 0;

  constructor(parent: HTMLElement, hooks: ChatHooks) {
    this.hooks = hooks;
    this.el = make("section", "chat-panel interactive");
    this.el.setAttribute("aria-label", "Chat con Lemo");

    // Cabecera
    const header = make("header", "chat-header");
    const title = make("div", "chat-title");
    this.subtitle = make("span", "chat-sub");
    const heading = make("div", "chat-heading");
    heading.append(make("span", "chat-name", "Lemo"), this.subtitle);
    title.append(make("span", "status-dot"), heading);
    const actions = make("div", "chat-actions");
    const resetBtn = iconButton("⟲", "Nueva conversación");
    const settingsBtn = iconButton("⚙", "Ajustes");
    const hideBtn = iconButton("⌄", "Esconder a Lemo");
    actions.append(resetBtn, settingsBtn, hideBtn);
    header.append(title, actions);

    // Vista principal de chat
    this.mainView = make("div", "chat-main");
    this.list = make("div", "messages");
    this.list.setAttribute("role", "log");
    this.list.setAttribute("aria-live", "polite");

    this.statusEl = make("div", "status-line");
    this.spinner = make("span", "spinner");
    this.spinner.setAttribute("aria-hidden", "true");
    this.statusText = make("span", "status-text");
    this.statusEl.append(this.spinner, this.statusText);
    // Oculta desde el inicio: solo se muestra mientras Lemo trabaja o hay un mensaje de estado.
    this.statusEl.hidden = true;
    this.spinner.hidden = true;

    this.approvalEl = make("div", "approval");
    this.approvalEl.hidden = true;
    this.approvalText = make("p", "approval-text");
    const approvalActions = make("div", "approval-actions");
    const denyBtn = make("button", "btn btn-ghost interactive", "No");
    denyBtn.type = "button";
    const allowBtn = make("button", "btn btn-primary interactive", "Permitir");
    allowBtn.type = "button";
    approvalActions.append(denyBtn, allowBtn);
    this.approvalEl.append(this.approvalText, approvalActions);

    const row = make("div", "input-row");
    this.input = make("textarea", "input interactive");
    this.input.rows = 1;
    this.input.placeholder = "Pídele algo a Lemo…";
    this.input.setAttribute("aria-label", "Mensaje para Lemo");
    this.sendBtn = make("button", "send-btn interactive");
    this.sendBtn.type = "button";
    this.sendBtn.title = "Enviar";
    this.sendBtn.setAttribute("aria-label", "Enviar");
    this.sendBtn.innerHTML = SEND_ICON;
    this.stopBtn = make("button", "stop-btn interactive");
    this.stopBtn.type = "button";
    this.stopBtn.title = "Detener";
    this.stopBtn.setAttribute("aria-label", "Detener");
    this.stopBtn.innerHTML = STOP_ICON;
    this.stopBtn.hidden = true;
    row.append(this.input, this.sendBtn, this.stopBtn);

    this.mainView.append(this.list, this.statusEl, this.approvalEl, row);

    this.settings = new SettingsPanel({
      onClose: () => this.hideSettings(),
      onSaved: (s) => {
        this.updateActive(s);
        this.hooks.onSettingsSaved(s);
      },
    });

    this.el.append(header, this.mainView, this.settings.el);
    parent.appendChild(this.el);

    // Si el contenido cambia de tamaño (mensajes nuevos, ajustes), recoloca el panel.
    new ResizeObserver(() => this.scheduleUpdate()).observe(this.el);

    // Eventos
    resetBtn.addEventListener("click", () => window.lemo.newConversation());
    settingsBtn.addEventListener("click", () => this.showSettings());
    hideBtn.addEventListener("click", () => window.lemo.requestHide());
    this.sendBtn.addEventListener("click", () => this.send());
    this.stopBtn.addEventListener("click", () => this.stop());
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.send();
      }
    });
    this.input.addEventListener("input", () => this.autoGrow());
    this.input.addEventListener("focus", () => this.hooks.onInputFocusChange(true));
    this.input.addEventListener("blur", () => this.hooks.onInputFocusChange(false));
    allowBtn.addEventListener("click", () => this.respond(true));
    denyBtn.addEventListener("click", () => this.respond(false));
    document.addEventListener("keydown", (e) => this.onEscape(e));
  }

  // ---------- Apertura / cierre ----------

  isOpen(): boolean {
    return this.el.classList.contains("open");
  }

  open(focus = true): void {
    this.el.classList.add("open");
    this.updatePlacement();
    if (focus) this.focusInput();
  }

  /**
   * Coloca el panel junto al personaje: arriba o abajo según el espacio disponible, alineado
   * con el lado del personaje más cercano al centro del área, con la cola apuntando a Lemo.
   * Llamar al abrir, al mover el personaje o al cambiar el área (usar scheduleUpdate en bucles).
   */
  updatePlacement(): void {
    const el = this.el;
    const anchor = this.hooks.getAnchor();
    const area = getStage();

    // Altura natural (sin el tope de max-height) para decidir el lado.
    const previousMaxHeight = el.style.maxHeight;
    el.style.maxHeight = "none";
    const contentHeight = el.offsetHeight;
    const panelWidth = el.offsetWidth;
    el.style.maxHeight = previousMaxHeight;

    const p = computePanelPlacement(anchor, area, panelWidth, contentHeight);
    const key = `${p.left}|${p.top}|${p.maxHeight}|${p.below}|${p.tailX}`;
    if (key === this.lastPlacement) return;
    this.lastPlacement = key;

    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
    el.style.setProperty("--tail-x", `${p.tailX}px`);
    el.classList.toggle("below", p.below);
  }

  /** Programa una colocación en el siguiente frame (una como mucho por frame). */
  scheduleUpdate(): void {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.updatePlacement();
    });
  }

  close(): void {
    this.el.classList.remove("open");
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.el.contains(active)) active.blur();
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  focusInput(): void {
    if (!this.settingsVisible) this.input.focus({ preventScroll: true });
  }

  private ensureOpen(focus: boolean): void {
    if (!this.isOpen()) this.open(focus);
  }

  // ---------- Estado ----------

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.el.classList.toggle("busy", busy);
    this.sendBtn.hidden = busy;
    this.stopBtn.hidden = !busy;
    this.refreshStatus();
  }

  /** Texto de la línea de estado (null = limpiar). */
  setStatus(text: string | null): void {
    this.statusMessage = text ?? "";
    this.statusText.textContent = this.statusMessage;
    this.refreshStatus();
  }

  private refreshStatus(): void {
    this.statusEl.hidden = !this.busy && this.statusMessage === "";
    this.spinner.hidden = !this.busy;
  }

  // ---------- Mensajes ----------

  /** Añade un fragmento de la respuesta en curso. */
  appendDelta(text: string): void {
    this.ensureOpen(false);
    if (!this.streamBody) {
      this.streamBody = this.appendMessage("lemo");
      this.streamBody.classList.add("streaming");
      this.streamText = "";
    }
    this.streamText += text;
    this.streamBody.textContent = this.streamText;
    this.scrollToEnd();
  }

  /** Cierra la respuesta: muestra el texto final con formato. */
  finishMessage(text: string): void {
    if (this.streamBody) {
      this.streamBody.classList.remove("streaming");
      this.streamBody.replaceChildren(renderMarkdown(text));
    } else if (text.trim() !== "") {
      this.appendMessage("lemo").replaceChildren(renderMarkdown(text));
    }
    this.streamBody = null;
    this.streamText = "";
    this.scrollToEnd();
  }

  showError(message: string): void {
    this.ensureOpen(false);
    this.streamBody = null;
    this.streamText = "";
    this.appendMessage("error").textContent = message;
    this.setBusy(false);
    this.setStatus(null);
  }

  /** Muestra una nota de reinicio y limpia la conversación. */
  reset(reason: string): void {
    this.streamBody = null;
    this.streamText = "";
    this.hideApproval();
    this.list.replaceChildren(make("div", "msg-note", reason));
    this.setBusy(false);
    this.setStatus(null);
  }

  /** Muestra el proveedor y modelo activos bajo el nombre de Lemo. */
  updateActive(s: PublicSettings): void {
    const info = getProvider(s.provider);
    const model = s.providers[s.provider].model.trim();
    const name = shortProviderLabel(info);
    const text = model ? `${name} · ${model}` : name;
    this.subtitle.textContent = text;
    this.subtitle.title = text;
  }

  showWelcome(s: PublicSettings): void {
    const info = getProvider(s.provider);
    const cfg = s.providers[s.provider];
    let text = `¡Hola! Soy Lemo 🍋 Pídeme lo que necesites: puedo ver tu pantalla y ayudarte a hacer cosas en el computador. Escóndeme o llámame con ${formatAccelerator(s.hotkey)}.`;
    if (!isProviderReady(info, s.auth[s.provider], cfg)) {
      text +=
        info.id === "anthropic"
          ? "\n\nPara empezar, abre Ajustes (⚙) y pega tu clave de API de Anthropic (o usa `ant auth login`)."
          : "\n\nPara empezar, abre Ajustes (⚙), elige tu proveedor de IA y conéctate o pega tu clave.";
    }
    if (!cfg.vision) {
      text += "\n\nCon este modelo no puedo ver tu pantalla.";
    }
    this.appendMessage("lemo").replaceChildren(renderMarkdown(text));
    this.scrollToEnd();
    this.updateActive(s);
  }

  /** Muestra la tarjeta de aprobación para controlar mouse y teclado. */
  showApproval(id: string, summary: string): void {
    this.hideSettings();
    this.approvalId = id;
    this.approvalText.textContent = summary;
    this.approvalEl.hidden = false;
    this.ensureOpen(false);
    this.scrollToEnd();
  }

  private hideApproval(): void {
    this.approvalId = null;
    this.approvalEl.hidden = true;
  }

  private respond(approved: boolean): void {
    if (this.approvalId === null) return;
    window.lemo.respondApproval(this.approvalId, approved);
    this.hideApproval();
  }

  // ---------- Ajustes ----------

  showSettings(): void {
    this.ensureOpen(false);
    this.settingsVisible = true;
    this.mainView.hidden = true;
    void this.settings.show();
  }

  hideSettings(): void {
    if (!this.settingsVisible) return;
    this.settingsVisible = false;
    this.settings.hide();
    this.mainView.hidden = false;
    this.scrollToEnd();
  }

  // ---------- Internos ----------

  private send(): void {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.appendMessage("user").textContent = text;
    this.input.value = "";
    this.autoGrow();
    this.setBusy(true);
    this.setStatus(null);
    window.lemo.sendMessage(text);
    this.hooks.onSend();
  }

  private stop(): void {
    window.lemo.stop();
    this.streamBody = null;
    this.streamText = "";
    this.setBusy(false);
    this.setStatus(null);
    this.hooks.onStop();
  }

  private onEscape(e: KeyboardEvent): void {
    if (e.key !== "Escape" || !this.isOpen()) return;
    if (this.settingsVisible) this.hideSettings();
    else if (this.busy) this.stop();
    else this.close();
  }

  private appendMessage(kind: "user" | "lemo" | "error"): HTMLElement {
    const msg = make("div", `msg msg-${kind}`);
    const body = make("div", "msg-body");
    msg.appendChild(body);
    this.list.appendChild(msg);
    this.trimMessages();
    this.scrollToEnd();
    return body;
  }

  /** Mantiene como máximo MAX_MESSAGES elementos quitando los más antiguos. */
  private trimMessages(): void {
    while (this.list.children.length > MAX_MESSAGES) {
      const oldest = this.list.firstElementChild;
      if (!oldest) break;
      if (this.streamBody && oldest.contains(this.streamBody)) this.streamBody = null;
      oldest.remove();
    }
  }

  private scrollToEnd(): void {
    this.list.scrollTop = this.list.scrollHeight;
  }

  private autoGrow(): void {
    const ta = this.input;
    const cs = getComputedStyle(ta);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const padding = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const max = lineHeight * 5 + padding;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
    ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
  }
}
