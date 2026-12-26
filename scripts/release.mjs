// Crea una versión instalable de Lemo en release/:
//   Lemo-Setup-<versión>.exe  instalador de Windows (por usuario, sin permisos de administrador)
//   lemo-update.json          manifiesto que lee el botón «Actualizar» de Lemo instalado
//
// Uso:  npm run release                    sube el parche (0.1.0 → 0.1.1) y construye
//       npm run release -- --same          construye sin cambiar la versión
//       npm run release -- --sin-nativo    sin lemo-input.exe (computer use vuelve a PowerShell)
//       npm run release -- --sin-whisper   sin lemo-whisper.exe (Whisper vuelve a transformers.js)
//
// Antes de tocar la versión compila el helper nativo de computer use (native/input-host, Rust) y
// comprueba que responde. Si no hay cargo o la compilación falla, se detiene: así nunca sale un
// instalador que, sin avisar, haga computer use con PowerShell.
//
// También compila whisper.cpp con Vulkan (scripts/build-whisper.mjs) y comprueba que el exe arranca.
// Y prepara el motor de las voces de Lemo (scripts/prepare-tts.mjs).
//
// Lemo instalado busca las versiones nuevas en esta misma carpeta release/ (queda grabada en su
// package.json como lemoUpdateDir), así que tras cada cambio basta con ejecutar este script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWhisper, whisperExe } from "./build-whisper.mjs";
import { prepareTts, TTS_DATA_DIR, TTS_ENGINE_DIR, TTS_ENGINE_FILES } from "./prepare-tts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = path.join(root, "release");
const MANIFEST = "lemo-update.json"; // = UPDATE_MANIFEST en src/main/updates.ts
/** Instaladores que se conservan (los más nuevos); los demás se borran. */
const KEEP = 3;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, data) {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

// 0. Helper nativo (lemo-input.exe)
const NATIVE = !process.argv.includes("--sin-nativo");
const nativeDir = path.join(root, "native", "input-host");
const nativeExe = path.join(nativeDir, "target", "release", "lemo-input.exe");

/** cargo: $CARGO, el PATH o ~/.cargo/bin (rustup no siempre está en el PATH de esta terminal). */
function findCargo() {
  const candidates = [process.env.CARGO, "cargo", path.join(os.homedir(), ".cargo", "bin", "cargo.exe")].filter(Boolean);
  for (const cargo of candidates) {
    try {
      execFileSync(cargo, ["--version"], { stdio: "ignore" });
      return cargo;
    } catch {
      // Probar el siguiente.
    }
  }
  return null;
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (NATIVE) {
  const cargo = findCargo();
  if (!cargo) {
    fail("No se encontró cargo para compilar el helper nativo (native/input-host).\n" +
      "Instala Rust (winget install Rustlang.Rustup) o usa --sin-nativo para un instalador con PowerShell.");
  }
  console.log("\nHelper nativo: cargo build --release");
  try {
    execFileSync(cargo, ["build", "--release", "--manifest-path", path.join(nativeDir, "Cargo.toml")], { cwd: root, stdio: "inherit" });
  } catch {
    fail("Falló la compilación del helper nativo. Corrige el error o usa --sin-nativo.");
  }
  // Prueba de humo: el exe arranca y contesta el ping del protocolo.
  let reply;
  try {
    const out = execFileSync(nativeExe, [], { input: '{"id":1,"cmd":"ping"}\n', encoding: "utf8", timeout: 10_000, windowsHide: true });
    reply = JSON.parse(out.split("\n")[0]);
  } catch (err) {
    fail(`lemo-input.exe no responde: ${err instanceof Error ? err.message : err}`);
  }
  if (reply?.ok !== true || reply.native !== true) fail(`lemo-input.exe respondió algo inesperado: ${JSON.stringify(reply)}`);
  console.log(`Helper nativo listo (DPI ${reply.dpi}).`);
} else {
  console.warn("\nAviso: --sin-nativo, el instalador hará computer use con PowerShell.");
}

// 0b. Whisper nativo (lemo-whisper.exe)
const WHISPER = !process.argv.includes("--sin-whisper");
if (WHISPER) {
  console.log("\nWhisper nativo: whisper.cpp con Vulkan");
  try {
    buildWhisper();
  } catch (err) {
    fail(`${err instanceof Error ? err.message : err}\nO usa --sin-whisper para un instalador con Whisper en la página.`);
  }
  // Prueba de humo: sin --model contesta un "fatal" (así se sabe que arranca y encuentra sus DLL).
  let reply;
  try {
    execFileSync(whisperExe, [], { encoding: "utf8", timeout: 10_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  } catch (err) {
    try {
      reply = JSON.parse(String(err.stdout ?? "").split("\n")[0]);
    } catch {
      reply = undefined;
    }
  }
  if (reply?.type !== "fatal") fail(`lemo-whisper.exe no arranca bien: ${JSON.stringify(reply)}`);
  console.log("Whisper nativo listo.");
} else {
  console.warn("\nAviso: --sin-whisper, el dictado con Whisper usará transformers.js.");
}

// 0c. Motor de las voces de Lemo (sherpa-onnx y los datos de pronunciación de espeak-ng)
try {
  await prepareTts();
} catch (err) {
  fail(`No pude preparar las voces de Lemo: ${err instanceof Error ? err.message : err}`);
}

// 1. Versión
const pkgPath = path.join(root, "package.json");
const pkg = readJson(pkgPath);
if (!process.argv.includes("--same")) {
  const [major, minor, patch] = pkg.version.split(".").map(Number);
  pkg.version = `${major}.${minor}.${patch + 1}`;
  writeJson(pkgPath, pkg);
  const lockPath = path.join(root, "package-lock.json");
  try {
    const lock = readJson(lockPath);
    lock.version = pkg.version;
    if (lock.packages?.[""]) lock.packages[""].version = pkg.version;
    writeJson(lockPath, lock);
  } catch {
    // Sin package-lock.json: nada que actualizar.
  }
}
const version = pkg.version;
console.log(`\nLemo ${version}\n`);

// 2. Compilación (dist/)
execFileSync(process.execPath, ["build.mjs"], { cwd: root, stdio: "inherit" });

// 3. Instalador
// Las herramientas que descarga electron-builder (NSIS…) van a G:\programs_install si existe, no a C:.
const TOOLS_DIR = "G:\\programs_install";
if (!process.env.ELECTRON_BUILDER_CACHE && existsSync(TOOLS_DIR)) {
  process.env.ELECTRON_BUILDER_CACHE = path.join(TOOLS_DIR, "electron-builder-cache");
}
const { build } = await import("electron-builder");
const electronVersion = readJson(path.join(root, "node_modules", "electron", "package.json")).version;
await build({
  projectDir: root,
  publish: "never",
  win: ["nsis:x64"],
  config: {
    appId: "co.lemo.app", // = app.setAppUserModelId en main.ts
    productName: "Lemo",
    copyright: "Lemo",
    directories: { output: "release", buildResources: "build" },
    // Todo va dentro de dist/ (esbuild): no hacen falta node_modules ni los .map.
    files: ["dist/**/*", "!dist/**/*.map", "!dist/host/**", "package.json", "!node_modules/**"],
    extraMetadata: { main: "dist/main.js", lemoUpdateDir: releaseDir },
    extraResources: [
      { from: "resources", to: ".", filter: ["icon.png", "*.ps1"] },
      // Helper nativo de computer use, compilado en el paso 0; sin él Lemo usa los .ps1.
      ...(NATIVE ? [{ from: "native/input-host/target/release", to: ".", filter: ["lemo-input.exe"] }] : []),
      ...(WHISPER ? [{ from: "native/whisper/build", to: ".", filter: ["lemo-whisper.exe"] }] : []),
      { from: TTS_ENGINE_DIR, to: "tts", filter: TTS_ENGINE_FILES },
      { from: TTS_DATA_DIR, to: "tts/espeak-ng-data" },
    ],
    // Electron ya descargado por npm: no se vuelve a bajar.
    electronDist: path.join(root, "node_modules", "electron", "dist"),
    electronVersion,
    asar: false,
    npmRebuild: false,
    nodeGypRebuild: false,
    win: { icon: "build/icon.ico" },
    nsis: {
      oneClick: true,
      perMachine: false,
      artifactName: "Lemo-Setup-${version}.${ext}",
      shortcutName: "Lemo",
      uninstallDisplayName: "Lemo",
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      runAfterFinish: true,
      // Al desinstalar se conservan ajustes, memoria y conversaciones.
      deleteAppDataOnUninstall: false,
    },
  },
});

// El helper tiene que haber entrado en la app empaquetada; si no, no se publica el manifiesto.
if (WHISPER && !existsSync(path.join(releaseDir, "win-unpacked", "resources", "lemo-whisper.exe"))) {
  fail("El instalador se generó sin lemo-whisper.exe (release/win-unpacked/resources). No se publica el manifiesto.");
}
if (NATIVE && !existsSync(path.join(releaseDir, "win-unpacked", "resources", "lemo-input.exe"))) {
  fail("El instalador se generó sin lemo-input.exe (release/win-unpacked/resources). No se publica el manifiesto.");
}

for (const file of [...TTS_ENGINE_FILES, "espeak-ng-data/phontab"]) {
  if (!existsSync(path.join(releaseDir, "win-unpacked", "resources", "tts", file))) {
    fail(`El instalador se generó sin tts/${file} (voces de Lemo). No se publica el manifiesto.`);
  }
}

// 4. Manifiesto (se escribe al final y de golpe: Lemo nunca ve uno a medias)
const file = `Lemo-Setup-${version}.exe`;
const sha512 = createHash("sha512").update(readFileSync(path.join(releaseDir, file))).digest("hex");
const tmp = path.join(releaseDir, `${MANIFEST}.tmp`);
writeJson(tmp, { version, file, sha512, date: new Date().toISOString() });
renameSync(tmp, path.join(releaseDir, MANIFEST));

// 5. Limpieza: solo los KEEP instaladores más nuevos
const byVersion = (name) => (name.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
const installers = readdirSync(releaseDir)
  .filter((name) => /^Lemo-Setup-\d+\.\d+\.\d+\.exe$/.test(name))
  .sort((a, b) => {
    const [x, y] = [byVersion(a), byVersion(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });
for (const old of installers.slice(KEEP)) {
  rmSync(path.join(releaseDir, old), { force: true });
  rmSync(path.join(releaseDir, `${old}.blockmap`), { force: true });
}

console.log(`\nListo: release\\${file}\nLemo instalado mostrará «Actualizar» en cuanto lo compruebe (al abrir Ajustes o en 30 min).\n`);
