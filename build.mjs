// Empaqueta main, preload y renderer con esbuild y copia los estáticos a dist/.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const watch = process.argv.includes("--watch");
mkdirSync("dist", { recursive: true });

// Native BLE bridge for Windows. Build with the .NET Framework and WinRT included in Windows.
if (process.platform === "win32") {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const framework = join(root, "Microsoft.NET", "Framework64", "v4.0.30319");
  execFileSync(join(framework, "csc.exe"), [
    "/nologo", "/target:exe", "/out:dist\\esp-ble.exe",
    ...["System.Runtime", "System.Runtime.WindowsRuntime", "System.Runtime.InteropServices.WindowsRuntime"]
      .map(name => "/r:" + join(framework, name + ".dll")),
    ...["Windows.Foundation", "Windows.Devices", "Windows.Storage"]
      .map(name => "/r:" + join(root, "System32", "WinMetadata", name + ".winmd")),
    "scripts\\esp-ble.cs",
  ], { stdio: "inherit", windowsHide: true });
  // Lector de la placa táctil por USB (firmware/esp-tactil).
  execFileSync(join(framework, "csc.exe"), ["/nologo", "/target:exe", "/out:dist\\esp-usb.exe", "scripts\\esp-usb.cs"],
    { stdio: "inherit", windowsHide: true });
  // Sucesos de Windows para las reglas de la placa (src/main/board).
  execFileSync(join(framework, "csc.exe"), [
    "/nologo", "/target:exe", "/out:dist\\pc-events.exe",
    ...["System.Runtime", "System.Runtime.WindowsRuntime", "System.Runtime.InteropServices.WindowsRuntime"]
      .map(name => "/r:" + join(framework, name + ".dll")),
    ...["Windows.Foundation", "Windows.UI", "Windows.ApplicationModel", "Windows.Storage"]
      .map(name => "/r:" + join(root, "System32", "WinMetadata", name + ".winmd")),
    "scripts\\pc-events.cs",
  ], { stdio: "inherit", windowsHide: true });
}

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
  // Proceso de voz (sherpa-onnx), aparte de main: src/main/tts/engine.ts lo arranca.
  build({
    ...common,
    entryPoints: ["src/main/tts/worker.ts"],
    outfile: "dist/tts-worker.js",
    platform: "node",
    format: "cjs",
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

// Opaque sandbox frames cannot import file: scripts. Only the fixed renderer's hash is allowed.
const mini = await build({bundle:true,write:false,minify:true,entryPoints:["src/renderer/mini.ts"],platform:"browser"});
const runtime=mini.outputFiles[0].text.replace(/<\/script/gi,"<\\/script");
const hash=createHash("sha256").update(runtime).digest("base64");
const miniPage=readFileSync("src/renderer/mini.html","utf8")
  .replace("script-src 'self'", "script-src 'sha256-"+hash+"'")
  .replace('<script src="./mini.js"></script>',()=>"<script>"+runtime+"</script>");
writeFileSync("dist/mini.html",miniPage);
cpSync("src/renderer/index.html", "dist/index.html");
cpSync("src/renderer/styles.css", "dist/styles.css");
cpSync("src/renderer/screen-view.html", "dist/screen-view.html");

mkdirSync(join("dist", "ort"), { recursive: true });
for (const file of ORT_FILES) {
  cpSync(join("node_modules", "onnxruntime-web", "dist", file), join("dist", "ort", file));
}

if (watch) console.log("(--watch no implementado; vuelve a ejecutar npm run build)");
