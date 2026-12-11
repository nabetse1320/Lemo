// Ejecuta las pruebas de las descargas del navegador (scripts/test-browser-downloads.ts): empaqueta el código con
// esbuild en una carpeta temporal y lo ejecuta con Node. No forma parte del paquete de la app.
// Uso: node scripts/test-browser-downloads.mjs
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "lemo-test-browser-downloads-"));
const outfile = join(dir, "test-browser-downloads.mjs");
try {
  await build({
    entryPoints: [join(here, "test-browser-downloads.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "warning",
  });
  const run = spawnSync(process.execPath, [outfile], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
