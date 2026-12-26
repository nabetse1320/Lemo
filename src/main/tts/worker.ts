// Proceso de voz: carga sherpa-onnx y convierte frases en audio, de una en una. Va aparte porque el motor
// nativo cierra su proceso ante un modelo defectuoso: así un fallo suyo nunca cierra Lemo.
// Argumento: ruta de sherpa-onnx.node (sus DLL están en la misma carpeta).

import path from "node:path";
import type { WorkerReply, WorkerRequest } from "./protocol";

interface Addon {
  createOfflineTts(config: unknown): unknown;
  getOfflineTtsSampleRate(handle: unknown): number;
  offlineTtsGenerate(handle: unknown, request: unknown): { samples: Float32Array; sampleRate: number };
  offlineTtsGenerateWithConfig(handle: unknown, request: unknown): { samples: Float32Array; sampleRate: number };
}

/** Pasos de Supertonic: con 5 suena igual de claro que con 8 y tarda casi la mitad. */
const SUPERTONIC_STEPS = 5;

// Normalizada: con «/» en la ruta, Windows no busca las DLL del motor en su carpeta.
const addonPath = path.normalize(process.argv[2] ?? "");
const mod = { exports: {} as unknown };
process.dlopen(mod, addonPath);
const addon = mod.exports as Addon;

let loaded: { key: string; handle: unknown } | null = null;

function handleFor(request: WorkerRequest): unknown {
  if (loaded?.key === request.key) return loaded.handle;
  loaded = null; // libera la anterior antes de cargar otra
  const handle = addon.createOfflineTts({ model: { ...request.model, numThreads: request.threads, provider: "cpu", debug: 0 }, maxNumSentences: 1 });
  loaded = { key: request.key, handle };
  return handle;
}

function answer(request: WorkerRequest): WorkerReply {
  try {
    const handle = handleFor(request);
    if (!request.text) return { id: request.id };
    // enableExternalBuffer: Electron no admite buffers de memoria externa.
    const base = { text: request.text, sid: request.speaker, speed: request.speed, enableExternalBuffer: false };
    const audio =
      request.engine === "supertonic"
        ? addon.offlineTtsGenerateWithConfig(handle, {
            ...base,
            generationConfig: { sid: request.speaker, speed: request.speed, numSteps: SUPERTONIC_STEPS, silenceScale: 0.2, extra: { lang: "es" } },
          })
        : addon.offlineTtsGenerate(handle, base);
    if (!audio.samples || audio.samples.length === 0) return { id: request.id, error: "La voz no pudo leer el texto." };
    return { id: request.id, samples: audio.samples, sampleRate: audio.sampleRate };
  } catch (err) {
    loaded = null;
    return { id: request.id, error: err instanceof Error ? err.message : String(err) };
  }
}

// En Electron habla por parentPort (utilityProcess); en las pruebas, por el canal de child_process.
const port = (process as unknown as { parentPort?: { on(e: "message", cb: (e: { data: WorkerRequest }) => void): void; postMessage(m: WorkerReply): void } }).parentPort;
if (port) port.on("message", (e) => port.postMessage(answer(e.data)));
else process.on("message", (m) => process.send?.(answer(m as WorkerRequest)));
