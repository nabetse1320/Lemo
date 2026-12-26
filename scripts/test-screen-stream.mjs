// Ejecuta las pruebas de la pantalla en directo (scripts/test-screen-stream.ts): empaqueta el código con
// esbuild en una carpeta temporal y lo ejecuta con Node. No forma parte del paquete de la app.
// Uso: node scripts/test-screen-stream.mjs
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "lemo-test-screen-stream-"));
const outfile = join(dir, "test-screen-stream.mjs");
try {
  await build({
    entryPoints: [join(here, "test-screen-stream.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "warning",
    // El SDK de MCP usa require() de módulos de Node.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  // Datos del host y HOME en la carpeta temporal.
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, LEMO_HOST_HOME: join(dir, "host") };
  const run = spawnSync(process.execPath, [outfile], { stdio: "inherit", env, timeout: 90_000 });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
