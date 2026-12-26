// Ejecuta las pruebas de las notas de estado que el modelo copia (scripts/test-state-note.ts): empaqueta el código con
// esbuild en una carpeta temporal y lo ejecuta con Node. No forma parte del paquete de la app.
// Uso: node scripts/test-state-note.mjs
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "lemo-test-state-note-"));
const outfile = join(dir, "test-state-note.mjs");
try {
  await build({
    entryPoints: [join(here, "test-state-note.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "warning",
    // El SDK de MCP usa require() de módulos de Node.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const run = spawnSync(process.execPath, [outfile], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
