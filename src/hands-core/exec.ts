// Ejecución de comandos de las herramientas: bash (Linux/macOS) o PowerShell (Windows).
// Nunca rechaza por un código de salida distinto de cero; solo por una petición no válida.
import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import {
  EXEC_COMMAND_MAX_CHARS,
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_MAX_TIMEOUT_MS,
  EXEC_OUTPUT_MAX_BYTES,
  type ExecRequest,
  type ExecResponse,
} from "../shared/host-protocol";
import { ToolError, toToolError } from "./errors";
import { type PathFlavor, resolveToolPath } from "./paths";

export interface ExecContext {
  shell: "bash" | "powershell";
  workspace: string;
  home: string;
  flavor: PathFlavor;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

const MIN_TIMEOUT_MS = 1000;
const POSIX_PATH_EXTRAS = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];
const PS_PREFIX =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ";
/** Tiempo que se espera a que se cierren las salidas tras matar o terminar el proceso. */
const SETTLE_MS = 2000;

/** Conserva solo los últimos `max` bytes de un flujo. */
class OutputTail {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly max: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size <= this.max) return;
    const all = Buffer.concat(this.chunks);
    this.chunks = [all.subarray(all.length - this.max)];
    this.size = this.max;
    this.truncated = true;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function bad(msg: string): never {
  throw new ToolError("bad_request", msg);
}

function parseExecRequest(req: unknown): { command: string; cwd?: string; timeoutMs: number } {
  if (typeof req !== "object" || req === null || Array.isArray(req)) bad("La petición de comando debe ser un objeto JSON.");
  const o = req as Record<string, unknown>;
  const command = o.command;
  if (typeof command !== "string" || command.trim() === "") bad("Falta el comando.");
  if (command.length > EXEC_COMMAND_MAX_CHARS) bad(`El comando supera los ${EXEC_COMMAND_MAX_CHARS} caracteres.`);
  if (o.cwd !== undefined && typeof o.cwd !== "string") bad("«cwd» debe ser un texto.");
  let timeoutMs = EXEC_DEFAULT_TIMEOUT_MS;
  if (o.timeoutMs !== undefined) {
    if (typeof o.timeoutMs !== "number" || !Number.isFinite(o.timeoutMs)) bad("«timeoutMs» debe ser un número.");
    timeoutMs = Math.min(EXEC_MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(o.timeoutMs)));
  }
  return { command, cwd: o.cwd as string | undefined, timeoutMs };
}

function buildEnv(ctx: ExecContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(ctx.env ?? process.env) };
  if (ctx.shell === "bash") {
    env.HOME = ctx.home;
    const parts = (env.PATH ?? "").split(":").filter((p) => p !== "");
    const wanted = [...POSIX_PATH_EXTRAS, `${ctx.home}/.local/bin`, `${ctx.home}/.lemo-host/node/bin`];
    for (const w of wanted) if (!parts.includes(w)) parts.push(w);
    env.PATH = parts.join(":");
    if (!env.LANG) env.LANG = "C.UTF-8";
    env.TERM = "dumb";
    env.DEBIAN_FRONTEND = "noninteractive";
  }
  return env;
}

function appendNote(text: string, note: string): string {
  return text === "" ? note : `${text}\n${note}`;
}

/** Ejecuta un comando y devuelve su salida. Los errores de proceso se devuelven en la respuesta. */
export async function runExec(req: ExecRequest, ctx: ExecContext): Promise<ExecResponse> {
  const { command, cwd: cwdInput, timeoutMs } = parseExecRequest(req);
  const cwd = cwdInput === undefined ? ctx.workspace : resolveToolPath(cwdInput, ctx, ctx.flavor);
  try {
    const st = await stat(cwd);
    if (!st.isDirectory()) throw new ToolError("not_a_directory", `No es una carpeta: ${cwd}`);
  } catch (err) {
    throw toToolError(err, cwd);
  }

  const isBash = ctx.shell === "bash";
  const env = buildEnv(ctx);
  const started = Date.now();
  const out = new OutputTail(EXEC_OUTPUT_MAX_BYTES);
  const errTail = new OutputTail(EXEC_OUTPUT_MAX_BYTES);

  return new Promise<ExecResponse>((resolve) => {
    let child: ChildProcess;
    try {
      child = isBash
        ? spawn("bash", ["-lc", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
        : spawn(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_PREFIX + command],
            { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
          );
    } catch (err) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: `No se pudo iniciar el shell (${(err as Error).message}).`,
        timedOut: false,
        truncated: false,
        durationMs: Date.now() - started,
        cwd,
      });
      return;
    }

    let killed: "timeout" | "abort" | null = null;
    let spawnError: string | undefined;
    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let settled = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let settleTimer: NodeJS.Timeout | undefined;
    const signal = ctx.signal;

    const finish = (code: number | null, sig: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(settleTimer);
      signal?.removeEventListener("abort", onAbort);
      let stderr = errTail.text();
      if (killed === "timeout") {
        stderr = appendNote(stderr, `Tiempo límite de ${Math.round(timeoutMs / 1000)} s superado; se detuvo el comando.`);
      }
      if (killed === "abort") stderr = appendNote(stderr, "Detenido.");
      if (spawnError) stderr = appendNote(stderr, spawnError);
      const wasKilled = killed !== null || spawnError !== undefined;
      resolve({
        exitCode: wasKilled ? null : code,
        signal: killed !== null ? (sig ?? "SIGKILL") : sig,
        stdout: out.text(),
        stderr,
        timedOut: killed === "timeout",
        truncated: out.truncated || errTail.truncated,
        durationMs: Date.now() - started,
        cwd,
      });
    };

    const killTree = (): void => {
      const pid = child.pid;
      if (pid === undefined) return;
      if (isBash) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        const tk = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        tk.on("error", () => undefined);
        child.kill("SIGKILL");
      }
    };

    const stopProcess = (reason: "timeout" | "abort"): void => {
      if (killed !== null || settled) return;
      killed = reason;
      killTree();
      // Si alguna salida queda abierta por un nieto, se responde igualmente.
      settleTimer = setTimeout(() => finish(null, "SIGKILL"), SETTLE_MS);
    };

    const onAbort = (): void => stopProcess("abort");

    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => errTail.push(c));
    child.on("error", (e: Error) => {
      spawnError = `No se pudo ejecutar el shell: ${e.message}`;
      finish(null, null);
    });
    child.on("exit", (code, sig) => {
      exitInfo = { code, signal: sig };
      if (!settleTimer && !settled) settleTimer = setTimeout(() => finish(code, sig), SETTLE_MS);
    });
    child.on("close", (code, sig) => {
      finish(code ?? exitInfo?.code ?? null, sig ?? exitInfo?.signal ?? null);
    });

    timeoutTimer = setTimeout(() => stopProcess("timeout"), timeoutMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}
