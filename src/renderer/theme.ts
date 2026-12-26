// La ventana se viste del color de con quién se habla: violeta con Lemo y el suyo con cada bot. Aquí se
// calculan los tonos que se leen bien; el resto sale de ellos en styles.css. Las mismas cuentas que en el
// móvil (ui/theme/Glass.kt y Theme.kt).
import { LEMO_COLOR } from "../shared/faces";

type Rgb = [number, number, number];

const LEMO_ACCENT = "#7a45f0";
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb): string => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a: Rgb, b: Rgb, share: number): Rgb => a.map((v, i) => v + (b[i] - v) * share) as Rgb;

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05];
  return Math.max(x, y) / Math.min(x, y);
}

/** Lo acerca a `to` lo justo para que se lea sobre `on`. */
function readableOn(c: Rgb, on: Rgb, to: Rgb, ratio: number): Rgb {
  for (let i = 0; i < 20; i++) {
    const tone = mix(c, to, i / 20);
    if (contrast(tone, on) >= ratio) return tone;
  }
  return to;
}

/** El mismo color con el tono girado. */
function turned(c: Rgb, degrees: number): Rgb {
  const max = Math.max(...c);
  const d = max - Math.min(...c);
  if (d === 0) return c;
  const [r, g, b] = c;
  const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const at = (n: number): number => {
    const k = (n + h + degrees / 60 + 12) % 6;
    return max - d * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [at(5), at(3), at(1)];
}

export interface Theme {
  accent: string;
  /** Degradado de los botones y de lo que escribe el usuario, y la letra que va encima. */
  fill: string;
  fillEnd: string;
  onFill: string;
  /** El color como letra o icono, sobre fondo claro y sobre fondo de noche. */
  toneLight: string;
  toneDark: string;
}

export function themeOf(color?: string): Theme {
  const lemo = !color || !/^#[0-9a-f]{6}$/i.test(color) || color.toLowerCase() === LEMO_COLOR;
  const c = rgb(lemo ? LEMO_ACCENT : color);
  // Un amarillo oscurecido para la letra blanca se queda en marrón: los claros van vivos y con letra oscura.
  const bright = contrast(c, WHITE) < 3.1;
  const legible = (v: Rgb): Rgb => (bright ? v : readableOn(v, WHITE, BLACK, 4.6));
  return {
    accent: hex(c),
    fill: hex(legible(c)),
    fillEnd: hex(legible(turned(c, lemo ? 32 : -7))),
    onFill: bright ? "#1b1430" : "#ffffff",
    toneLight: hex(readableOn(c, rgb("#f1edf8"), BLACK, 5)),
    toneDark: hex(readableOn(c, rgb("#1c1826"), WHITE, 7)),
  };
}

/** Las variables de styles.css, para `style` de lo que lleve su propio color (clase `tinted`). */
export function themeVars(color?: string): Record<string, string> {
  const t = themeOf(color);
  return { "--c": t.accent, "--fill": t.fill, "--fill-end": t.fillEnd, "--on-fill": t.onFill, "--tone-light": t.toneLight, "--tone-dark": t.toneDark };
}

export function tint(el: HTMLElement, color?: string): void {
  for (const [name, value] of Object.entries(themeVars(color))) el.style.setProperty(name, value);
}

let current = themeOf();
const watchers = new Set<() => void>();

export function currentTheme(): Theme {
  return current;
}

/** Lo que se dibuja a mano (liquid.ts) no sigue las variables: hay que avisarle. */
export function onTheme(run: () => void): void {
  watchers.add(run);
}

/** Toda la ventana pasa a ese color; sin él, al de Lemo. */
export function setTheme(color?: string): void {
  current = themeOf(color);
  tint(document.documentElement, color);
  watchers.forEach((run) => run());
}
