// Ejecuta las pruebas de los encargos y de los avisos en la conversación principal (scripts/test-errands.ts): empaqueta el código
// con esbuild en una carpeta temporal y lo ejecuta con Node, sin tocar las carpetas del usuario.
// Uso: node scripts/test-errands.mjs
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "lemo-test-errands-"));
const outfile = join(dir, "test-errands.mjs");
// Electron no está: lo justo que usa el almacén de conversaciones del escritorio.
const electron = {
  name: "electron-falso",
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "falso" }));
    b.onLoad({ filter: /.*/, namespace: "falso" }, () => ({
      contents:
        "export const app={getPath:()=>process.env.LEMO_USER_DATA};" +
        "export const safeStorage={isAsyncEncryptionAvailable:async()=>true," +
        "encryptStringAsync:async(s)=>Buffer.from(s),decryptStringAsync:async(b)=>({result:b.toString(),shouldReEncrypt:false})};",
    }));
  },
};
try {
  await build({
    entryPoints: [join(here, "test-errands.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "warning",
    sourcemap: "inline",
    plugins: [electron],
    // El SDK de MCP usa require() de módulos de Node.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, LEMO_HOST_HOME: join(dir, "host"), LEMO_USER_DATA: join(dir, "pc") };
  const run = spawnSync(process.execPath, ["--enable-source-maps", outfile], { stdio: "inherit", env });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
