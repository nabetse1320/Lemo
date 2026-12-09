import type { CharacterState } from "../shared/types";
import {
  CHARACTER_SIZE,
  centerOf,
  clampCharacter,
  containsPoint,
  defaultCharacterPosition,
  getStage,
  loadSavedPosition,
  savePosition,
} from "./layout";
import type { Point, Rect } from "./layout";

/**
 * Lemo: personaje animado en SVG. Los estados son clases CSS en la raíz (state-*);
 * las animaciones de aparición, desaparición, parpadeo y arrastre usan Web Animations.
 * La posición se guarda en coordenadas de pantalla (DIP); el CSS usa left/top relativos al área.
 */

const STATES: readonly CharacterState[] = ["idle", "listening", "thinking", "talking", "working", "error"];

const SVG_MARKUP = `
<svg class="lemo-svg" viewBox="0 0 160 160" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="lemo-body-grad" cx="0.42" cy="0.36" r="0.72">
      <stop offset="0" stop-color="#D4F46B"/>
      <stop offset="0.55" stop-color="#9BD43A"/>
      <stop offset="1" stop-color="#6FA82A"/>
    </radialGradient>
    <linearGradient id="lemo-leaf-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3F8A2B"/>
      <stop offset="1" stop-color="#1D4F16"/>
    </linearGradient>
  </defs>
  <ellipse class="lemo-shadow" cx="80" cy="150" rx="46" ry="7" fill="#1d2a10" opacity="0.2"/>
  <g class="lemo-lean">
    <g class="lemo-float">
      <g class="lemo-sprout">
        <path d="M80 52 C80 40 84 30 92 18" fill="none" stroke="#3F7A1C" stroke-width="3.6" stroke-linecap="round"/>
        <path d="M90 22 C92 4 118 0 127 8 C122 27 105 33 90 22 Z" fill="url(#lemo-leaf-grad)"/>
        <path d="M95 20 C102 13 110 10 119 9" fill="none" stroke="#86C556" stroke-width="1.6" stroke-linecap="round" opacity="0.8"/>
      </g>
      <ellipse class="lemo-body" cx="80" cy="98" rx="58" ry="50" fill="url(#lemo-body-grad)"/>
      <ellipse cx="55" cy="68" rx="15" ry="8.5" fill="#ffffff" opacity="0.5" transform="rotate(-24 55 68)"/>
      <ellipse class="lemo-blush" cx="44" cy="117" rx="9" ry="5.5" fill="#FF8FA3" opacity="0.5"/>
      <ellipse class="lemo-blush" cx="116" cy="117" rx="9" ry="5.5" fill="#FF8FA3" opacity="0.5"/>
      <g class="eye eye-l">
        <ellipse cx="60" cy="92" rx="12.5" ry="14" fill="#ffffff"/>
        <g class="pupil">
          <circle cx="61" cy="94" r="7" fill="#1E2B0E"/>
          <circle cx="64" cy="90" r="2.4" fill="#ffffff"/>
        </g>
      </g>
      <g class="eye eye-r">
        <ellipse cx="100" cy="92" rx="12.5" ry="14" fill="#ffffff"/>
        <g class="pupil">
          <circle cx="101" cy="94" r="7" fill="#1E2B0E"/>
          <circle cx="104" cy="90" r="2.4" fill="#ffffff"/>
        </g>
      </g>
      <path class="lemo-brow" d="M46 76 L66 69" fill="none" stroke="#2F4A14" stroke-width="3" stroke-linecap="round"/>
      <path class="lemo-brow" d="M114 76 L94 69" fill="none" stroke="#2F4A14" stroke-width="3" stroke-linecap="round"/>
      <path class="mouth-smile" d="M72 117 Q80 125 88 117" fill="none" stroke="#2F4A14" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse class="mouth-open" cx="80" cy="120" rx="6" ry="5.2" fill="#5B2A12"/>
      <g class="lemo-think" fill="#3F6A1F">
        <circle class="dot" cx="26" cy="42" r="3"/>
        <circle class="dot" cx="36" cy="32" r="3.6"/>
        <circle class="dot" cx="48" cy="22" r="4.2"/>
      </g>
    </g>
  </g>
  <g transform="translate(136 132)">
    <g class="lemo-gear">
      <g class="lemo-gear-spin">
        <circle r="9" fill="#F4F7EE" stroke="#4C5A52" stroke-width="2.6" stroke-dasharray="3.4 2.4"/>
        <circle r="3.6" fill="#4C5A52"/>
      </g>
    </g>
  </g>
</svg>`;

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

const LEAF_WIGGLE: Keyframe[] = [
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

const SPARKLE_COUNT = 6;
const DRAG_THRESHOLD_PX = 4;
/** Intervalo mínimo entre peticiones moveToDisplayAt mientras se arrastra fuera del área. */
const DISPLAY_REQUEST_INTERVAL_MS = 150;

interface Press {
  id: number;
  startX: number;
  startY: number;
  /** Posición del personaje al pulsar (pantalla, DIP). */
  startPos: Point;
  dragging: boolean;
}

export interface CharacterHooks {
  onClick(): void;
  /** La posición del personaje ha cambiado (arrastre o recolocación). */
  onMove(): void;
}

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
  /** Esquina superior izquierda del cuadro, en pantalla (DIP), ya ajustada al área. */
  private pos: Point;
  /** Posición pedida sin ajustar al área; al recolocar tras un cambio de pantalla se parte de aquí. */
  private target: Point;
  /** Posición guardada pendiente de aplicar en cuanto llegue el siguiente "bounds". */
  private pendingRestore: Point | null = null;
  /** El usuario ha colocado al personaje: al recolocarlo se vuelve a guardar. */
  private placedByUser = false;
  private lastDisplayRequest = Number.NEGATIVE_INFINITY;
  private displayTimer: number | null = null;
  private pendingDisplay: Point | null = null;

  constructor(parent: HTMLElement, hooks: CharacterHooks) {
    this.hooks = hooks;
    this.el = document.createElement("div");
    this.el.className = "lemo-character interactive state-idle";
    this.el.setAttribute("role", "button");
    this.el.setAttribute("tabindex", "0");
    this.el.setAttribute("aria-label", "Lemo: abrir o cerrar el chat");
    this.el.innerHTML = SVG_MARKUP;
    parent.appendChild(this.el);

    this.pos = defaultCharacterPosition(getStage());
    this.target = this.pos;
    this.applyPosition();

    this.bindPointer();
    this.bindPupils();
    this.scheduleBlink();
  }

  /** true mientras el usuario arrastra al personaje. */
  isDragging(): boolean {
    return this.press?.dragging === true;
  }

  /** Rectángulo del personaje en coordenadas locales a la ventana (el mismo sistema que #stage). */
  localRect(): Rect {
    const area = getStage();
    return { x: this.pos.x - area.x, y: this.pos.y - area.y, width: CHARACTER_SIZE, height: CHARACTER_SIZE };
  }

  /**
   * Aplica la posición guardada, o la predeterminada. Si la posición guardada está en otra pantalla,
   * pide a main esa pantalla y la aplica en el siguiente evento "bounds".
   */
  restorePosition(): void {
    const area = getStage();
    const saved = loadSavedPosition();
    if (!saved) {
      this.target = defaultCharacterPosition(area);
    } else {
      this.placedByUser = true;
      const center = centerOf(saved);
      if (containsPoint(area, center)) {
        this.target = saved;
      } else {
        this.pendingRestore = saved;
        this.target = defaultCharacterPosition(area);
        window.lemo.moveToDisplayAt(center.x, center.y);
      }
    }
    this.pos = clampCharacter(this.target, area);
    this.applyPosition();
    this.hooks.onMove();
  }

  /** Recoloca al personaje en el área actual (cambio de pantalla o de resolución). */
  reposition(): void {
    const area = getStage();
    if (this.pendingRestore) {
      this.target = this.pendingRestore;
      this.pendingRestore = null;
    }
    const before = this.pos;
    this.pos = clampCharacter(this.target, area);
    this.applyPosition();
    if (this.placedByUser && (this.pos.x !== before.x || this.pos.y !== before.y)) {
      savePosition(this.pos);
    }
    this.hooks.onMove();
  }

  setState(next: CharacterState): void {
    if (next === this.state) return;
    for (const s of STATES) this.el.classList.remove(`state-${s}`);
    this.el.classList.add(`state-${next}`);
    this.state = next;
    if (next === "error") this.shake();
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
    this.el.querySelector<SVGGElement>(".lemo-sprout")?.animate(LEAF_WIGGLE, { duration: 520, easing: "ease-in-out" });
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

  /** Coloca el cuadro según la posición en pantalla y el origen del área. */
  private applyPosition(): void {
    const area = getStage();
    this.el.style.left = `${this.pos.x - area.x}px`;
    this.el.style.top = `${this.pos.y - area.y}px`;
  }

  private bindPointer(): void {
    const el = this.el;

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.busy) return;
      this.press = {
        id: e.pointerId,
        startX: e.screenX,
        startY: e.screenY,
        startPos: { ...this.pos },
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

  /**
   * Posición = posición al pulsar + desplazamiento del puntero, ajustada al área actual.
   * Si el puntero está fuera del área, pide a main la pantalla que lo contiene.
   */
  private dragTo(p: Press, screenX: number, screenY: number): void {
    const area = getStage();
    const pointer: Point = { x: screenX, y: screenY };
    this.target = {
      x: p.startPos.x + (screenX - p.startX),
      y: p.startPos.y + (screenY - p.startY),
    };
    if (containsPoint(area, pointer)) {
      this.pendingDisplay = null;
    } else {
      this.requestDisplay(pointer);
    }
    this.pos = clampCharacter(this.target, area);
    this.applyPosition();
    this.hooks.onMove();
  }

  /** Pide a main la pantalla de un punto, como mucho una vez cada 150 ms (la última petición se envía al final). */
  private requestDisplay(p: Point): void {
    this.pendingDisplay = p;
    const wait = DISPLAY_REQUEST_INTERVAL_MS - (performance.now() - this.lastDisplayRequest);
    if (wait <= 0) {
      this.flushDisplay();
    } else if (this.displayTimer === null) {
      this.displayTimer = window.setTimeout(() => {
        this.displayTimer = null;
        this.flushDisplay();
      }, wait);
    }
  }

  private flushDisplay(): void {
    const p = this.pendingDisplay;
    if (!p) return;
    this.pendingDisplay = null;
    this.lastDisplayRequest = performance.now();
    window.lemo.moveToDisplayAt(Math.round(p.x), Math.round(p.y));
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
    // Si se soltó dentro del área, la posición pedida es la real; si no, se conserva para
    // reaplicarla cuando main confirme la nueva pantalla.
    if (containsPoint(getStage(), { x: e.screenX, y: e.screenY })) this.target = { ...this.pos };
    this.placedByUser = true;
    savePosition(this.pos);
  }

  /** Las pupilas siguen al puntero dentro de la ventana (máximo ~3-4 px). */
  private bindPupils(): void {
    window.addEventListener(
      "mousemove",
      (e) => {
        const local = this.localRect();
        const cx = local.x + local.width / 2;
        const cy = local.y + local.height * 0.45;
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
