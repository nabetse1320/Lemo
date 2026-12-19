// Crea una versión instalable de Lemo en release/:
//   Lemo-Setup-<versión>.exe  instalador de Windows (por usuario, sin permisos de administrador)
//   lemo-update.json          manifiesto que lee el botón «Actualizar» de Lemo instalado
//
// Uso:  npm run release              sube el parche (0.1.0 → 0.1.1) y construye
//       npm run release -- --same    construye sin cambiar la versión
//
// Lemo instalado busca las versiones nuevas en esta misma carpeta release/ (queda grabada en su
// package.json como lemoUpdateDir), así que tras cada cambio basta con ejecutar este script.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
      // Helper nativo de computer use (cargo build --release en native/input-host); sin él se usa input-host.ps1.
      ...(existsSync(path.join(root, "native", "input-host", "target", "release", "lemo-input.exe"))
        ? [{ from: "native/input-host/target/release", to: ".", filter: ["lemo-input.exe"] }]
        : []),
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
