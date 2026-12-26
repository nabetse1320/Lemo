import type { AssistantEvent, CharacterState, HostStatus, PublicSettings, WindowEvent } from "../shared/types";
import { CallController } from "./call";
import { Character, setCustomExpressions } from "./character";
import { ChatPanel } from "./chat";
import { SettingsPanel } from "./settings";
import { Dictation, SttHolder } from "./dictation";
import { setLayout } from "./layout";
import { trackOverlayRegions } from "./overlay";
import { cancelSpeech, isSpeaking, queuedSpeech, setSpeechListener, skipSpeech, speak, speakQueued, warmUpSpeech } from "./voice";

/** Entrada del renderer: conecta el personaje, el chat, la voz (lectura, dictado y llamadas) y los eventos de main. */

const stage = document.getElementById("stage");
if (!stage) throw new Error("Falta #stage en index.html");

let charState: CharacterState = "idle";
let settings: PublicSettings | null = null;

function setCharState(next: CharacterState): void {
  charState = next;
  character.setState(next);
}

// ---------- Voz ----------

/** true cuando ya sonó (o espera) algún mensaje de la respuesta en curso. */
let replySpeaking = false;
/** En un grupo, quién va a hablar: al leerlo se dice antes su nombre. */
let speaker = "";

/** Un mensaje terminado mientras se sigue trabajando: burbuja propia y se lee ya. */
function partDone(text: string): void {
  chat.finishMessage(text);
  if (text.trim() === "") return;
  character.reactToReply(text, call.isActive() || settings?.voice === true);
  const spoken = speaker ? `${speaker}: ${text}` : text;
  speaker = "";
  if (call.isActive()) call.onMessagePart(spoken);
  else if (settings?.voice) speakReply(spoken, settings);
}

/**
 * Lee un mensaje de la respuesta con la voz y velocidad de los ajustes; el personaje habla mientras
 * suena. El primero de cada respuesta corta lo que sonara de antes; los siguientes esperan su turno.
 */
function speakReply(text: string, s: PublicSettings): void {
  const opts = { voiceName: s.voiceName, rate: s.voiceRate, pitch: s.voicePitch };
  if (replySpeaking) {
    speakQueued(text, opts);
    return;
  }
  replySpeaking = true;
  speak(text, opts);
}

// Toda lectura (respuestas y pruebas de voz en Ajustes) hace hablar al personaje, palabra a palabra.
/** Barra «Saltar / Silenciar» mientras se lee una respuesta (en las llamadas manda la barra de la llamada). */
function refreshSpeechBar(): void {
  chat.setSpeaking(isSpeaking() && !call.isActive(), queuedSpeech());
}

setSpeechListener({
  onStart: () => {
    setCharState("talking");
    refreshSpeechBar();
  },
  onWord: (word, rate) => character.sayWord(word, rate),
  // Los emojis cambian la cara cuando la voz llega a ellos.
  onText: (text) => character.cueSpeech(text),
  onEnd: () => {
    if (charState === "talking") setCharState("idle");
    // La siguiente lectura en espera empieza justo después: se mira cuando ya ha arrancado.
    setTimeout(refreshSpeechBar, 50);
  },
});

// ---------- Componentes ----------

// Dictado y llamada: comparten un único reconocedor (SttHolder). Se referencian desde los hooks del
// chat; se crean justo después (los hooks solo se ejecutan con la interfaz ya montada).
const chat = new ChatPanel(stage, {
  onInputFocusChange: (focused) => {
    // Mientras se dicta o se llama, el personaje escucha por su cuenta (no por el foco del campo).
    if (dictation.isActive() || call.isActive()) return;
    if (focused && charState === "idle") setCharState("listening");
    else if (!focused && charState === "listening") setCharState("idle");
  },
  onSend: () => {
    cancelSpeech();
    // Al enviar, lo dictado hasta ahora ya está en el mensaje: se corta lo que se estaba diciendo.
    dictation.abort();
    character.resetReply();
    setCharState("thinking");
    if (settings?.voice) warmUpSpeech(settings.voiceName);
  },
  onReplay: (events) => events.forEach(onAssistantEvent),
  onStop: () => {
    cancelSpeech();
    speaker = "";
    call.hangUp();
    dictation.abort();
    setCharState("idle");
  },
  onSettingsSaved: (s) => {
    settings = s;
    stt.sync(s);
    if (!s.voice) cancelSpeech();
  },
  onDictateToggle: () => dictation.toggle(),
  onCallToggle: () => {
    if (call.isActive()) call.hangUp();
    else void call.start();
  },
  onCallInterrupt: () => call.interrupt(),
  onCallHangUp: () => call.hangUp(),
  onSkipSpeech: () => skipSpeech(),
  onToggleVoice: (on) => {
    if (!on) {
      cancelSpeech();
      chat.setSpeaking(false);
    }
    void window.lemo.saveSettings({ voice: on }).then((s) => {
      settings = s;
      chat.updateActive(s);
    });
  },
  onMuteSpeech: () => {
    cancelSpeech();
    chat.setSpeaking(false);
    void window.lemo.saveSettings({ voice: false }).then((s) => {
      settings = s;
      chat.updateActive(s);
    });
  },
  onVoiceCancel: () => {
    dictation.abort();
    call.hangUp();
  },
  onClosed: () => {
    dictation.abort();
    call.hangUp();
  },
  onOverlayOpen: () => {
    dictation.abort();
    call.hangUp();
  },
  onNewConversation: () => call.onUserNewConversation(),
  onWho: (bot) => character.setLook(bot),
  onApprovalAnswered: () => call.onApprovalAnswered(),
});

const stt = new SttHolder();
const dictation = new Dictation({
  ui: chat,
  holder: stt,
  settings: () => settings,
  setCharacter: (state) => setCharState(state),
});
const call = new CallController({
  ui: chat,
  holder: stt,
  settings: () => settings,
  setCharacter: (state) => setCharState(state),
});

const character = new Character(stage, {
  onClick: () => chat.toggle(),
});

// ---------- Actividad y regiones de la ventana ----------

let lastActivity = 0;
function touchActivity(): void {
  const now = Date.now();
  if (now - lastActivity < 2000) return;
  lastActivity = now;
  window.lemo.notifyActivity();
}

for (const type of ["keydown", "pointerdown", "wheel"] as const) {
  document.addEventListener(type, touchActivity, { capture: true, passive: true });
}

document.addEventListener("pointermove", touchActivity, { passive: true });
const updateOverlay = trackOverlayRegions(stage, character.el, chat.el, chat.tail);

// Los botones, las barras y el personaje funcionan con el mouse aunque el juego conserve el foco.
const keyboardFields = "textarea:not([readonly]), select, input:is(:not([type]), [type=text], [type=search], [type=password], [type=number]):not([readonly])";
stage.addEventListener("pointerdown", (e) => {
  // No se mira document.hasFocus(): con la ventana no enfocable Chromium puede creer que tiene el
  // foco aunque Windows se lo haya dado a otra app (p. ej. tras usar Lemo el mouse y el teclado del
  // PC). Main decide; pedirlo de más no cuesta nada.
  if (e.button !== 0 || !(e.target instanceof Element)) return;
  const target = e.target.closest("input, textarea, select, label");
  const control = target instanceof HTMLLabelElement ? target.control : target;
  if (control?.matches(keyboardFields) && !control.matches(":disabled")) window.lemo.focusForKeyboard();
}, { capture: true });

// ---------- Lemo Host: avisos de cambio de estado ----------

// Solo avisa en las transiciones (no en cada actualización). Con host "paused" o "unpaired" no hay avisos
// porque el destino de guardado no es el host.
let hostPrev: HostStatus["state"] | null = null;
/** El host estuvo caído (offline o error) y aún no ha vuelto: al reconectar se avisa. */
let hostWasDown = false;

function onHostStatusChange(s: HostStatus): void {
  // El botón de escritorio remoto depende solo de si hay host emparejado (también en "paused").
  chat.setDesktopAvailable(s.state !== "unpaired");
  const prev = hostPrev;
  hostPrev = s.state;
  if (prev === s.state) return;

  switch (s.state) {
    case "paused":
    case "unpaired":
      hostWasDown = false;
      return;
    case "offline":
      hostWasDown = true;
      if (prev === "online") {
        chat.showNotice("No encuentro tu host: guardo en este PC y sincronizaré cuando vuelva.");
      }
      return;
    case "error":
      hostWasDown = true;
      chat.showNotice(s.message || "Hay un problema con tu host.");
      return;
    case "online":
      if (hostWasDown) {
        hostWasDown = false;
        chat.showNotice("Host conectado de nuevo: todo sincronizado.");
      }
      return;
    default:
      return;
  }
}

window.lemo.onHostStatus(onHostStatusChange);

// ---------- Eventos de main ----------

// Lemo quiere mirar por la cámara (herramienta camera): el chat enseña la vista previa y toma la foto.
window.lemo.onCameraRequest((req) => {
  void chat
    .lemoLook(req)
    .catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "No pude usar la cámara." }))
    .then((result) => window.lemo.cameraResult(req.id, result));
});

function onAssistantEvent(e: AssistantEvent): void {
  switch (e.type) {
    case "state":
      // En una llamada, al terminar el turno el personaje sigue el estado de la llamada (hablar, escuchar).
      setCharState(e.state === "idle" && call.isActive() ? call.characterState() : e.state);
      chat.setBusy(e.state === "thinking" || e.state === "talking" || e.state === "working");
      break;
    case "text_delta":
      chat.appendDelta(e.text);
      character.cueStream(e.text);
      break;
    case "progress":
      chat.setStatus(e.text);
      break;
    case "action":
      chat.setStatus(`⚙ ${e.label}`);
      break;
    case "subagents":
      chat.showSubagents(e.id, e.agents);
      break;
    case "message_part":
      partDone(e.text);
      break;
    case "speaker":
      speaker = e.name;
      chat.setSpeaker(e);
      break;
    case "end_call":
      // Lemo cuelga cuando el usuario se lo pide: al terminar de leer la despedida.
      call.requestEnd();
      break;
    case "message_done": {
      // Solo lo que no llegó antes como message_part (rest); el resto ya está en su burbuja.
      const rest = e.rest ?? e.text;
      if (e.more) {
        partDone(rest);
        break;
      }
      speaker = "";
      chat.finishMessage(rest);
      // En una llamada la respuesta se lee siempre; si no, solo con la lectura activada.
      character.reactToReply(rest, call.isActive() || settings?.voice === true);
      chat.setStatus(null);
      chat.setBusy(false);
      // En una llamada la respuesta se lee siempre (aunque la lectura esté desactivada) y no dos veces.
      if (call.isActive()) call.onMessageDone(e.text, rest);
      else if (settings?.voice && rest.trim() !== "") speakReply(rest, settings);
      replySpeaking = false;
      break;
    }
    case "interjection_read":
      chat.markInterjectionsRead(e.ids);
      break;
    case "interjection_dropped":
      chat.markInterjectionsDropped(e.ids);
      break;
    case "approval_request":
      chat.showApproval({ id: e.id, summary: e.summary, choices: e.choices, kind: e.kind, source: e.source, sessionTitle: e.sessionTitle });
      call.onApprovalRequested();
      break;
    case "approval_cancelled":
      chat.cancelApproval(e.id);
      break;
    case "secure_form_request":
      chat.showSecureForm({
        id: e.id,
        title: e.title,
        reason: e.reason,
        site: e.site,
        fields: e.fields,
        deadline: e.deadline,
        source: e.source,
        sessionTitle: e.sessionTitle,
      });
      call.onApprovalRequested();
      break;
    case "secure_form_cancelled":
      chat.cancelSecureForm(e.id);
      break;
    case "file_shared":
      chat.showSharedFile(e.file);
      break;
    case "remote_screen":
      chat.showRemoteScreen(e.dataUrl, e.hostName, e.width, e.height);
      break;
    case "screen_target":
      chat.showScreenTarget(e.target, e.label);
      break;
    case "conversation_reset":
      cancelSpeech();
      replySpeaking = false;
      character.resetReply();
      chat.reset(e.reason, e.aside);
      call.onConversationReset();
      break;
    case "notice":
      chat.showNotice(e.text);
      break;
    case "memories_saved":
      chat.showSavedMemories(e.items);
      break;
    case "external_message":
      if (!chat.isOpen()) chat.open(false);
      chat.showExternalMessage(e.text, e.tag);
      break;
    case "bot_message":
      chat.showBotMessage(e);
      break;
    case "context_usage":
      chat.setContextUsage(e.usage);
      break;
    case "expressions":
      setCustomExpressions(e.list);
      break;
    case "expression_preview":
      character.previewExpression(e.name);
      break;
    case "error":
      chat.showError(e.message);
      setCharState("error");
      call.onAssistantError();
      break;
    case "errands":
      chat.setErrands(e.list, e.host === true, e.chat);
      break;
    default:
      break;
  }
}

window.lemo.onAssistantEvent(onAssistantEvent);

async function hideAnimated(): Promise<void> {
  chat.close();
  cancelSpeech();
  try {
    const disappearance = character.playDisappear();
    updateOverlay();
    await disappearance;
  } finally {
    window.lemo.hideDone();
  }
}

window.lemo.onWindowEvent((e: WindowEvent) => {
  switch (e.type) {
    case "toggle_chat":
      chat.toggle();
      break;
    case "push_to_talk":
      if (e.pressed && e.expires <= Date.now()) return;
      if (e.renew) {
        dictation.renewHold();
      } else if (e.pressed) {
        if (!call.isActive()) {
          chat.open(false);
          dictation.pushToTalkStart();
        }
      } else dictation.pushToTalkStop();
      break;
    case "appear":
      void character.playAppear().then(() => {
        if (!chat.isOpen()) chat.open(false);
        if (e.focusInput && document.hasFocus()) chat.focusInput();
      });
      updateOverlay();
      break;
    case "disappear":
      void hideAnimated();
      break;
    case "open_settings":
      if (e.tab && SettingsPanel.isTab(e.tab)) chat.openSettings(e.tab);
      else chat.showSettings();
      break;
    case "open_session":
      chat.openSessionById(e.sessionId, e.quiet === true);
      break;
    case "main_changed":
      chat.mainChanged();
      break;
    case "bots_changed":
      chat.botsChanged();
      break;
    case "stop":
      // Atajo global de detener: también calla a Lemo, cuelga la llamada y corta el dictado.
      cancelSpeech();
      call.hangUp();
      dictation.abort();
      if (charState === "talking" || charState === "listening") setCharState("idle");
      break;
    case "layout":
      // main ha movido la ventana o al personaje: se coloca el personaje y el panel de chat.
      setLayout(e);
      character.applyLayout(e);
      chat.scheduleUpdate();
      updateOverlay();
      if (stage.classList.contains("relayouting")) {
        // Se muestra en el mismo fotograma en que el chat se recoloca (rAF en el mismo orden).
        requestAnimationFrame(() => stage.classList.remove("relayouting"));
      }
      break;
    case "update_status":
      chat.setUpdateStatus(e.status);
      break;
    case "relayout_prepare":
      // Oculta el contenido y avisa cuando ya se pintó oculto; main moverá entonces la ventana.
      stage.classList.add("relayouting");
      requestAnimationFrame(() => requestAnimationFrame(() => window.lemo.relayoutReady()));
      break;
    default:
      break;
  }
});

// ---------- Arranque ----------

async function init(): Promise<void> {
  character.restorePosition();
  window.lemo.getExpressions().then(setCustomExpressions, () => undefined);
  try {
    settings = await window.lemo.getSettings();
    chat.start(await window.lemo.startSession().catch(() => null), settings);
    // El estado del host llega también por evento; esta lectura inicial no debe bloquear ni dar error.
    window.lemo.checkForUpdate().then(
      (status) => chat.setUpdateStatus(status),
      () => undefined,
    );
    window.lemo.getHostStatus().then(
      (host) => chat.setDesktopAvailable(host.state !== "unpaired"),
      () => undefined,
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    chat.showError(`No se pudieron cargar los ajustes: ${detail}`);
  }
  chat.open(false);
}

void init();
