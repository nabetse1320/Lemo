import table from "./english.txt";

/**
 * Cómo dice una voz en español las palabras en inglés: se le escriben tal como suenan («update» → «ápdeit»),
 * con los sonidos que ya conoce. english.txt lo genera scripts/build-english.py; solo tiene palabras que no
 * existen en español, más los préstamos habituales. Aquí van las que se dicen de otra forma en la calle.
 */
const USUAL: Readonly<Record<string, string>> = {
  ai: "ei ai",
  chatgpt: "chat ge pe te",
  claude: "clod",
  copilot: "copáilot",
  cpanel: "cepánel",
  dont: "dount",
  gadget: "gádyet",
  gadgets: "gádyets",
  image: "ímash",
  ios: "i o ese",
  ipad: "áipad",
  iphone: "áifon",
  iphones: "áifons",
  json: "yéison",
  laravel: "láravel",
  linux: "línux",
  macos: "mac o ese",
  marketing: "márketing",
  nginx: "éngin ex",
  of: "ov",
  ok: "okéi",
  openai: "óupen ei ai",
  python: "páiton",
  router: "rúter",
  routers: "rúters",
  snippet: "snípet",
  snippets: "snípets",
  socket: "sóket",
  sockets: "sókets",
  ticket: "tíket",
  tickets: "tíkets",
  ubuntu: "ubuntu",
  widget: "wídyet",
  widgets: "wídyets",
  wifi: "wáifai",
  windows: "wíndous",
  word: "word",
};

/** Palabras españolas que parecen el plural de una inglesa de la tabla («locale», «plane»). */
const SPANISH = new Set("altitudes amplitudes antiques azures canes capitas cares crises dares doses drones faces finales gratitudes hostiles juveniles latitudes locales lores magnitudes males martines miles morales multitudes nones panes pines planes portugueses raises rares reses silicones sores spines taiwaneses termes textiles tones vides vietnameses wades".split(" "));

let words: Map<string, string> | null = null;

function lookup(word: string): string | undefined {
  words ??= new Map([...table.trim().split(/\r?\n/).map((l) => l.split(" ") as [string, string]), ...Object.entries(USUAL)]);
  return words.get(word);
}

/** La palabra escrita como suena, o null si no es inglesa (o ya se lee bien). */
export function englishAsSpoken(word: string): string | null {
  const key = word.toLowerCase().replace(/[’']/g, "");
  const known = lookup(key);
  if (known !== undefined) return known;
  // Plurales que no están en la tabla.
  const base = key.length > 4 && !SPANISH.has(key) && key.endsWith("s") && !key.endsWith("ss") ? lookup(key.slice(0, -1)) : undefined;
  if (base !== undefined) return `${base}s`;
  // Verbos a la española: «hackear», «pushear», «mergear».
  const verb = /^(hack|push|merg|deploy|update|download|upgrade?|debugg?)(e(?:ar|o|as?|amos|an|é|ó|aron|ando|ad[oa]s?))$/.exec(key);
  if (verb) return { hack: "jaqu", push: "puch", merg: "mery", deploy: "deploy", update: "apdeit", download: "daunlod", upgrad: "apgreid", upgrade: "apgreid", debug: "dibagu", debugg: "dibagu" }[verb[1]!]! + verb[2]!;
  // Nombres pegados: PowerShell, OneDrive, CloudFlare.
  const parts = word.split(/(?<=\p{Ll})(?=\p{Lu})/u);
  if (parts.length > 1 && parts.some((p) => lookup(p.toLowerCase()) !== undefined)) return parts.map((p) => englishAsSpoken(p) ?? p).join(" ");
  return null;
}
