// Las caras de los bots: el mismo personaje de Lemo con otro remate, otros ojos y otra boca, y con los colores del bot.
// Son datos (trazos SVG en el lienzo de 160×160 de character.ts), para que el PC y el móvil dibujen lo mismo:
// `node scripts/gen-faces.mjs` los pasa a protocol/Faces.kt.

/** De qué color va un trazo. `shell`: el degradado de la carcasa. `glow`: la luz de la pantalla. */
export type FaceInk = "shell" | "edge" | "stem" | "deep" | "tint" | "glow" | "soft" | "shine" | "white" | "ink";

export interface FaceShape {
  d: string;
  fill?: FaceInk;
  stroke?: FaceInk;
  /** Grosor del trazo. */
  w?: number;
  opacity?: number;
}

export interface FaceDef {
  id: string;
  label: string;
  /** Detrás de la carcasa: antena, orejas, gorros. */
  top: readonly FaceShape[];
  /** Encima de la carcasa, fuera de la pantalla. */
  front?: readonly FaceShape[];
  /** Cada ojo parpadea por su lado; el derecho vacío es una cara de un solo visor. */
  left: readonly FaceShape[];
  right: readonly FaceShape[];
  /** Dentro de la pantalla, sin parpadear: gafas, bigotes, nariz. */
  extra?: readonly FaceShape[];
  /** Boca en reposo, en trazo. */
  mouth: string;
  /** Va con la boca en reposo: se quita al hablar o con un gesto. */
  mouthExtra?: readonly FaceShape[];
  blush: boolean;
  /** Lo de arriba se balancea, como la antena de Lemo. */
  sways?: true;
}

const pill = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y} L${x + w - r} ${y} A${r} ${r} 0 0 1 ${x + w} ${y + r} L${x + w} ${y + h - r} A${r} ${r} 0 0 1 ${x + w - r} ${y + h} L${x + r} ${y + h} A${r} ${r} 0 0 1 ${x} ${y + h - r} L${x} ${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`;
const oval = (x: number, y: number, rx: number, ry = rx): string =>
  `M${x - rx} ${y} A${rx} ${ry} 0 1 1 ${x + rx} ${y} A${rx} ${ry} 0 1 1 ${x - rx} ${y} Z`;

const ball = (x: number, y: number): FaceShape[] => [
  { d: oval(x, y, 7), fill: "glow", opacity: 0.35 },
  { d: oval(x, y, 4.4), fill: "soft" },
  { d: oval(x - 1.5, y - 1.5, 1.4), fill: "white", opacity: 0.9 },
];
const ANTENNA: FaceShape[] = [{ d: "M80 30 L80 15", stroke: "stem", w: 3.2 }, ...ball(80, 11)];
const SMILE = "M71 92 Q80 100 89 92";
const pillEye = (x: number): FaceShape[] => [
  { d: pill(x, 59, 16, 22, 8), fill: "glow" },
  { d: pill(x + 4.5, 62.5, 5, 6.5, 2.5), fill: "shine", opacity: 0.9 },
];
const dotEye = (x: number, y: number, r: number): FaceShape[] => [
  { d: oval(x, y, r), fill: "glow" },
  { d: oval(x - r * 0.3, y - r * 0.38, r * 0.33), fill: "shine", opacity: 0.9 },
];

export const FACES: readonly FaceDef[] = [
  { id: "lemo", label: "Lemo", top: ANTENNA, left: pillEye(47), right: pillEye(97), mouth: SMILE, blush: true, sways: true },
  {
    id: "gafas", label: "Listillo", top: ANTENNA, left: dotEye(55, 71, 6.5), right: dotEye(105, 71, 6.5), mouth: "M73 97 Q82 99 90 93", blush: false, sways: true,
    extra: [{ d: `${oval(55, 70, 15.5)} ${oval(105, 70, 15.5)} M70.5 67 Q80 61 89.5 67 M39.5 66 L31 62 M120.5 66 L129 62`, stroke: "soft", w: 3 }],
  },
  {
    id: "gato", label: "Gato", mouth: "M69 92 Q74.5 100 80 92 Q85.5 100 91 92", blush: false,
    top: [
      { d: "M22 44 L27 7 Q28 3 32 6 L62 30 Z M138 44 L133 7 Q132 3 128 6 L98 30 Z", fill: "shell", stroke: "edge", w: 1.2 },
      { d: "M31 29 L33 14 L48 29 Z M129 29 L127 14 L112 29 Z", fill: "tint", opacity: 0.7 },
    ],
    left: [{ d: "M43 70 Q55 51 67 70 Q55 89 43 70 Z", fill: "glow" }, { d: "M55 63 L55 77", stroke: "ink", w: 4.5 }],
    right: [{ d: "M93 70 Q105 51 117 70 Q105 89 93 70 Z", fill: "glow" }, { d: "M105 63 L105 77", stroke: "ink", w: 4.5 }],
    extra: [
      { d: "M76 86 L84 86 L80 90.5 Z", fill: "soft", stroke: "soft", w: 1.6 },
      { d: "M32 88 L46 91 M32 98 L46 96.5 M128 88 L114 91 M128 98 L114 96.5", stroke: "glow", w: 2.2, opacity: 0.75 },
    ],
  },
  {
    id: "brote", label: "Brote", left: dotEye(55, 71, 10), right: dotEye(105, 71, 10), mouth: "M74 91 Q80 98 86 91", blush: true, sways: true,
    top: [
      { d: "M80 31 Q81 22 80 15", stroke: "deep", w: 3.4 },
      { d: "M80 19 Q59 20 54 3 Q77 0 80 19 Z", fill: "tint" },
      { d: "M80 16 Q82 -1 106 4 Q101 21 80 16 Z", fill: "tint" },
      { d: "M61 7 Q71 9 78 17 M99 8 Q90 9 83 15", stroke: "white", w: 1.4, opacity: 0.6 },
    ],
  },
  {
    id: "chef", label: "Chef", mouth: "M75 98 Q80 102 85 98", blush: true,
    top: [
      { d: "M50 32 L50 20 Q36 18 40 9 Q46 1 58 5 Q66 0 80 0 Q94 0 102 5 Q114 1 120 9 Q124 18 110 20 L110 32 Z", fill: "white", stroke: "edge", w: 1.4 },
      { d: "M66 9 L67 19 M80 7 L80 19 M94 9 L93 19", stroke: "edge", w: 1.4, opacity: 0.6 },
      { d: "M50 25.5 L110 25.5", stroke: "tint", w: 5 },
    ],
    left: [{ d: pill(48, 57, 14, 20, 7), fill: "glow" }, { d: pill(52, 60, 4.6, 6, 2.3), fill: "shine", opacity: 0.9 }],
    right: [{ d: pill(98, 57, 14, 20, 7), fill: "glow" }, { d: pill(102, 60, 4.6, 6, 2.3), fill: "shine", opacity: 0.9 }],
    extra: [{ d: "M80 87 Q73 80 65 87 Q61 91 56 86 Q59 97 69 95 Q76 94 80 89 Q84 94 91 95 Q101 97 104 86 Q99 91 95 87 Q87 80 80 87 Z", fill: "soft" }],
  },
  {
    id: "cascos", label: "DJ", mouth: "M69 89 Q80 104 91 89 Z", blush: true,
    top: [{ d: "M15 66 Q12 9 80 9 Q148 9 145 66", stroke: "deep", w: 7 }],
    front: [
      { d: `${pill(6, 52, 17, 44, 8)} ${pill(137, 52, 17, 44, 8)}`, fill: "tint", stroke: "deep", w: 1.6 },
      { d: "M11.5 62 L11.5 80 M148.5 62 L148.5 80", stroke: "white", w: 2.4, opacity: 0.55 },
    ],
    left: [{ d: "M44 75 Q55 57 66 75", stroke: "glow", w: 5.6 }],
    right: [{ d: "M94 75 Q105 57 116 75", stroke: "glow", w: 5.6 }],
  },
  {
    id: "conejo", label: "Conejo", mouth: "M70 91 Q75 97 80 91 Q85 97 90 91", blush: true,
    top: [
      { d: "M42 40 Q28 5 42 2 Q57 0 62 36 Z M118 40 Q132 5 118 2 Q103 0 98 36 Z", fill: "shell", stroke: "edge", w: 1.2 },
      { d: "M45 32 Q37 11 43 8.5 Q50 9 54 32 Z M115 32 Q123 11 117 8.5 Q110 9 106 32 Z", fill: "tint", opacity: 0.6 },
    ],
    left: [{ d: pill(49, 58, 13, 23, 6.5), fill: "glow" }, { d: oval(54, 64.5, 2.6), fill: "shine", opacity: 0.9 }],
    right: [{ d: pill(98, 58, 13, 23, 6.5), fill: "glow" }, { d: oval(103, 64.5, 2.6), fill: "shine", opacity: 0.9 }],
    extra: [{ d: oval(80, 86.5, 3.6, 2.6), fill: "soft" }],
    mouthExtra: [{ d: `${pill(75.6, 95, 4, 7, 1.2)} ${pill(80.4, 95, 4, 7, 1.2)}`, fill: "white" }],
  },
  {
    id: "oso", label: "Oso", mouth: "M73 94 Q76.5 99 80 94 Q83.5 99 87 94", blush: false, left: dotEye(54, 67, 7.5), right: dotEye(106, 67, 7.5),
    top: [
      { d: `${oval(35, 27, 17)} ${oval(125, 27, 17)}`, fill: "shell", stroke: "edge", w: 1.2 },
      { d: `${oval(34, 26, 9)} ${oval(126, 26, 9)}`, fill: "tint", opacity: 0.75 },
    ],
    extra: [{ d: oval(80, 91, 20, 14), fill: "glow", opacity: 0.24 }, { d: oval(80, 85.5, 6.4, 4.4), fill: "soft" }],
  },
  {
    id: "visor", label: "Visor", mouth: "M65 96 L95 96", blush: false,
    top: [{ d: "M54 32 L47 15 M106 32 L113 15", stroke: "stem", w: 3.2 }, ...ball(46, 11), ...ball(114, 11)],
    left: [{ d: pill(62, 61, 36, 18, 9), fill: "glow" }, { d: pill(68, 65, 9, 5, 2.5), fill: "shine", opacity: 0.9 }],
    right: [],
    extra: [{ d: pill(37, 57, 86, 26, 13), fill: "glow", opacity: 0.2 }, { d: pill(37, 57, 86, 26, 13), stroke: "glow", w: 2, opacity: 0.8 }],
    mouthExtra: [{ d: "M70 93 L70 99 M80 91.5 L80 100.5 M90 93 L90 99", stroke: "glow", w: 2.6 }],
  },
  {
    id: "diablillo", label: "Diablillo", mouth: "M66 91 Q83 103 95 88", blush: true,
    top: [{ d: "M30 44 Q14 24 22 3 Q30 19 58 30 Z M130 44 Q146 24 138 3 Q130 19 102 30 Z", fill: "tint", stroke: "deep", w: 1.6 }],
    left: [{ d: "M43 60 L67 69 Q66 82 55 82 Q43 81 43 60 Z", fill: "glow" }, { d: oval(53, 73, 2.8), fill: "shine", opacity: 0.9 }],
    right: [{ d: "M117 60 L93 69 Q94 82 105 82 Q117 81 117 60 Z", fill: "glow" }, { d: oval(103, 73, 2.8), fill: "shine", opacity: 0.9 }],
    mouthExtra: [{ d: "M85 96.5 L90.5 94.2 L89.8 101.5 Z", fill: "white", stroke: "white", w: 1 }],
  },
  {
    id: "corona", label: "Realeza", left: pillEye(47), right: pillEye(97), mouth: SMILE, blush: true,
    top: [
      { d: "M46 32 L41 9 L62 19 L80 3 L98 19 L119 9 L114 32 Z", fill: "tint", stroke: "deep", w: 1.8 },
      { d: `${oval(41, 9, 3.4)} ${oval(80, 4, 3.6)} ${oval(119, 9, 3.4)}`, fill: "white", stroke: "deep", w: 1.4 },
      { d: "M50 26 L110 26", stroke: "white", w: 2, opacity: 0.6 },
    ],
    extra: [{ d: "M45 61 L38 56 M44 67 L36 64.5 M115 61 L122 56 M116 67 L124 64.5", stroke: "glow", w: 2.8 }],
  },
  {
    id: "sombrero", label: "Detective", left: dotEye(55, 72, 7.5), right: dotEye(105, 72, 7.5), mouth: "M72 95 Q81 97 91 90", blush: false,
    top: [
      { d: "M48 28 Q50 2 68 3 Q80 9 92 3 Q110 2 112 28 Z", fill: "tint", stroke: "deep", w: 1.6 },
      { d: "M48.5 22 Q80 27 111.5 22", stroke: "deep", w: 6 },
    ],
    front: [{ d: "M22 31 Q80 20 138 31 Q144 38 134 37 Q80 28 26 37 Q16 38 22 31 Z", fill: "tint", stroke: "deep", w: 1.6 }],
    extra: [{ d: "M44 57 L66 61 M116 55 L95 60", stroke: "glow", w: 3.6 }],
  },
];

export const LEMO_FACE = "lemo";
/** Morado de Lemo. Con él, los colores de siempre. */
export const LEMO_COLOR = "#b98cff";

export function isFaceId(id: unknown): id is string {
  return typeof id === "string" && FACES.some((f) => f.id === id);
}

export function faceDef(id: string | undefined): FaceDef {
  return FACES.find((f) => f.id === id) ?? FACES[0];
}

/** Un bot sin cara elegida (los de antes) tiene siempre la misma en todos los equipos: sale de su id, y nunca es la de Lemo. */
export function faceFor(bot: { id: string; face?: string }): string {
  if (isFaceId(bot.face)) return bot.face;
  let n = 0;
  for (const c of bot.id) n = (n * 31 + c.charCodeAt(0)) % 65521;
  return FACES[1 + (n % (FACES.length - 1))].id;
}

export interface FacePalette {
  shellTop: string;
  shellBottom: string;
  edge: string;
  ear: string;
  stem: string;
  deep: string;
  tint: string;
  glow: string;
  soft: string;
  screenTop: string;
  screenBottom: string;
}

export const LEMO_PALETTE: FacePalette = {
  shellTop: "#f8f5fe", shellBottom: "#cbc2de", edge: "#aea4c6", ear: "#bbb1d2", stem: "#9488ae", deep: "#7a45f0", tint: "#b98cff",
  glow: "#b98cff", soft: "#e2c8ff", screenTop: "#1f1442", screenBottom: "#0b0620",
};

function mix(from: string, to: string, share: number): string {
  const at = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return "#" + [0, 1, 2].map((i) => Math.floor(at(from, i) + (at(to, i) - at(from, i)) * share + 0.5).toString(16).padStart(2, "0")).join("");
}

/** Los colores del personaje a partir del color del bot («#rrggbb»). */
export function facePalette(color: string): FacePalette {
  const c = /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : LEMO_COLOR;
  if (c === LEMO_COLOR) return LEMO_PALETTE;
  return {
    shellTop: mix(c, "#ffffff", 0.82), shellBottom: mix(c, "#ffffff", 0.4), edge: mix(c, "#1b1430", 0.12), ear: mix(c, "#ffffff", 0.22),
    stem: mix(c, "#1b1430", 0.25), deep: mix(c, "#1b1430", 0.38), tint: c, glow: mix(c, "#ffffff", 0.45), soft: mix(c, "#ffffff", 0.76),
    screenTop: mix(c, "#0b0620", 0.76), screenBottom: mix(c, "#06030f", 0.92),
  };
}
