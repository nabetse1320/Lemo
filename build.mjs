// Empaqueta main, preload y renderer con esbuild y copia los estáticos a dist/.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const watch = process.argv.includes("--watch");
mkdirSync("dist", { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: "info", target: "es2022" };

/**
 * Archivos de ONNX Runtime que carga transformers.js en el navegador (wasmPaths = dist/ort/):
 * la variante WASM (CPU) y las de WebGPU (asyncify en esta versión de ORT; jsep en otras).
 * La variante jspi no se usa.
 */
const ORT_FILES = [
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.asyncify.mjs",
  "ort-wasm-simd-threaded.asyncify.wasm",
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
];

await Promise.all([
  build({
    ...common,
    entryPoints: ["src/main/main.ts"],
    outfile: "dist/main.js",
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: ["src/preload/preload.ts"],
    outfile: "dist/preload.js",
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: ["src/renderer/index.ts"],
    outfile: "dist/renderer.js",
    platform: "browser",
    format: "iife",
  }),
  // Ventana «Pantalla de <host>»: su preload (solo VIEWER_IPC) y su página.
  build({
    ...common,
    entryPoints: ["src/preload/viewer.ts"],
    outfile: "dist/viewer-preload.js",
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: ["src/renderer/screen-view.ts"],
    outfile: "dist/screen-view.js",
    platform: "browser",
    format: "iife",
  }),
  // Lemo Host: servicio sin interfaz para Node (sin Electron). Todo va dentro del bundle salvo builtins.
  build({
    entryPoints: ["src/host/main.ts"],
    outfile: "dist/host/lemo-host.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    banner: { js: "#!/usr/bin/env node" },
    logLevel: "info",
  }),
  // Worker de Whisper (transformers.js). Usa la variante de onnxruntime-web que lee sus .wasm de wasmPaths.
  build({
    ...common,
    entryPoints: ["src/renderer/stt/whisper-worker.ts"],
    outfile: "dist/stt-worker.js",
    platform: "browser",
    format: "esm",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    external: ["onnxruntime-node", "sharp"],
  }),
]);

cpSync("src/renderer/index.html", "dist/index.html");
cpSync("src/renderer/styles.css", "dist/styles.css");
cpSync("src/renderer/screen-view.html", "dist/screen-view.html");

mkdirSync(join("dist", "ort"), { recursive: true });
for (const file of ORT_FILES) {
  cpSync(join("node_modules", "onnxruntime-web", "dist", file), join("dist", "ort", file));
}

if (watch) console.log("(--watch no implementado; vuelve a ejecutar npm run build)");
