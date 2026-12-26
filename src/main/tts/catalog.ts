// Voces que Lemo sabe descargar de Hugging Face. Cada URL apunta a una revisión fija y los modelos se
// comprueban con su SHA-256: una descarga cambiada o cortada no se instala.

export interface CatalogFile {
  url: string;
  /** Nombre dentro de la carpeta de la voz. */
  name: string;
  bytes: number;
  sha256?: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  detail: string;
  lang: string;
  license: string;
  engine: "piper" | "supertonic";
  files: CatalogFile[];
  /** Hablantes con nombre propio (si no, los del modelo). */
  speakers?: string[];
}

const PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/97f2183611472245675bc257b5849a85ad0e853e/es/";
const SUPERTONIC = "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/";

function piper(
  dir: string,
  model: [bytes: number, sha256: string],
  configBytes: number,
  info: Pick<CatalogEntry, "name" | "detail" | "license"> & { speakers?: string[] },
): CatalogEntry {
  const [locale, voice, quality] = dir.split("/") as [string, string, string];
  const id = `${locale}-${voice}-${quality}`;
  return {
    id,
    lang: locale.replace("_", "-"),
    engine: "piper",
    ...info,
    files: [
      { url: `${PIPER}${dir}/${id}.onnx`, name: "model.onnx", bytes: model[0], sha256: model[1] },
      { url: `${PIPER}${dir}/${id}.onnx.json`, name: "config.json", bytes: configBytes },
    ],
  };
}

export const VOICE_CATALOG: readonly CatalogEntry[] = [
  {
    id: "supertonic-3",
    name: "Supertonic",
    detail: "Cinco voces de mujer y cinco de hombre. La más natural, algo más lenta en empezar.",
    lang: "es",
    license: "OpenRAIL",
    engine: "supertonic",
    speakers: ["Mujer 1", "Mujer 2", "Mujer 3", "Mujer 4", "Mujer 5", "Hombre 1", "Hombre 2", "Hombre 3", "Hombre 4", "Hombre 5"],
    files: [
      ["duration_predictor.int8.onnx", 3_700_147, "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db"],
      ["text_encoder.int8.onnx", 36_416_150, "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff"],
      ["vector_estimator.int8.onnx", 78_400_833, "20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd"],
      ["vocoder.int8.onnx", 25_991_073, "e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152"],
      ["unicode_indexer.bin", 262_144, "8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30"],
      ["voice.bin", 517_168, "67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8"],
      ["tts.json", 8_253, "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09"],
    ].map(([name, bytes, sha256]) => ({ url: SUPERTONIC + name, name, bytes, sha256 }) as CatalogFile),
  },
  piper("es_MX/claude/high", [63_122_309, "3ef40a71ea63852cd8ab7e6fa7d2ecdcfa67a0b47c9c48e3f10e02ee02083ea0"], 4_963, {
    name: "Claude",
    detail: "Español de México. Muy rápida.",
    license: "Apache 2.0",
  }),
  piper("es_MX/ald/medium", [63_221_984, "6ca4b9bc22b3fa19792c212822186fa0f34cb73c1bdced6be83e4038aa946e10"], 6_173, {
    name: "Ald",
    detail: "Español de México. Muy rápida.",
    license: "Unlicense",
  }),
  piper("es_ES/davefx/medium", [63_221_984, "d2c9224e122321aac3c33343957fff4d0f465226cb74c66b0f520ca3f8c0dd07"], 6_175, {
    name: "Davefx",
    detail: "Español de España. Muy rápida.",
    license: "CC0",
  }),
  piper("es_ES/sharvard/medium", [76_753_841, "234dc4cf0fdb53ccb76b9b2c4d7ef1330364762674c1b78c1b62d8608c528a54"], 6_160, {
    name: "Sharvard",
    detail: "Español de España, con dos voces. Muy rápida.",
    license: "CC BY 3.0",
    speakers: ["Hombre", "Mujer"],
  }),
  piper("es_AR/daniela/high", [114_199_011, "7ceb1fc0dab349418c5b54a639ae9ee595212d7c9ea422220d8419163d5cc985"], 7_248, {
    name: "Daniela",
    detail: "Español de Argentina. Rápida.",
    license: "CC BY-SA 4.0",
  }),
];
