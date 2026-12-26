// Búsqueda por significado en el propio equipo, sin red ni modelos en marcha. meaning.txt es una tabla de
// palabras en español e inglés con 128 números cada una (muy comprimidos): las que significan cosas
// parecidas tienen números parecidos. Un texto es la media de sus palabras, y dos textos se parecen si sus
// medias apuntan al mismo sitio. La genera scripts/build-meaning.py.
import table from "./meaning.txt";

/** Cuánto suma compartir la palabra exacta: es lo que encuentra nombres propios, marcas y números. */
const SAME_WORD = 0.8;
/** Peso de las palabras que no dicen de qué trata el texto («de», «tengo», «cómo»). */
const EMPTY_WEIGHT = 0.03;
/** Una palabra que no está se cambia por la más parecida de su familia, con menos peso. */
const FAMILY_WEIGHT = 0.8;
const MIN_FAMILY = 4;

const EMPTY = new Set(
  (
    "a al algo algun alguna alguno ante antes aqui asi aun bajo bien cada casi como con contra cual cuales cuando cuanto cuanta de del desde donde dos durante e el " +
    "ella ellas ellos en entre era eres es esa ese eso esta estan estar este esto estoy fue ha hace hacer hago han hasta hay he ir la las le les lo los mas me mi mis " +
    "mucho muy nada ni no nos nosotros o os otra otro para pero poco por porque pues que quien se sea ser si sido sin sobre son soy su sus suyo tal tambien tan tanto " +
    "te tengo tener ti tiene tienes tienen todo todos tu tus un una uno unos unas usa usan uso usar va vamos van voy y ya yo llama llamo llaman puede puedo gusta " +
    "recuerda recuerdas recuerdo dime sabes usuario lemo " +
    "the of to and in is are was be it that this with for on as at by an or from i you he she we they my your his her their our me do does did have has had what which who when where how why"
  ).split(" "),
);

interface Table {
  words: Map<string, number>;
  sorted: string[];
  codes: Uint8Array;
  /** Para cada parte, 256 trozos posibles de `size` números. */
  book: Int8Array;
  parts: number;
  size: number;
}

let loaded: Table | null = null;

function bytes(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function open(): Table {
  if (loaded) return loaded;
  // Cuatro líneas: «partes tamaño», las palabras (de más a menos frecuente), los trozos y los códigos.
  const [head, list, book, codes] = table.trim().split(/\r?\n/);
  const [parts, size] = head.split(" ").map(Number);
  const names = list.split(" ");
  loaded = {
    words: new Map(names.map((w, i) => [w, i])),
    sorted: [...names].sort(),
    codes: bytes(codes),
    book: new Int8Array(bytes(book).buffer),
    parts,
    size,
  };
  return loaded;
}

/** Sin mayúsculas ni acentos; la ñ se queda. */
function fold(text: string): string {
  return text
    .toLowerCase()
    .replace(/ñ/g, "\u0001")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\u0001/g, "ñ");
}

/** La palabra de la tabla que más principio comparte («conciliaciones» → «conciliacion»), o -1. */
function family(word: string, t: Table): number {
  const least = Math.max(MIN_FAMILY, Math.ceil(word.length * 0.65));
  if (word.length < MIN_FAMILY) return -1;
  let low = 0;
  let high = t.sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (t.sorted[mid] < word) low = mid + 1;
    else high = mid;
  }
  let best = "";
  let shared = least - 1;
  for (let i = Math.max(0, low - 8); i < Math.min(t.sorted.length, low + 8); i++) {
    const other = t.sorted[i];
    let n = 0;
    while (n < word.length && n < other.length && word[n] === other[n]) n++;
    if (other.length - n > 4) continue;
    if (n > shared || (n === shared && n >= least && other.length < best.length)) {
      best = other;
      shared = n;
    }
  }
  return best === "" ? -1 : (t.words.get(best) ?? -1);
}

interface Word {
  /** Lo que se compara para saber si es la misma palabra: sin plural ni terminación. */
  stem: string;
  weight: number;
}

/** Un texto preparado para comparar. */
export interface Meaning {
  vector: Float32Array;
  words: Word[];
}

/** Quita plurales y la vocal final: «facturas» y «factura» cuentan como la misma. */
function stem(word: string): string {
  if (word.length <= 4) return word;
  const base = word.replace(/(?:es|s)$/, "");
  return base.length > 4 ? base.replace(/[aeo]$/, "") : base;
}

export function meaningOf(text: string): Meaning {
  const t = open();
  const vector = new Float32Array(t.parts * t.size);
  const seen = new Map<string, number>();
  for (const word of fold(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const empty = EMPTY.has(word);
    let index = t.words.get(word) ?? -1;
    let weight = 1;
    if (index < 0 && !empty) {
      index = family(word, t);
      weight = FAMILY_WEIGHT;
    }
    // Las palabras muy frecuentes dicen menos que las raras.
    const rarity = empty ? EMPTY_WEIGHT : index < 0 ? 1 : 0.5 + 0.5 * Math.min(1, Math.log1p(index) / Math.log1p(12_000));
    if (!empty) seen.set(stem(word), rarity);
    if (index < 0) continue;
    for (let p = 0; p < t.parts; p++) {
      const from = (p * 256 + t.codes[index * t.parts + p]) * t.size;
      for (let k = 0; k < t.size; k++) vector[p * t.size + k] += weight * rarity * t.book[from + k];
    }
  }
  let length = 0;
  for (const v of vector) length += v * v;
  length = Math.sqrt(length);
  if (length > 0) for (let i = 0; i < vector.length; i++) vector[i] /= length;
  return { vector, words: [...seen].map(([s, weight]) => ({ stem: s, weight })) };
}

/** Parecido entre lo que se busca y un texto: alrededor de 0 si no tienen que ver; 1 o más si dicen lo mismo. */
export function likeness(query: Meaning, text: Meaning): number {
  let dot = 0;
  for (let i = 0; i < query.vector.length; i++) dot += query.vector[i] * text.vector[i];
  const own = new Set(text.words.map((w) => w.stem));
  let same = 0;
  let total = 0;
  for (const w of query.words) {
    total += w.weight;
    if (own.has(w.stem)) same += w.weight;
  }
  return dot + (total > 0 ? (SAME_WORD * same) / total : 0);
}

/** Los elementos ordenados de más a menos parecidos a lo que se busca. */
export function rank<T>(query: string, items: readonly T[], textOf: (item: T) => string): Array<{ item: T; score: number }> {
  const wanted = meaningOf(query);
  return items.map((item) => ({ item, score: likeness(wanted, meaningOf(textOf(item))) })).sort((a, b) => b.score - a.score);
}
