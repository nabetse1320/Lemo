// Supertonic lee el texto tal cual y se lía con las cifras con formato («1.250 €», «8:30»): se le dan en
// palabras. Los números sueltos de una o dos cifras los dice bien y se dejan. Las voces Piper no lo
// necesitan: espeak-ng ya convierte los números.

const UNITS = "cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve".split(" ");
const TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

/** «uno» delante de un sustantivo: veintiún mil, treinta y un euros. */
const short = (words: string): string => words.replace(/veintiuno$/, "veintiún").replace(/uno$/, "un");

/** Un entero (hasta 999 999 999 999) en palabras. */
export function spanishNumber(n: number): string {
  if (n < 30) return UNITS[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? ` y ${UNITS[n % 10]!}` : "");
  if (n === 100) return "cien";
  if (n < 1000) return HUNDREDS[Math.floor(n / 100)]! + (n % 100 ? ` ${spanishNumber(n % 100)}` : "");
  const [size, one, many] = n < 1e6 ? ([1000, "mil", "mil"] as const) : ([1e6, "un millón", "millones"] as const);
  const high = Math.floor(n / size);
  const low = n % size;
  return (high === 1 ? one : `${short(spanishNumber(high))} ${many}`) + (low ? ` ${spanishNumber(low)}` : "");
}

/** Cifras de una en una: ceros a la izquierda y números larguísimos. */
const digits = (text: string): string => [...text].map((d) => UNITS[Number(d)]!).join(" ");

function integer(text: string): string {
  return text.length > 12 || (text.length > 1 && text.startsWith("0")) ? digits(text) : spanishNumber(Number(text));
}

const UNIT_WORDS: Readonly<Record<string, readonly [one: string, many: string]>> = {
  "€": ["euro", "euros"],
  "%": ["por ciento", "por ciento"],
};

/** El texto con las cifras difíciles en palabras. */
export function spellNumbers(text: string): string {
  return text
    .replace(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g, (_, h: string, m: string) => {
      const hour = Number(h) === 1 ? "una" : spanishNumber(Number(h)).replace(/uno$/, "una");
      return m === "00" ? `${hour} en punto` : `${hour} y ${spanishNumber(Number(m))}`;
    })
    .replace(
      /(?<![\p{L}\d.,/])(\d{1,3}(?:\.\d{3})+|\d+)(?:([.,])(\d+))?(?:\s?([€%]))?(?![\d/]|[.,]\d)/gu,
      (all: string, whole: string, mark: string | undefined, decimals: string | undefined, unit: string | undefined) => {
        const plain = whole.replace(/\./g, "");
        if (!unit && !decimals && plain.length <= 2) return all;
        let words = integer(plain);
        if (decimals) words += ` ${mark === "," ? "coma" : "punto"} ${integer(decimals)}`;
        if (!unit) return words;
        const names = UNIT_WORDS[unit]!;
        return `${unit === "€" ? short(words) : words} ${plain === "1" && !decimals ? names[0] : names[1]}`;
      },
    );
}
