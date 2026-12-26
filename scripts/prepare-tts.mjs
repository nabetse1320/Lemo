// Prepara lo que necesitan las voces de Lemo además de node_modules/sherpa-onnx-win-x64: los datos de
// pronunciación de espeak-ng (native/tts/espeak-ng-data). Se sacan de una voz publicada por sherpa-onnx, la
// misma con la que se probó el motor, y solo se descargan (67 MB) la primera vez.
//
// sherpa-onnx se queda en la 1.13.8: la 2.0 quitó espeak-ng y ya no sabe leer las voces Piper.
//
// Uso: node scripts/prepare-tts.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TTS_ENGINE_DIR = path.join(root, "node_modules", "sherpa-onnx-win-x64");
export const TTS_ENGINE_FILES = ["sherpa-onnx.node", "onnxruntime.dll", "sherpa-onnx-c-api.dll"];
export const TTS_DATA_DIR = path.join(root, "native", "tts", "espeak-ng-data");

const SOURCE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-es_MX-claude-high.tar.bz2";
const SHA256 = "ec33fb689c248fe64810aab564cba97babf0f506672cfd404928d46e751a4721";
const INNER = "vits-piper-es_MX-claude-high/espeak-ng-data";

export async function prepareTts() {
  for (const file of TTS_ENGINE_FILES) {
    if (!existsSync(path.join(TTS_ENGINE_DIR, file))) throw new Error(`falta ${file}; ejecuta npm install.`);
  }
  if (existsSync(path.join(TTS_DATA_DIR, "phontab"))) return;
  const parent = path.dirname(TTS_DATA_DIR);
  mkdirSync(parent, { recursive: true });
  const tmp = mkdtempSync(path.join(parent, "tmp-"));
  try {
    console.log("Descargando los datos de pronunciación de espeak-ng (67 MB)…");
    const res = await fetch(SOURCE);
    if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${SOURCE}`);
    const archive = Buffer.from(await res.arrayBuffer());
    if (createHash("sha256").update(archive).digest("hex") !== SHA256) throw new Error("el archivo descargado no es el esperado.");
    writeFileSync(path.join(tmp, "voz.tar.bz2"), archive);
    // El tar de Windows (bsdtar) lee bzip2.
    const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    execFileSync(tar, ["-xjf", "voz.tar.bz2", INNER], { cwd: tmp, stdio: "inherit", windowsHide: true });
    renameSync(path.join(tmp, INNER), TTS_DATA_DIR);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareTts();
  console.log("Voces de Lemo: motor y datos listos.");
}
