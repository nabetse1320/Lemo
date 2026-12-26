// Pruebas de las voces de Lemo (scripts/test-voices.ts): empaqueta el código con esbuild en una carpeta
// temporal y lo ejecuta con Node, sin tocar las voces del usuario.
// Uso: node scripts/test-voices.mjs [voz.onnx]
// Con una voz Piper (su .onnx.json al lado) comprueba además el motor real.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dir = mkdtempSync(join(tmpdir(), "lemo-test-voces-"));
try {
  const common = { bundle: true, platform: "node", target: "node22", logLevel: "warning" };
  await Promise.all([
    build({ ...common, entryPoints: [join(here, "test-voices.ts")], format: "esm", outfile: join(dir, "test.mjs") }),
    build({ ...common, entryPoints: [join(root, "src/main/tts/worker.ts")], format: "cjs", outfile: join(dir, "worker.cjs") }),
  ]);
  const env = {
    ...process.env,
    LEMO_TEST_DIR: dir,
    LEMO_TEST_VOICE: process.argv[2] ? resolve(process.argv[2]) : "",
    LEMO_TEST_ADDON: join(root, "node_modules", "sherpa-onnx-win-x64", "sherpa-onnx.node"),
    LEMO_TEST_ESPEAK: join(root, "native", "tts", "espeak-ng-data"),
  };
  process.exitCode = spawnSync(process.execPath, [join(dir, "test.mjs")], { stdio: "inherit", env }).status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
