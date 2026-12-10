import { PROVIDERS, VOICE_LIMITS, WHISPER_MODELS, defaultProviderConfigs, getProvider, webSearchMode } from "../shared/types";
import type {
  Effort,
  HandsApprovalHost,
  HandsApprovalPc,
  HostStatus,
  MemoryItem,
  ModelInfo,
  ProviderAuthState,
  ProviderConfig,
  ProviderId,
  ProviderInfo,
  PublicSettings,
  SettingsPatch,
  StorageTarget,
  SttEngine,
  WhisperModel,
} from "../shared/types";
import { HOST_DEFAULT_PORT, normalizePairCode } from "../shared/host-protocol";
import { isProviderReady } from "./providers";
import { cancelSpeech, isSpanishVoice, isSpeaking, listVoices, onVoicesChanged, speak } from "./voice";
import { createRecognizer, hasWebGpu, prepareWhisper, whisperModelStatus, type Recognizer } from "./stt";

/** Vista de ajustes dentro del panel de chat. */

export interface SettingsHooks {
  /** El usuario pulsó "Volver". */
  onClose(): void;
  /** Se guardaron ajustes o cambió el estado de acceso (OAuth, claves). */
  onSaved(settings: PublicSettings): void;
}

/** Motores de reconocimiento de voz, con su descripción para elegir. */
const STT_OPTIONS: ReadonlyArray<{ id: SttEngine; label: string; hint: string }> = [
  {
    id: "whisper",
    label: "Whisper en tu equipo",
    hint: "Gratis y privado. Entiende muy bien el español. Descarga el modelo una vez.",
  },
  {
    id: "windows",
    label: "Reconocedor de Windows",
    hint: "Sin descargas. Necesita activar «Reconocimiento de voz en línea» en Windows (envía el audio a Microsoft).",
  },
  {
    id: "openai",
    label: "OpenAI",
    hint: "Muy preciso. Usa tu clave de OpenAI y cuesta por minuto; envía el audio a OpenAI.",
  },
];
const WHISPER_NO_GPU_NOTE =
  "Tu equipo no tiene WebGPU: Whisper usará la CPU y será más lento; prueba el modelo Rápido.";
const MIC_TEST_LABEL = "🎙 Probar micrófono";
const MIC_TEST_STOP_LABEL = "■ Detener prueba";

/** Controles de la sección de reconocimiento de voz (pestaña Voz). */
interface SttControls {
  el: HTMLElement;
  radios: Map<SttEngine, HTMLInputElement>;
  whisperBlock: HTMLElement;
  whisperModel: HTMLSelectElement;
  whisperStatus: HTMLElement;
  downloadBtn: HTMLButtonElement;
  progress: HTMLElement;
  progressFill: HTMLElement;
  gpuNote: HTMLElement;
  windowsBlock: HTMLElement;
  openaiBlock: HTMLElement;
  openaiText: HTMLElement;
  /** Mensajes de descarga y acciones (error o éxito). */
  msg: HTMLElement;
  testBtn: HTMLButtonElement;
  meterFill: HTMLElement;
  testResult: HTMLElement;
}

function buildSttControls(): SttControls {
  const radios = new Map<SttEngine, HTMLInputElement>();
  const cards: HTMLElement[] = [];
  for (const opt of STT_OPTIONS) {
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "lemo-stt-engine";
    input.id = `lemo-stt-engine-${opt.id}`;
    radios.set(opt.id, input);
    const text = make("span", "stt-card-text");
    text.append(make("span", "stt-card-title", opt.label), make("span", "stt-card-hint", opt.hint));
    const card = make("label", "stt-card interactive");
    card.append(input, text);
    cards.push(card);
  }
  const options = make("div", "stt-options");
  options.setAttribute("role", "radiogroup");
  options.setAttribute("aria-label", "Motor de reconocimiento de voz");
  options.append(...cards);

  // Whisper: modelo, estado de la descarga y progreso.
  const whisperModel = document.createElement("select");
  whisperModel.id = "lemo-whisper-model";
  for (const id of Object.keys(WHISPER_MODELS) as WhisperModel[]) {
    const m = WHISPER_MODELS[id];
    whisperModel.add(new Option(`${m.label} — ${m.approxSize}`, id));
  }
  const whisperStatus = make("span", "stt-model-status");
  const downloadBtn = make("button", "btn interactive", "Descargar ahora");
  downloadBtn.type = "button";
  const statusRow = make("div", "stt-model-row");
  statusRow.append(whisperStatus, downloadBtn);
  const progressFill = make("span", "progress-fill");
  const progress = make("div", "progress");
  progress.hidden = true;
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", "Descarga del modelo");
  progress.append(progressFill);
  const gpuNote = make("p", "hint", WHISPER_NO_GPU_NOTE);
  gpuNote.hidden = true;
  const whisperBlock = block([
    field("Modelo", whisperModel.id, whisperModel),
    statusRow,
    progress,
    gpuNote,
  ]);

  // Reconocedor de Windows: nota y acceso a la privacidad de voz.
  const windowsBtn = make("button", "link-btn interactive", "Abrir privacidad de voz de Windows");
  windowsBtn.type = "button";
  windowsBtn.addEventListener("click", () => window.lemo.openWindowsSettings("privacy-speech"));
  const windowsBlock = block([
    make(
      "p",
      "hint",
      "Usa el reconocedor de Windows. Debe estar activado «Reconocimiento de voz en línea» en la privacidad de voz de Windows.",
    ),
    windowsBtn,
  ]);

  // OpenAI: aviso según haya o no clave guardada.
  const openaiText = make("p", "hint");
  const openaiBlock = block([openaiText]);

  // Prueba del micrófono con el motor elegido (sin guardar).
  const testBtn = make("button", "btn interactive", MIC_TEST_LABEL);
  testBtn.type = "button";
  const meterFill = make("span", "level-fill");
  const meter = make("span", "level-meter");
  meter.setAttribute("aria-hidden", "true");
  meter.append(meterFill);
  const testResult = make("p", "save-status");
  testResult.setAttribute("aria-live", "polite");
  const msg = make("p", "save-status");
  msg.setAttribute("aria-live", "polite");
  const testRow = make("div", "stt-test-row");
  testRow.append(testBtn, meter);

  const el = section(
    "Reconocimiento de voz (dictado y llamadas)",
    options,
    whisperBlock,
    windowsBlock,
    openaiBlock,
    testRow,
    testResult,
    msg,
  );

  return {
    el,
    radios,
    whisperBlock,
    whisperModel,
    whisperStatus,
    downloadBtn,
    progress,
    progressFill,
    gpuNote,
    windowsBlock,
    openaiBlock,
    openaiText,
    msg,
    testBtn,
    meterFill,
    testResult,
  };
}

/** Porcentaje de una fracción 0..1, para mostrar en la descarga. */
function formatPercent(fraction: number): string {
  return `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)} %`;
}

const EFFORTS: ReadonlyArray<{ value: Effort; label: string }> = [
  { value: "low", label: "Bajo" },
  { value: "medium", label: "Medio" },
  { value: "high", label: "Alto" },
  { value: "xhigh", label: "Muy alto" },
  { value: "max", label: "Máximo" },
];

type SettingsTab = "ia" | "memory" | "internet" | "voice" | "general";

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "ia", label: "IA" },
  { id: "memory", label: "Memoria" },
  { id: "internet", label: "Internet" },
  { id: "voice", label: "Voz" },
  { id: "general", label: "General" },
];

const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
const CHATGPT_NOTICE_KEY = "lemo.chatgptNoticeShown";
const TAVILY_URL = "https://app.tavily.com";
const VOICE_PREVIEW_TEXT = "¡Hola! Soy Lemo. Así sonará mi voz al leer tus respuestas.";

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

/** Grupo de radios con texto (una opción por fila). Devuelve el contenedor y los inputs por valor. */
function choiceGroup<T extends string>(
  name: string,
  options: ReadonlyArray<readonly [T, string]>,
): { el: HTMLDivElement; inputs: Map<T, HTMLInputElement> } {
  const el = make("div", "hands-choices");
  el.setAttribute("role", "radiogroup");
  const inputs = new Map<T, HTMLInputElement>();
  for (const [value, text] of options) {
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    const label = make("label", "check");
    label.append(input, make("span", "", text));
    el.append(label);
    inputs.set(value, input);
  }
  return { el, inputs };
}

/** Valor del radio marcado en un grupo (o el de respaldo si ninguno lo está). */
function checkedChoice<T extends string>(inputs: Map<T, HTMLInputElement>, fallback: T): T {
  for (const [value, input] of inputs) {
    if (input.checked) return value;
  }
  return fallback;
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

/** Control deslizante con los límites de VOICE_LIMITS (velocidad o tono). */
function rangeInput(id: string, limits: { min: number; max: number; step: number }): HTMLInputElement {
  const input = document.createElement("input");
  input.id = id;
  input.type = "range";
  input.min = String(limits.min);
  input.max = String(limits.max);
  input.step = String(limits.step);
  return input;
}

/** Fila con la etiqueta a la izquierda y su valor a la derecha, y el deslizante debajo. */
function rangeField(label: string, input: HTMLInputElement, value: HTMLSpanElement): HTMLDivElement {
  const head = make("div", "range-head");
  const text = make("label", "field-label", label);
  text.htmlFor = input.id;
  head.append(text, value);
  const wrap = make("div", "field");
  wrap.append(head, input);
  return wrap;
}

/** Número con una cifra decimal, con formato español (1,0). */
function formatDecimal(n: number): string {
  return n.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Nombre corto de una voz: sin "Microsoft " ni " - Idioma (País)". Ej.: "Helena". */
function shortVoiceName(name: string): string {
  return name.replace(/^Microsoft\s+/, "").replace(/\s+-\s+[^()]*\([^()]*\)\s*$/, "");
}

/** Redondea a una cifra decimal (los deslizantes pueden dar 1.2000000000000002). */
function roundTenth(n: number): number {
  return Math.round(n * 10) / 10;
}

function toEffort(value: string): Effort {
  return EFFORTS.find((e) => e.value === value)?.value ?? "medium";
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Mensaje de un error de IPC, sin el prefijo que Electron añade ("Error invoking remote method…"). */
function hostErrorText(err: unknown): string {
  return errorText(err).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, "");
}

const HOST_CLOCK_MS = 30_000;
const HOST_FORGET_MS = 4000;
const HOST_FINGERPRINT_CHARS = 23;
const HOST_DATE_FMT = new Intl.DateTimeFormat("es", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Tiempo relativo en español: "hace unos segundos", "hace 3 min", "hace 2 h" o la fecha. */
function formatRelative(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  if (diff < 45_000) return "hace unos segundos";
  const mins = Math.max(1, Math.floor(diff / 60_000));
  if (mins < 60) return `hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `hace ${hours} h`;
  return HOST_DATE_FMT.format(new Date(ms));
}

/** Tarjeta con radio (mismo estilo que el motor de reconocimiento de voz). */
function storageCard(input: HTMLInputElement, title: string, hint: string): HTMLLabelElement {
  input.type = "radio";
  input.name = "lemo-storage";
  const text = make("span", "stt-card-text");
  text.append(make("span", "stt-card-title", title), make("span", "stt-card-hint", hint));
  const card = make("label", "stt-card interactive");
  card.append(input, text);
  return card;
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
  /** Pestaña activa. Se recuerda durante la sesión (no se guarda en disco). */
  private tab: SettingsTab = "ia";
  private readonly tabButtons = new Map<SettingsTab, HTMLButtonElement>();
  private readonly panels = new Map<SettingsTab, HTMLElement>();

  // Proveedor y su tarjeta
  private readonly providerSelect: HTMLSelectElement;
  private readonly card: HTMLDivElement;
  private readonly keyInput: HTMLInputElement;
  private readonly baseUrlInput: HTMLInputElement;
  private readonly baseUrlField: HTMLDivElement;
  private readonly modelInput: HTMLInputElement;
  private readonly modelToggle: HTMLButtonElement;
  private readonly modelMenu: HTMLDivElement;
  private readonly loadModelsBtn: HTMLButtonElement;
  private readonly modelStatusEl: HTMLElement;
  private readonly modelField: HTMLDivElement;
  /** Desplegable de modelos: abierto, texto de filtro, opciones visibles y la activa (teclado o puntero). */
  private menuOpen = false;
  private menuFilter = "";
  private menuModels: ModelInfo[] = [];
  private menuOptions: HTMLDivElement[] = [];
  private activeIndex = -1;
  /** Proveedores con una petición de modelos en curso, y el último error de cada uno. */
  private readonly modelsLoading = new Set<ProviderId>();
  private readonly modelErrors = new Map<ProviderId, string>();
  private readonly visionInput: HTMLInputElement;
  private readonly visionField: HTMLDivElement;
  private readonly effortSelect: HTMLSelectElement;
  private readonly effortField: HTMLDivElement;
  private readonly cardStatusEl: HTMLElement;

  // General
  private readonly hotkeyInput: HTMLInputElement;
  private readonly stopHotkeyInput: HTMLInputElement;
  private readonly idleInput: HTMLInputElement;
  private readonly approvalInput: HTMLInputElement;
  private readonly handsInput: HTMLInputElement;
  /** Dónde actúan las manos: depende de si hay un host emparejado. */
  private readonly handsHostEl: HTMLParagraphElement;
  /** Subgrupo "Permisos": un grupo de radios para este PC y otro para el host. */
  private readonly handsPermsEl: HTMLDivElement;
  private readonly handsPcInputs: Map<HandsApprovalPc, HTMLInputElement>;
  private readonly handsHostInputs: Map<HandsApprovalHost, HTMLInputElement>;
  private readonly handsPcTitle: HTMLElement;
  private readonly handsHostTitle: HTMLElement;
  private readonly handsPcWarn: HTMLElement;
  private readonly handsHostWarn: HTMLElement;
  /** Pantalla por defecto: la del host emparejado o la de este PC. */
  private readonly screenHostInput: HTMLInputElement;
  private readonly screenPcInput: HTMLInputElement;
  private readonly screenHostRow: HTMLLabelElement;
  private readonly screenHostLabel: HTMLSpanElement;
  private readonly screenUnpairedHint: HTMLElement;
  private readonly historyInput: HTMLInputElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly statusEl: HTMLElement;
  private readonly dirtyEl: HTMLSpanElement;

  // Voz
  private readonly voiceInput: HTMLInputElement;
  private readonly voiceControls: HTMLDivElement;
  private readonly voiceNameSelect: HTMLSelectElement;
  private readonly voiceRateInput: HTMLInputElement;
  private readonly voiceRateValue: HTMLSpanElement;
  private readonly voicePitchInput: HTMLInputElement;
  private readonly voicePitchValue: HTMLSpanElement;
  private readonly voicePreviewBtn: HTMLButtonElement;
  /** La vista de prueba está leyendo (el botón muestra "Detener"). */
  private previewing = false;
  // Reconocimiento de voz (dictado y llamadas)
  private readonly stt: SttControls;
  /** Prueba del micrófono en curso (reconocedor temporal, sin guardar). */
  private micTest: Recognizer | null = null;
  /** Sube al empezar o parar una prueba, para descartar sus resultados. */
  private micTestSeq = 0;
  /** Descarga de Whisper en curso. */
  private sttBusy = false;

  // Memoria
  private readonly memoryInput: HTMLInputElement;
  private readonly memoryCountEl: HTMLSpanElement;
  private readonly memoryClearBtn: HTMLButtonElement;
  private readonly memoryListEl: HTMLDivElement;
  private readonly memoryStatusEl: HTMLElement;
  /** True tras el primer clic en "Borrar todo", mientras dura la confirmación. */
  private clearArmed = false;
  private clearTimer: number | null = null;

  // Dónde se guardan (Lemo Host)
  private readonly storageLocalInput: HTMLInputElement;
  private readonly storageHostInput: HTMLInputElement;
  private readonly storageUnpairedHint: HTMLElement;
  private readonly hostUnpairedBlock: HTMLDivElement;
  private readonly hostAddressInput: HTMLInputElement;
  private readonly hostCodeInput: HTMLInputElement;
  private readonly hostPairBtn: HTMLButtonElement;
  private readonly hostPairError: HTMLElement;
  private readonly hostPairedBlock: HTMLDivElement;
  private readonly hostDot: HTMLSpanElement;
  private readonly hostStatusText: HTMLSpanElement;
  private readonly hostDetailsEl: HTMLDivElement;
  private readonly hostSyncBtn: HTMLButtonElement;
  private readonly hostForgetBtn: HTMLButtonElement;
  private readonly hostActionError: HTMLElement;
  private hostStatus: HostStatus = { state: "unpaired", pending: 0 };
  /** Emparejando en curso (botón "Emparejando…"). */
  private pairBusy = false;
  /** Sincronizando o olvidando el host en curso. */
  private hostBusy = false;
  private forgetArmed = false;
  private forgetTimer: number | null = null;
  /** Refresca el tiempo relativo de "Última sincronización" mientras Ajustes está visible. */
  private hostClock: number | null = null;

  // Internet
  private readonly webSearchInput: HTMLInputElement;
  private readonly webSearchHintEl: HTMLElement;
  private readonly webSearchWarnEl: HTMLElement;
  private readonly searchKeyBlock: HTMLDivElement;
  private readonly searchKeyInput: HTMLInputElement;
  private readonly searchActions: HTMLDivElement;
  private readonly searchStatusEl: HTMLElement;
  private searchBusy = false;
  /** Último mensaje de la sección (acción o error). Si está vacío, se muestra el estado de la clave. */
  private searchMsg = { text: "", isError: false };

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

    // Pestañas: la barra queda fija arriba; solo se desplaza el panel activo.
    const tabBar = make("div", "settings-tabs interactive");
    tabBar.setAttribute("role", "tablist");
    tabBar.setAttribute("aria-label", "Secciones de ajustes");
    for (const t of SETTINGS_TABS) {
      const btn = make("button", "settings-tab interactive", t.label);
      btn.type = "button";
      btn.id = `lemo-tab-${t.id}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-controls", `lemo-panel-${t.id}`);
      btn.addEventListener("click", () => this.selectTab(t.id, false));
      btn.addEventListener("keydown", (e) => this.onTabKeydown(e, t.id));
      this.tabButtons.set(t.id, btn);
      tabBar.append(btn);
    }

    const form = make("form", "settings-form interactive");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.save();
    });
    // Cualquier edición de un control del formulario deja cambios pendientes.
    form.addEventListener("input", (e) => this.onFormEdit(e));
    form.addEventListener("change", (e) => this.onFormEdit(e));
    const body = make("div", "settings-body interactive");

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
    this.modelInput.setAttribute("role", "combobox");
    this.modelInput.setAttribute("aria-autocomplete", "list");
    this.modelInput.setAttribute("aria-expanded", "false");
    this.modelInput.setAttribute("aria-controls", "lemo-model-menu");
    this.modelInput.addEventListener("input", () => this.onModelInput());
    this.modelInput.addEventListener("keydown", (e) => this.onModelKeydown(e));

    this.modelToggle = make("button", "model-toggle interactive", "▾");
    this.modelToggle.type = "button";
    this.modelToggle.setAttribute("aria-label", "Mostrar modelos");
    this.modelToggle.setAttribute("aria-haspopup", "listbox");
    this.modelToggle.setAttribute("aria-expanded", "false");
    this.modelToggle.setAttribute("aria-controls", "lemo-model-menu");
    this.modelToggle.addEventListener("click", () => this.onToggleClick());
    const modelCombo = make("div", "model-combo");
    modelCombo.append(this.modelInput, this.modelToggle);

    this.modelMenu = make("div", "model-menu interactive");
    this.modelMenu.id = "lemo-model-menu";
    this.modelMenu.setAttribute("role", "listbox");
    this.modelMenu.setAttribute("aria-label", "Modelos disponibles");
    this.modelMenu.hidden = true;

    this.loadModelsBtn = make("button", "btn interactive", "Actualizar");
    this.loadModelsBtn.type = "button";
    this.loadModelsBtn.title = "Volver a pedir la lista al proveedor";
    this.loadModelsBtn.addEventListener("click", () => void this.loadModels());
    const modelRow = make("div", "model-row");
    modelRow.append(modelCombo, this.loadModelsBtn);
    this.modelStatusEl = make("p", "save-status");
    this.modelStatusEl.setAttribute("aria-live", "polite");
    this.modelField = field("Modelo", this.modelInput.id, modelRow, this.modelMenu, this.modelStatusEl);

    // Cierra el desplegable al pulsar fuera de la tarjeta del modelo.
    document.addEventListener("pointerdown", (e) => {
      if (this.menuOpen && e.target instanceof Node && !this.modelField.contains(e.target)) this.closeMenu();
    });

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
    this.approvalInput = document.createElement("input");
    this.approvalInput.id = "lemo-approval";
    const approvalRow = checkbox(this.approvalInput, "Pedir permiso antes de usar mouse y teclado");

    // Pantalla: la que usa Lemo al empezar cada conversación (la del host o la de este PC).
    this.screenHostInput = document.createElement("input");
    this.screenHostInput.type = "radio";
    this.screenHostInput.name = "lemo-screen-default";
    this.screenHostInput.id = "lemo-screen-host";
    this.screenPcInput = document.createElement("input");
    this.screenPcInput.type = "radio";
    this.screenPcInput.name = "lemo-screen-default";
    this.screenPcInput.id = "lemo-screen-pc";
    this.screenHostLabel = make("span", "", "La del host");
    this.screenHostRow = make("label", "check");
    this.screenHostRow.append(this.screenHostInput, this.screenHostLabel);
    const screenHostHint = make(
      "p",
      "hint screen-hint",
      "Lemo usa el ratón y el teclado del portátil; en tu PC solo si se lo pides.",
    );
    this.screenUnpairedHint = make("p", "hint screen-hint", "Empareja un host para usar su pantalla.");
    const screenPcRow = make("label", "check");
    screenPcRow.append(this.screenPcInput, make("span", "", "La de este PC"));
    const screenChoices = make("div", "hands-choices");
    screenChoices.setAttribute("role", "radiogroup");
    screenChoices.append(this.screenHostRow, screenHostHint, this.screenUnpairedHint, screenPcRow);
    const screenNote = make("p", "hint", "Para activarla en el host: lemo-host screen on");
    const screenSection = section("Pantalla", screenChoices, screenNote);

    this.handsInput = document.createElement("input");
    this.handsInput.id = "lemo-hands";
    const handsRow = checkbox(this.handsInput, "Archivos y comandos");
    const handsNote = make(
      "p",
      "hint",
      "Lemo puede leer y escribir archivos y ejecutar comandos. Con un host emparejado lo hace allí; en este PC solo si se lo pides, y siempre con tu permiso.",
    );
    this.handsHostEl = make("p", "hint hands-host");
    this.handsInput.addEventListener("change", () => this.renderHandsPerms());
    const pcChoices = choiceGroup<HandsApprovalPc>("lemo-hands-pc", [
      ["all", "Pedir permiso para todo"],
      ["changes", "Solo para cambios y comandos (leer es libre)"],
      ["none", "No pedir permiso"],
    ]);
    const hostChoices = choiceGroup<HandsApprovalHost>("lemo-hands-host", [
      ["standard", "Comandos, borrar/mover y cambios fuera de ~/lemo"],
      ["outside", "Solo cambios fuera de ~/lemo (comandos libres)"],
      ["none", "No pedir permiso"],
    ]);
    this.handsPcInputs = pcChoices.inputs;
    this.handsHostInputs = hostChoices.inputs;
    for (const input of [...this.handsPcInputs.values(), ...this.handsHostInputs.values()]) {
      input.addEventListener("change", () => this.renderHandsPerms());
    }
    this.handsPcTitle = make("p", "field-label", "En este PC");
    this.handsHostTitle = make("p", "field-label", "En el host");
    this.handsPcWarn = make("p", "warn", "Lemo actuará sin preguntarte.");
    this.handsHostWarn = make("p", "warn", "Lemo actuará sin preguntarte.");
    this.handsPermsEl = make("div", "hands-perms");
    this.handsPermsEl.append(
      make("p", "hands-perms-title", "Permisos"),
      this.handsPcTitle,
      pcChoices.el,
      this.handsPcWarn,
      this.handsHostTitle,
      hostChoices.el,
      this.handsHostWarn,
    );
    this.historyInput = document.createElement("input");
    this.historyInput.id = "lemo-history";
    const historyRow = checkbox(this.historyInput, "Guardar mis conversaciones en este equipo");
    const historyNote = make(
      "p",
      "hint",
      "Se guardan cifradas, solo el texto (nunca capturas de pantalla). Las ves con el botón ☰ del chat.",
    );

    const aiPanel = this.panel(
      "ia",
      field("Proveedor", this.providerSelect.id, this.providerSelect),
      this.card,
    );

    // Memoria
    this.memoryInput = document.createElement("input");
    this.memoryInput.id = "lemo-memory";
    const memoryRow = checkbox(this.memoryInput, "Recordar cosas sobre mí entre conversaciones");
    const memoryNote = make(
      "p",
      "hint",
      "Lemo guarda aquí lo que le cuentas de ti para tenerlo en cuenta en próximas conversaciones. " +
        "Se guarda cifrado en este equipo. Los cambios se aplican a partir de la próxima conversación.",
    );
    this.memoryCountEl = make("span", "memory-count", "Recuerdos (0)");
    this.memoryClearBtn = make("button", "link-btn danger memory-clear interactive", "Borrar todo");
    this.memoryClearBtn.type = "button";
    this.memoryClearBtn.hidden = true;
    this.memoryClearBtn.addEventListener("click", () => this.onClearClick());
    const memoryHeader = make("div", "memory-header");
    memoryHeader.append(this.memoryCountEl, this.memoryClearBtn);
    this.memoryListEl = make("div", "memory-list");
    this.memoryStatusEl = make("p", "save-status");
    this.memoryStatusEl.setAttribute("aria-live", "polite");

    // Internet
    this.webSearchInput = document.createElement("input");
    this.webSearchInput.id = "lemo-web-search";
    this.webSearchInput.addEventListener("change", () => this.renderInternet());
    const webSearchRow = checkbox(this.webSearchInput, "Permitir que Lemo busque en internet");
    this.webSearchHintEl = make("p", "hint");
    this.webSearchWarnEl = make("p", "warn");
    this.searchKeyInput = textInput("lemo-search-key", "password");
    this.searchKeyInput.placeholder = "tvly-…";
    this.searchKeyInput.setAttribute("aria-label", "Clave de Tavily");
    this.searchActions = make("div", "auth-actions");
    this.searchKeyBlock = block([
      field("Clave de Tavily", this.searchKeyInput.id, this.searchKeyInput),
      this.searchActions,
    ]);
    this.searchStatusEl = make("p", "save-status");
    this.searchStatusEl.setAttribute("aria-live", "polite");
    const internetPanel = this.panel(
      "internet",
      webSearchRow,
      this.webSearchHintEl,
      this.webSearchWarnEl,
      this.searchKeyBlock,
      this.searchStatusEl,
      make("p", "hint", "Se aplica desde la próxima conversación."),
    );

    // Dónde se guardan: radio (el "host" exige un host emparejado) y bloque de emparejamiento o de estado.
    this.storageLocalInput = document.createElement("input");
    this.storageLocalInput.id = "lemo-storage-local";
    this.storageHostInput = document.createElement("input");
    this.storageHostInput.id = "lemo-storage-host";
    const storageOptions = make("div", "stt-options storage-options");
    storageOptions.setAttribute("role", "radiogroup");
    storageOptions.setAttribute("aria-label", "Dónde se guardan las conversaciones y los recuerdos");
    storageOptions.append(
      storageCard(this.storageLocalInput, "En este PC", "Conversaciones y recuerdos se guardan solo aquí."),
      storageCard(
        this.storageHostInput,
        "En el host",
        "Se guardan en tu Lemo Host y aquí queda una copia; si el host no responde, sigo trabajando con la copia y sincronizo al volver.",
      ),
    );
    this.storageUnpairedHint = make("p", "hint", "Primero empareja un host.");

    this.hostAddressInput = textInput("lemo-host-address", "text");
    this.hostAddressInput.placeholder = "192.168.1.176";
    this.hostAddressInput.addEventListener("input", () => this.renderHost());
    this.hostAddressInput.addEventListener("keydown", (e) => this.onPairKeydown(e));
    const addressHint = make("p", "hint", `Puerto ${HOST_DEFAULT_PORT} por defecto`);
    this.hostCodeInput = textInput("lemo-host-code", "text");
    this.hostCodeInput.placeholder = "XXXX-XXXX";
    this.hostCodeInput.maxLength = 12;
    this.hostCodeInput.classList.add("pair-code");
    this.hostCodeInput.addEventListener("input", () => this.onCodeInput());
    this.hostCodeInput.addEventListener("keydown", (e) => this.onPairKeydown(e));
    this.hostPairBtn = make("button", "btn btn-primary interactive", "Emparejar");
    this.hostPairBtn.type = "button";
    this.hostPairBtn.addEventListener("click", () => void this.pairHost());
    const pairRow = make("div", "auth-actions");
    pairRow.append(this.hostPairBtn);
    const pairHelp = make(
      "p",
      "hint",
      "En el equipo host ejecuta «lemo-host pair» y copia aquí el código y una de las direcciones que muestra.",
    );
    this.hostPairError = make("p", "save-status");
    this.hostPairError.setAttribute("aria-live", "polite");
    this.hostUnpairedBlock = block([
      field("Dirección del host", this.hostAddressInput.id, this.hostAddressInput, addressHint),
      field("Código", this.hostCodeInput.id, this.hostCodeInput),
      pairRow,
      pairHelp,
      this.hostPairError,
    ]);

    this.hostDot = make("span", "host-dot");
    this.hostDot.setAttribute("aria-hidden", "true");
    this.hostStatusText = make("span", "host-status-text");
    this.hostStatusText.setAttribute("role", "status");
    const statusRow = make("div", "host-status");
    statusRow.append(this.hostDot, this.hostStatusText);
    this.hostDetailsEl = make("div", "host-details");
    this.hostSyncBtn = make("button", "btn interactive", "Sincronizar ahora");
    this.hostSyncBtn.type = "button";
    this.hostSyncBtn.addEventListener("click", () => void this.syncNow());
    this.hostForgetBtn = make("button", "link-btn danger interactive", "Olvidar host");
    this.hostForgetBtn.type = "button";
    this.hostForgetBtn.addEventListener("click", () => this.onForgetClick());
    const hostActions = make("div", "auth-actions");
    hostActions.append(this.hostSyncBtn, this.hostForgetBtn);
    this.hostActionError = make("p", "save-status");
    this.hostActionError.setAttribute("aria-live", "polite");
    this.hostPairedBlock = block([statusRow, this.hostDetailsEl, hostActions, this.hostActionError]);

    const storageSection = section(
      "Dónde se guardan",
      storageOptions,
      this.storageUnpairedHint,
      this.hostUnpairedBlock,
      this.hostPairedBlock,
    );

    const memoryPanel = this.panel(
      "memory",
      storageSection,
      memoryRow,
      memoryNote,
      memoryHeader,
      this.memoryListEl,
      this.memoryStatusEl,
      section("Conversaciones", historyRow, historyNote),
    );

    // Voz: se puede probar aunque la lectura esté desactivada; con la casilla apagada se ve atenuada.
    this.voiceInput = document.createElement("input");
    this.voiceInput.id = "lemo-voice";
    const voiceToggle = checkbox(this.voiceInput, "Leer respuestas en voz alta");
    this.voiceInput.addEventListener("change", () => this.renderVoiceDim());

    this.voiceNameSelect = document.createElement("select");
    this.voiceNameSelect.id = "lemo-voice-name";
    this.voiceRateInput = rangeInput("lemo-voice-rate", VOICE_LIMITS.rate);
    this.voiceRateValue = make("span", "range-value");
    this.voiceRateInput.addEventListener("input", () => this.renderVoiceValues());
    this.voicePitchInput = rangeInput("lemo-voice-pitch", VOICE_LIMITS.pitch);
    this.voicePitchValue = make("span", "range-value");
    this.voicePitchInput.addEventListener("input", () => this.renderVoiceValues());

    this.voicePreviewBtn = make("button", "btn interactive", "▶ Probar voz");
    this.voicePreviewBtn.type = "button";
    this.voicePreviewBtn.addEventListener("click", () => this.togglePreview());
    const previewRow = make("div", "voice-preview-row");
    previewRow.append(this.voicePreviewBtn);

    this.voiceControls = make("div", "voice-controls");
    this.voiceControls.append(
      field("Voz", this.voiceNameSelect.id, this.voiceNameSelect),
      rangeField("Velocidad", this.voiceRateInput, this.voiceRateValue),
      rangeField("Tono", this.voicePitchInput, this.voicePitchValue),
      previewRow,
    );

    const voiceHint = make(
      "p",
      "hint",
      "Lemo usa las voces instaladas en Windows. Puedes añadir más (de otros acentos o idiomas) en la " +
        "configuración de voz de Windows; aparecerán aquí al volver a abrir Ajustes.",
    );
    const openVoices = make("button", "link-btn interactive", "Añadir voces en Windows");
    openVoices.type = "button";
    openVoices.addEventListener("click", () => window.lemo.openVoiceSettings());
    // Las voces se cargan de forma asíncrona: la lista se rehace al estar lista, sin perder la elección.
    onVoicesChanged(() => this.renderVoiceOptions(this.voiceNameSelect.value));

    this.stt = buildSttControls();
    this.stt.radios.forEach((input) => input.addEventListener("change", () => this.renderStt()));
    this.stt.whisperModel.addEventListener("change", () => this.renderStt());
    this.stt.downloadBtn.addEventListener("click", () => void this.downloadWhisper());
    this.stt.testBtn.addEventListener("click", () => void this.toggleMicTest());
    this.stt.gpuNote.hidden = true;
    void hasWebGpu().then((ok) => {
      this.stt.gpuNote.hidden = ok;
    });

    const voicePanel = this.panel("voice", voiceToggle, this.voiceControls, voiceHint, openVoices, this.stt.el);

    const generalPanel = this.panel(
      "general",
      field("Atajo para mostrar/esconder", this.hotkeyInput.id, this.hotkeyInput),
      field("Atajo para detener", this.stopHotkeyInput.id, this.stopHotkeyInput),
      field("Esconderse tras (minutos, 0 = nunca)", this.idleInput.id, this.idleInput),
      approvalRow,
      screenSection,
      handsRow,
      handsNote,
      this.handsHostEl,
      this.handsPermsEl,
    );

    // Pie fijo: estado a la izquierda, Guardar a la derecha.
    const footer = make("div", "settings-footer");
    this.dirtyEl = make("span", "dirty-note", "Cambios sin guardar");
    this.dirtyEl.hidden = true;
    this.statusEl = make("span", "save-status");
    this.statusEl.setAttribute("aria-live", "polite");
    const statusGroup = make("div", "settings-footer-status");
    statusGroup.append(this.dirtyEl, this.statusEl);
    this.saveBtn = make("button", "btn btn-primary", "Guardar");
    this.saveBtn.type = "submit";
    footer.append(statusGroup, this.saveBtn);

    body.append(aiPanel, memoryPanel, internetPanel, voicePanel, generalPanel);
    form.append(body, footer);
    this.el.append(header, tabBar, form);
    // Suscripción única: el bloque de Lemo Host se mantiene al día mientras Ajustes está visible.
    window.lemo.onHostStatus((s) => this.onHostStatus(s));
    this.renderHost();
    this.selectTab(this.tab, false);
  }

  /** Crea el panel de una pestaña (oculto hasta que se selecciona). */
  private panel(id: SettingsTab, ...children: Node[]): HTMLElement {
    const el = make("div", "settings-panel");
    el.id = `lemo-panel-${id}`;
    el.setAttribute("role", "tabpanel");
    el.setAttribute("aria-labelledby", `lemo-tab-${id}`);
    el.tabIndex = 0;
    el.append(...children);
    this.panels.set(id, el);
    return el;
  }

  /** Activa una pestaña. Con `focus`, también mueve el foco a su botón. */
  private selectTab(id: SettingsTab, focus: boolean): void {
    this.closeMenu();
    this.stopPreview();
    this.stopMicTest();
    this.tab = id;
    this.tabButtons.forEach((btn, tabId) => {
      const on = tabId === id;
      btn.setAttribute("aria-selected", String(on));
      btn.tabIndex = on ? 0 : -1;
      btn.classList.toggle("active", on);
    });
    this.panels.forEach((el, tabId) => {
      el.hidden = tabId !== id;
    });
    if (focus) this.tabButtons.get(id)?.focus();
  }

  /** Flechas izquierda/derecha (también Inicio/Fin) cambian de pestaña. */
  private onTabKeydown(e: KeyboardEvent, id: SettingsTab): void {
    const last = SETTINGS_TABS.length - 1;
    const index = SETTINGS_TABS.findIndex((t) => t.id === id);
    let next: number;
    switch (e.key) {
      case "ArrowRight":
        next = index >= last ? 0 : index + 1;
        break;
      case "ArrowLeft":
        next = index <= 0 ? last : index - 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    e.preventDefault();
    const target = SETTINGS_TABS[next];
    if (target) this.selectTab(target.id, true);
  }

  /** Marca cambios pendientes. Las claves (acción inmediata) no cuentan. */
  private onFormEdit(e: Event): void {
    if (e.target === this.keyInput || e.target === this.searchKeyInput) return;
    this.setDirty(true);
  }

  private setDirty(on: boolean): void {
    this.dirtyEl.hidden = !on;
    this.saveBtn.classList.toggle("is-dirty", on);
  }

  /** Muestra la vista y carga los ajustes actuales. */
  async show(): Promise<void> {
    this.el.hidden = false;
    this.setStatus("", false);
    this.modelCache.clear();
    this.modelErrors.clear();
    try {
      this.fill(await window.lemo.getSettings());
      this.autoLoadModels();
    } catch (err) {
      this.setStatus(`No se pudieron cargar los ajustes: ${errorText(err)}`, true);
    }
    void this.loadMemories();
    void this.refreshHost();
    this.startHostClock();
  }

  hide(): void {
    this.el.hidden = true;
    this.closeMenu();
    this.disarmClear();
    this.disarmForget();
    this.stopHostClock();
    this.stopPreview();
    this.stopMicTest();
  }

  /** Abre una pestaña concreta (p. ej. IA, desde el aviso de falta de clave de OpenAI). */
  openTab(id: SettingsTab): void {
    this.selectTab(id, false);
  }

  // ---------- Voz ----------

  /**
   * Rellena el desplegable de voces con las instaladas. `selectedName` es la voz a seleccionar;
   * si no está instalada se mantiene como "<nombre> (no instalada)" para no perder la elección.
   */
  private renderVoiceOptions(selectedName: string): void {
    const select = this.voiceNameSelect;
    const installed = listVoices();
    const spanish = installed.filter(isSpanishVoice);
    const others = installed.filter((v) => !isSpanishVoice(v));

    select.replaceChildren(new Option("Automática (español)", ""));
    const groups: ReadonlyArray<[string, SpeechSynthesisVoice[]]> = [
      ["Español", spanish],
      ["Otros idiomas", others],
    ];
    for (const [label, voices] of groups) {
      if (voices.length === 0) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const v of voices) {
        group.append(new Option(`${shortVoiceName(v.name)} — ${v.lang}`, v.name));
      }
      select.append(group);
    }
    if (selectedName && !installed.some((v) => v.name === selectedName)) {
      select.add(new Option(`${selectedName} (no instalada)`, selectedName));
    }
    select.value = selectedName;
  }

  private renderVoiceValues(): void {
    this.voiceRateValue.textContent = `${formatDecimal(Number(this.voiceRateInput.value))}×`;
    this.voicePitchValue.textContent = formatDecimal(Number(this.voicePitchInput.value));
  }

  /** Con la lectura desactivada los controles se ven atenuados (siguen usables para probarlos). */
  private renderVoiceDim(): void {
    this.voiceControls.classList.toggle("is-off", !this.voiceInput.checked);
  }

  /** Lee el texto de prueba con los valores actuales del formulario (sin guardar). */
  private togglePreview(): void {
    if (this.previewing) {
      this.stopPreview();
      return;
    }
    speak(VOICE_PREVIEW_TEXT, {
      voiceName: this.voiceNameSelect.value,
      rate: roundTenth(Number(this.voiceRateInput.value)),
      pitch: roundTenth(Number(this.voicePitchInput.value)),
    }, {
      // Al terminar (o cancelarse, p. ej. por otra lectura) el botón vuelve a "Probar voz".
      onEnd: () => this.setPreviewing(false),
    });
    // isSpeaking() ya es true aquí, sin esperar al evento de inicio.
    this.setPreviewing(isSpeaking());
  }

  private stopPreview(): void {
    if (!this.previewing) return;
    cancelSpeech();
    this.setPreviewing(false);
  }

  private setPreviewing(on: boolean): void {
    this.previewing = on;
    this.voicePreviewBtn.textContent = on ? "■ Detener" : "▶ Probar voz";
  }

  // ---------- Reconocimiento de voz ----------

  /** Motor elegido en el formulario (sin guardar). */
  private sttEngine(): SttEngine {
    for (const [id, input] of this.stt.radios) {
      if (input.checked) return id;
    }
    return "whisper";
  }

  /** Muestra solo el bloque del motor elegido y el estado de su clave o modelo. */
  private renderStt(): void {
    const engine = this.sttEngine();
    this.stt.whisperBlock.hidden = engine !== "whisper";
    this.stt.windowsBlock.hidden = engine !== "windows";
    this.stt.openaiBlock.hidden = engine !== "openai";
    if (engine === "whisper") void this.refreshWhisperStatus();
    const hasKey = this.state?.auth.openai.hasKey === true;
    this.stt.openaiText.textContent = hasKey
      ? "Se usará tu clave de OpenAI."
      : "No tienes una clave de OpenAI guardada: añádela en la pestaña IA eligiendo OpenAI como proveedor.";
    this.stt.openaiText.classList.toggle("warn", !hasKey);
  }

  private async refreshWhisperStatus(): Promise<void> {
    const model = this.stt.whisperModel.value as WhisperModel;
    const status = await whisperModelStatus(model);
    // Si el usuario cambió de modelo mientras tanto, esta respuesta ya no vale.
    if (model !== this.stt.whisperModel.value) return;
    this.stt.whisperStatus.textContent = status.downloaded ? "Descargado ✓" : "No descargado";
    this.stt.downloadBtn.hidden = status.downloaded;
  }

  /** Descarga (o carga) el modelo elegido en el formulario, con barra de progreso. */
  private async downloadWhisper(): Promise<void> {
    if (this.sttBusy) return;
    const model = this.stt.whisperModel.value as WhisperModel;
    const label = WHISPER_MODELS[model].label;
    this.sttBusy = true;
    this.stt.downloadBtn.disabled = true;
    this.stt.progress.hidden = false;
    this.setProgress(0);
    this.setSttMessage(`Descargando Whisper (${label})…`, false);
    try {
      await prepareWhisper(model, (p) => {
        if (p.phase === "download") {
          this.setProgress(p.fraction ?? 0);
          const pct = p.fraction === undefined ? "" : ` ${formatPercent(p.fraction)}`;
          this.setSttMessage(`Descargando Whisper (${label})…${pct}`, false);
        } else if (p.phase === "load") {
          this.setProgress(1);
          this.setSttMessage("Preparando Whisper…", false);
        }
      });
      this.setSttMessage("Modelo listo ✓", false);
    } catch (err) {
      this.setSttMessage(errorText(err), true);
    } finally {
      this.sttBusy = false;
      this.stt.downloadBtn.disabled = false;
      this.stt.progress.hidden = true;
      void this.refreshWhisperStatus();
    }
  }

  private setProgress(fraction: number): void {
    this.stt.progressFill.style.width = formatPercent(fraction);
  }

  private setSttMessage(text: string, isError: boolean): void {
    this.stt.msg.textContent = text;
    this.stt.msg.classList.toggle("error", isError);
  }

  /** Escucha una frase con el motor y el modelo del formulario (sin guardar). Otra pulsación la detiene. */
  private async toggleMicTest(): Promise<void> {
    if (this.micTest) {
      this.micTest.stop();
      return;
    }
    const engine = this.sttEngine();
    const model = this.stt.whisperModel.value as WhisperModel;
    const rec = createRecognizer(engine, { whisperModel: model });
    const seq = ++this.micTestSeq;
    this.micTest = rec;
    this.stt.testBtn.textContent = MIC_TEST_STOP_LABEL;
    this.setTestResult("", false);
    try {
      if (engine === "whisper") {
        this.setTestResult("Preparando Whisper…", false);
        await prepareWhisper(model);
      }
      if (seq !== this.micTestSeq) return;
      this.setTestResult("Di una frase…", false);
      const text = await rec.listenOnce({
        endSilenceMs: 1000,
        startTimeoutMs: 8000,
        maxPhraseMs: 30000,
        onState: (state) => {
          if (seq === this.micTestSeq && state === "transcribing") this.setTestResult("Transcribiendo…", false);
        },
        onLevel: (level) => {
          if (seq === this.micTestSeq) this.setMeter(level);
        },
      });
      if (seq === this.micTestSeq) this.setTestResult(text ? `Entendí: «${text}»` : "No oí nada.", false);
    } catch (err) {
      if (seq === this.micTestSeq) this.setTestResult(errorText(err), true);
    }
    // Solo la prueba vigente limpia el estado (stopMicTest ya lo ha hecho si la cancelaron).
    if (seq === this.micTestSeq) {
      this.micTest = null;
      rec.dispose();
      this.stt.testBtn.textContent = MIC_TEST_LABEL;
      this.setMeter(0);
    }
  }

  /** Corta la prueba del micrófono (al cambiar de pestaña o esconder los ajustes). */
  private stopMicTest(): void {
    const rec = this.micTest;
    if (!rec) return;
    this.micTest = null;
    this.micTestSeq++;
    rec.abort();
    rec.dispose();
    this.stt.testBtn.textContent = MIC_TEST_LABEL;
    this.setMeter(0);
    this.setTestResult("", false);
  }

  private setMeter(level: number): void {
    this.stt.meterFill.style.transform = `scaleX(${Math.min(1, Math.max(0, level)).toFixed(3)})`;
  }

  private setTestResult(text: string, isError: boolean): void {
    this.stt.testResult.textContent = text;
    this.stt.testResult.classList.toggle("error", isError);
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
    this.renderVoiceOptions(s.voiceName);
    this.voiceRateInput.value = String(s.voiceRate);
    this.voicePitchInput.value = String(s.voicePitch);
    this.renderVoiceValues();
    this.renderVoiceDim();
    this.approvalInput.checked = s.requireApproval;
    this.handsInput.checked = s.handsTools;
    for (const [value, input] of this.handsPcInputs) input.checked = value === s.handsApprovalPc;
    for (const [value, input] of this.handsHostInputs) input.checked = value === s.handsApprovalHost;
    this.historyInput.checked = s.saveHistory;
    this.memoryInput.checked = s.memory;
    this.webSearchInput.checked = s.webSearch;
    this.storageLocalInput.checked = s.storageTarget !== "host";
    this.storageHostInput.checked = s.storageTarget === "host";
    this.screenHostInput.checked = s.screenDefault === "host";
    this.screenPcInput.checked = s.screenDefault === "pc";
    this.renderHost();
    for (const [id, input] of this.stt.radios) input.checked = id === s.sttEngine;
    this.stt.whisperModel.value = s.whisperModel;
    this.renderStt();
    this.keyInput.value = "";
    this.setCardStatus("", false);
    this.loadControls();
    this.renderCard();
    this.searchMsg = { text: "", isError: false };
    this.renderInternet();
    this.setDirty(false);
  }

  /** Vuelca el borrador del proveedor seleccionado en los controles de modelo, URL y visión. */
  private loadControls(): void {
    const cfg = this.drafts[this.selected];
    this.closeMenu();
    this.baseUrlInput.value = cfg.baseUrl;
    this.baseUrlInput.placeholder =
      this.selected === "ollama" ? "http://localhost:11434/v1" : "https://…/v1";
    this.modelInput.value = cfg.model;
    this.visionInput.checked = cfg.vision;
    this.loadModelsBtn.disabled = this.modelsLoading.has(this.selected);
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

  // ---------- Desplegable de modelos ----------

  private onModelInput(): void {
    this.syncVisionFromModel();
    if (this.menuOpen) {
      this.menuFilter = this.modelInput.value.trim();
      this.renderMenu();
    } else {
      this.openMenu(this.modelInput.value.trim(), false);
    }
  }

  private onToggleClick(): void {
    if (this.menuOpen) this.closeMenu();
    else this.openMenu("", true);
    this.modelInput.focus();
  }

  private onModelKeydown(e: KeyboardEvent): void {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!this.menuOpen) this.openMenu("", true);
        else this.moveActive(1);
        break;
      case "ArrowUp":
        if (!this.menuOpen) return;
        e.preventDefault();
        this.moveActive(-1);
        break;
      case "Enter": {
        if (!this.menuOpen) return;
        e.preventDefault();
        const picked = this.menuModels[this.activeIndex];
        if (picked) this.selectModel(picked.id);
        else this.closeMenu();
        break;
      }
      case "Escape":
        if (!this.menuOpen) return;
        e.preventDefault();
        e.stopPropagation();
        this.closeMenu();
        break;
      case "Tab":
        this.closeMenu();
        break;
      default:
        break;
    }
  }

  /** Abre el desplegable. Con `filter` vacío muestra todos los modelos en caché. */
  private openMenu(filter: string, scrollToCurrent: boolean): void {
    this.menuOpen = true;
    this.menuFilter = filter;
    this.modelMenu.hidden = false;
    this.modelInput.setAttribute("aria-expanded", "true");
    this.modelToggle.setAttribute("aria-expanded", "true");
    if (!this.modelCache.has(this.selected) && !this.modelsLoading.has(this.selected)) void this.loadModels();
    this.renderMenu();
    if (scrollToCurrent) {
      const current = this.modelInput.value.trim();
      const idx = this.menuModels.findIndex((m) => m.id === current);
      if (idx >= 0) this.setActive(idx, true);
    }
  }

  private closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuFilter = "";
    this.menuModels = [];
    this.menuOptions = [];
    this.activeIndex = -1;
    this.modelMenu.replaceChildren();
    this.modelMenu.hidden = true;
    this.modelInput.setAttribute("aria-expanded", "false");
    this.modelInput.removeAttribute("aria-activedescendant");
    this.modelToggle.setAttribute("aria-expanded", "false");
  }

  /** Reconstruye las opciones según la caché, el filtro y el estado de carga. */
  private renderMenu(): void {
    if (!this.menuOpen) return;
    const provider = this.selected;
    const cached = this.modelCache.get(provider);
    const rows: HTMLElement[] = [];
    this.menuModels = [];
    this.menuOptions = [];
    this.activeIndex = -1;

    if (cached === undefined) {
      if (this.modelsLoading.has(provider)) {
        rows.push(make("div", "model-menu-msg", "Cargando modelos…"));
      } else {
        const err = this.modelErrors.get(provider);
        rows.push(make("div", err ? "model-menu-msg error" : "model-menu-msg", err ?? "No hay modelos cargados."));
      }
    } else if (cached.length === 0) {
      rows.push(make("div", "model-menu-msg", "El proveedor no devolvió modelos."));
    } else {
      const query = this.menuFilter.toLowerCase();
      this.menuModels = query
        ? cached.filter((m) => m.id.toLowerCase().includes(query) || m.label.toLowerCase().includes(query))
        : [...cached];
      if (this.menuModels.length === 0) {
        rows.push(make("div", "model-menu-msg", "Ningún modelo coincide. Puedes escribir el id a mano."));
      }
      const current = this.modelInput.value.trim();
      this.menuModels.forEach((m, i) => {
        const opt = this.modelOption(m, i, m.id === current);
        this.menuOptions.push(opt);
        rows.push(opt);
      });
    }
    this.modelMenu.replaceChildren(...rows);
  }

  private modelOption(m: ModelInfo, index: number, selected: boolean): HTMLDivElement {
    const label = m.label || m.id;
    const opt = make("div", "model-option interactive");
    opt.id = `lemo-model-opt-${index}`;
    opt.setAttribute("role", "option");
    opt.setAttribute("aria-selected", String(selected));

    const head = make("div", "model-option-head");
    head.append(make("span", "model-option-label", label));
    if (m.vision === true) head.append(make("span", "model-option-badge", "ve pantalla"));
    if (selected) head.append(make("span", "model-option-check", "✓"));
    opt.append(head);
    if (label !== m.id) opt.append(make("span", "model-option-id", m.id));

    opt.addEventListener("pointerenter", () => this.setActive(index, false));
    opt.addEventListener("click", () => this.selectModel(m.id));
    return opt;
  }

  private moveActive(delta: number): void {
    const last = this.menuOptions.length - 1;
    if (last < 0) return;
    const next = this.activeIndex < 0 ? (delta > 0 ? 0 : last) : Math.min(last, Math.max(0, this.activeIndex + delta));
    this.setActive(next, true);
  }

  /** Marca la opción activa (aria-activedescendant) y, si `scroll`, la lleva a la vista. */
  private setActive(index: number, scroll: boolean): void {
    this.menuOptions[this.activeIndex]?.classList.remove("active");
    this.activeIndex = index;
    const opt = this.menuOptions[index];
    if (!opt) {
      this.modelInput.removeAttribute("aria-activedescendant");
      return;
    }
    opt.classList.add("active");
    this.modelInput.setAttribute("aria-activedescendant", opt.id);
    if (scroll) opt.scrollIntoView({ block: "nearest" });
  }

  private selectModel(id: string): void {
    this.modelInput.value = id;
    this.syncVisionFromModel();
    this.setDirty(true);
    this.closeMenu();
    this.modelInput.focus();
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
    this.renderInternet();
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
    this.modelsLoading.add(provider);
    this.modelErrors.delete(provider);
    this.loadModelsBtn.disabled = true;
    this.setModelStatus("Cargando…", false);
    this.renderMenu();
    try {
      const models = await window.lemo.listModels(provider);
      this.modelCache.set(provider, models);
      if (provider === this.selected) {
        this.setModelStatus(
          models.length > 0
            ? `${models.length} modelos disponibles con tu cuenta.`
            : "El proveedor no devolvió modelos.",
          false,
        );
      }
    } catch (err) {
      const message = errorText(err);
      this.modelErrors.set(provider, message);
      if (provider === this.selected) this.setModelStatus(message, true);
    } finally {
      this.modelsLoading.delete(provider);
      if (provider === this.selected) {
        this.loadModelsBtn.disabled = false;
        this.renderMenu();
      }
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
    this.renderInternet();
    this.renderStt();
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

  // ---------- Memoria ----------

  /** Carga los recuerdos guardados y reconstruye la lista. */
  private async loadMemories(): Promise<void> {
    try {
      this.renderMemories(await window.lemo.listMemories());
      this.setMemoryStatus("", false);
    } catch (err) {
      this.setMemoryStatus(`No se pudieron cargar los recuerdos: ${errorText(err)}`, true);
    }
  }

  /** Muestra los recuerdos del más reciente al más antiguo (la lista llega del más antiguo). */
  private renderMemories(items: readonly MemoryItem[]): void {
    const newestFirst = [...items].reverse();
    this.memoryCountEl.textContent = `Recuerdos (${items.length})`;
    this.memoryClearBtn.hidden = items.length === 0;
    if (items.length === 0) this.disarmClear();

    const rows: Node[] =
      newestFirst.length === 0
        ? [make("p", "hint memory-empty", "Aún no recuerdo nada sobre ti.")]
        : newestFirst.map((item) => this.memoryRow(item));
    this.memoryListEl.replaceChildren(...rows);
  }

  private memoryRow(item: MemoryItem): HTMLDivElement {
    const row = make("div", "memory-row");
    const text = make("p", "memory-text", item.text);
    const forget = make("button", "memory-forget interactive", "×");
    forget.type = "button";
    forget.title = "Olvidar este recuerdo";
    forget.setAttribute("aria-label", "Olvidar este recuerdo");
    forget.addEventListener("click", () => void this.forgetMemory(item.id));
    row.append(text, forget);
    return row;
  }

  private async forgetMemory(id: string): Promise<void> {
    this.setMemoryStatus("", false);
    try {
      this.renderMemories(await window.lemo.deleteMemory(id));
    } catch (err) {
      this.setMemoryStatus(`No se pudo olvidar: ${errorText(err)}`, true);
    }
  }

  /** Primer clic: pide confirmación. Segundo clic dentro de la ventana: borra todo. */
  private onClearClick(): void {
    if (!this.clearArmed) {
      this.armClear();
      return;
    }
    this.disarmClear();
    void this.clearAllMemories();
  }

  private armClear(): void {
    this.clearArmed = true;
    this.memoryClearBtn.textContent = "¿Seguro? Pulsa otra vez para borrar todo";
    this.memoryClearBtn.classList.add("armed");
    this.clearTimer = window.setTimeout(() => this.disarmClear(), 4000);
  }

  private disarmClear(): void {
    if (this.clearTimer !== null) window.clearTimeout(this.clearTimer);
    this.clearTimer = null;
    this.clearArmed = false;
    this.memoryClearBtn.textContent = "Borrar todo";
    this.memoryClearBtn.classList.remove("armed");
  }

  private async clearAllMemories(): Promise<void> {
    this.memoryClearBtn.disabled = true;
    try {
      await window.lemo.clearMemories();
      await this.loadMemories();
    } catch (err) {
      this.setMemoryStatus(`No se pudieron borrar los recuerdos: ${errorText(err)}`, true);
    } finally {
      this.memoryClearBtn.disabled = false;
    }
  }

  // ---------- Internet ----------

  /** Refresca la sección Internet según el proveedor elegido, la casilla y si hay clave de Tavily. */
  private renderInternet(): void {
    const s = this.state;
    if (!s) return;
    const mode = webSearchMode(this.selected);
    const keySaved = s.tavilyKeySaved;

    if (mode === "native") {
      const info = getProvider(this.selected);
      let text = `Con ${info.label} usa la búsqueda del propio proveedor. Puede tener un coste adicional por búsqueda.`;
      if (this.selected === "anthropic") text += " Lemo también puede leer páginas web.";
      this.webSearchHintEl.textContent = text;
    } else {
      this.webSearchHintEl.textContent =
        "Este proveedor no tiene búsqueda propia: Lemo usa Tavily (gratis hasta 1.000 búsquedas al mes) con tu clave.";
    }
    const missingKey = mode === "tavily" && this.webSearchInput.checked && !keySaved;
    this.webSearchWarnEl.textContent = missingKey ? "Guarda una clave de Tavily para activarla." : "";
    this.webSearchWarnEl.hidden = !missingKey;

    this.searchKeyBlock.hidden = mode !== "tavily" && !keySaved;
    const saveBtn = this.actionButton("Guardar clave", "btn btn-primary", this.searchBusy, () => void this.saveSearchKey());
    const getKey = this.actionButton("Conseguir una clave", "link-btn", false, () =>
      window.lemo.openExternal(TAVILY_URL),
    );
    const actions: HTMLElement[] = [saveBtn, getKey];
    if (keySaved) {
      actions.push(
        this.actionButton("Quitar clave", "link-btn danger", this.searchBusy, () => void this.runSearchKey("", "Clave de Tavily borrada.")),
      );
    }
    this.searchActions.replaceChildren(...actions);
    this.renderSearchStatus();
  }

  /** Muestra el último mensaje de la sección o, si no hay, el estado de la clave guardada. */
  private renderSearchStatus(): void {
    const keySaved = this.state?.tavilyKeySaved === true;
    let text = this.searchMsg.text;
    let isError = this.searchMsg.isError;
    if (!text && keySaved) {
      text = "Clave de Tavily guardada (cifrada en este equipo).";
      isError = false;
    }
    this.searchStatusEl.textContent = text;
    this.searchStatusEl.classList.toggle("error", isError);
  }

  private async saveSearchKey(): Promise<void> {
    const value = this.searchKeyInput.value.trim();
    if (!value) {
      this.setSearchStatus("Escribe la clave antes de guardarla.", true);
      return;
    }
    await this.runSearchKey(value, "Clave de Tavily guardada.");
  }

  /** Guarda o borra (key = "") la clave de Tavily y refresca el estado devuelto por main. */
  private async runSearchKey(key: string, okText: string): Promise<void> {
    this.searchBusy = true;
    this.setSearchStatus("", false);
    this.renderInternet();
    try {
      this.applyState(await window.lemo.setSearchKey(key));
      this.searchKeyInput.value = "";
      this.setSearchStatus(okText, false);
    } catch (err) {
      this.setSearchStatus(errorText(err), true);
    } finally {
      this.searchBusy = false;
      this.renderInternet();
    }
  }

  private setSearchStatus(text: string, isError: boolean): void {
    this.searchMsg = { text, isError };
    this.renderSearchStatus();
  }

  // ---------- Lemo Host ----------

  /** Estado en vivo desde main. Si el host ya no está emparejado, la radio vuelve a "En este PC". */
  private onHostStatus(s: HostStatus): void {
    this.hostStatus = s;
    if (s.state === "unpaired") this.setStorageRadio("local");
    this.renderHost();
  }

  /** Pide el estado actual (al abrir Ajustes). */
  private async refreshHost(): Promise<void> {
    try {
      this.hostStatus = await window.lemo.getHostStatus();
      this.renderHost();
    } catch {
      // Sin estado nuevo: se mantiene el último conocido.
    }
  }

  /**
   * Marca el destino sin pasar por el formulario: no ensucia "Cambios sin guardar" porque main ya
   * guardó storageTarget al emparejar o al olvidar el host.
   */
  private setStorageRadio(target: StorageTarget): void {
    this.storageHostInput.checked = target === "host";
    this.storageLocalInput.checked = target === "local";
    if (this.state) this.state = { ...this.state, storageTarget: target };
  }

  /** Línea bajo "Archivos y comandos" y nombre del host en "Permisos", según haya host emparejado. */
  private renderHandsHost(): void {
    const s = this.hostStatus;
    const paired = s.state !== "unpaired";
    const name = s.hostName || s.address || "tu host";
    this.handsHostEl.textContent = paired
      ? `Actúa en ${name} por defecto. Para activar sus manos, en el host: lemo-host tools on`
      : "Sin host: solo en este PC, con permiso cada vez.";
    this.handsHostTitle.textContent = paired ? `En ${name}` : "En el host";
    this.renderHandsPerms();
  }

  /**
   * Subgrupo "Permisos": se atenúa sin "Archivos y comandos"; los permisos del host no aplican sin
   * host. Avisa cuando se elige "No pedir permiso" (solo si esa parte está activa).
   */
  private renderHandsPerms(): void {
    const on = this.handsInput.checked;
    const paired = this.hostStatus.state !== "unpaired";
    for (const input of this.handsPcInputs.values()) input.disabled = !on;
    for (const input of this.handsHostInputs.values()) input.disabled = !on || !paired;
    this.handsPermsEl.classList.toggle("is-off", !on);
    this.handsPcWarn.hidden = !(on && this.handsPcInputs.get("none")?.checked === true);
    this.handsHostWarn.hidden = !(on && paired && this.handsHostInputs.get("none")?.checked === true);
  }

  /** Pinta el bloque de Lemo Host: emparejar (sin host) o estado y acciones (con host). */
  private renderHost(): void {
    this.renderHandsHost();
    this.renderScreen();
    const s = this.hostStatus;
    const unpaired = s.state === "unpaired";
    this.storageHostInput.disabled = unpaired;
    this.storageUnpairedHint.hidden = !unpaired;
    this.hostUnpairedBlock.hidden = !unpaired;
    this.hostPairedBlock.hidden = unpaired;

    this.hostPairBtn.disabled =
      this.pairBusy || !this.hostAddressInput.value.trim() || !normalizePairCode(this.hostCodeInput.value);
    this.hostPairBtn.textContent = this.pairBusy ? "Emparejando…" : "Emparejar";

    if (!unpaired) this.renderPaired(s);
  }

  /**
   * Opción "La del host" de la sección Pantalla: nombre del host y aviso si no hay host emparejado.
   * Sin host la opción queda deshabilitada y se muestra "La de este PC".
   */
  private renderScreen(): void {
    const s = this.hostStatus;
    const paired = s.state !== "unpaired";
    const name = s.hostName || s.address || "tu host";
    this.screenHostLabel.textContent = paired ? `La del host (${name})` : "La del host";
    this.screenHostInput.disabled = !paired;
    this.screenHostRow.classList.toggle("is-off", !paired);
    this.screenUnpairedHint.hidden = paired;
    if (!paired && this.screenHostInput.checked) this.screenPcInput.checked = true;
  }

  private renderPaired(s: HostStatus): void {
    const name = s.hostName || s.address || "tu host";
    let text: string;
    switch (s.state) {
      case "online":
        text = `Conectado a ${name}`;
        break;
      case "connecting":
        text = "Conectando…";
        break;
      case "paused":
        text = `Emparejado con ${name} (no se usa: guardando solo en este PC)`;
        break;
      case "offline":
        text = `Sin conexión con ${name}: guardando en este PC`;
        break;
      default:
        text = s.message || "Error con el host.";
        break;
    }
    this.hostDot.className = `host-dot ${s.state}`;
    this.hostStatusText.textContent = text;
    this.hostStatusText.classList.toggle("error", s.state === "error");

    const lines: HTMLElement[] = [];
    if (s.address) lines.push(make("p", "hint host-detail", `Dirección: ${s.address}`));
    if (s.fingerprint) {
      const fp = make("p", "hint host-detail", `Huella: ${s.fingerprint.slice(0, HOST_FINGERPRINT_CHARS)}…`);
      fp.title = s.fingerprint;
      lines.push(fp);
    }
    const sync =
      s.lastSyncAt === undefined
        ? "todavía no"
        : formatRelative(s.lastSyncAt, Date.now());
    lines.push(make("p", "hint host-detail", `Última sincronización: ${sync}`));
    if (s.pending > 0) {
      lines.push(make("p", "hint host-detail", `${s.pending} ${s.pending === 1 ? "cambio pendiente" : "cambios pendientes"}`));
    }
    if (s.state === "offline" && s.message) lines.push(make("p", "hint host-detail", s.message));
    this.hostDetailsEl.replaceChildren(...lines);

    this.hostSyncBtn.textContent = this.hostBusy ? "Sincronizando…" : "Sincronizar ahora";
    this.hostSyncBtn.disabled = this.hostBusy || s.state === "connecting" || s.state === "paused";
    this.hostForgetBtn.disabled = this.hostBusy;
  }

  private startHostClock(): void {
    this.stopHostClock();
    this.hostClock = window.setInterval(() => {
      if (!this.el.hidden) this.renderHost();
    }, HOST_CLOCK_MS);
  }

  private stopHostClock(): void {
    if (this.hostClock !== null) window.clearInterval(this.hostClock);
    this.hostClock = null;
  }

  /** Código en mayúsculas mientras se escribe, con el cursor en su sitio. */
  private onCodeInput(): void {
    const el = this.hostCodeInput;
    const upper = el.value.toUpperCase();
    if (upper !== el.value) {
      const pos = el.selectionStart;
      el.value = upper;
      if (pos !== null) el.setSelectionRange(pos, pos);
    }
    this.renderHost();
  }

  /** Enter en los campos de emparejamiento empareja (y no envía el formulario de Guardar). */
  private onPairKeydown(e: KeyboardEvent): void {
    if (e.key !== "Enter") return;
    e.preventDefault();
    void this.pairHost();
  }

  private async pairHost(): Promise<void> {
    const address = this.hostAddressInput.value.trim();
    const code = normalizePairCode(this.hostCodeInput.value);
    if (this.pairBusy || !address || !code) return;
    this.pairBusy = true;
    this.setPairError("", false);
    this.renderHost();
    try {
      const status = await window.lemo.pairHost(address, code);
      this.hostCodeInput.value = "";
      this.hostStatus = status;
      this.setStorageRadio("host");
    } catch (err) {
      this.setPairError(hostErrorText(err), true);
    } finally {
      this.pairBusy = false;
      this.renderHost();
    }
  }

  private async syncNow(): Promise<void> {
    if (this.hostBusy) return;
    this.hostBusy = true;
    this.setHostError("", false);
    this.renderHost();
    try {
      this.hostStatus = await window.lemo.syncHostNow();
    } catch (err) {
      this.setHostError(hostErrorText(err), true);
    } finally {
      this.hostBusy = false;
      this.renderHost();
    }
  }

  /** Primer clic: pide confirmación. Segundo clic dentro de la ventana: olvida el host. */
  private onForgetClick(): void {
    if (!this.forgetArmed) {
      this.armForget();
      return;
    }
    this.disarmForget();
    void this.forgetHost();
  }

  private armForget(): void {
    this.forgetArmed = true;
    this.hostForgetBtn.textContent = "¿Seguro? Pulsa otra vez";
    this.hostForgetBtn.classList.add("armed");
    this.forgetTimer = window.setTimeout(() => this.disarmForget(), HOST_FORGET_MS);
  }

  private disarmForget(): void {
    if (this.forgetTimer !== null) window.clearTimeout(this.forgetTimer);
    this.forgetTimer = null;
    this.forgetArmed = false;
    this.hostForgetBtn.textContent = "Olvidar host";
    this.hostForgetBtn.classList.remove("armed");
  }

  private async forgetHost(): Promise<void> {
    this.hostBusy = true;
    this.setHostError("", false);
    this.renderHost();
    try {
      this.hostStatus = await window.lemo.unpairHost();
      this.setStorageRadio("local");
    } catch (err) {
      this.setHostError(hostErrorText(err), true);
    } finally {
      this.hostBusy = false;
      this.renderHost();
    }
  }

  private setPairError(text: string, isError: boolean): void {
    this.hostPairError.textContent = text;
    this.hostPairError.classList.toggle("error", isError);
  }

  private setHostError(text: string, isError: boolean): void {
    this.hostActionError.textContent = text;
    this.hostActionError.classList.toggle("error", isError);
  }

  // ---------- Guardar ----------

  private async save(): Promise<void> {
    const s = this.state;
    if (!s) return;
    const hotkey = this.hotkeyInput.value.trim();
    const stopHotkey = this.stopHotkeyInput.value.trim();
    if (!hotkey || !stopHotkey) {
      this.failSave("Los atajos no pueden estar vacíos.", "general", hotkey ? this.stopHotkeyInput : this.hotkeyInput);
      return;
    }
    this.captureCurrent();
    const info = getProvider(this.selected);
    const cfg = this.drafts[this.selected];
    if (!cfg.model) {
      this.failSave("Elige o escribe un modelo.", "ia", this.modelInput);
      return;
    }
    if (hasBaseUrlField(info.id) && !/^https?:\/\//i.test(cfg.baseUrl)) {
      this.failSave("La URL de la API debe empezar por http:// o https://", "ia", this.baseUrlInput);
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
      voiceName: this.voiceNameSelect.value,
      voiceRate: roundTenth(parseFloat(this.voiceRateInput.value)),
      voicePitch: roundTenth(parseFloat(this.voicePitchInput.value)),
      requireApproval: this.approvalInput.checked,
      handsTools: this.handsInput.checked,
      handsApprovalPc: checkedChoice(this.handsPcInputs, "all"),
      handsApprovalHost: checkedChoice(this.handsHostInputs, "standard"),
      memory: this.memoryInput.checked,
      saveHistory: this.historyInput.checked,
      webSearch: this.webSearchInput.checked,
      // Sin host emparejado la radio "host" está deshabilitada: se guarda "local".
      storageTarget: this.storageHostInput.checked && !this.storageHostInput.disabled ? "host" : "local",
      // Igual que el almacenamiento: sin host emparejado la opción "host" está deshabilitada.
      screenDefault: this.screenHostInput.checked && !this.screenHostInput.disabled ? "host" : "pc",
      sttEngine: this.sttEngine(),
      whisperModel: this.stt.whisperModel.value as WhisperModel,
    };
    await this.persist(patch, "Guardado ✓");
  }

  /** Error de validación: lleva a la pestaña del control afectado y lo enfoca. */
  private failSave(text: string, tab: SettingsTab, control: HTMLElement): void {
    this.selectTab(tab, false);
    this.setStatus(text, true);
    control.focus();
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

  private setMemoryStatus(text: string, isError: boolean): void {
    this.memoryStatusEl.textContent = text;
    this.memoryStatusEl.classList.toggle("error", isError);
  }
}
