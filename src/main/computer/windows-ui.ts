import { execFile } from "node:child_process";
import { join } from "node:path";
import { app } from "electron";
import type { DesktopResult } from "../agent/work";

export function windowsUI(key: string | undefined, signal: AbortSignal): Promise<DesktopResult> {
  const script = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"), "windows-ui.ps1");
  return new Promise((resolve, reject) => {
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", script],
      { windowsHide: true, timeout: 5000, signal, maxBuffer: 128 * 1024, encoding: "utf8" },
      (error, output) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(output)); } catch (e) { reject(e); }
      });
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify({ key }) + "\n");
  });
}
