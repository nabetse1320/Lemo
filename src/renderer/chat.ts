import { SecureFormPanel, type SecureFormCard } from "./secure-form";
import { streamingText } from "../shared/widgets";
import { renderMarkdown } from "./markdown";
import { ATTACH_ICON, AttachmentTray, sentAttachmentsRow } from "./attachments";
import { CAMERA_ICON, CameraView } from "./camera";
import { SettingsPanel, type SettingsTab } from "./settings";
import { SessionsPanel } from "./sessions";
import { isProviderReady, shortProviderLabel } from "./providers";
import { getProvider, SESSION_PREVIEW_MESSAGES } from "../shared/types";
import type { CameraRequest, CameraResult, ContextUsage, PublicSettings, ScreenTarget, Session, SharedFile, UpdateStatus } from "../shared/types";
import { computePanelPlacement, getLayout } from "./layout";
import { CHAT_SIZE_LIMITS } from "../shared/types";
import { LiquidLens, shapeOf } from "./liquid";
import { ContextMeter } from "./context-meter";
import type { NoticeAction, VoiceUi } from "./dictation";
import type { CallUi } from "./call";

/** Panel de chat de Lemo: mensajes, entrada, estado, aprobaciones, voz (dictado y llamada) y ajustes. */

export interface ChatHooks {
  /** El campo de texto gana (true) o pierde (false) el foco. */
  onInputFocusChange(focused: boolean): void;
  /** El usuario envió un mensaje. */
  onSend(): void;
  /** El usuario pulsó detener. */
  onStop(): void;
  /** Se guardaron ajustes desde el panel. */
  onSettingsSaved(settings: PublicSettings): void;
  /** El usuario pulsó el micrófono: empieza o termina el dictado. */
  onDictateToggle(): void;
  /** El usuario pulsó el teléfono: llama a Lemo o cuelga. */
  onCallToggle(): void;
  onCallInterrupt(): void;
  onCallHangUp(): void;
  /** Escape con el dictado o la llamada activos. */
  onVoiceCancel(): void;
  /** Lectura en voz alta: «Saltar» pasa al siguiente mensaje (o calla si no hay más). */
  onSkipSpeech(): void;
  /** «Silenciar»: deja de leer y apaga la lectura de respuestas. */
  onMuteSpeech(): void;
  /** Botón de la cabecera: silencia a Lemo (no lee las respuestas) o vuelve a activar la lectura. */
  onToggleVoice(on: boolean): void;
  /** La ventana de chat se cierra o se esconde. */
  onClosed(): void;
  /** Se abren ajustes o conversaciones guardadas: el dictado y la llamada se detienen. */
  onOverlayOpen(): void;
  /** El usuario pulsó "Nueva conversación". */
  onNewConversation(): void;
  /** El usuario respondió a una aprobación de control del equipo. */
  onApprovalAnswered(): void;
}

const MAX_MESSAGES = SESSION_PREVIEW_MESSAGES;
/** Principio del error de main cuando no hay TigerVNC (ver NO_VIEWER_MESSAGE en main/vnc.ts). */
const NO_VIEWER_START = "No encuentro TigerVNC";
const DEFAULT_PLACEHOLDER = "Pídele algo a Lemo…";

const SEND_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 11.6 20.2 4 15 20.5l-3.6-6.7z" fill="currentColor"/></svg>';
const STOP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor"/></svg>';
const MONITOR_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 20h6M12 16.5V20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const MIC_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const PHONE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 4h3.1l1.6 4.3-2.1 1.4a11 11 0 0 0 6.5 6.5l1.4-2.1 4.3 1.6v3.1a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 3.2 6.2 2 2 0 0 1 5.2 4z"/></svg>';
// Iconos de la cabecera: trazo de 2 px en 24×24, del mismo estilo que el monitor y el teléfono.
const VOICE_ON_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18.3 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
const VOICE_OFF_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
const LIST_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="0.6" fill="currentColor"/><circle cx="4.5" cy="12" r="0.6" fill="currentColor"/><circle cx="4.5" cy="18" r="0.6" fill="currentColor"/></svg>';
const NEW_CHAT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.6 3.4a2 2 0 0 1 2.9 2.9L12 14.8l-3.6.8.8-3.6z"/></svg>';
const SETTINGS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg>';
const HIDE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const UPDATE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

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


/** Un permiso pendiente tal como llega en approval_request. */
export interface ApprovalCard {
  id: string;
  summary: string;
  kind?: "handoff";
  choices?: string[];
  source?: "host";
  sessionTitle?: string;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(symbol: string, label: string): HTMLButtonElement {
  const btn = make("button", "icon-btn interactive");
  if (symbol.startsWith("<svg")) btn.innerHTML = symbol;
  else btn.textContent = symbol;
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  return btn;
}

/** Tamaño en español: 512 B, 1,5 KB, 3 MB, 2 GB. */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value < 10 ? 1 : 0;
  const formatted = new Intl.NumberFormat("es", { maximumFractionDigits: digits }).format(value);
  return `${formatted} ${units[unit]}`;
}

/** Icono de documento (SVG creado con DOM, sin innerHTML). */
function fileIcon(): HTMLElement {
  const NS = "http://www.w3.org/2000/svg";
  const wrap = make("span", "file-card-icon");
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5");
  svg.append(path);
  wrap.append(svg);
  return wrap;
}

/** Quita el prefijo que añade Electron a los errores de invoke. */
function cleanErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const text = raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "").trim();
  return text || "No se pudo completar la acción.";
}

export class ChatPanel implements VoiceUi, CallUi {
  readonly el: HTMLElement;
  readonly tail: HTMLElement;
  private readonly hooks: ChatHooks;
  private readonly mainView: HTMLElement;
  private readonly list: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly spinner: HTMLElement;
  private readonly statusText: HTMLElement;
  private readonly choicesEl = make("div", "decision-options interactive");
  private readonly approvalEl: HTMLElement;
  /** Formularios seguros abiertos (los valores no salen de sus campos salvo al enviar). */
  private readonly secureForms: SecureFormPanel;
  private readonly approvalControlBtn: HTMLButtonElement;
  private readonly approvalSource: HTMLElement;
  private readonly approvalSourceText: HTMLElement;
  private readonly approvalMore: HTMLElement;
  private readonly approvalDenyBtn: HTMLButtonElement;
  private readonly approvalAllowBtn: HTMLButtonElement;
  private readonly approvalText: HTMLElement;
  /** Detalles de la aprobación (líneas 2 y siguientes del resumen): comando, rutas… */
  private readonly approvalDetail: HTMLPreElement;
  private readonly input: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly micBtn: HTMLButtonElement;
  /** Clip para adjuntar archivos y la bandeja con los pendientes de enviar. */
  private readonly attachBtn: HTMLButtonElement;
  private readonly tray: AttachmentTray;
  /** Menú del clip: adjuntar archivos o sacar una foto con la cámara. */
  private readonly attachMenu: HTMLElement;
  private readonly content: HTMLElement;
  /** Vista previa de la cámara (foto del usuario o Lemo mirando). */
  private readonly camera: CameraView;
  /** Anillo de contexto ocupado y su desglose. */
  private readonly context: ContextMeter;
  private readonly callBtn: HTMLButtonElement;
  /** «Tomar el control del portátil»: solo visible con un host emparejado. */
  private readonly desktopBtn: HTMLButtonElement;
  /** Solo visible cuando hay una versión nueva de Lemo. */
  private readonly updateBtn: HTMLButtonElement;
  private readonly callBar: HTMLElement;
  /** Barra mientras Lemo lee una respuesta en voz alta (fuera de las llamadas). */
  private readonly speechBar: HTMLElement;
  private readonly speechText: HTMLElement;
  private readonly callStatusEl: HTMLElement;
  private readonly callMeterFill: HTMLElement;
  private readonly callInterruptBtn: HTMLButtonElement;
  private readonly subtitle: HTMLElement;
  /** Silenciar / activar la lectura de respuestas (siempre visible en la cabecera). */
  private readonly voiceBtn: HTMLButtonElement;
  private voiceOn = false;
  /** Vista previa fijada encima de la conversación (fuera del historial). */
  private readonly screenPreview: HTMLElement;
  private readonly screenCaption: HTMLElement;
  private readonly screenThumb: HTMLButtonElement;
  private readonly screenImg: HTMLImageElement;
  /** El usuario la cerró: no vuelve a aparecer hasta la próxima conversación. */
  private screenDismissed = false;
  /** Pantalla de la conversación en curso (null hasta el primer aviso). */
  private screenTarget: ScreenTarget | null = null;
  private readonly settings: SettingsPanel;
  private readonly sessions: SessionsPanel;
  private busy = false;
  /** Tus mensajes escritos mientras Lemo trabaja que aún no le llegaron (id → burbuja). */
  private readonly pending = new Map<string, HTMLElement>();
  private dictating = false;
  private callActive = false;
  /** Se está cerrando el chat (los avisos no deben reabrirlo). */
  private closing = false;
  private settingsVisible = false;
  private sessionsVisible = false;
  private statusMessage = "";
  private approvalId: string | null = null;
  /**
   * Permisos pendientes en orden de llegada (este PC y el portátil pueden pedir a la vez): se muestra
   * el primero y, al responderlo, el siguiente.
   */
  private approvalQueue: ApprovalCard[] = [];
  /** Burbuja de Lemo que se está escribiendo en streaming. */
  private streamBody: HTMLElement | null = null;
  private streamText = "";
  /** Último valor de colocación aplicado, para no tocar el estilo sin cambios. */
  private lastPlacement = "";
  /** La conversación sigue al último mensaje mientras el usuario no suba a leer mensajes anteriores. */
  private stickToBottom = true;
  /** Hasta cuándo un desplazamiento cuenta como hecho por el usuario (rueda, teclado, táctil). */
  private userScrollUntil = 0;
  /** El usuario arrastra la barra de desplazamiento o el contenido con el puntero. */
  private pointerScrolling = false;
  private frame = 0;

  constructor(parent: HTMLElement, hooks: ChatHooks) {
    this.hooks = hooks;
    this.el = make("section", "chat-panel interactive");
    this.el.setAttribute("aria-label", "Chat con Lemo");
    this.tail = make("span", "chat-tail");
    this.tail.setAttribute("aria-hidden", "true");

    // Cabecera
    const header = make("header", "chat-header");
    const title = make("div", "chat-title");
    this.subtitle = make("span", "chat-sub");
    const heading = make("div", "chat-heading");
    heading.append(make("span", "chat-name", "Lemo"), this.subtitle);
    // Si el proveedor y el modelo no caben, al pasar el ratón se ven completos en una etiqueta.
    this.subtitle.addEventListener("mouseenter", () => {
      heading.classList.toggle("show-full", this.subtitle.scrollWidth > this.subtitle.clientWidth + 1);
    });
    this.subtitle.addEventListener("mouseleave", () => heading.classList.remove("show-full"));
    title.append(make("span", "status-dot"), heading);
    const actions = make("div", "chat-actions");
    const sessionsBtn = iconButton(LIST_ICON, "Conversaciones");
    const resetBtn = iconButton(NEW_CHAT_ICON, "Nueva conversación");
    this.callBtn = iconButton("", "Llamar a Lemo");
    this.callBtn.innerHTML = PHONE_ICON;
    this.desktopBtn = iconButton("", "Tomar el control del portátil");
    this.desktopBtn.innerHTML = MONITOR_ICON;
    this.desktopBtn.hidden = true;
    this.updateBtn = iconButton(UPDATE_ICON, "Actualizar Lemo");
    this.updateBtn.classList.add("update-btn");
    this.updateBtn.hidden = true;
    this.voiceBtn = iconButton(VOICE_OFF_ICON, "Activar la lectura en voz alta");
    this.voiceBtn.classList.add("voice-btn");
    this.voiceBtn.addEventListener("click", () => this.hooks.onToggleVoice(!this.voiceOn));
    const settingsBtn = iconButton(SETTINGS_ICON, "Ajustes");
    const hideBtn = iconButton(HIDE_ICON, "Esconder a Lemo");
    actions.append(this.updateBtn, sessionsBtn, resetBtn, this.voiceBtn, this.callBtn, this.desktopBtn, settingsBtn, hideBtn);
    header.append(title, actions);

    // Vista principal de chat
    this.mainView = make("div", "chat-main");
    this.list = make("div", "messages");
    this.list.setAttribute("role", "log");
    this.list.setAttribute("aria-live", "polite");

    // Barra de la llamada: estado, nivel del micrófono, Interrumpir (solo mientras habla) y Colgar.
    this.callBar = make("div", "call-bar interactive");
    this.callBar.setAttribute("role", "status");
    this.callBar.hidden = true;
    const callDot = make("span", "call-dot");
    callDot.setAttribute("aria-hidden", "true");
    this.callStatusEl = make("span", "call-status", "Te escucho…");
    const meter = make("span", "level-meter");
    meter.setAttribute("aria-hidden", "true");
    this.callMeterFill = make("span", "level-fill");
    meter.append(this.callMeterFill);
    this.callInterruptBtn = make("button", "btn interactive call-interrupt", "Interrumpir");
    this.callInterruptBtn.type = "button";
    this.callInterruptBtn.hidden = true;
    const callHangBtn = make("button", "btn interactive call-hangup", "Colgar");
    callHangBtn.type = "button";
    this.callBar.append(callDot, this.callStatusEl, meter, this.callInterruptBtn, callHangBtn);
    callHangBtn.addEventListener("click", () => this.hooks.onCallHangUp());
    this.callInterruptBtn.addEventListener("click", () => this.hooks.onCallInterrupt());
    this.callBtn.addEventListener("click", () => this.hooks.onCallToggle());
    this.desktopBtn.addEventListener("click", () => void this.openHostDesktop());
    this.updateBtn.addEventListener("click", () => void this.installUpdate());

    this.speechBar = make("div", "speech-bar interactive");
    this.speechBar.setAttribute("role", "status");
    this.speechBar.hidden = true;
    this.speechText = make("span", "speech-text", "Lemo está leyendo");
    const skipBtn = make("button", "btn interactive speech-btn", "Saltar");
    skipBtn.type = "button";
    skipBtn.title = "Pasar al siguiente mensaje";
    const muteBtn = make("button", "btn interactive speech-btn", "Silenciar");
    muteBtn.type = "button";
    muteBtn.title = "Dejar de leer en voz alta (se vuelve a activar en Ajustes)";
    this.speechBar.append(this.speechText, skipBtn, muteBtn);
    skipBtn.addEventListener("click", () => this.hooks.onSkipSpeech());
    muteBtn.addEventListener("click", () => this.hooks.onMuteSpeech());

    this.statusEl = make("div", "status-line");
    this.spinner = make("span", "spinner");
    this.spinner.setAttribute("aria-hidden", "true");
    this.statusText = make("span", "status-text");
    this.statusEl.append(this.spinner, this.statusText);
    // Oculta desde el inicio: solo se muestra mientras Lemo trabaja o hay un mensaje de estado.
    this.statusEl.hidden = true;
    this.spinner.hidden = true;

    this.secureForms = new SecureFormPanel({
      submit: (id, values) => window.lemo.submitSecureForm(id, values),
      onShow: () => {
        this.closeOverlays();
        this.ensureOpen(false);
        this.scrollToEnd();
      },
    });

    this.approvalEl = make("div", "approval");
    this.approvalEl.hidden = true;
    this.approvalText = make("p", "approval-text");
    this.approvalDetail = make("pre", "approval-detail interactive");
    this.approvalDetail.hidden = true;
    const approvalActions = make("div", "approval-actions");
    // «Tomar el control» solo en las peticiones de ayuda (handoff): iniciar sesión, captchas…
    this.approvalControlBtn = make("button", "btn btn-ghost approval-control interactive", "Tomar el control");
    this.approvalControlBtn.type = "button";
    this.approvalControlBtn.title = "Abre el escritorio del portátil en TigerVNC";
    this.approvalControlBtn.hidden = true;
    this.approvalControlBtn.addEventListener("click", () => void this.openHostDesktop());
    const denyBtn = make("button", "btn btn-ghost interactive", "No");
    denyBtn.type = "button";
    const allowBtn = make("button", "btn btn-primary interactive", "Permitir");
    allowBtn.type = "button";
    this.approvalDenyBtn = denyBtn;
    this.approvalAllowBtn = allowBtn;
    approvalActions.append(this.approvalControlBtn, denyBtn, allowBtn);
    // Origen (solo si lo pide el portátil) y cuántos más esperan.
    const approvalHead = make("div", "approval-head");
    this.approvalSource = make("span", "approval-source");
    this.approvalSource.hidden = true;
    const sourceDot = make("span", "approval-source-dot");
    sourceDot.setAttribute("aria-hidden", "true");
    this.approvalSourceText = make("span", "approval-source-text");
    this.approvalSource.append(sourceDot, this.approvalSourceText);
    this.approvalMore = make("span", "approval-more");
    this.approvalMore.hidden = true;
    approvalHead.append(this.approvalSource, this.approvalMore);
    this.approvalEl.append(approvalHead, this.approvalText, this.approvalDetail, this.choicesEl, approvalActions);

    const row = make("div", "input-row");
    this.input = make("textarea", "input interactive");
    this.input.rows = 1;
    this.input.placeholder = DEFAULT_PLACEHOLDER;
    this.input.setAttribute("aria-label", "Mensaje para Lemo");
    this.micBtn = make("button", "mic-btn interactive");
    this.micBtn.type = "button";
    this.micBtn.title = "Dictar";
    this.micBtn.setAttribute("aria-label", "Dictar");
    this.micBtn.setAttribute("aria-pressed", "false");
    this.micBtn.innerHTML = MIC_ICON;
    this.micBtn.addEventListener("click", () => this.hooks.onDictateToggle());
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
    this.tray = new AttachmentTray(() => {
      this.refreshSendButton();
      this.scheduleUpdate();
    });
    this.attachBtn = make("button", "mic-btn attach-btn interactive");
    this.attachBtn.type = "button";
    this.attachBtn.title = "Adjuntar archivos o sacar una foto";
    this.attachBtn.setAttribute("aria-label", "Adjuntar archivos o sacar una foto");
    this.attachBtn.setAttribute("aria-haspopup", "menu");
    this.attachBtn.setAttribute("aria-expanded", "false");
    this.attachBtn.innerHTML = ATTACH_ICON;
    this.attachBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleAttachMenu();
    });
    // Menú del clip: archivos (también se pueden arrastrar o pegar) o foto con la cámara.
    this.attachMenu = make("div", "attach-menu interactive");
    this.attachMenu.hidden = true;
    this.attachMenu.setAttribute("role", "menu");
    const menuItem = (icon: string, label: string, hint: string, run: () => void): HTMLButtonElement => {
      const item = make("button", "attach-menu-item interactive");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      const iconEl = make("span", "attach-menu-icon");
      iconEl.innerHTML = icon;
      const text = make("span", "attach-menu-text");
      text.append(make("span", "attach-menu-label", label), make("span", "attach-menu-hint", hint));
      item.append(iconEl, text);
      item.addEventListener("click", () => {
        this.toggleAttachMenu(false);
        run();
      });
      return item;
    };
    this.attachMenu.append(
      menuItem(ATTACH_ICON, "Adjuntar archivos", "O arrástralos o pégalos aquí", () => this.tray.openPicker()),
      menuItem(CAMERA_ICON, "Sacar una foto", "Con la cámara, para mandársela a Lemo", () => void this.takePhoto()),
    );
    this.attachMenu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.toggleAttachMenu(false);
        this.attachBtn.focus();
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (this.attachMenu.hidden) return;
      const t = e.target as Node | null;
      if (t && (this.attachMenu.contains(t) || this.attachBtn.contains(t))) return;
      this.toggleAttachMenu(false);
    });
    this.camera = new CameraView(() => {
      this.mainView.classList.toggle("is-camera", this.camera.isOpen);
      this.scheduleUpdate();
    });
    this.context = new ContextMeter(
      () => this.scheduleUpdate(),
      async (tokens) => {
        const saved = await window.lemo.saveSettings({ contextLimit: tokens });
        this.updateActive(saved);
        this.hooks.onSettingsSaved(saved);
      },
    );
    row.append(this.input, this.context.button, this.attachBtn, this.micBtn, this.sendBtn, this.stopBtn);
    // Cristal líquido: la caja (con el micrófono) y el botón de enviar o detener son una sola gota
    // que dobla los mensajes que pasan por debajo.
    new LiquidLens(
      row,
      () => {
        const field = shapeOf(this.input, row);
        const mic = shapeOf(this.micBtn, row);
        const pill = { x: field.x - 2, y: Math.min(field.y, mic.y) - 2, w: mic.x + mic.w - field.x + 6, h: Math.max(field.h, mic.h) + 4, r: 20 };
        const btn = this.stopBtn.hidden ? this.sendBtn : this.stopBtn;
        return [pill, shapeOf(btn, row, 4)];
      },
      { depth: 9, bevel: 12, blur: 7, smooth: 14 },
    );

    // Pantalla que controla Lemo: una tira de una línea fijada arriba (miniatura, nombre y «Ver en
    // grande»). La imagen grande va en su propia ventana para no quitarle sitio al chat ni a los permisos.
    this.screenPreview = make("div", "screen-preview interactive");
    this.screenPreview.hidden = true;
    this.screenThumb = make("button", "screen-preview-thumb interactive");
    this.screenThumb.type = "button";
    this.screenThumb.title = "Ver en grande";
    this.screenImg = make("img", "screen-preview-img");
    this.screenImg.alt = "";
    this.screenThumb.append(this.screenImg);
    const screenText = make("div", "screen-preview-text");
    this.screenCaption = make("span", "screen-preview-caption", "Pantalla");
    const screenLive = make("span", "screen-preview-live");
    const screenDot = make("span", "screen-preview-dot");
    screenDot.setAttribute("aria-hidden", "true");
    screenLive.append(screenDot, make("span", "screen-preview-live-on", "En directo"), make("span", "screen-preview-live-off", "Última imagen"));
    screenText.append(this.screenCaption, screenLive);
    const screenOpen = make("button", "btn btn-small interactive", "Ver en grande");
    screenOpen.type = "button";
    const screenClose = iconButton(CLOSE_ICON, "Ocultar la pantalla");
    screenClose.classList.add("screen-preview-close");
    this.screenPreview.append(this.screenThumb, screenText, screenOpen, screenClose);
    screenClose.addEventListener("click", () => this.hideScreenPreview());
    this.screenThumb.addEventListener("click", () => window.lemo.openScreenViewer());
    screenOpen.addEventListener("click", () => window.lemo.openScreenViewer());

    this.content = make("div", "chat-content");
    this.content.append(
      this.callBar,
      this.screenPreview,
      this.list,
      this.camera.el,
      this.speechBar,
      this.statusEl,
      this.approvalEl,
      this.secureForms.el,
      this.context.panel,
    );
    this.mainView.append(this.content, this.tray.el, this.attachMenu, row);

    // Arrastrar archivos al chat o pegarlos en la caja los adjunta. Fuera del chat, soltar un archivo
    // no hace nada (Electron abriría el archivo en la ventana).
    document.addEventListener("dragover", (e) => e.preventDefault());
    document.addEventListener("drop", (e) => e.preventDefault());
    this.mainView.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      this.mainView.classList.add("is-dropping");
    });
    this.mainView.addEventListener("dragleave", (e) => {
      if (e.target === this.mainView) this.mainView.classList.remove("is-dropping");
    });
    this.mainView.addEventListener("drop", (e) => {
      e.preventDefault();
      this.mainView.classList.remove("is-dropping");
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) this.tray.add(files);
    });
    this.input.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      this.tray.add(files);
    });

    this.settings = new SettingsPanel({
      onClose: () => this.hideSettings(),
      onSaved: (s) => {
        this.updateActive(s);
        this.hooks.onSettingsSaved(s);
      },
      onOpenSession: (id) => this.openSessionById(id),
    });

    this.sessions = new SessionsPanel({
      onClose: () => this.hideSessions(),
      onOpen: (s) => this.loadSession(s),
      onNew: () => {
        this.hideSessions();
        window.lemo.newConversation();
      },
    });

    this.el.append(header, this.mainView, this.settings.el, this.sessions.el, this.tail, ...this.resizeHandles());
    parent.appendChild(this.el);

    // Si el contenido cambia de tamaño (mensajes nuevos, ajustes), recoloca el panel.
    new ResizeObserver(() => this.scheduleUpdate()).observe(this.el);

    // Pegado al final: tras cualquier cambio de tamaño de la lista (panel recolocado, línea de
    // estado, barra de llamada, entrada que crece) o de su contenido (texto en streaming), vuelve al
    // último mensaje. Solo el usuario lo despega: el evento "scroll" llega un fotograma tarde y, si
    // entre medias cambió el tamaño, parecería que subió a leer aunque no tocara nada.
    const markUserScroll = (): void => {
      this.userScrollUntil = performance.now() + 500;
    };
    this.list.addEventListener("wheel", markUserScroll, { passive: true });
    this.list.addEventListener("touchmove", markUserScroll, { passive: true });
    this.list.addEventListener("keydown", (e) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) markUserScroll();
    });
    this.list.addEventListener("pointerdown", () => {
      this.pointerScrolling = true;
    });
    window.addEventListener("pointerup", () => {
      this.pointerScrolling = false;
    });
    window.addEventListener("pointercancel", () => {
      this.pointerScrolling = false;
    });
    this.list.addEventListener(
      "scroll",
      () => {
        const gap = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight;
        if (gap < 32) this.stickToBottom = true;
        else if (this.pointerScrolling || performance.now() < this.userScrollUntil) this.stickToBottom = false;
      },
      { passive: true },
    );
    new ResizeObserver(() => this.keepAtEnd()).observe(this.list);
    new MutationObserver(() => this.keepAtEnd()).observe(this.list, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    // Eventos
    sessionsBtn.addEventListener("click", () => this.toggleSessions());
    resetBtn.addEventListener("click", () => {
      this.hooks.onNewConversation();
      window.lemo.newConversation();
    });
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
    this.input.addEventListener("input", () => {
      this.autoGrow();
      this.refreshSendButton();
    });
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
    // Al desplegar el chat se muestra siempre el último mensaje.
    this.scrollToEnd();
    requestAnimationFrame(() => this.keepAtEnd());
    if (focus) this.focusInput();
  }

  /**
   * Coloca el panel junto al personaje según la última colocación de main (arriba o abajo, a la
   * izquierda o a la derecha del personaje), con la cola apuntando a Lemo.
   * Llamar al abrir, al recibir un evento "layout" o al cambiar el contenido (usar scheduleUpdate).
   */
  updatePlacement(): void {
    const layout = getLayout();
    // Sin colocación de main todavía: el evento "layout" volverá a pedir la colocación.
    if (!layout) return;
    const el = this.el;

    // Tamaño del chat de Ajustes (ver WindowLayout.panelWidth/panelHeight); antes de medir, porque
    // el ancho cambia el alto del contenido.
    el.style.setProperty("--panel-width", `${layout.panelWidth}px`);
    el.style.setProperty("--panel-height", `${layout.panelHeight}px`);

    // Altura natural (sin el tope de max-height) para ajustar el tope al espacio disponible.
    const previousMaxHeight = el.style.maxHeight;
    const contentScroll = this.content.scrollTop;
    const messageScroll = this.list.scrollTop;
    el.style.maxHeight = "none";
    // Al arrastrar un tirador, el panel ocupa todo el alto máximo (.resizing).
    const contentHeight = el.classList.contains("resizing") ? Number.POSITIVE_INFINITY : el.offsetHeight;

    const p = computePanelPlacement(layout, contentHeight);
    const key = `${p.left}|${p.top}|${p.maxHeight}|${p.below}|${p.tailX}|${layout.panelWidth}|${layout.panelHeight}`;
    if (key === this.lastPlacement) {
      el.style.maxHeight = previousMaxHeight;
    } else {
      this.lastPlacement = key;
      el.style.left = `${p.left}px`;
      el.style.top = `${p.top}px`;
      el.style.maxHeight = `${p.maxHeight}px`;
      el.style.setProperty("--chat-max-height", `${p.maxHeight}px`);
      el.style.setProperty("--tail-x", `${p.tailX}px`);
      el.classList.toggle("below", p.below);
    }
    el.classList.toggle("align-left", layout.alignLeft);
    // La medición sin tope puede dejar el scroll a cero al ampliar temporalmente el panel.
    this.content.scrollTop = contentScroll;
    this.list.scrollTop = messageScroll;
  }

  /** Programa una colocación en el siguiente frame (una como mucho por frame). */
  /**
   * Tiradores para cambiar el tamaño arrastrando: la esquina libre (la más lejos del personaje) y
   * sus dos bordes. Los bordes que tocan al personaje no se mueven. Mientras se arrastra, el panel
   * ocupa todo su alto (.resizing) para que se vea el tamaño que se elige; main lo guarda al soltar.
   */
  private resizeHandles(): HTMLElement[] {
    const handles = (["corner", "x", "y"] as const).map((axis) => {
      const handle = make("div", `chat-resize chat-resize-${axis} interactive`);
      handle.setAttribute("aria-hidden", "true");
      handle.title = "Arrastra para cambiar el tamaño del chat";
      handle.addEventListener("pointerdown", (e) => this.startResize(e, axis, handle));
      return handle;
    });
    return handles;
  }

  private startResize(e: PointerEvent, axis: "corner" | "x" | "y", handle: HTMLElement): void {
    const layout = getLayout();
    if (!layout || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    const start = { x: e.screenX, y: e.screenY, width: this.el.offsetWidth, height: this.el.offsetHeight };
    // Crece hacia el lado libre: a la derecha si el chat se alinea a la izquierda del personaje, y
    // hacia arriba si va encima de él.
    const sx = layout.alignLeft ? 1 : -1;
    const sy = layout.below ? 1 : -1;
    const clamp = (v: number, l: { min: number; max: number }): number => Math.round(Math.min(l.max, Math.max(l.min, v)));
    let size = { width: start.width, height: start.height };
    let frame = 0;
    this.el.classList.add("resizing");
    const send = (done: boolean): void => window.lemo.resizeChat(size.width, size.height, done);
    const onMove = (ev: PointerEvent): void => {
      size = {
        width: axis === "y" ? start.width : clamp(start.width + sx * (ev.screenX - start.x), CHAT_SIZE_LIMITS.width),
        height: axis === "x" ? start.height : clamp(start.height + sy * (ev.screenY - start.y), CHAT_SIZE_LIMITS.height),
      };
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          send(false);
        });
      }
    };
    const onEnd = (): void => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
      send(true);
      this.el.classList.remove("resizing");
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  }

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
    // Al cerrar se cuelga la llamada y se avisa en la conversación: esa nota no debe reabrir el chat.
    this.closing = true;
    try {
      this.hooks.onClosed();
    } finally {
      this.closing = false;
    }
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open(document.hasFocus());
  }

  focusInput(): void {
    if (!this.settingsVisible && !this.sessionsVisible) this.input.focus({ preventScroll: true });
  }

  private ensureOpen(focus: boolean): void {
    if (!this.isOpen()) this.open(focus);
  }

  // ---------- Estado ----------

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.el.classList.toggle("busy", busy);
    this.stopBtn.hidden = !busy;
    this.refreshSendButton();
    this.refreshStatus();
  }

  /** Mientras Lemo trabaja, «Enviar» solo aparece (junto a «Detener») cuando hay algo escrito o adjunto. */
  private refreshSendButton(): void {
    this.sendBtn.hidden = this.busy && this.input.value.trim() === "" && this.tray.count === 0;
  }

  /** Lemo ya leyó estos mensajes que escribiste mientras trabajaba: dejan de estar en cola. */
  markInterjectionsRead(ids: readonly string[]): void {
    for (const id of ids) {
      const msg = this.pending.get(id);
      if (!msg) continue;
      this.pending.delete(id);
      msg.classList.remove("pending");
      msg.querySelector(".msg-pending-tag")?.remove();
      // Queda donde Lemo lo leyó: tras lo que escribió hasta ahora (y antes de los que siguen en cola).
      const firstPending = this.pending.values().next().value;
      if (firstPending && firstPending.parentElement === this.list) this.list.insertBefore(msg, firstPending);
      else this.list.appendChild(msg);
    }
    this.keepAtEnd();
  }

  /** Se detuvo antes de leerlos: se marcan como no enviados y el texto vuelve a la caja si está vacía. */
  markInterjectionsDropped(ids: readonly string[]): void {
    const texts: string[] = [];
    for (const id of ids) {
      const msg = this.pending.get(id);
      if (!msg) continue;
      this.pending.delete(id);
      msg.classList.remove("pending");
      msg.classList.add("dropped");
      const tag = msg.querySelector(".msg-pending-tag");
      if (tag) tag.textContent = "No se envió: Lemo se detuvo antes de leerlo";
      const text = msg.querySelector(".msg-body")?.firstChild?.textContent?.trim() ?? "";
      if (text) texts.push(text);
    }
    if (texts.length > 0 && this.input.value.trim() === "") {
      this.input.value = texts.join("\n\n");
      this.autoGrow();
      this.refreshSendButton();
    }
  }

  /** Texto de la línea de estado (null = limpiar). */
  /** Muestra u oculta la barra de lectura. queued: mensajes que esperan después del actual. */
  setSpeaking(on: boolean, queued = 0): void {
    this.speechBar.hidden = !on;
    this.speechText.textContent = queued > 0 ? `Lemo está leyendo (${queued} más después)` : "Lemo está leyendo";
  }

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
    this.streamBody.textContent = streamingText(this.streamText);
    this.keepAtEnd();
  }

  /** Cierra la respuesta: muestra el texto final con formato. */
  finishMessage(text: string): void {
    this.planNote = undefined;
    if (this.streamBody) {
      this.streamBody.classList.remove("streaming");
      this.streamBody.replaceChildren(renderMarkdown(text));
    } else if (text.trim() !== "") {
      this.appendMessage("lemo").replaceChildren(renderMarkdown(text));
    }
    this.streamBody = null;
    this.streamText = "";
    this.keepAtEnd();
  }

  /**
   * Tarjeta de archivo compartido dentro de la respuesta en curso. Va en un contenedor hermano del
   * texto (.msg-files), así que sobrevive al streaming y a message_done.
   */
  showSharedFile(file: SharedFile): void {
    this.ensureOpen(false);
    if (!this.streamBody) {
      this.streamBody = this.appendMessage("lemo");
      this.streamBody.classList.add("streaming");
      this.streamText = "";
    }
    const msg = this.streamBody.parentElement;
    if (!msg) return;
    let files = msg.querySelector<HTMLElement>(":scope > .msg-files");
    if (!files) {
      files = make("div", "msg-files");
      msg.append(files);
    }
    files.append(this.fileCard(file));
    this.keepAtEnd();
  }

  private fileCard(file: SharedFile): HTMLElement {
    const card = make("div", "file-card");
    const origin = file.machine === "host" ? `en ${file.hostName || "antix"}` : "en este PC";
    const text = make("div", "file-card-text");
    text.append(
      make("span", "file-card-name", file.name),
      make("span", "file-card-meta", `${formatFileSize(file.size)} · ${origin}`),
    );
    const actions = make("div", "file-card-actions");
    const errorEl = make("p", "file-card-error");
    errorEl.setAttribute("aria-live", "polite");
    const downloadBtn = make("button", "btn btn-primary interactive", "Descargar");
    downloadBtn.type = "button";
    downloadBtn.addEventListener("click", () => void this.downloadFile(file, actions, errorEl));
    actions.append(downloadBtn);
    card.append(fileIcon(), text, actions, errorEl);
    return card;
  }

  /** Descarga con diálogo de guardar; al terminar cambia las acciones por Abrir / Mostrar en carpeta. */
  private async downloadFile(file: SharedFile, actions: HTMLElement, errorEl: HTMLElement): Promise<void> {
    const btn = actions.querySelector("button");
    errorEl.textContent = "";
    if (btn) {
      btn.textContent = "Descargando…";
      btn.disabled = true;
    }
    const restore = (): void => {
      if (!btn) return;
      btn.textContent = "Descargar";
      btn.disabled = false;
    };
    try {
      const result = await window.lemo.downloadSharedFile(file.id);
      if (!result.saved || !result.path) {
        restore();
        return;
      }
      const path = result.path;
      const openBtn = make("button", "link-btn interactive", "Abrir");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => this.runFileAction(() => window.lemo.openDownloadedFile(path), errorEl));
      const showBtn = make("button", "link-btn interactive", "Mostrar en carpeta");
      showBtn.type = "button";
      showBtn.addEventListener("click", () =>
        this.runFileAction(() => window.lemo.showDownloadedFile(path), errorEl),
      );
      actions.replaceChildren(make("span", "file-card-saved", "Guardado"), openBtn, showBtn);
    } catch (err) {
      errorEl.textContent = cleanErrorText(err);
      restore();
    }
  }

  private async runFileAction(action: () => Promise<void>, errorEl: HTMLElement): Promise<void> {
    errorEl.textContent = "";
    try {
      await action();
    } catch (err) {
      errorEl.textContent = cleanErrorText(err);
    }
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
    this.planNote = undefined;
    this.pending.clear();
    this.streamBody = null;
    this.streamText = "";
    this.dropLocalApprovals();
    this.clearScreenPreview();
    this.context.clear();
    this.list.replaceChildren(make("div", "msg-note", reason));
    this.setBusy(false);
    this.setStatus(null);
  }

  /** Contexto ocupado por la conversación tras la última respuesta del modelo. */
  setContextUsage(usage: ContextUsage): void {
    this.context.set(usage);
  }

  /** Muestra el proveedor y modelo activos bajo el nombre de Lemo. */
  updateActive(s: PublicSettings): void {
    this.tray.setSettings(s);
    this.context.setLimitSetting(s.contextLimit);
    const info = getProvider(s.provider);
    const model = s.providers[s.provider].model.trim();
    const name = shortProviderLabel(info);
    const text = model ? `${name} · ${model}` : name;
    this.subtitle.textContent = text;
    this.subtitle.removeAttribute("title");
    this.subtitle.parentElement?.setAttribute("data-full", text);
    this.voiceOn = s.voice;
    this.voiceBtn.innerHTML = s.voice ? VOICE_ON_ICON : VOICE_OFF_ICON;
    const label = s.voice ? "Silenciar a Lemo (no leerá las respuestas)" : "Activar la lectura en voz alta";
    this.voiceBtn.title = label;
    this.voiceBtn.setAttribute("aria-label", label);
    this.voiceBtn.setAttribute("aria-pressed", String(!s.voice));
    this.voiceBtn.classList.toggle("is-muted", !s.voice);
  }

  showWelcome(s: PublicSettings): void {
    const info = getProvider(s.provider);
    const cfg = s.providers[s.provider];
    let text = `¡Hola! Soy Lemo 🤖 Pídeme lo que necesites: puedo ver tu pantalla y ayudarte a hacer cosas en el computador. Escóndeme o llámame con ${formatAccelerator(s.hotkey)}.`;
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

  /**
   * Muestra la tarjeta de aprobación. La primera línea del resumen es la frase; las siguientes
   * (comando, rutas…) van en un bloque monoespaciado. Un resumen de una línea se ve igual que antes.
   */
  /**
   * kind "handoff": Lemo necesita que el usuario haga algo en el portátil (iniciar sesión…).
   * source "host": lo pide una conversación del portátil (tarea o móvil); se indica de cuál.
   */
  showApproval(card: ApprovalCard): void {
    if (!this.approvalQueue.some((c) => c.id === card.id)) this.approvalQueue.push(card);
    if (this.approvalId !== null && this.approvalId !== card.id) {
      this.renderQueueCount();
      return;
    }
    this.closeOverlays();
    this.paintApproval(card);
    this.ensureOpen(false);
    this.scrollToEnd();
  }

  /** Tarjeta de formulario seguro (de este PC o del portátil). */
  showSecureForm(card: SecureFormCard): void {
    this.secureForms.show(card);
  }

  cancelSecureForm(id: string): void {
    this.secureForms.close(id);
  }

  /** Lo respondieron en otro dispositivo o caducó. */
  cancelApproval(id: string): void {
    const wasShown = this.approvalId === id;
    this.approvalQueue = this.approvalQueue.filter((c) => c.id !== id);
    if (wasShown) this.showNextApproval();
    else this.renderQueueCount();
  }

  private showNextApproval(): void {
    const next = this.approvalQueue[0];
    if (next) this.paintApproval(next);
    else this.hideApproval();
  }

  private renderQueueCount(): void {
    const more = this.approvalQueue.length - 1;
    this.approvalMore.hidden = more < 1;
    this.approvalMore.textContent = more === 1 ? "+1 pendiente" : `+${more} pendientes`;
  }

  private paintApproval({ id, summary, choices, kind, source, sessionTitle }: ApprovalCard): void {
    this.approvalId = id;
    const fromHost = source === "host";
    this.approvalSource.hidden = !fromHost;
    this.approvalSourceText.textContent = sessionTitle ? `En el portátil · ${sessionTitle}` : "En el portátil";
    this.renderQueueCount();
    const handoff = kind === "handoff";
    this.approvalEl.classList.toggle("is-handoff", handoff);
    this.approvalControlBtn.hidden = !handoff;
    this.choicesEl.replaceChildren();
    this.choicesEl.hidden = !choices;
    this.approvalAllowBtn.hidden = !!choices;
    for (const [index, label] of (choices ?? []).entries()) {
      const option = make("button", "btn interactive", label);
      option.type = "button";
      option.addEventListener("click", () => {
        if (this.approvalId === id) this.respond(true, index);
      });
      this.choicesEl.append(option);
    }
    this.approvalDenyBtn.textContent = handoff || choices ? "Cancelar" : "No";
    this.approvalAllowBtn.textContent = handoff ? "Ya terminé" : "Permitir";
    const [first = "", ...rest] = summary.split("\n");
    const detail = rest.join("\n").replace(/\s+$/, "");
    this.approvalText.textContent = first;
    this.approvalDetail.textContent = detail;
    this.approvalDetail.hidden = detail === "";
    this.approvalEl.hidden = false;
  }

  /**
   * Al cambiar de conversación los permisos de este PC ya no aplican (main los rechaza); los del
   * portátil siguen pendientes allí, así que se quedan.
   */
  private dropLocalApprovals(): void {
    this.secureForms.dropLocal();
    this.approvalQueue = this.approvalQueue.filter((c) => c.source === "host");
    this.showNextApproval();
  }

  private hideApproval(): void {
    this.approvalId = null;
    this.approvalEl.hidden = true;
  }

  private respond(approved: boolean, choice?: number): void {
    const id = this.approvalId;
    if (id === null) return;
    window.lemo.respondApproval(id, approved, choice);
    this.approvalQueue = this.approvalQueue.filter((c) => c.id !== id);
    this.showNextApproval();
    if (this.approvalId === null) this.hooks.onApprovalAnswered();
  }

  // ---------- Ajustes ----------

  showSettings(): void {
    this.ensureOpen(false);
    this.closeOverlays();
    this.hooks.onOverlayOpen();
    this.settingsVisible = true;
    this.mainView.hidden = true;
    this.el.classList.add("expanded");
    void this.settings.show();
  }

  hideSettings(): void {
    if (!this.settingsVisible) return;
    this.settingsVisible = false;
    this.settings.hide();
    this.mainView.hidden = false;
    this.el.classList.remove("expanded");
    this.scrollToEnd();
  }

  // ---------- Conversaciones guardadas ----------

  showSessions(): void {
    this.ensureOpen(false);
    this.closeOverlays();
    this.hooks.onOverlayOpen();
    this.sessionsVisible = true;
    this.mainView.hidden = true;
    this.el.classList.add("expanded");
    void this.sessions.show();
  }

  hideSessions(): void {
    if (!this.sessionsVisible) return;
    this.sessionsVisible = false;
    this.sessions.hide();
    this.mainView.hidden = false;
    this.el.classList.remove("expanded");
    this.scrollToEnd();
  }

  toggleSessions(): void {
    if (this.sessionsVisible) this.hideSessions();
    else this.showSessions();
  }

  /** Cierra la vista de ajustes o la de conversaciones; solo una vista visible a la vez. */
  private closeOverlays(): void {
    if (this.settingsVisible) this.hideSettings();
    if (this.sessionsVisible) this.hideSessions();
  }

  /** Abre una conversación guardada por su id (tareas, notificaciones del portátil). */
  openSessionById(id: string): void {
    void window.lemo.openSession(id).then(
      (session) => {
        this.hideSettings();
        this.loadSession(session);
      },
      (err: unknown) => this.showNotice(`No se pudo abrir la conversación: ${cleanErrorText(err)}`),
    );
  }

  /** Pinta una conversación guardada (ya abierta en main) como la conversación en curso. */
  loadSession(session: Session): void {
    this.hideSessions();
    // Detiene la lectura en voz alta y deja a Lemo en reposo mientras se carga la conversación.
    this.hooks.onStop();
    this.pending.clear();
    this.streamBody = null;
    this.streamText = "";
    this.dropLocalApprovals();
    this.clearScreenPreview();
    this.context.clear();
    const when = new Intl.DateTimeFormat("es", {
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(session.createdAt);
    this.list.replaceChildren(make("div", "msg-note", `Conversación del ${when}`));
    for (const turn of session.messages) {
      if (turn.role === "user") {
        this.appendMessage("user").textContent = turn.text;
      } else {
        this.appendMessage("lemo").replaceChildren(renderMarkdown(turn.text));
      }
    }
    this.setBusy(false);
    this.setStatus(null);
    this.ensureOpen(false);
    this.scrollToEnd();
    this.focusInput();
  }

  /** Estado de las actualizaciones: botón en la cabecera y sección de Ajustes. */
  setUpdateStatus(status: UpdateStatus): void {
    const available = status.state === "available";
    this.updateBtn.hidden = !available;
    const label = available ? `Actualizar Lemo a la versión ${status.latest ?? ""} (se reinicia)` : "Actualizar Lemo";
    this.updateBtn.title = label;
    this.updateBtn.setAttribute("aria-label", label);
    this.settings.setUpdateStatus(status);
  }

  private async installUpdate(): Promise<void> {
    if (this.updateBtn.disabled) return;
    this.updateBtn.disabled = true;
    try {
      await window.lemo.installUpdate();
      this.showNotice("Actualizando: Lemo se cerrará y volverá en unos segundos.");
    } catch (err) {
      this.showNotice(cleanErrorText(err));
      this.updateBtn.disabled = false;
    }
  }

  /** Muestra el botón de escritorio remoto solo si hay un host emparejado. */
  setDesktopAvailable(on: boolean): void {
    this.desktopBtn.hidden = !on;
  }

  /**
   * Abre TigerVNC contra el escritorio del host. Un error va como aviso en el chat; si falta TigerVNC,
   * además se abre Ajustes → General → Pantalla para indicar dónde está.
   */
  private async openHostDesktop(): Promise<void> {
    if (this.desktopBtn.disabled) return;
    this.desktopBtn.disabled = true;
    try {
      await window.lemo.openHostDesktop();
    } catch (err) {
      const text = cleanErrorText(err);
      this.showNotice(text);
      if (text.startsWith(NO_VIEWER_START)) this.openScreenSettings();
    } finally {
      this.desktopBtn.disabled = false;
    }
  }

  /** Ajustes en General, en el bloque «Escritorio remoto» de Pantalla. */
  private openScreenSettings(): void {
    this.showSettings();
    this.settings.openTab("general");
    this.settings.revealDesktopControl();
  }

  /** Añade una nota informativa al final de la conversación, sin borrarla. */
  private planNote?: HTMLElement;

  showNotice(text: string): void {
    if (/^Plan · [0-7]\/[2-7]\n/.test(text)) {
      if (!this.planNote?.isConnected) {
        this.planNote = make("div", "msg-note task-plan");
        this.list.appendChild(this.planNote);
        this.trimMessages();
      }
      this.planNote.textContent = text;
      this.scrollToEnd();
      return;
    }
    this.notice(text);
  }

  /** Nota informativa; con `action`, incluye un botón (p. ej. "Abrir Ajustes"). */
  notice(text: string, action?: NoticeAction): void {
    if (!this.closing) this.ensureOpen(false);
    const note = make("div", action ? "msg-note msg-note-action" : "msg-note", text);
    if (action) {
      const btn = make("button", "btn interactive notice-btn", action.label);
      btn.type = "button";
      btn.addEventListener("click", () => action.run());
      note.append(btn);
    }
    this.list.appendChild(note);
    this.trimMessages();
    this.scrollToEnd();
  }

  /**
   * Aviso de cambio de pantalla dentro de la conversación. El primer aviso de cada conversación
   * solo fija la pantalla de partida: no se anuncia.
   */
  showScreenTarget(target: ScreenTarget, label: string): void {
    const changed = this.screenTarget !== null && this.screenTarget !== target;
    this.screenTarget = target;
    if (changed) this.showNotice(`Ahora uso la pantalla de ${label}`);
  }

  /** Muestra o actualiza la vista previa de la captura remota (no abre el chat si está cerrado). */
  showRemoteScreen(dataUrl: string, hostName: string, width: number, height: number): void {
    if (this.screenDismissed) return;
    const name = hostName || "tu host";
    this.screenCaption.textContent = `Pantalla de ${name}`;
    this.screenImg.alt = `Lo que ve Lemo en la pantalla de ${name}`;
    this.screenImg.src = dataUrl;
    this.screenPreview.hidden = false;
  }

  /** La × oculta la vista previa hasta la próxima conversación. */
  private hideScreenPreview(): void {
    this.screenDismissed = true;
    this.clearScreenPreview();
  }

  /** Quita la vista previa y olvida la pantalla de la conversación anterior. */
  private clearScreenPreview(): void {
    this.screenDismissed = false;
    this.screenTarget = null;
    this.screenPreview.hidden = true;
    this.screenImg.removeAttribute("src");
  }

  openSettings(tab: SettingsTab): void {
    this.showSettings();
    this.settings.openTab(tab);
  }

  // ---------- Dictado ----------

  getInputText(): string {
    return this.input.value;
  }

  setInputText(text: string): void {
    this.input.value = text;
    this.autoGrow();
    this.input.focus({ preventScroll: true });
    this.input.setSelectionRange(text.length, text.length);
  }

  setPlaceholder(text: string | null): void {
    this.input.placeholder = text ?? DEFAULT_PLACEHOLDER;
  }

  setDictating(on: boolean): void {
    this.dictating = on;
    this.micBtn.classList.toggle("is-recording", on);
    this.micBtn.setAttribute("aria-pressed", String(on));
    // El dictado y la llamada no se usan a la vez.
    this.callBtn.disabled = on;
  }

  setLevel(level: number): void {
    this.micBtn.style.setProperty("--level", String(Math.min(1, Math.max(0, level)).toFixed(3)));
  }

  // ---------- Llamada ----------

  setCallActive(on: boolean): void {
    this.callActive = on;
    // El proceso principal lo necesita para la herramienta end_call (Lemo cuelga cuando se lo piden).
    window.lemo.setCallState?.(on);
    this.callBar.hidden = !on;
    this.callBtn.classList.toggle("is-on", on);
    this.callBtn.title = on ? "Colgar" : "Llamar a Lemo";
    this.micBtn.disabled = on;
    if (on) this.callStatusEl.textContent = "Preparando…";
    else this.setCallLevel(0);
  }

  setCallStatus(text: string): void {
    this.callStatusEl.textContent = text;
  }

  setCallLevel(level: number): void {
    const value = Math.min(1, Math.max(0, level));
    this.callMeterFill.style.transform = `scaleX(${value.toFixed(3)})`;
  }

  setCallInterruptVisible(on: boolean): void {
    this.callInterruptBtn.hidden = !on;
  }

  /** Mensaje que llega de fuera (un encargo del portátil): burbuja del usuario con una etiqueta. */
  showExternalMessage(text: string, tag: string): void {
    const body = this.appendMessage("user");
    body.append(document.createTextNode(text));
    (body.parentElement as HTMLElement).append(make("div", "msg-pending-tag", tag));
    this.setBusy(true);
    this.setStatus(null);
    this.scrollToEnd();
  }

  sendVoiceMessage(text: string): void {
    this.appendMessage("user").textContent = text;
    this.setBusy(true);
    this.setStatus(null);
    window.lemo.sendMessage(text, { voiceCall: true });
    this.hooks.onSend();
  }

  /** En llamada, el usuario habla mientras Lemo sigue trabajando: el mensaje va en cola (como al escribir). */
  queueVoiceMessage(text: string): void {
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const body = this.appendMessage("user");
    body.textContent = text;
    const msg = body.parentElement as HTMLElement;
    msg.classList.add("pending");
    msg.append(make("div", "msg-pending-tag", "En cola · Lemo lo leerá en su siguiente paso"));
    this.pending.set(id, msg);
    this.scrollToEnd();
    window.lemo.sendMessage(text, { id, voiceCall: true });
  }

  // ---------- Internos ----------

  private send(): void {
    const text = this.input.value.trim();
    if (!text && this.tray.count === 0) return;
    // Con Lemo trabajando, el mensaje queda en cola y le llega en su siguiente paso.
    const queued = this.busy;
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const body = this.appendMessage("user");
    // El texto va en su propio nodo: el chip de adjuntos y la marca de cola son hermanos.
    body.append(document.createTextNode(text));
    if (queued) {
      const msg = body.parentElement as HTMLElement;
      msg.classList.add("pending");
      msg.append(make("div", "msg-pending-tag", "En cola · Lemo lo leerá en su siguiente paso"));
      this.pending.set(id, msg);
    }
    this.input.value = "";
    this.autoGrow();
    if (!queued) {
      this.setBusy(true);
      this.setStatus(null);
    } else {
      this.refreshSendButton();
    }
    if (this.tray.count === 0) {
      window.lemo.sendMessage(text, { id });
      // En cola no se corta lo que Lemo está diciendo ni haciendo.
      if (!queued) this.hooks.onSend();
      return;
    }
    this.tray
      .take((f) => window.lemo.pathForFile(f))
      .then(({ attachments, chips }) => {
        const attachmentsRow = sentAttachmentsRow(chips);
        body.append(attachmentsRow);
        this.scrollToEnd();
        requestAnimationFrame(() => this.revealSentAttachments(attachmentsRow));
        window.lemo.sendMessage(text, { attachments, id });
        if (!queued) this.hooks.onSend();
      })
      .catch((err: unknown) => {
        this.pending.delete(id);
        if (!queued) this.setBusy(false);
        this.appendMessage("error").textContent = `No pude leer los adjuntos: ${cleanErrorText(err)}`;
      });
  }

  private toggleAttachMenu(force?: boolean): void {
    const open = force ?? this.attachMenu.hidden === true;
    this.attachMenu.hidden = !open;
    this.attachBtn.setAttribute("aria-expanded", String(open));
    this.attachBtn.classList.toggle("is-open", open);
    if (open) this.attachMenu.querySelector<HTMLButtonElement>(".attach-menu-item")?.focus();
    this.scheduleUpdate();
  }

  /** El usuario saca una foto: va a la bandeja de adjuntos, lista para mandarla con su mensaje. */
  private async takePhoto(): Promise<void> {
    const photo = await this.camera.takePhoto();
    if (!photo) return;
    const d = new Date();
    const pad = (n: number): string => String(n).padStart(2, "0");
    const name = `foto-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jpg`;
    this.tray.add([new File([photo.blob], name, { type: "image/jpeg" })]);
    this.focusInput();
  }

  /** Lemo pidió mirar por la cámara (herramienta camera): se ve la vista previa y la foto queda en su respuesta. */
  async lemoLook(req: CameraRequest): Promise<CameraResult> {
    this.ensureOpen(false);
    if (this.settingsVisible) this.hideSettings();
    else if (this.sessionsVisible) this.hideSessions();
    const result = await this.camera.lemoLook(req.reason);
    if (result.ok && result.dataUrl) this.showCameraShot(result.dataUrl);
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, data: result.data, width: result.width, height: result.height };
  }

  /** Miniatura de lo que vio Lemo, dentro de su respuesta en curso (como las tarjetas de archivo). */
  private showCameraShot(dataUrl: string): void {
    if (!this.streamBody) {
      this.streamBody = this.appendMessage("lemo");
      this.streamBody.classList.add("streaming");
      this.streamText = "";
    }
    const msg = this.streamBody.parentElement;
    if (!msg) return;
    let files = msg.querySelector<HTMLElement>(":scope > .msg-files");
    if (!files) {
      files = make("div", "msg-files");
      msg.append(files);
    }
    const shot = make("figure", "camera-shot");
    const img = make("img");
    img.src = dataUrl;
    img.alt = "Foto que tomó Lemo con la cámara";
    shot.append(img, make("figcaption", "", "📷 Lo que vio Lemo"));
    files.append(shot);
    this.scrollToEnd();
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
    if (!this.attachMenu.hidden) {
      this.toggleAttachMenu(false);
      return;
    }
    if (this.camera.isOpen) return; // la cámara del usuario se cierra con su propio Escape
    if (this.dictating || this.callActive) {
      this.hooks.onVoiceCancel();
      return;
    }
    if (this.settingsVisible) this.hideSettings();
    else if (this.sessionsVisible) this.hideSessions();
    else if (this.busy) this.stop();
    else this.close();
  }

  private appendMessage(kind: "user" | "lemo" | "error"): HTMLElement {
    const msg = make("div", `msg msg-${kind}`);
    const body = make("div", "msg-body");
    msg.appendChild(body);
    // Tus mensajes en cola se quedan al final: lo que Lemo escribe sin haberlos leído va antes.
    const firstPending = this.pending.values().next().value;
    if (kind !== "user" && firstPending && firstPending.parentElement === this.list) this.list.insertBefore(msg, firstPending);
    else this.list.appendChild(msg);
    this.trimMessages();
    // Tus mensajes y los errores siempre se muestran; las respuestas de Lemo no te mueven si
    // subiste a leer mensajes anteriores.
    if (kind === "lemo") this.keepAtEnd();
    else this.scrollToEnd();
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

  /** Lleva la conversación al último mensaje y la deja pegada al final. */
  private scrollToEnd(): void {
    this.stickToBottom = true;
    this.list.scrollTop = this.list.scrollHeight;
  }

  /** Vuelve al último mensaje si la conversación estaba pegada al final. */
  private keepAtEnd(): void {
    if (this.stickToBottom) this.list.scrollTop = this.list.scrollHeight;
  }

  /** Si el visor o el contexto ocupan el espacio, acerca la burbuja recién enviada. */
  private revealSentAttachments(row: HTMLElement): void {
    if (!this.stickToBottom || !this.list.contains(row)) return;
    this.keepAtEnd();
    const preview = row.getBoundingClientRect();
    const visible = this.content.getBoundingClientRect();
    if (preview.height > visible.height || preview.top < visible.top) {
      this.content.scrollTop += preview.top - visible.top;
    } else if (preview.bottom > visible.bottom) {
      this.content.scrollTop += preview.bottom - visible.bottom;
    }
  }

  private autoGrow(): void {
    const ta = this.input;
    const cs = getComputedStyle(ta);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const padding = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const max = lineHeight * 5 + padding;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
  }
}
