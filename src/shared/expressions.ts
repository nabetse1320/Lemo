// Expresiones de la cara de Lemo: las de fábrica y las que crea el propio Lemo (herramienta
// face_expressions, guardadas en expressions.json). Cada una cambia los ojos, la boca y unos
// detalles dibujados con trazos SVG en las coordenadas del monitor (viewBox 160×160).
// Se activan cuando la respuesta trae su emoji. main valida y guarda; el renderer las dibuja.

/** Qué ojos normales se ocultan mientras se ve la expresión (sus ojos propios van en `eyes`). */
export type HiddenEyes = "both" | "left" | "right" | "none";

export interface FaceExpression {
  /** Nombre único (minúsculas, cifras y guiones). */
  name: string;
  /** Emojis que la activan en una respuesta. */
  emojis: string[];
  /** Para qué sirve (lo ve el modelo al listarlas). */
  description: string;
  /** Trazo de los ojos alternativos ("" = se ven los normales). */
  eyes: string;
  /** Trazo de la boca en reposo ("" = la sonrisa normal). */
  mouth: string;
  /** Trazos extra: cejas, mejillas, lágrimas… ("" = ninguno). */
  accent: string;
  /** Ojos normales que se ocultan. Con `eyes` vacío se ignora (se ven los dos). */
  hideEyes: HiddenEyes;
  /** Cuánto dura si no llega otra (ms). */
  holdMs: number;
  /** Color de los trazos (#RRGGBB). */
  color: string;
}

/** Sonrisa normal (boca en reposo sin expresión). */
export const DEFAULT_MOUTH = "M71 92 Q80 100 89 92";
export const DEFAULT_COLOR = "#C69AFF";
export const DEFAULT_HOLD_MS = 4500;
export const MIN_HOLD_MS = 600;
export const MAX_HOLD_MS = 15000;
export const MAX_CUSTOM_EXPRESSIONS = 40;
export const MAX_PATH_LENGTH = 800;
export const MAX_EMOJIS = 4;

function builtin(
  name: string,
  emojis: string,
  description: string,
  eyes: string,
  mouth: string,
  accent: string,
  extra: Partial<FaceExpression> = {},
): FaceExpression {
  return {
    name,
    emojis: Array.from(emojis),
    description,
    eyes,
    mouth,
    accent,
    hideEyes: "both",
    holdMs: DEFAULT_HOLD_MS,
    color: DEFAULT_COLOR,
    ...extra,
  };
}

export const BUILTIN_EXPRESSIONS: readonly FaceExpression[] = [
  builtin("happy", "😄😊😁🥳🎉", "Alegre, ojos en arco y boca abierta.", "M44 73 Q55 51 66 73 M94 73 Q105 51 116 73", "M66 87 Q80 110 94 87 Z", "M37 83 l3 -4 M120 83 l3 -4"),
  builtin("thoughtful", "🤔🧐", "Pensativo, cejas torcidas.", "", "M74 95 Q81 90 88 92", "M43 53 L62 49 M97 51 L115 56"),
  builtin("surprised", "😮😲😯", "Sorprendido, boca en O y cejas altas.", "", "M80 86 a6 7 0 1 0 .1 0 Z", "M44 53 Q55 44 66 53 M94 53 Q105 44 116 53"),
  builtin("shy", "😅🙈😳", "Avergonzado, ojos > < y rubor.", "M46 64 L62 71 L46 78 M114 64 L98 71 L114 78", "M72 92 Q80 98 88 92", "M39 90 l4 -6 M47 90 l4 -6 M109 90 l4 -6 M117 90 l4 -6"),
  builtin("relieved", "😌", "Aliviado, ojos cerrados tranquilos.", "M45 68 Q55 81 65 68 M95 68 Q105 81 115 68", "M70 90 Q80 102 90 90", ""),
  builtin("wink", "😉😜", "Guiño con el ojo derecho.", "M115 63 L97 71 L115 74", "M70 92 Q84 100 93 85", "M96 55 Q105 49 114 54", { hideEyes: "right", holdMs: 1300 }),
];

/** Quita los selectores de variación (U+FE0F/FE0E) para comparar emojis («❤️» = «❤»). */
export function normalizeEmoji(text: string): string {
  return text.replace(/[︎️]/g, "");
}

/** ¿Es un emoji suelto (o una secuencia corta de emoji) sin letras ni espacios? */
export function isEmoji(text: string): boolean {
  const e = normalizeEmoji(text);
  return e.length > 0 && e.length <= 16 && /\p{Extended_Pictographic}/u.test(e) && !/[\p{L}\p{N}\s]/u.test(e);
}

/** ¿Es un trazo SVG válido (solo órdenes de path y números)? "" vale (= nada). */
export function isSvgPath(path: string): boolean {
  if (path.length > MAX_PATH_LENGTH) return false;
  if (path.trim() === "") return true;
  return /^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]*$/.test(path);
}

export function isColor(color: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(color);
}

export function isExpressionName(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(name);
}
