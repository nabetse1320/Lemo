// Voces Piper: un modelo .onnx y su .onnx.json. El motor (sherpa-onnx) espera dentro del modelo unos
// metadatos que Piper guarda en el JSON, y la tabla de sonidos en un tokens.txt: aquí se comprueban los
// dos archivos y se preparan. No se ejecuta nada del modelo al leerlo.

/** Tamaño máximo de un modelo que se acepta importar (las voces Piper ocupan entre 20 y 120 MB). */
export const MAX_MODEL_BYTES = 400 * 1024 * 1024;
export const MAX_CONFIG_BYTES = 5 * 1024 * 1024;

export interface PiperConfig {
  sampleRate: number;
  speakers: string[];
  /** Voz de espeak-ng que convierte el texto en sonidos («es-419»). */
  espeak: string;
  lang: string;
  tokens: string;
}

interface Field {
  tag: number;
  wire: number;
  /** Contenido (solo en los campos con longitud). */
  start: number;
  end: number;
}

/** Recorre los campos de un mensaje protobuf entre `start` y `end`. Lanza si está mal formado. */
function* fields(buf: Uint8Array, start: number, end: number): Generator<Field> {
  let pos = start;
  const varint = (): number => {
    let value = 0;
    let mult = 1;
    for (let i = 0; i < 10; i++) {
      if (pos >= end) throw new Error("protobuf cortado");
      const byte = buf[pos++]!;
      value += (byte & 0x7f) * mult;
      if (byte < 0x80) return value;
      mult *= 128;
    }
    throw new Error("protobuf no válido");
  };
  while (pos < end) {
    const key = varint();
    const field: Field = { tag: Math.floor(key / 8), wire: key % 8, start: pos, end: pos };
    if (field.tag === 0) throw new Error("protobuf no válido");
    if (field.wire === 0) varint();
    else if (field.wire === 1) pos += 8;
    else if (field.wire === 5) pos += 4;
    else if (field.wire === 2) {
      const length = varint();
      field.start = pos;
      pos += length;
    } else throw new Error("protobuf no válido");
    if (pos > end) throw new Error("protobuf cortado");
    field.end = pos;
    yield field;
  }
}

const text = (buf: Uint8Array, f: Field): string => Buffer.from(buf.buffer, buf.byteOffset + f.start, f.end - f.start).toString("utf8");

/** Campos de onnx.proto que se miran: ModelProto.graph, .metadata_props y GraphProto.input. */
const MODEL_GRAPH = 7;
const MODEL_METADATA = 14;
const GRAPH_INPUT = 11;

/** Entradas del grafo y metadatos de un modelo ONNX. */
export function inspectOnnx(buf: Uint8Array): { inputs: string[]; metadata: Map<string, string> } {
  const inputs: string[] = [];
  const metadata = new Map<string, string>();
  let graph = false;
  for (const f of fields(buf, 0, buf.length)) {
    if (f.wire !== 2) continue;
    if (f.tag === MODEL_GRAPH) {
      graph = true;
      for (const g of fields(buf, f.start, f.end)) {
        if (g.tag !== GRAPH_INPUT || g.wire !== 2) continue;
        for (const v of fields(buf, g.start, g.end)) if (v.tag === 1 && v.wire === 2) inputs.push(text(buf, v));
      }
    } else if (f.tag === MODEL_METADATA) {
      let key = "";
      let value = "";
      for (const p of fields(buf, f.start, f.end)) {
        if (p.wire !== 2) continue;
        if (p.tag === 1) key = text(buf, p);
        else if (p.tag === 2) value = text(buf, p);
      }
      metadata.set(key, value);
    }
  }
  if (!graph) throw new Error("sin grafo");
  return { inputs, metadata };
}

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

function encodeField(tag: number, body: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([...encodeVarint(tag * 8 + 2), ...encodeVarint(body.length)]), body]);
}

/** Metadatos listos para añadir al final del modelo (en protobuf, los campos repetidos se suman). */
export function encodeMetadata(props: Record<string, string>): Buffer {
  return Buffer.concat(
    Object.entries(props).map(([key, value]) =>
      encodeField(MODEL_METADATA, Buffer.concat([encodeField(1, Buffer.from(key)), encodeField(2, Buffer.from(value))])),
    ),
  );
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Lee el .onnx.json de una voz Piper. Rechaza con un Error en español si no lo es. */
export function parsePiperConfig(json: string): PiperConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("El archivo de configuración no es un JSON válido.");
  }
  const audio = isRecord(raw) && isRecord(raw.audio) ? raw.audio : null;
  const ids = isRecord(raw) && isRecord(raw.phoneme_id_map) ? raw.phoneme_id_map : null;
  if (!isRecord(raw) || !audio || !ids) throw new Error("El archivo de configuración no es de una voz Piper.");
  if (raw.phoneme_type !== undefined && raw.phoneme_type !== "espeak") {
    throw new Error("Esta voz Piper usa un sistema de sonidos que Lemo no admite (solo «espeak»).");
  }
  const sampleRate = Number(audio.sample_rate);
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
    throw new Error("La voz tiene una frecuencia de audio no válida.");
  }
  const espeak = isRecord(raw.espeak) ? raw.espeak.voice : undefined;
  if (typeof espeak !== "string" || !/^[A-Za-z0-9-]{2,32}$/.test(espeak)) {
    throw new Error("La configuración de la voz no dice en qué idioma habla.");
  }
  const lines: string[] = [];
  for (const [symbol, value] of Object.entries(ids)) {
    const id: unknown = Array.isArray(value) ? value[0] : value;
    if (!Number.isInteger(id) || (id as number) < 0) throw new Error("La tabla de sonidos de la voz no es válida.");
    if (symbol !== "" && !/[\r\n]/.test(symbol)) lines.push(`${symbol} ${id as number}`);
  }
  if (lines.length < 10) throw new Error("La tabla de sonidos de la voz está vacía.");

  const count = Number(raw.num_speakers ?? 1);
  if (!Number.isInteger(count) || count < 0 || count > 999) throw new Error("La voz tiene un número de hablantes no válido.");
  const names = isRecord(raw.speaker_id_map) ? raw.speaker_id_map : {};
  const speakers = Array.from({ length: Math.max(1, count) }, (_, i) => {
    const known = Object.entries(names).find(([, id]) => id === i)?.[0];
    return known ? known.slice(0, 40) : `Voz ${i + 1}`;
  });
  const code = isRecord(raw.language) ? raw.language.code : undefined;
  const lang = (typeof code === "string" && /^[A-Za-z0-9_-]{2,20}$/.test(code) ? code : espeak).replace("_", "-");
  return { sampleRate, speakers, espeak, lang, tokens: lines.join("\n") + "\n" };
}

/** Comprueba el modelo y devuelve los bytes que hay que añadirle (vacío si ya venía preparado). */
export function piperMetadata(model: Uint8Array, config: PiperConfig): Buffer {
  let info: ReturnType<typeof inspectOnnx>;
  try {
    info = inspectOnnx(model);
  } catch {
    throw new Error("El archivo no es un modelo ONNX válido (o está incompleto).");
  }
  const { inputs, metadata } = info;
  if (!["input", "input_lengths", "scales"].every((name) => inputs.includes(name))) {
    throw new Error("El modelo ONNX no es una voz Piper.");
  }
  if (config.speakers.length > 1 && !inputs.includes("sid")) config.speakers.length = 1;
  if (metadata.has("model_type")) return Buffer.alloc(0);
  return encodeMetadata({
    model_type: "vits",
    comment: "piper",
    language: config.lang,
    voice: config.espeak,
    has_espeak: "1",
    n_speakers: String(config.speakers.length),
    sample_rate: String(config.sampleRate),
  });
}

/** Nombre para mostrar a partir del archivo: «es_MX-cortana-19669-epoch-high.onnx» → «Cortana». */
export function voiceNameFromFile(file: string): string {
  const base = file.replace(/\.onnx$/i, "");
  const name = base
    .replace(/^[a-z]{2,3}[_-][A-Za-z0-9]{2,3}[-_]/, "")
    .replace(/[-_](x[-_]?low|low|medium|high)$/i, "")
    .replace(/[-_]?(\d+[-_])?epochs?([-_=]?\d+)?$/i, "")
    .replace(/[-_\s]+/g, " ")
    .trim()
    .slice(0, 60);
  return name ? name[0]!.toUpperCase() + name.slice(1) : "Voz importada";
}
