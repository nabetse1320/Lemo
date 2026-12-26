// Comprueba que las caras del móvil (Faces.kt) son las del catálogo (src/shared/faces.ts).
// Uso: node scripts/test-faces.mjs
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.exitCode = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "gen-faces.mjs"), "--check"], { stdio: "inherit" }).status ?? 1;
