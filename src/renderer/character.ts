import { LAYOUT } from "../shared/types";
import type { CharacterState, WindowLayout } from "../shared/types";
import { characterScreenPos, getLayout, loadSavedPosition, savePosition } from "./layout";
import type { Point } from "./layout";
import { BUILTIN_EXPRESSIONS, DEFAULT_COLOR, normalizeEmoji, type FaceExpression } from "../shared/expressions";
import type { Bot } from "../shared/bots";
import { FACES, faceDef, faceFor, facePalette, type FaceDef } from "../shared/faces";
import { paletteVars, shapesSvg } from "./face-svg";

/**
 * Lemo: robotito dentro de un monitor, animado en SVG (la cara azul vive en la pantalla y la
 * antena usa la clase lemo-sprout). Con un bot se pone su cara y su color (setLook, shared/faces.ts). Los estados son clases CSS en la raíz (state-*);
 * las animaciones de aparición, desaparición, parpadeo y arrastre usan Web Animations.
 * La posición dentro de la ventana la fija main (evento "layout", ver applyLayout); al arrastrar
 * se pide a main que mueva la ventana (moveCharacterTo) y la posición se guarda en pantalla.
 */

const STATES: readonly CharacterState[] = ["idle", "listening", "thinking", "talking", "working", "error"];

/** La luz de la pantalla: ojos, boca y antena. */
const GLOW = "var(--face-glow, #B98CFF)";

const SVG_MARKUP = `
<svg class="lemo-svg" viewBox="0 0 160 160" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="lemo-case-grad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" style="stop-color:var(--face-shell-top, #F8F5FE)"/>
      <stop offset="1" style="stop-color:var(--face-shell-bottom, #CBC2DE)"/>
    </linearGradient>
    <linearGradient id="lemo-screen-grad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" style="stop-color:var(--face-screen-top, #1F1442)"/>
      <stop offset="1" style="stop-color:var(--face-screen-bottom, #0B0620)"/>
    </linearGradient>
    <linearGradient id="lemo-stand-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#97A3B4"/>
      <stop offset="0.5" stop-color="#CCD4DF"/>
      <stop offset="1" stop-color="#97A3B4"/>
    </linearGradient>
    <pattern id="lemo-scanlines" width="4" height="3" patternUnits="userSpaceOnUse">
      <rect width="4" height="1" fill="#7FD6FF" opacity="0.08"/>
    </pattern>
    <filter id="lemo-glow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="1.8" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>
  <ellipse class="lemo-shadow" cx="80" cy="151" rx="38" ry="5.5" fill="#0D1A2B" opacity="0.22"/>
  <g class="lemo-lean">
    <g class="lemo-float">
      <g class="lemo-sprout"></g>
      <rect x="71" y="119" width="18" height="17" rx="3" fill="url(#lemo-stand-grad)"/>
      <rect x="52" y="134" width="56" height="9" rx="4.5" fill="url(#lemo-case-grad)" style="stroke:var(--face-edge, #A7B2C1)" stroke-width="1"/>
      <g style="fill:var(--face-ear, #B3BECD)"><rect x="10" y="60" width="10" height="26" rx="4"/><rect x="140" y="60" width="10" height="26" rx="4"/></g>
      <rect class="lemo-body" x="16" y="28" width="128" height="94" rx="20" fill="url(#lemo-case-grad)" stroke-width="1.2"/>
      <rect x="26" y="31.5" width="64" height="4" rx="2" fill="#FFFFFF" opacity="0.75"/>
      <rect x="28" y="40" width="104" height="70" rx="11" fill="url(#lemo-screen-grad)"/>
      <rect x="28" y="40" width="104" height="70" rx="11" fill="url(#lemo-scanlines)"/>
      <circle class="lemo-led" cx="128" cy="116" r="2" style="fill:${GLOW}"/>
      <g class="lemo-face" filter="url(#lemo-glow)">
        <g class="lemo-blush" style="fill:${GLOW}" opacity="0.35"><rect x="35" y="89" width="13" height="4" rx="2"/><rect x="112" y="89" width="13" height="4" rx="2"/></g>
        <g class="face-extra"></g>
        <g class="eye eye-l"><g class="pupil"></g></g>
        <g class="eye eye-r"><g class="pupil"></g></g>
        <g fill="none" style="stroke:${GLOW}" stroke-linecap="round" stroke-linejoin="round">
          <path class="lemo-brow" d="M44 54 L63 49" stroke-width="3"/>
          <path class="lemo-brow" d="M116 54 L97 49" stroke-width="3"/>
          <path class="mouth-smile" stroke-width="3.4"/>
        </g>
        <g class="mouth-more"></g>
        <rect class="mouth-open" x="73" y="89" width="14" height="10" rx="5" style="fill:${GLOW}"/>
      </g>
      <path d="M32 104 L32 48 Q32 44 36 44 L64 44 Z" fill="#FFFFFF" opacity="0.05"/>
      <g class="face-front"></g>
      <g class="lemo-think" style="fill:${GLOW}">
        <circle class="dot" cx="30" cy="20" r="3"/>
        <circle class="dot" cx="41" cy="13" r="3.6"/>
        <circle class="dot" cx="54" cy="7" r="4.2"/>
      </g>
    </g>
  </g>
  <g transform="translate(138 134)">
    <g class="lemo-gear">
      <g class="lemo-gear-spin">
        <circle r="9" fill="#F4F7FB" stroke="#4C5A6E" stroke-width="2.6" stroke-dasharray="3.4 2.4"/>
        <circle r="3.6" fill="#4C5A6E"/>
      </g>
    </g>
  </g>
</svg>`;

// Expresiones (ojos alternativos, boca en reposo y detalles, en coordenadas del monitor): las de
// fábrica más las que crea Lemo con face_expressions, que llegan de main sin actualizar la app.
let expressionsByName = new Map<string, FaceExpression>();
let expressionByEmoji = new Map<string, string>();
let cueEmoji = /(?!)/gu;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Sustituye las expresiones propias. Un emoji de una propia gana al de una de fábrica. */
export function setCustomExpressions(custom: readonly FaceExpression[]): void {
  const all = [...BUILTIN_EXPRESSIONS, ...custom];
  expressionsByName = new Map(all.map((e) => [e.name, e]));
  expressionByEmoji = new Map();
  for (const e of all) for (const emoji of e.emojis) expressionByEmoji.set(normalizeEmoji(emoji), e.name);
  // Los más largos primero, para que una secuencia (👩‍💻) gane a su primer emoji.
  const emojis = [...expressionByEmoji.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
  cueEmoji = emojis.length > 0 ? new RegExp(emojis.join("|"), "gu") : /(?!)/gu;
}
setCustomExpressions([]);

type Tone = string;

/** Tiempo mínimo que se ve cada expresión cuando hay otra esperando (ms). */
const EXPRESSION_MIN_MS = 1400;
/** Expresiones como mucho en cola: si llegan más deprisa, se descartan las más antiguas. */
const EXPRESSION_QUEUE_MAX = 6;

/** Sustituye el código (bloques, también sin cerrar, y en línea) por espacios: conserva las posiciones. */
function maskCode(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}

/** Expresiones de los emojis del texto, en orden. */
function emojiCues(text: string): Tone[] {
  const tones: Tone[] = [];
  for (const m of normalizeEmoji(text).matchAll(cueEmoji)) {
    const name = expressionByEmoji.get(m[0]);
    if (name) tones.push(name);
  }
  return tones;
}

/** Tono de una respuesta sin emojis, por sus primeras palabras. */
function keywordTone(text: string): Tone | undefined {
  const prose = maskCode(text);
  const intro = prose.slice(0, 240).toLowerCase();
  if (/\b(perd[oó]n|lo siento|me equivoqu[eé]|ups)\b/u.test(intro.normalize('NFD').replace(/\p{M}/gu, ''))) return 'shy';
  if (/qu[eé] alivio|por fin|menos mal/.test(intro)) return 'relieved';
  if (/¡(vaya|wow|anda|qu[eé] sorpresa)/.test(intro)) return 'surprised';
  if (/es broma|te pill[eé]/.test(intro)) return 'wink';
  if (/\b(listo|genial|perfecto|enhorabuena|me alegra|ya funciona)\b/.test(intro)) return 'happy';
  if (/¿|buena pregunta|d[eé]jame pensar|podr[ií]a ser/.test(intro)) return 'thoughtful';
}

const APPEAR_FRAMES: Keyframe[] = [
  { transform: "translateY(130px) scale(0.3)", opacity: 0, offset: 0, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
  { transform: "translateY(-26px) scale(1.12)", opacity: 1, offset: 0.52, easing: "ease-in-out" },
  { transform: "translateY(4px) scale(0.95)", offset: 0.76, easing: "ease-out" },
  { transform: "translateY(0) scale(1)", offset: 1 },
];

const DISAPPEAR_FRAMES: Keyframe[] = [
  { transform: "translateY(0) rotate(0deg) scale(1)", opacity: 1, offset: 0, easing: "ease-in-out" },
  { transform: "translateY(0) rotate(-7deg) scale(1)", offset: 0.14, easing: "ease-in-out" },
  { transform: "translateY(0) rotate(6deg) scale(1)", offset: 0.3, easing: "ease-in-out" },
  { transform: "translateY(0) rotate(0deg) scale(1.12, 0.84)", offset: 0.44, easing: "ease-in-out" },
  { transform: "translateY(-24px) rotate(0deg) scale(0.94, 1.08)", offset: 0.6, easing: "ease-out" },
  { transform: "translateY(0) rotate(0deg) scale(1.06, 0.94)", offset: 0.72, easing: "ease-in" },
  { transform: "translateY(190px) rotate(0deg) scale(0.55)", opacity: 0, offset: 1 },
];

const ANTENNA_WIGGLE: Keyframe[] = [
  { transform: "rotate(0deg)" },
  { transform: "rotate(-18deg)" },
  { transform: "rotate(16deg)" },
  { transform: "rotate(-10deg)" },
  { transform: "rotate(0deg)" },
];

const SHAKE_FRAMES: Keyframe[] = [
  { transform: "translateX(0)" },
  { transform: "translateX(-6px)" },
  { transform: "translateX(6px)" },
  { transform: "translateX(-4px)" },
  { transform: "translateX(3px)" },
  { transform: "translateX(0)" },
];

const HOP_FRAMES: Keyframe[] = [
  { transform: "translateY(0) scale(1, 1)" },
  { transform: "translateY(-8px) scale(0.98, 1.04)", offset: 0.4 },
  { transform: "translateY(0) scale(1.03, 0.97)", offset: 0.75 },
  { transform: "translateY(0) scale(1, 1)" },
];

/** La pantalla se enciende otra vez, ya con la otra cara. */
const TURN_ON_FRAMES: Keyframe[] = [
  { transform: "scale(0.1, 0.02)", opacity: 0, offset: 0 },
  { transform: "scale(1, 0.03)", opacity: 1, offset: 0.35 },
  { transform: "scale(1, 1.08)", offset: 0.75 },
  { transform: "scale(1, 1)", offset: 1 },
];

const SPARKLE_COUNT = 6;
const DRAG_THRESHOLD_PX = 4;

interface Press {
  id: number;
  startX: number;
  startY: number;
  /** Esquina superior izquierda del personaje al pulsar (pantalla, DIP). */
  start: Point;
  dragging: boolean;
}

export interface CharacterHooks {
  onClick(): void;
}

// ---------- Sincronía labial ----------

/** Forma de la boca: escala horizontal y vertical del óvalo .mouth-open (14×10). */
type MouthShape = readonly [number, number];

/** Boca en reposo mientras habla (entre palabras y en las pausas): casi cerrada. */
const MOUTH_REST: MouthShape = [1, 0.2];

/** Forma de la boca para cada letra en español. La "h" no suena y no mueve la boca. */
function mouthFor(letter: string): MouthShape | null {
  switch (letter) {
    case "a":
      return [1.15, 1.2];
    case "e":
      return [1.3, 0.65];
    case "i":
    case "y":
      return [1.35, 0.45];
    case "o":
      return [0.85, 1.05];
    case "u":
    case "w":
      return [0.65, 0.8];
    case "m":
    case "b":
    case "p":
      return [1, 0.12];
    case "f":
    case "v":
      return [1.1, 0.25];
    case "h":
      return null;
    default:
      return /[a-zñ]/.test(letter) ? [1, 0.45] : /\d/.test(letter) ? [1.1, 0.8] : null;
  }
}

/** Formas de la boca de una palabra, sin repetir seguidas (máximo 14). */
function mouthShapes(word: string): MouthShape[] {
  const letters = word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const shapes: MouthShape[] = [];
  for (const letter of letters) {
    const shape = mouthFor(letter);
    if (shape && shape !== shapes[shapes.length - 1]) shapes.push(shape);
  }
  return shapes.slice(0, 14);
}

/** Duración aproximada de cada letra a velocidad 1 (medida con las voces de Windows). */
const MS_PER_LETTER = 75;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class Character {
  readonly el: HTMLDivElement;
  private state: CharacterState = "idle";
  /** true mientras se reproduce aparición/desaparición o tras desaparecer. */
  private busy = false;
  private press: Press | null = null;
  private readonly hooks: CharacterHooks;
  /** Movimiento de la ventana pendiente de enviar a main (se envía una vez por frame). */
  private pendingMove: Point | null = null;
  private moveFrame = 0;
  /** Último punto enviado durante el arrastre (para la recolocación final al soltar). */
  private lastSent: Point | null = null;
  /** Tras soltar, guarda la posición con cada respuesta de main (la última es la definitiva). */
  private saveOnLayout = false;
  /** Animación de la boca de la palabra que suena. */
  private mouthAnim: Animation | null = null;
  private face: FaceDef = FACES[0];
  /** Cara y color puestos. */
  private look = "";

  constructor(parent: HTMLElement, hooks: CharacterHooks) {
    this.hooks = hooks;
    this.el = document.createElement("div");
    this.el.className = "lemo-character interactive state-idle";
    this.el.setAttribute("role", "button");
    this.el.setAttribute("tabindex", "0");
    this.el.setAttribute("aria-label", "Lemo: abrir o cerrar el chat");
    this.el.innerHTML = SVG_MARKUP;
    parent.appendChild(this.el);
    this.setLook(undefined);

    this.bindPointer();
    this.bindPupils();
    this.scheduleBlink();
  }

  /** Se pone la cara y los colores de un bot; sin él, los de Lemo. */
  setLook(bot: Pick<Bot, "id" | "name" | "color" | "face"> | undefined): void {
    const id = bot ? faceFor(bot) : FACES[0].id;
    const look = `${id} ${bot?.color ?? ""}`;
    this.el.setAttribute("aria-label", `${bot?.name ?? "Lemo"}: abrir o cerrar el chat`);
    if (look === this.look) return;
    const first = this.look === "";
    this.look = look;
    this.clearExpression();
    const f = (this.face = faceDef(id));
    const fill = (selector: string, html: string) => { this.el.querySelector(selector)!.innerHTML = html; };
    fill(".lemo-sprout", shapesSvg(f.top));
    fill(".face-front", shapesSvg(f.front));
    fill(".face-extra", shapesSvg(f.extra));
    fill(".eye-l .pupil", shapesSvg(f.left));
    fill(".eye-r .pupil", shapesSvg(f.right));
    fill(".mouth-more", shapesSvg(f.mouthExtra));
    this.el.querySelector(".mouth-smile")!.setAttribute("d", f.mouth);
    this.el.querySelector<SVGGElement>(".lemo-blush")!.style.display = f.blush ? "" : "none";
    this.el.classList.toggle("still-top", !f.sways);
    const svg = this.el.querySelector<SVGSVGElement>(".lemo-svg")!;
    svg.removeAttribute("style");
    if (bot) for (const [name, value] of Object.entries(paletteVars(facePalette(bot.color)))) svg.style.setProperty(name, value);
    if (first || this.busy || prefersReducedMotion()) return;
    this.spawnSparkles();
    this.hop();
    this.el.querySelector(".lemo-face")!.animate(TURN_ON_FRAMES, { duration: 420, easing: "ease-out" });
  }

  /** true mientras el usuario arrastra al personaje. */
  isDragging(): boolean {
    return this.press?.dragging === true;
  }

  /** Coloca el personaje según la colocación de main (posición dentro de la ventana). */
  applyLayout(layout: WindowLayout): void {
    this.el.style.left = `${layout.charX}px`;
    this.el.style.top = `${layout.charY}px`;
    if (this.saveOnLayout && !this.isDragging()) savePosition(characterScreenPos(layout));
  }

  /**
   * Si hay una posición guardada, pide a main que coloque al personaje allí (la respuesta llega
   * como evento "layout"). Si no, no hace nada: main ya lo colocó en la posición predeterminada.
   */
  restorePosition(): void {
    const saved = loadSavedPosition();
    if (saved) window.lemo.moveCharacterTo(saved.x, saved.y, false);
  }

  // ---------- Expresiones de las respuestas ----------
  // Solo cambian la cara, sin sustituir el estado de voz ni mover las pupilas. Cada emoji de la
  // respuesta es una expresión: se ven en orden, mientras llega el texto y mientras se lee en voz alta.

  private expressionTimer?: number;
  private expressionQueue: Tone[] = [];
  private currentTone: Tone | null = null;
  private toneShownAt = 0;
  /** Texto de la respuesta que va llegando y hasta dónde se ha mirado si trae emojis. */
  private streamText = "";
  private streamScanned = 0;
  private streamCued = false;

  /** Llega un trozo de la respuesta: sus emojis cambian la cara al aparecer en el chat. */
  cueStream(delta: string): void {
    this.streamText += delta;
    this.scanStream(false);
  }

  /** Mira los emojis nuevos del texto recibido; con `final`, también los del final. */
  private scanStream(final: boolean): void {
    // Un emoji partido entre dos trozos (mitad de un par sustituto, o una secuencia que sigue con
    // ZWJ o un selector de variación) se mira con el siguiente.
    const tail = /(?:\p{Extended_Pictographic}[\uFE0F\u200D]*|\u200D)+$|[\uD800-\uDBFF]$/u.exec(this.streamText);
    const end = tail && !final ? tail.index : this.streamText.length;
    if (end <= this.streamScanned) return;
    const fresh = maskCode(this.streamText).slice(this.streamScanned, end);
    this.streamScanned = end;
    for (const tone of emojiCues(fresh)) {
      this.streamCued = true;
      this.enqueueTone(tone);
    }
  }

  /** Suena un trozo de la respuesta leída en voz alta: sus emojis cambian la cara en ese momento. */
  cueSpeech(text: string): void {
    for (const tone of emojiCues(text)) this.enqueueTone(tone);
  }

  /**
   * Termina la respuesta. Si no trajo emojis en el streaming (proveedor sin streaming), se muestran
   * ahora todos en orden; si se va a leer en voz alta, la lectura los repite al decir cada frase.
   * Sin emojis, el tono sale de sus primeras palabras.
   */
  reactToReply(text: string, willSpeak: boolean): void {
    // Los emojis del final que esperaban al siguiente trozo.
    this.scanStream(true);
    const streamed = this.streamCued;
    this.resetStream();
    if (this.state === "error") return;
    const cues = emojiCues(maskCode(text));
    if (cues.length === 0) {
      const tone = keywordTone(text);
      if (tone) this.enqueueTone(tone);
      return;
    }
    if (willSpeak) this.expressionQueue = [];
    else if (!streamed) cues.forEach((tone) => this.enqueueTone(tone));
  }

  /** Empieza otra respuesta (o se descarta la actual): fuera expresiones y texto pendiente. */
  resetReply(): void {
    this.clearExpression();
    this.resetStream();
  }

  private resetStream(): void {
    this.streamText = "";
    this.streamScanned = 0;
    this.streamCued = false;
  }

  private enqueueTone(tone: Tone): void {
    if (this.state === "error") return;
    if (this.currentTone === null) {
      this.showTone(tone);
      return;
    }
    if (this.expressionQueue.length === 0 && tone === this.currentTone) {
      this.scheduleNextTone();
      return;
    }
    this.expressionQueue.push(tone);
    if (this.expressionQueue.length > EXPRESSION_QUEUE_MAX) this.expressionQueue.shift();
    this.scheduleNextTone();
  }

  /** Programa el cambio: la siguiente de la cola tras el tiempo mínimo, o quitar la última. */
  private scheduleNextTone(): void {
    if (this.currentTone === null) return;
    window.clearTimeout(this.expressionTimer);
    const hold = expressionsByName.get(this.currentTone)?.holdMs ?? 4500;
    const wait = this.expressionQueue.length > 0 ? Math.min(hold, EXPRESSION_MIN_MS) : hold;
    const remaining = Math.max(0, wait - (performance.now() - this.toneShownAt));
    this.expressionTimer = window.setTimeout(() => {
      const next = this.expressionQueue.shift();
      if (next) this.showTone(next);
      else this.clearExpression();
    }, remaining);
  }

  /** Muestra ya una expresión por su nombre (face_expressions preview), delante de las que esperan. */
  previewExpression(name: string): void {
    if (!expressionsByName.has(name) || this.state === 'error') return;
    this.expressionQueue = [];
    this.showTone(name);
  }

  private showTone(tone: Tone): void {
    this.removeExpressionFace();
    const def = expressionsByName.get(tone);
    if (!def) {
      this.currentTone = null;
      window.lemo.faceState(this.state, this.currentTone);
      return;
    }
    this.currentTone = tone;
    window.lemo.faceState(this.state, this.currentTone);
    this.toneShownAt = performance.now();
    const face = this.el.querySelector('.lemo-face')!;
    if (def.eyes && def.hideEyes !== 'none') {
      face.querySelectorAll<SVGGElement>('.eye').forEach((eye) => {
        const side = eye.classList.contains('eye-l') ? 'left' : 'right';
        // Con un solo visor, el ojo es todo él.
        if (def.hideEyes === 'both' || def.hideEyes === side || this.face.right.length === 0) eye.style.visibility = 'hidden';
      });
    }
    const color = def.color === DEFAULT_COLOR ? 'var(--face-glow, #C69AFF)' : def.color;
    const smile = face.querySelector<SVGPathElement>('.mouth-smile')!;
    smile.setAttribute('d', def.mouth || this.face.mouth);
    if (def.mouth) this.el.classList.add('own-mouth');
    if (def.color !== DEFAULT_COLOR) smile.style.stroke = def.color;
    const detail = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    detail.setAttribute('class', 'reply-detail');
    detail.setAttribute('d', `${def.eyes} ${def.accent}`.trim() || 'M0 0');
    detail.setAttribute('fill', 'none');
    detail.style.stroke = color;
    detail.setAttribute('stroke-width', '4');
    detail.setAttribute('stroke-linecap', 'round');
    detail.setAttribute('stroke-linejoin', 'round');
    face.append(detail);
    this.scheduleNextTone();
  }

  /** Quita la expresión que se ve y las que esperaban. */
  private clearExpression(): void {
    window.clearTimeout(this.expressionTimer);
    this.expressionQueue = [];
    this.currentTone = null;
    window.lemo.faceState(this.state, this.currentTone);
    this.removeExpressionFace();
  }

  private removeExpressionFace(): void {
    const detail = this.el.querySelector('.reply-detail');
    if (!detail) return;
    detail.remove();
    this.el.querySelectorAll<SVGGElement>('.eye').forEach(eye => eye.style.removeProperty('visibility'));
    const smile = this.el.querySelector<SVGPathElement>('.mouth-smile')!;
    smile.setAttribute('d', this.face.mouth);
    smile.style.stroke = '';
    this.el.classList.remove('own-mouth');
  }

  setState(next: CharacterState): void {
    // Entre los pasos de una tarea (pensar, usar herramientas) se conserva la cara: el agente sigue
    // escribiendo la misma respuesta. Se limpia al enviar otro mensaje (resetReply) o con un error.
    if (next === 'error') this.resetReply();
    if (next === this.state) return;
    for (const s of STATES) this.el.classList.remove(`state-${s}`);
    this.el.classList.add(`state-${next}`);
    this.state = next;
    window.lemo.faceState(this.state, this.currentTone);
    if (next !== "talking") this.stopLipSync();
    if (next === "error") this.shake();
  }

  /**
   * Mueve la boca siguiendo las letras de la palabra que empieza a sonar. Si la voz no avisa de las
   * palabras, la boca sigue con el movimiento genérico de "hablar".
   */
  sayWord(word: string, rate: number): void {
    if (this.state !== "talking" || prefersReducedMotion()) return;
    const mouth = this.el.querySelector<SVGRectElement>(".mouth-open");
    const shapes = mouthShapes(word);
    if (!mouth || shapes.length === 0) return;
    this.el.classList.add("lipsync");
    const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length || 1;
    const duration = Math.min(900, Math.max(140, (letters * MS_PER_LETTER) / (rate || 1)));
    const frames = [MOUTH_REST, ...shapes, MOUTH_REST].map(([x, y]) => ({ transform: `scale(${x}, ${y})` }));
    this.mouthAnim?.cancel();
    this.mouthAnim = mouth.animate(frames, { duration, easing: "ease-in-out" });
  }

  private stopLipSync(): void {
    this.el.classList.remove("lipsync");
    this.mouthAnim?.cancel();
    this.mouthAnim = null;
  }

  /** Lemo sube desde debajo del borde de la ventana con un rebote squash-and-stretch. */
  async playAppear(): Promise<void> {
    this.busy = true;
    this.el.getAnimations().forEach((a) => a.cancel());
    if (prefersReducedMotion()) {
      await this.settle(this.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" }));
    } else {
      this.spawnSparkles();
      await this.settle(this.el.animate(APPEAR_FRAMES, { duration: 750 }));
    }
    this.busy = false;
  }

  /** Lemo saluda, se aplasta, da un saltito y se hunde fuera de la vista. */
  async playDisappear(): Promise<void> {
    this.busy = true;
    this.el.getAnimations().forEach((a) => a.cancel());
    if (prefersReducedMotion()) {
      await this.settle(this.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" }));
      return;
    }
    this.el.querySelector<SVGGElement>(".lemo-sprout")?.animate(ANTENNA_WIGGLE, { duration: 520, easing: "ease-in-out" });
    await this.settle(this.el.animate(DISAPPEAR_FRAMES, { duration: 900, fill: "forwards" }));
  }

  private async settle(anim: Animation): Promise<void> {
    try {
      await anim.finished;
    } catch {
      // Animación cancelada: no es un error.
    }
  }

  private shake(): void {
    if (this.busy || prefersReducedMotion()) return;
    this.el.animate(SHAKE_FRAMES, { duration: 420, easing: "ease-in-out" });
  }

  private hop(): void {
    if (this.busy || prefersReducedMotion()) return;
    this.el.animate(HOP_FRAMES, { duration: 420, easing: "ease-out" });
  }

  private spawnSparkles(): void {
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      const sparkle = document.createElement("span");
      sparkle.className = "lemo-sparkle";
      const angle = (i / SPARKLE_COUNT) * Math.PI * 2 + Math.random() * 0.5;
      const radius = 58 + Math.random() * 10;
      sparkle.style.left = `${75 + Math.cos(angle) * radius - 6}px`;
      sparkle.style.top = `${62 + Math.sin(angle) * radius * 0.8 - 6}px`;
      this.el.appendChild(sparkle);
      const anim = sparkle.animate(
        [
          { transform: "scale(0) rotate(0deg)", opacity: 0 },
          { transform: "scale(1.1) rotate(90deg)", opacity: 1, offset: 0.45 },
          { transform: "scale(0) rotate(180deg)", opacity: 0 },
        ],
        { duration: 650, delay: 120 + i * 80, easing: "ease-out", fill: "both" },
      );
      anim.onfinish = () => sparkle.remove();
      anim.oncancel = () => sparkle.remove();
    }
  }

  private bindPointer(): void {
    const el = this.el;

    el.addEventListener("pointerdown", (e) => {
      const layout = getLayout();
      if (e.button !== 0 || this.busy || !layout) return;
      this.press = {
        id: e.pointerId,
        startX: e.screenX,
        startY: e.screenY,
        start: characterScreenPos(layout),
        dragging: false,
      };
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener("pointermove", (e) => {
      const p = this.press;
      if (!p || p.id !== e.pointerId) return;
      if (!p.dragging) {
        if (Math.hypot(e.screenX - p.startX, e.screenY - p.startY) <= DRAG_THRESHOLD_PX) return;
        p.dragging = true;
        this.saveOnLayout = false;
        el.classList.add("dragging");
      }
      this.dragTo(p, e.screenX, e.screenY);
    });

    el.addEventListener("pointerup", (e) => this.finishPress(e, true));
    el.addEventListener("pointercancel", (e) => this.finishPress(e, false));

    el.addEventListener("pointerenter", () => {
      if (!this.press) this.hop();
    });

    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.hooks.onClick();
      }
    });
  }

  /** Pide mover la ventana para que el personaje quede en ese punto de pantalla (una vez por frame). */
  private queueMove(x: number, y: number): void {
    this.pendingMove = { x: Math.round(x), y: Math.round(y) };
    if (this.moveFrame === 0) {
      this.moveFrame = requestAnimationFrame(() => {
        this.moveFrame = 0;
        this.flushMove();
      });
    }
  }

  /** Envía a main el último movimiento pendiente, si lo hay. */
  private flushMove(): void {
    if (this.moveFrame !== 0) {
      cancelAnimationFrame(this.moveFrame);
      this.moveFrame = 0;
    }
    const p = this.pendingMove;
    if (!p) return;
    this.pendingMove = null;
    this.lastSent = p;
    window.lemo.moveCharacterTo(p.x, p.y, true);
  }

  /** Posición = posición al pulsar + desplazamiento del puntero. main ajusta el resultado a la pantalla. */
  private dragTo(p: Press, screenX: number, screenY: number): void {
    this.queueMove(p.start.x + (screenX - p.startX), p.start.y + (screenY - p.startY));
  }

  private finishPress(e: PointerEvent, allowClick: boolean): void {
    const p = this.press;
    if (!p || p.id !== e.pointerId) return;
    this.press = null;
    if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    this.el.classList.remove("dragging");
    if (!p.dragging) {
      if (allowClick) this.hooks.onClick();
      return;
    }
    // Envía ya el último movimiento y pide la colocación definitiva (puede cambiar el lado del chat).
    // La posición se guarda al llegar cada respuesta de main.
    this.flushMove();
    if (this.lastSent) window.lemo.moveCharacterTo(this.lastSent.x, this.lastSent.y, false);
    this.lastSent = null;
    this.saveOnLayout = true;
    const layout = getLayout();
    if (layout) savePosition(characterScreenPos(layout));
  }

  /** Las pupilas siguen al puntero dentro de la ventana (máximo ~3-4 px). */
  private bindPupils(): void {
    window.addEventListener(
      "mousemove",
      (e) => {
        const layout = getLayout();
        if (!layout) return;
        const cx = layout.charX + LAYOUT.character / 2;
        const cy = layout.charY + LAYOUT.character * 0.45;
        const nx = clamp((e.clientX - cx) / 160, -1, 1);
        const ny = clamp((e.clientY - cy) / 160, -1, 1);
        this.el.style.setProperty("--mx", `${(nx * 3.2).toFixed(2)}px`);
        this.el.style.setProperty("--my", `${(ny * 3.2).toFixed(2)}px`);
      },
      { passive: true },
    );
  }

  private scheduleBlink(): void {
    window.setTimeout(() => {
      this.blink();
      this.scheduleBlink();
    }, 3000 + Math.random() * 3000);
  }

  private blink(): void {
    if (this.busy || prefersReducedMotion()) return;
    this.el.querySelectorAll<SVGGElement>(".eye").forEach((eye) => {
      eye.animate(
        [{ transform: "scaleY(1)" }, { transform: "scaleY(0.08)", offset: 0.5 }, { transform: "scaleY(1)" }],
        { duration: 170, easing: "ease-in-out" },
      );
    });
  }
}
