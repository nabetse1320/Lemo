/**
 * Geometría de Lemo. Todo en DIP de pantalla salvo donde se indica: el área es el rectángulo
 * que cubre la ventana (una pantalla), la posición del personaje es su esquina superior izquierda
 * y la colocación del panel de chat se calcula en coordenadas locales a la ventana.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Lado del cuadro del personaje (igual que .lemo-character en styles.css). */
export const CHARACTER_SIZE = 150;

/** Posición predeterminada: distancia desde el borde derecho e inferior del área. */
const DEFAULT_RIGHT = 28;
const DEFAULT_BOTTOM = 24;

/** Separación entre el personaje y el panel de chat. */
const PANEL_GAP = 10;
/** Margen mínimo entre el panel y los bordes del área. */
const EDGE_MARGIN = 8;
const PANEL_MAX_HEIGHT = 410;
const PANEL_MIN_HEIGHT = 200;
/** Distancia mínima de la cola a las esquinas del panel. */
const TAIL_INSET = 22;

const STORAGE_KEY = "lemo.position";

let stage: Rect | null = null;

/** Área de la ventana. Hasta el primer evento "bounds" se usa la geometría actual de window. */
export function getStage(): Rect {
  if (stage) return stage;
  return { x: window.screenX, y: window.screenY, width: window.innerWidth, height: window.innerHeight };
}

export function setStage(next: Rect): void {
  stage = { x: next.x, y: next.y, width: next.width, height: next.height };
}

export function containsPoint(rect: Rect, p: Point): boolean {
  return p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height;
}

export function centerOf(topLeft: Point): Point {
  return { x: topLeft.x + CHARACTER_SIZE / 2, y: topLeft.y + CHARACTER_SIZE / 2 };
}

/** Clamp que no falla si el máximo queda por debajo del mínimo (área más pequeña que el valor). */
function clampRange(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** Mantiene el cuadro del personaje entero dentro del área. */
export function clampCharacter(p: Point, area: Rect): Point {
  return {
    x: clampRange(p.x, area.x, area.x + area.width - CHARACTER_SIZE),
    y: clampRange(p.y, area.y, area.y + area.height - CHARACTER_SIZE),
  };
}

/** Abajo a la derecha del área, con la distancia predeterminada. */
export function defaultCharacterPosition(area: Rect): Point {
  return {
    x: area.x + area.width - DEFAULT_RIGHT - CHARACTER_SIZE,
    y: area.y + area.height - DEFAULT_BOTTOM - CHARACTER_SIZE,
  };
}

/** Lee la posición guardada; devuelve null si no existe o no es válida. */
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
 * Decide dónde va el panel de chat junto al personaje.
 * - Vertical: arriba si cabe; si no, abajo si cabe; si no, al lado con más espacio (y se limita la altura).
 * - Horizontal: alineado con el borde del personaje del lado en que está más cerca del centro del área.
 * anchor está en coordenadas locales a la ventana; area solo aporta el tamaño.
 */
export function computePanelPlacement(
  anchor: Rect,
  area: { width: number; height: number },
  panelWidth: number,
  contentHeight: number,
): PanelPlacement {
  const naturalHeight = Math.min(PANEL_MAX_HEIGHT, contentHeight);
  const spaceAbove = anchor.y - PANEL_GAP - EDGE_MARGIN;
  const spaceBelow = area.height - (anchor.y + anchor.height) - PANEL_GAP - EDGE_MARGIN;

  let below: boolean;
  if (spaceAbove >= naturalHeight) below = false;
  else if (spaceBelow >= naturalHeight) below = true;
  else below = spaceBelow > spaceAbove;

  const space = below ? spaceBelow : spaceAbove;
  const maxHeight = Math.min(PANEL_MAX_HEIGHT, Math.max(PANEL_MIN_HEIGHT, space));
  const height = Math.min(naturalHeight, maxHeight);
  const rawTop = below ? anchor.y + anchor.height + PANEL_GAP : anchor.y - PANEL_GAP - height;
  const top = clampRange(rawTop, EDGE_MARGIN, area.height - EDGE_MARGIN - height);

  const centerX = anchor.x + anchor.width / 2;
  const alignLeft = centerX < area.width / 2;
  const rawLeft = alignLeft ? anchor.x : anchor.x + anchor.width - panelWidth;
  const left = clampRange(rawLeft, EDGE_MARGIN, area.width - EDGE_MARGIN - panelWidth);

  const tailX = clampRange(centerX - left, TAIL_INSET, panelWidth - TAIL_INSET);

  return { left, top, maxHeight, below, tailX };
}
