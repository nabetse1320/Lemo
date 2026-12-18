// node scripts/test-checkpoint.mjs. Dos procesos de Electron sin ventanas, con un perfil desechable.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "lemo-checkpoint-"));
const outfile = join(dir, "test.cjs");
try {
  await build({
    entryPoints: [join(here, "test-checkpoint.ts")], bundle: true, platform: "node",
    format: "cjs", external: ["electron"], outfile,
  });
  for (const phase of ["write", "read"]) {
    const result = spawnSync(electron, ["--user-data-dir=" + dir, outfile, phase], {
      stdio: "inherit", windowsHide: true, timeout: 30000, env: { ...process.env, TEST_PROFILE: dir },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Falló la fase " + phase);
    if (phase === "write" && process.platform === "win32") {
      const state = JSON.parse(readFileSync(join(dir, "Local State"), "utf8"));
      if (!state.os_crypt?.encrypted_key) throw new Error("Falta la clave en el perfil temporal tras salir");
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
