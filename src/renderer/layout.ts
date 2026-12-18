/**
 * Geometría de Lemo en el renderer. La ventana mide windowSizeFor(panelWidth, panelHeight) y main la mueve
 * junto con el personaje. Aquí se guarda la última colocación recibida de main (WindowLayout) y se
 * calcula dónde va el panel de chat, en píxeles locales a la ventana.
 */

import { LAYOUT, windowSizeFor } from "../shared/types";
import type { WindowLayout } from "../shared/types";

export interface Point {
  x: number;
  y: number;
}

const STORAGE_KEY = "lemo.position";
/** Margen mínimo entre el panel y los bordes de la ventana. */
const EDGE_MARGIN = 4;
/** Altura mínima del panel de chat, aunque haya poco espacio. */
const PANEL_MIN_HEIGHT = 120;
/** Distancia mínima de la cola a las esquinas del panel. */
const TAIL_INSET = 22;

/** Última colocación recibida de main; null hasta el primer evento "layout". */
let current: WindowLayout | null = null;

export function getLayout(): WindowLayout | null {
  return current;
}

export function setLayout(layout: WindowLayout): void {
  current = {
    windowX: layout.windowX,
    windowY: layout.windowY,
    charX: layout.charX,
    charY: layout.charY,
    below: layout.below,
    alignLeft: layout.alignLeft,
    panelWidth: layout.panelWidth,
    panelHeight: layout.panelHeight,
  };
}

/** Clamp que no falla si el máximo queda por debajo del mínimo. */
function clampRange(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** Esquina superior izquierda del personaje en pantalla (DIP). */
export function characterScreenPos(layout: WindowLayout): Point {
  return { x: layout.windowX + layout.charX, y: layout.windowY + layout.charY };
}

/** Lee la posición guardada (en pantalla); devuelve null si no existe o no es válida. */
export function loadSavedPosition(): Point | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const { x, y } = data as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number") return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  } catch {
    return null;
  }
}

export function savePosition(p: Point): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ x: p.x, y: p.y }));
  } catch {
    // Sin almacenamiento disponible: la posición solo dura esta sesión.
  }
}

export interface PanelPlacement {
  /** Posición del panel en coordenadas locales a la ventana. */
  left: number;
  top: number;
  maxHeight: number;
  /** true = el panel va debajo del personaje (la cola apunta hacia arriba). */
  below: boolean;
  /** Posición horizontal de la cola, relativa al panel. */
  tailX: number;
}

/**
 * Decide dónde va el panel de chat junto al personaje, en coordenadas locales a la ventana.
 * - Lado: el que indica main (layout.below); la altura máxima se limita al espacio de ese lado.
 * - Horizontal: alineado con el borde izquierdo del personaje (alignLeft) o con el derecho.
 * contentHeight es la altura natural del contenido, sin tope.
 */
export function computePanelPlacement(layout: WindowLayout, contentHeight: number): PanelPlacement {
  const C = LAYOUT.character;
  const PW = layout.panelWidth;
  const gap = LAYOUT.gap;
  const { width: W, height: H } = windowSizeFor(layout.panelWidth, layout.panelHeight);

  const rawLeft = layout.alignLeft ? layout.charX : layout.charX + C - PW;
  const left = clampRange(rawLeft, EDGE_MARGIN, W - PW - EDGE_MARGIN);

  const space = layout.below
    ? H - (layout.charY + C + gap) - EDGE_MARGIN
    : layout.charY - gap - EDGE_MARGIN;
  const maxHeight = Math.max(PANEL_MIN_HEIGHT, Math.min(layout.panelHeight, space));
  const height = Math.min(contentHeight, maxHeight);
  const top = layout.below ? layout.charY + C + gap : layout.charY - gap - height;

  const tailX = clampRange(layout.charX + C / 2 - left, TAIL_INSET, PW - TAIL_INSET);

  return { left, top, maxHeight, below: layout.below, tailX };
}
