import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import type { DesktopResult, FieldWrite } from "../agent/work";

/**
 * Controles con nombre de la ventana en primer plano (UI Automation). Con el helper nativo compilado usa un
 * proceso persistente `lemo-input.exe --ui-serve` (una petición por línea); si no arranca o falla, un proceso
 * por consulta (`--ui`); sin el exe, resources/windows-ui.ps1. Mismo contrato y mismas claves, aunque el .ps1
 * solo lista lo que se pulsa o selecciona: sin casillas, desplegables ni campos de texto.
 * LEMO_INPUT_HOST=ps fuerza PowerShell.
 */
const TIMEOUT_MS = 5000;

function nativeExe(): string | null {
  if (process.env.LEMO_INPUT_HOST === "ps") return null;
  const exe = app.isPackaged
    ? join(process.resourcesPath, "lemo-input.exe")
    : join(app.getAppPath(), "native", "input-host", "target", "release", "lemo-input.exe");
  return existsSync(exe) ? exe : null;
}

/** Petición al helper: sin key lista; con key actúa; con text escribe en un campo. */
type Payload = { key?: string } & Partial<FieldWrite>;

/** Proceso `--ui-serve`: se arranca la primera vez y se reutiliza; si se cuelga, se mata y se rearranca. */
class UIServer {
  private readonly proc: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  alive = true;

  constructor(exe: string) {
    this.proc = spawn(exe, ["--ui-serve"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
    this.proc.stderr.on("data", () => undefined);
    this.proc.stdin.on("error", () => undefined);
    this.proc.on("error", () => this.die(new Error("lemo-input --ui-serve no arrancó")));
    this.proc.on("exit", () => this.die(new Error("lemo-input --ui-serve terminó")));
  }

  request(payload: Payload, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.alive) return Promise.reject(new Error("lemo-input --ui-serve no está activo"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };
      // Una app colgada puede bloquear UI Automation: el proceso se descarta y la siguiente consulta arranca otro.
      const timer = setTimeout(() => { done(); this.kill(); reject(new Error("UI Automation no respondió")); }, TIMEOUT_MS);
      const onAbort = () => { done(); reject(signal.reason instanceof Error ? signal.reason : new Error("Cancelado")); };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => { done(); resolve(v); },
        reject: (e) => { done(); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
    });
  }

  kill(): void {
    try { this.proc.kill(); } catch { /* ya terminado */ }
    this.die(new Error("lemo-input --ui-serve cerrado"));
  }

  private die(err: Error): void {
    if (!this.alive) return;
    this.alive = false;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        this.pending.get(msg.id as number)?.resolve(msg);
      } catch { /* ruido que no es JSON */ }
    }
  }
}

let server: UIServer | null = null;
let serverFailures = 0;
app.on("will-quit", () => server?.kill());

/** Error con el mismo texto que daba el proceso por consulta ("No window", "Changed"...). */
class UIError extends Error {}

async function viaServer(exe: string, payload: Payload, signal: AbortSignal): Promise<DesktopResult> {
  if (!server || !server.alive) server = new UIServer(exe);
  const reply = await server.request(payload, signal);
  serverFailures = 0;
  if (reply.ok !== true) throw new UIError(String(reply.error ?? "UI Automation falló"));
  const { id: _id, ok: _ok, ...result } = reply;
  return result as unknown as DesktopResult;
}

function viaProcess(payload: Payload, signal: AbortSignal): Promise<DesktopResult> {
  const exe = nativeExe();
  const { file, args } = exe
    ? { file: exe, args: ["--ui"] }
    : {
        file: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File",
          join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"), "windows-ui.ps1")],
      };
  return new Promise((resolve, reject) => {
    const child = execFile(file, args,
      { windowsHide: true, timeout: TIMEOUT_MS, signal, maxBuffer: 128 * 1024, encoding: "utf8" },
      (error, output) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(output)); } catch (e) { reject(e); }
      });
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify(payload) + "\n");
  });
}

export async function windowsUI(key: string | undefined, signal: AbortSignal, write?: FieldWrite): Promise<DesktopResult> {
  const payload: Payload = { key, ...write };
  const exe = nativeExe();
  // Tras tres fallos seguidos del proceso persistente (no por la consulta en sí), se deja de intentar.
  if (exe && serverFailures < 3) {
    try {
      return await viaServer(exe, payload, signal);
    } catch (err) {
      if (err instanceof UIError || signal.aborted) throw err;
      serverFailures++;
      // Una activación que falló a medias no se repite: pudo llegar a ejecutarse (ver work.ts).
      if (key) throw err;
      console.error("[windows-ui] --ui-serve falló, uso un proceso por consulta:", err);
    }
  }
  return viaProcess(payload, signal);
}
