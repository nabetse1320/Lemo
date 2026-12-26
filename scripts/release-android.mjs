// Prepara el APK de Android para entregar, en release/:
//   Lemo-Android-<versión>.apk                  versión optimizada (R8), sin depuración
//   mapping/Lemo-Android-<versión>-mapping.txt  para leer los errores de ese APK (no va a Git)
//
// Uso:  npm run release:android
//       npm run release:android -- --salida=<carpeta>   deja los archivos en otra carpeta
//       npm run release:android -- --sobrescribir       reemplaza el APK si esa versión ya está
//
// La versión es la de android/app/build.gradle.kts y este script no la sube. Pasa las pruebas,
// compila y solo copia el APK si no es depurable, lleva el perfil de arranque y está firmado con el
// mismo certificado que el último de release/: si no, el móvil no dejaría instalarlo encima.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const androidDir = path.join(root, "android");
const releaseDir = path.join(root, "release");
const APK_NAME = /^Lemo-Android-(\d+)\.(\d+)\.(\d+)\.apk$/;

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

// 0. Opciones (una mal escrita no se ignora: acabaría escribiendo en release/)
let outDir = releaseDir;
let overwrite = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const [name, inline] = args[i].split(/=(.*)/s);
  if (name === "--sobrescribir" && inline === undefined) {
    overwrite = true;
  } else if (name === "--salida") {
    const value = inline ?? args[++i];
    if (!value || value.startsWith("--")) fail("Falta la carpeta de --salida.");
    outDir = path.resolve(value);
  } else {
    fail(`Opción desconocida: ${args[i]}`);
  }
}

// 1. Versión y destino (antes de compilar, para no esperar en balde)
const gradleFile = readFileSync(path.join(androidDir, "app", "build.gradle.kts"), "utf8");
const version = gradleFile.match(/^\s*versionName\s*=\s*"([^"]+)"/m)?.[1];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) fail("No se encontró un versionName x.y.z en android/app/build.gradle.kts.");
const file = `Lemo-Android-${version}.apk`;
const target = path.join(outDir, file);
if (existsSync(target) && !overwrite) {
  fail(`Ya existe ${target}.\nSube la versión en android/app/build.gradle.kts o usa --sobrescribir.`);
}

// El APK de referencia es siempre el último de release/, aunque la salida sea otra carpeta.
const byVersion = (name) => name.match(APK_NAME).slice(1).map(Number);
const previous = (existsSync(releaseDir) ? readdirSync(releaseDir) : [])
  .filter((name) => APK_NAME.test(name))
  .sort((a, b) => {
    const [x, y] = [byVersion(a), byVersion(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  })[0];
if (!previous) {
  fail("No hay ningún release/Lemo-Android-*.apk con el que comparar el certificado.\n" +
    "Copia ahí el último APK entregado.");
}

/** Carpeta del SDK: variables de entorno o el local.properties que usa Gradle. */
function findSdk() {
  if (process.env.ANDROID_HOME) return process.env.ANDROID_HOME;
  if (process.env.ANDROID_SDK_ROOT) return process.env.ANDROID_SDK_ROOT;
  const local = path.join(androidDir, "local.properties");
  const dir = existsSync(local) ? readFileSync(local, "utf8").match(/^sdk\.dir\s*=\s*(.+)$/m)?.[1] : undefined;
  return dir?.trim().replace(/\\(.)/g, "$1"); // formato .properties: D\:\\Dev\\…
}

const sdk = findSdk();
const toolsRoot = sdk ? path.join(sdk, "build-tools") : "";
if (!toolsRoot || !existsSync(toolsRoot)) fail("No se encontró el SDK de Android (ANDROID_HOME o android/local.properties).");
const newest = readdirSync(toolsRoot).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
const buildTools = path.join(toolsRoot, newest ?? "");
const aapt2 = path.join(buildTools, process.platform === "win32" ? "aapt2.exe" : "aapt2");
// apksigner y gradlew se lanzan con java: Node no ejecuta los .bat sin pasar por la consola.
const apksigner = path.join(buildTools, "lib", "apksigner.jar");
if (!existsSync(aapt2) || !existsSync(apksigner)) fail(`Faltan aapt2 o apksigner en ${buildTools}.`);
const java = process.env.JAVA_HOME
  ? path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java")
  : "java";

function run(exe, params) {
  return execFileSync(exe, params, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true });
}

// 2. Pruebas y compilación (--offline: ver la nota sobre la caché en app/build.gradle.kts)
console.log(`\nLemo Android ${version}: pruebas y compilación\n`);
try {
  execFileSync(java, ["-jar", path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.jar"),
    "--offline", "testDebugUnitTest", "assembleRelease", "--console=plain"], { cwd: androidDir, stdio: "inherit" });
} catch {
  fail("Fallaron las pruebas o la compilación. No se ha copiado nada.");
}

const outputs = path.join(androidDir, "app", "build", "outputs");
const apk = path.join(outputs, "apk", "release", "app-release.apk");
const mapping = path.join(outputs, "mapping", "release", "mapping.txt");
if (!existsSync(apk)) fail(`No se generó ${apk} (¿quedó sin firmar?).`);
if (!existsSync(mapping)) fail(`No se generó ${mapping}: la release tiene que pasar por R8.`);

// 3. Comprobaciones
const badging = run(aapt2, ["dump", "badging", apk]);
if (/^application-debuggable/m.test(badging)) fail("El APK es depurable. No se copia.");
const builtVersion = badging.match(/versionName='([^']*)'/)?.[1];
if (builtVersion !== version) fail(`El APK es la versión ${builtVersion}, no la ${version}.`);

/** Huellas SHA-256 de los certificados que firman un APK (falla si la firma no es válida). */
function certificates(apkFile) {
  const out = run(java, ["-jar", apksigner, "verify", "--print-certs", apkFile]);
  const found = [...out.matchAll(/certificate SHA-256 digest:\s*([0-9a-f]{64})/gi)].map((m) => m[1].toLowerCase());
  if (found.length === 0) fail(`apksigner no dio ningún certificado para ${apkFile}.`);
  return [...new Set(found)].sort().join(", ");
}

const cert = certificates(apk);
const previousCert = certificates(path.join(releaseDir, previous));
if (cert !== previousCert) {
  fail(`El certificado no es el de ${previous}: el móvil no podría instalarlo encima.\n` +
    `  nuevo:    ${cert}\n  anterior: ${previousCert}\n` +
    "Revisa ~/.android/debug.keystore o las variables LEMO_KEYSTORE…");
}

/** Nombres de los archivos de un ZIP, leídos de su índice (el que está al final). */
function zipNames(zipFile) {
  const data = readFileSync(zipFile);
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) fail(`${zipFile} no es un ZIP válido.`);
  const names = [];
  let at = data.readUInt32LE(end + 16);
  for (let i = data.readUInt16LE(end + 10); i > 0; i--) {
    const length = data.readUInt16LE(at + 28);
    names.push(data.toString("utf8", at + 46, at + 46 + length));
    at += 46 + length + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return names;
}

const names = zipNames(apk);
if (!names.includes("assets/dexopt/baseline.prof") || !names.includes("assets/dexopt/baseline.profm")) {
  fail("El APK no lleva el perfil de arranque (assets/dexopt/baseline.prof).");
}

// 4. Copia (el APK al final y de golpe: nunca queda uno a medias ni sin su mapping)
const mappingDir = path.join(outDir, "mapping");
mkdirSync(mappingDir, { recursive: true });
copyFileSync(mapping, path.join(mappingDir, `Lemo-Android-${version}-mapping.txt`));
const tmp = `${target}.tmp`;
copyFileSync(apk, tmp);
try {
  renameSync(tmp, target);
} catch (err) {
  rmSync(tmp, { force: true });
  fail(`No se pudo escribir ${target}: ${err instanceof Error ? err.message : err}`);
}

const bytes = readFileSync(target);
console.log(`\nListo: ${target}`);
console.log(`  ${(bytes.length / 1024 / 1024).toFixed(1)} MB · sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
console.log(`  certificado ${cert} (el mismo que ${previous})\n`);
