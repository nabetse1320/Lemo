import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import type { DesktopResult } from "../agent/work";

/**
 * Controles con nombre de la ventana en primer plano (UI Automation). Usa `lemo-input.exe --ui` si está
 * compilado y, si no, resources/windows-ui.ps1; mismo contrato y mismas claves. LEMO_INPUT_HOST=ps fuerza PowerShell.
 */
function command(): { file: string; args: string[] } {
  const exe = app.isPackaged
    ? join(process.resourcesPath, "lemo-input.exe")
    : join(app.getAppPath(), "native", "input-host", "target", "release", "lemo-input.exe");
  if (process.env.LEMO_INPUT_HOST !== "ps" && existsSync(exe)) return { file: exe, args: ["--ui"] };
  const script = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"), "windows-ui.ps1");
  return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", script] };
}

export function windowsUI(key: string | undefined, signal: AbortSignal): Promise<DesktopResult> {
  const { file, args } = command();
  return new Promise((resolve, reject) => {
    const child = execFile(file, args,
      { windowsHide: true, timeout: 5000, signal, maxBuffer: 128 * 1024, encoding: "utf8" },
      (error, output) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(output)); } catch (e) { reject(e); }
      });
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify({ key }) + "\n");
  });
}
