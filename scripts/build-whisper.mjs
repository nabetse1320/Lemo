// Compila native/whisper/build/lemo-whisper.exe: whisper.cpp con Vulkan, para el dictado con Whisper nativo.
//
// Uso:  node scripts/build-whisper.mjs
//
// Necesita (una vez):  winget install Kitware.CMake Ninja-build.Ninja MartinStorsjo.LLVM-MinGW.UCRT KhronosGroup.VulkanSDK
// Descarga el código de whisper.cpp (WHISPER_TAG) en native/whisper/whisper.cpp si no está.
// Devuelve 1 si falta alguna herramienta o falla la compilación.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WHISPER_TAG = "v1.9.6";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "native", "whisper");
const src = path.join(dir, "whisper.cpp");
const build = path.join(dir, "build");
export const whisperExe = path.join(build, "lemo-whisper.exe");

/** PATH y VULKAN_SDK del registro: las herramientas recién instaladas no están en el entorno de esta terminal. */
function freshEnv() {
  const env = { ...process.env };
  if (process.platform !== "win32") return env;
  const read = (name, scope) => {
    try {
      return execFileSync("powershell.exe", ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('${name}','${scope}')`], { encoding: "utf8" }).trim();
    } catch {
      return "";
    }
  };
  env.PATH = [read("PATH", "Machine"), read("PATH", "User"), env.PATH].filter(Boolean).join(";");
  env.VULKAN_SDK ||= read("VULKAN_SDK", "Machine") || read("VULKAN_SDK", "User");
  return env;
}

function has(cmd, env) {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore", env });
    return true;
  } catch {
    return false;
  }
}

export function buildWhisper() {
  const env = freshEnv();
  const missing = ["cmake", "ninja", "clang++", "git"].filter((c) => !has(c, env));
  if (!env.VULKAN_SDK || !existsSync(env.VULKAN_SDK)) missing.push("Vulkan SDK");
  if (missing.length) {
    throw new Error(`Faltan herramientas para compilar whisper.cpp: ${missing.join(", ")}.\n` +
      "Instálalas con: winget install Kitware.CMake Ninja-build.Ninja MartinStorsjo.LLVM-MinGW.UCRT KhronosGroup.VulkanSDK");
  }
  if (!existsSync(path.join(src, "CMakeLists.txt"))) {
    console.log(`Descargando whisper.cpp ${WHISPER_TAG}...`);
    execFileSync("git", ["clone", "--quiet", "--depth", "1", "--branch", WHISPER_TAG, "https://github.com/ggml-org/whisper.cpp", src], { stdio: "inherit", env });
  }
  const run = (args) => execFileSync("cmake", args, { cwd: dir, stdio: "inherit", env });
  if (!existsSync(path.join(build, "build.ninja"))) {
    run(["-S", ".", "-B", "build", "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_C_COMPILER=clang", "-DCMAKE_CXX_COMPILER=clang++"]);
  }
  run(["--build", "build", "--target", "lemo-whisper"]);
  execFileSync("llvm-strip", [whisperExe], { stdio: "inherit", env });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    buildWhisper();
    console.log(`Listo: ${whisperExe}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
