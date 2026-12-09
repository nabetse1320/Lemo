import type { AssistantEvent, CharacterState, PublicSettings, WindowEvent } from "../shared/types";
import { Character } from "./character";
import { ChatPanel } from "./chat";
import { stripMarkdown } from "./markdown";
import { setLayout } from "./layout";

/** Entrada del renderer: conecta el personaje, el chat, la voz y los eventos de main. */

const stage = document.getElementById("stage");
if (!stage) throw new Error("Falta #stage en index.html");

let charState: CharacterState = "idle";
let settings: PublicSettings | null = null;
let utterance: SpeechSynthesisUtterance | null = null;

function setCharState(next: CharacterState): void {
  charState = next;
  character.setState(next);
}

// ---------- Voz (speechSynthesis) ----------

function cancelSpeech(): void {
  if (!utterance) return;
  utterance = null;
  speechSynthesis.cancel();
  if (charState === "talking") setCharState("idle");
}

function speak(text: string): void {
  if (!("speechSynthesis" in window)) return;
  cancelSpeech();
  const clean = stripMarkdown(text);
  if (!clean) return;

  const u = new SpeechSynthesisUtterance(clean);
  const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith("es"));
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  } else {
    u.lang = "es-ES";
  }
  const finish = (): void => {
    if (utterance !== u) return;
    utterance = null;
    if (charState === "talking") setCharState("idle");
  };
  u.onend = finish;
  u.onerror = finish;

  utterance = u;
  setCharState("talking");
  speechSynthesis.speak(u);
}

// ---------- Componentes ----------

const chat = new ChatPanel(stage, {
  onInputFocusChange: (focused) => {
    if (focused && charState === "idle") setCharState("listening");
    else if (!focused && charState === "listening") setCharState("idle");
  },
  onSend: () => {
    cancelSpeech();
    setCharState("thinking");
  },
  onStop: () => {
    cancelSpeech();
    setCharState("idle");
  },
  onSettingsSaved: (s) => {
    settings = s;
    if (!s.voice) cancelSpeech();
  },
});

const character = new Character(stage, {
  onClick: () => chat.toggle(),
});

// ---------- Actividad y click-through ----------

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

// La ventana ignora el mouse salvo sobre elementos .interactive (o mientras se arrastra a Lemo).
let overInteractive = false;
document.addEventListener(
  "mousemove",
  (e) => {
    const target = e.target instanceof Element ? e.target.closest(".interactive") : null;
    const over = target !== null || character.isDragging();
    if (over !== overInteractive) {
      overInteractive = over;
      window.lemo.setInteractive(over);
    }
    if (target) touchActivity();
  },
  { passive: true },
);
document.documentElement.addEventListener("mouseleave", () => {
  if (character.isDragging()) return;
  overInteractive = false;
  window.lemo.setInteractive(false);
});

// ---------- Eventos de main ----------

window.lemo.onAssistantEvent((e: AssistantEvent) => {
  switch (e.type) {
    case "state":
      setCharState(e.state);
      chat.setBusy(e.state === "thinking" || e.state === "talking" || e.state === "working");
      break;
    case "text_delta":
      chat.appendDelta(e.text);
      break;
    case "progress":
      chat.setStatus(e.text);
      break;
    case "action":
      chat.setStatus(`⚙ ${e.label}`);
      break;
    case "message_done":
      chat.finishMessage(e.text);
      chat.setStatus(null);
      chat.setBusy(false);
      if (settings?.voice) speak(e.text);
      break;
    case "approval_request":
      chat.showApproval(e.id, e.summary);
      break;
    case "conversation_reset":
      cancelSpeech();
      chat.reset(e.reason);
      break;
    case "error":
      chat.showError(e.message);
      setCharState("error");
      break;
    default:
      break;
  }
});

async function hideAnimated(): Promise<void> {
  chat.close();
  cancelSpeech();
  try {
    await character.playDisappear();
  } finally {
    window.lemo.hideDone();
  }
}

window.lemo.onWindowEvent((e: WindowEvent) => {
  switch (e.type) {
    case "appear":
      // Si el usuario llama a Lemo es para pedirle algo: abre el chat listo para escribir.
      void character.playAppear().then(() => {
        if (!chat.isOpen()) chat.open(false);
        chat.focusInput();
      });
      break;
    case "disappear":
      void hideAnimated();
      break;
    case "open_settings":
      chat.showSettings();
      break;
    case "layout":
      // main ha movido la ventana o al personaje: se coloca el personaje y el panel de chat.
      setLayout(e);
      character.applyLayout(e);
      chat.scheduleUpdate();
      if (stage.classList.contains("relayouting")) {
        // Se muestra en el mismo fotograma en que el chat se recoloca (rAF en el mismo orden).
        requestAnimationFrame(() => stage.classList.remove("relayouting"));
      }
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
  try {
    settings = await window.lemo.getSettings();
    chat.showWelcome(settings);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    chat.showError(`No se pudieron cargar los ajustes: ${detail}`);
  }
  chat.open(false);
}

void init();
