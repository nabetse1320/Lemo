// Dónde está el motor de voz y cómo se arranca su proceso en Electron.

import { app, utilityProcess } from "electron";
import { existsSync } from "node:fs";
import { constants, setPriority } from "node:os";
import path from "node:path";
import type { WorkerReply } from "./protocol";
import type { VoiceProcess } from "./voices";

const ADDON = "sherpa-onnx.node";

/** Instalada: resources/tts. En desarrollo: el paquete de npm y lo que prepara scripts/prepare-tts.mjs. */
function paths(): { addon: string; espeakDir: string } {
  if (app.isPackaged) {
    const dir = path.join(process.resourcesPath, "tts");
    return { addon: path.join(dir, ADDON), espeakDir: path.join(dir, "espeak-ng-data") };
  }
  const root = app.getAppPath();
  return {
    addon: path.join(root, "node_modules", "sherpa-onnx-win-x64", ADDON),
    espeakDir: path.join(root, "native", "tts", "espeak-ng-data"),
  };
}

export function voiceEngine(): { espeakDir: string; start: (() => VoiceProcess) | null } {
  const { addon, espeakDir } = paths();
  if (process.platform !== "win32" || !existsSync(addon) || !existsSync(path.join(espeakDir, "phontab"))) {
    return { espeakDir, start: null };
  }
  return {
    espeakDir,
    start: () => {
      const proc = utilityProcess.fork(path.join(__dirname, "tts-worker.js"), [addon], { serviceName: "Voz de Lemo", stdio: "ignore" });
      // Trabaja a ratos muy cortos: con algo más de prioridad, un juego o una compilación no retrasan la voz.
      proc.once("spawn", () => {
        try {
          if (proc.pid !== undefined) setPriority(proc.pid, constants.priority.PRIORITY_ABOVE_NORMAL);
        } catch {
          // Sin permiso para cambiarla, funciona igual.
        }
      });
      return {
        send: (request) => proc.postMessage(request),
        onReply: (cb) => void proc.on("message", (m: WorkerReply) => cb(m)),
        onExit: (cb) => void proc.on("exit", () => cb()),
        kill: () => void proc.kill(),
      };
    },
  };
}
