import { englishAsSpoken } from "./english";

/**
 * Prepara un texto escrito para leerlo en voz alta en español: unidades, precios, fechas, siglas, rutas y
 * símbolos en palabras, y las palabras en inglés como suenan. Sin esto la voz deletrea las direcciones, lee
 * «IA» como «ya» y «20 cm» como «veinte ce eme».
 */

const NUM = String.raw`\d+(?:[.,]\d+)*`;
const MONTHS = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ");

/** Unidad → [singular, plural]. Solo cuentan justo después de un número. */
const UNITS: Readonly<Record<string, readonly [one: string, many: string]>> = {
  "km/h": ["kilómetro por hora", "kilómetros por hora"],
  "m/s": ["metro por segundo", "metros por segundo"],
  "MB/s": ["mega por segundo", "megas por segundo"],
  "GB/s": ["giga por segundo", "gigas por segundo"],
  "KB/s": ["ka por segundo", "kas por segundo"],
  Mbps: ["megabit por segundo", "megabits por segundo"],
  Gbps: ["gigabit por segundo", "gigabits por segundo"],
  km: ["kilómetro", "kilómetros"],
  "km²": ["kilómetro cuadrado", "kilómetros cuadrados"],
  m: ["metro", "metros"],
  "m²": ["metro cuadrado", "metros cuadrados"],
  "m³": ["metro cúbico", "metros cúbicos"],
  cm: ["centímetro", "centímetros"],
  mm: ["milímetro", "milímetros"],
  kg: ["kilo", "kilos"],
  g: ["gramo", "gramos"],
  mg: ["miligramo", "miligramos"],
  l: ["litro", "litros"],
  L: ["litro", "litros"],
  ml: ["mililitro", "mililitros"],
  h: ["hora", "horas"],
  min: ["minuto", "minutos"],
  s: ["segundo", "segundos"],
  ms: ["milisegundo", "milisegundos"],
  KB: ["ka", "kas"],
  MB: ["mega", "megas"],
  GB: ["giga", "gigas"],
  TB: ["tera", "teras"],
  Hz: ["hercio", "hercios"],
  kHz: ["kilohercio", "kilohercios"],
  MHz: ["megahercio", "megahercios"],
  GHz: ["gigahercio", "gigahercios"],
  W: ["vatio", "vatios"],
  kW: ["kilovatio", "kilovatios"],
  kWh: ["kilovatio hora", "kilovatios hora"],
  V: ["voltio", "voltios"],
  mAh: ["miliamperio hora", "miliamperios hora"],
  px: ["píxel", "píxeles"],
  fps: ["fotograma por segundo", "fotogramas por segundo"],
  FPS: ["fotograma por segundo", "fotogramas por segundo"],
  "°C": ["grado", "grados"],
  "ºC": ["grado", "grados"],
  "°F": ["grado Fahrenheit", "grados Fahrenheit"],
  "°": ["grado", "grados"],
  "€": ["euro", "euros"],
};

const ABBREVIATIONS: Readonly<Record<string, string>> = {
  sr: "señor",
  sra: "señora",
  srta: "señorita",
  sres: "señores",
  dr: "doctor",
  dra: "doctora",
  lic: "licenciado",
  prof: "profesor",
  ud: "usted",
  uds: "ustedes",
  vs: "versus",
  aprox: "aproximadamente",
  máx: "máximo",
  mín: "mínimo",
  pág: "página",
  págs: "páginas",
  núm: "número",
  tel: "teléfono",
  av: "avenida",
};

const LETTERS: Readonly<Record<string, string>> = { A: "a", B: "be", C: "ce", D: "de", E: "e", F: "efe", G: "ge", H: "hache", I: "i", J: "jota", K: "ka", L: "ele", M: "eme", N: "ene", Ñ: "eñe", O: "o", P: "pe", Q: "cu", R: "erre", S: "ese", T: "te", U: "u", V: "ve", W: "doble ve", X: "equis", Y: "ye", Z: "zeta" };

/** Palabras de dos letras que en mayúsculas siguen siendo palabras. */
const SHORT_WORDS = new Set("AH AL DA DE DI EH EL EN ES HA HE IR LA LE LO ME MI NI NO OH SE SI SÍ SU TE TU TÚ UF UN VA VE YA YO".split(" "));
/** Siglas que se deletrean aunque parezcan un número romano. */
const SPELLED = new Set("CD CI CV DC DM MD XL".split(" "));
const ROMAN = /^M*(?:C[MD]|D?C{0,3})(?:X[CL]|L?X{0,3})(?:I[XV]|V?I{0,3})$/;

const spell = (word: string): string => [...word].map((c) => LETTERS[c] ?? c).join(" ");

/** Siglas que espeak no deletrea por su cuenta: con vocal suenan a palabra («IA», «URL», «USB»). */
function acronym(word: string): string | null {
  const letters = /^([A-ZÑ]{2,5})s?$/.exec(word)?.[1];
  if (!letters) return null;
  if (SPELLED.has(letters)) return spell(letters);
  if (letters.length === 2) return /[AEIOU]/.test(letters) && !SHORT_WORDS.has(letters) && !ROMAN.test(letters) ? spell(letters) : null;
  if (letters.length === 3 && /^[AEIOU][^AEIOU]{2}$/.test(letters)) return spell(letters);
  return null;
}

function sayWord(word: string, english: boolean): string {
  if (word === "OK") return "okéi";
  if (word === "AI") return "ei ai";
  const letters = acronym(word);
  if (letters !== null) return letters;
  if (/^\p{Lu}{2,3}$/u.test(word)) return word;
  return (english ? englishAsSpoken(word) : null) ?? word;
}

/** «1.250» → 1250; con coma decimal o separadores mezclados, aproximado: solo se usa para decidir. */
const thousands = (n: string): boolean => /^\d{1,3}(?:\.\d{3})+$/.test(n) || /^\d{4,}$/.test(n);

function money(amount: string, scale: string | undefined, code: string | undefined): string {
  const usd = code ? /^(?:us|d)/i.test(code) : !(thousands(amount) || scale);
  let n = amount;
  if (usd && /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(n)) n = n.replace(/,/g, "");
  const cents = usd ? /^(\d+)[.,](\d{2})$/.exec(n) : null;
  const names = usd ? (["dólar", "dólares"] as const) : (["peso", "pesos"] as const);
  if (scale) return `${n} ${scale} ${/^mill/.test(scale) ? "de " : ""}${names[1]}`;
  if (cents) return `${cents[1]!} ${cents[1] === "1" ? names[0] : names[1]}${cents[2] === "00" ? "" : ` con ${Number(cents[2])}`}`;
  return `${n === "1" ? "un" : n} ${n === "1" ? names[0] : names[1]}`;
}

const day = (d: string): string => (Number(d) === 1 ? "primero" : String(Number(d)));
function date(all: string, d: string, m: string, y: string): string {
  const month = MONTHS[Number(m) - 1];
  if (!month || Number(d) < 1 || Number(d) > 31) return all;
  return `${day(d)} de ${month} de ${y.length === 2 ? `20${y}` : y}`;
}

function clock(all: string, h: string, m: string): string {
  if (Number(h) > 23) return all;
  const hour = Number(h) === 1 ? "una" : Number(h) === 21 ? "veintiuna" : Number(h) === 0 ? "cero" : String(Number(h));
  return m === "00" ? hour : `${hour} y ${Number(m)}`;
}

const unitNames = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .map((u) => u.replace(/[/]/g, "\\$&"))
  .join("|");
const UNIT_RE = new RegExp(`(?<![\\p{L}\\d.,])(${NUM})\\s?(${unitNames})(?![\\p{L}\\d²³/])`, "gu");
const SCALE = "mil millones|millones|millón|mil";
const MONEY_RE = new RegExp(`(?:\\b(USD?|COP|MXN|ARS|CLP)\\s?)?\\$\\s?(${NUM})(?:\\s(${SCALE}))?(?:\\s?(?:de\\s)?(USD|COP|MXN|ARS|CLP|dólares|pesos)\\b)?`, "g");
const CODE_RE = new RegExp(`(?<![\\p{L}\\d.,])(${NUM})(?:\\s(${SCALE}))?\\s?(?:de\\s)?(USD|COP|MXN|ARS|CLP|EUR)\\b`, "gu");

/** Direcciones, rutas y archivos: solo lo que sirve oír. */
function places(text: string): string {
  return text
    .replace(/\b(?:https?|ftp|file):\/\/(?:www\.)?([^\s/?#)\]}>"»]+)[^\s)\]}>"»]*?(?=[.,;:!?…]*(?:[\s)\]}>"»]|$))/gi, (_, host: string) => host.replace(/:(\d+)$/, " puerto $1"))
    .replace(/\bwww\.(?=\p{L})/giu, "")
    // De una ruta, el último nombre: «C:\Users\Ana\informe.pdf» → «informe.pdf».
    .replace(/(?<![\p{L}\d])(?:[A-Za-z]:|~|\.{1,2})?(?:[\\/][\p{L}\d_.@~-]+)+[\\/]?(?![\\/])/gu, (all: string) => (/^[\\/]?[^\\/]+$/.test(all) ? all : lastName(all)))
    .replace(/(?<![\p{L}\d:/\\])[\p{L}\d_.@-]+(?:[\\/][\p{L}\d_.@-]+){2,}[\\/]?/gu, (all: string) => (/^[\d/.-]+$/.test(all) ? all : lastName(all)));
}

const lastName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

function numbers(text: string): string {
  return text
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g, date)
    .replace(/(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g, (all: string, y: string, m: string, d: string) => date(all, d, m, y))
    // «el 3/4» es una fecha; «3/4 de taza», no.
    .replace(/(?<=(?<!\p{L})(?:el|del|al|día|lunes|martes|miércoles|jueves|viernes|sábado|domingo),?\s)(\d{1,2})\/(\d{1,2})(?![\d/])/giu, (all: string, d: string, m: string) => (Number(d) >= 1 && Number(d) <= 31 && MONTHS[Number(m) - 1] ? `${day(d)} de ${MONTHS[Number(m) - 1]!}` : all))
    .replace(/(?<![\d:.,])(\d{1,2}):([0-5]\d)(?![\d:])/g, clock)
    .replace(/(?<=\d|una)\s?([apAP])\.?\s?[mM](?![\p{L}\d])(\.(?!\s+\p{Lu}|\s*$))?/gu, (_, half: string) => ` ${half.toLowerCase() === "a" ? "a" : "pe"} eme`)
    .replace(MONEY_RE, (_, before: string | undefined, n: string, scale: string | undefined, after: string | undefined) => money(n, scale, before ?? after))
    .replace(CODE_RE, (_, n: string, scale: string | undefined, code: string) => (code === "EUR" ? `${n}${scale ? ` ${scale}` : ""} ${/^mill/.test(scale ?? "") ? "de " : ""}euros` : money(n, scale, code)))
    // Rangos: «10-20» → «10 a 20» (los teléfonos llevan más grupos y no entran).
    .replace(/(?<![\d\p{L}.,/-])(\d{1,4}(?:[.,]\d+)?)(?:-|\s?[–—]\s?)(\d{1,4}(?:[.,]\d+)?)(?![\d-])/gu, (all: string, a: string, b: string) => (parseFloat(a.replace(",", ".")) < parseFloat(b.replace(",", ".")) ? `${a} a ${b}` : all))
    .replace(/\b([Dd]el \d{1,2}) a (?=\d)/g, "$1 al ")
    .replace(/(?<=\d)\.(?=[ºª])/g, "")
    .replace(/(?<![\d.,])1er(?!\p{L})/gu, "primer")
    .replace(/(?<![\d.,])3er(?!\p{L})/gu, "tercer")
    .replace(UNIT_RE, (_, n: string, unit: string) => `${n === "1" ? (unit === "h" ? "una" : "un") : n} ${UNITS[unit]![n === "1" ? 0 : 1]}`)
    .replace(/(\d)\s?[x×]\s?(?=\d)/g, "$1 por ")
    .replace(/(\d)[x×](?![\p{L}\d])/gu, "$1 veces")
    .replace(/(?<![\d/.,])24\/7(?![\d/])/g, "24 7")
    .replace(/(?<![\d/.,])1\/2(?![\d/])/g, "medio")
    .replace(/(?<![\d/.,])1\/4(?![\d/])/g, "un cuarto")
    .replace(/(?<![\d/.,])3\/4(?![\d/])/g, "tres cuartos")
    .replace(/(?<![\d/.,])(\d+)\/(\d+)(?![\d/])/g, "$1 de $2")
    .replace(/(\d)k\b/g, "$1 mil")
    .replace(/(?<=^|[\s(])[-−](?=\d)/g, "menos ")
    .replace(/[~≈]\s?(?=[\d$€])/g, "aproximadamente ")
    .replace(/#\s?(?=\d)/g, "número ")
    .replace(/(?<![\p{L}\d])v(?=\d+\.\d)/giu, "versión ")
    .replace(/(?<=\p{L})-(?=\d)/gu, " ")
    .replace(/(?<!\p{L})n(?:\.?[º°]|\.\s?[º°])\s?(?=\d)/giu, "número ");
}

function symbols(text: string): string {
  return text
    .replace(/\bC\+\+/g, "ce más más")
    .replace(/\bC#/g, "ce sharp")
    .replace(/\s*(?:→|⇒|➜|➡|->|=>|\|)\s*/g, ", ")
    .replace(/\s+[—–-]+\s+/g, ", ")
    .replace(/[—–]/g, ", ")
    .replace(/\s>+\s/g, ", ")
    .replace(/≥|>=/g, " mayor o igual que ")
    .replace(/≤|<=/g, " menor o igual que ")
    .replace(/×/g, " por ")
    .replace(/±/g, " más o menos ")
    .replace(/\s=+\s/g, " igual a ")
    .replace(/&/g, " y ")
    .replace(/\s\+\s|\+(?=\d)/g, " más ")
    // Puntos dentro de nombres: «informe.pdf», «bonsalia.com.co», «.env».
    .replace(/(?<=[\p{L}\d_)])\.(?=\p{Ll}|\p{L}\d)/gu, " punto ")
    .replace(/(?<=^|\s)\.(?=\p{Ll})/gu, "punto ")
    .replace(/(?<=^|\s)-{1,2}(?=\p{L})/gu, "")
    .replace(/(?<=\p{L})[/\\-](?=\p{L})/gu, " ")
    .replace(/[*_`^~#<>{}[\]\\•·▪|=]/g, " ");
}

function abbreviations(text: string): string {
  return text
    .replace(/\bEE\.?\s?UU\b\.?/g, "Estados Unidos")
    .replace(/\bp\.\s?ej\./gi, "por ejemplo")
    .replace(/\b[Ee]tc\.(?=\s+[\p{Ll}\d]|\s*[,;)])/gu, "etcétera")
    .replace(/\betc(?!\p{L})/giu, "etcétera")
    .replace(/(?<=\d)\s?uds?(?!\p{L})\.?/gu, " unidades")
    .replace(/(?<![\p{L}\d])(\p{L}{2,5})\.(?=\s*[\p{L}\d(])/gu, (all: string, word: string) => ABBREVIATIONS[word.toLowerCase()] ?? all)
    .replace(/\b[Ww]i-[Ff]i\b/g, "wifi")
    .replace(/\be-mail(s?)\b/gi, "email$1")
    .replace(/\be-commerce\b/gi, "ecommerce");
}

/** El texto listo para una voz en español. `english`: escribir también las palabras inglesas como suenan. */
export function forSpeech(text: string, english = true): string {
  const plain = symbols(numbers(abbreviations(places(text))));
  return plain
    .replace(/\p{L}[\p{L}\p{M}]*(?:[’']\p{L}+)?/gu, (word) => sayWord(word, english))
    .replace(/\s+/g, " ")
    .replace(/\s+(?=[,.;:!?…)])/g, "")
    .replace(/([,;:])(?:\s*,)+/g, "$1")
    .replace(/^[\s,;:]+/, "")
    .trim()
    // Con minúscula tras un punto, espeak no hace la pausa.
    .replace(/(?<=^[¿¡«"“(]*|[.!?…]["»”)]*\s[¿¡«"“(]*)\p{Ll}/gu, (c) => c.toUpperCase())
    .replace(/([\p{L}\p{N}%)\]»"”])$/u, "$1.");
}
