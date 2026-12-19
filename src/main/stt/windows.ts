// Reconocimiento de voz de Windows (WinRT) a través de un auxiliar de larga duración: `lemo-input.exe --stt`
// (helper nativo) o, si no está compilado, resources/stt-windows.ps1. Mismo protocolo: órdenes por stdin y
// resultados por stdout (JSON por línea). LEMO_INPUT_HOST=ps fuerza PowerShell.

import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { WindowsListenResult } from "../../shared/types";

const READY_TIMEOUT_MS = 15_000;
const KILL_DELAY_MS = 1_000;

const NOT_WINDOWS_MESSAGE = "El reconocimiento de voz de Windows solo está disponible en Windows.";
const PRIVACY_MESSAGE =
  'Para usar el reconocimiento de Windows activa "Reconocimiento de voz en línea" en Configuración → Privacidad y seguridad → Voz.';
const UNAVAILABLE_MESSAGE =
  "Windows no tiene un reconocedor de voz en español disponible. Instala el idioma español en Configuración → Hora e idioma → Voz.";
const CRASHED_MESSAGE = "El reconocedor de voz de Windows se cerró inesperadamente.";
const BUSY_MESSAGE = "Ya estoy escuchando.";
const SERVICE_MESSAGE =
  "El servicio de dictado en línea de Windows no respondió (falla en algunas versiones de Windows aunque el micrófono funcione). Usa «Whisper en tu equipo» en Ajustes → Voz.";
/** Estados de WinRT que indican que falló el servicio en línea de Microsoft, no el micrófono. */
const SERVICE_FAILURES = new Set(["Unknown", "UserCanceled", "NetworkFailure"]);

/** Mensajes que el auxiliar envía por stdout. */
type HelperMessage =
  | { type: "ready"; language?: string }
  | { type: "fatal"; code?: string; message?: string }
  | { type: "result"; status?: string; text?: string; message?: string; reason?: string };

/** Resultado del arranque: listo (con el idioma) o un fallo ya explicado para la interfaz. */
type ReadyOutcome = { ok: true } | { ok: false; failure: WindowsListenResult };

function helperCommand(): { file: string; args: string[] } {
  const exe = app.isPackaged
    ? path.join(process.resourcesPath, "lemo-input.exe")
    : path.join(app.getAppPath(), "native", "input-host", "target", "release", "lemo-input.exe");
  if (process.env.LEMO_INPUT_HOST !== "ps" && existsSync(exe)) return { file: exe, args: ["--stt"] };
  const script = app.isPackaged
    ? path.join(process.resourcesPath, "stt-windows.ps1")
    : path.join(app.getAppPath(), "resources", "stt-windows.ps1");
  return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script] };
}

/** Un proceso auxiliar: se arranca una vez y sirve para varias escuchas. */
class Helper {
  alive = true;
  private readonly proc: ChildProcessWithoutNullStreams;
  private buffer = "";
  private readyDone = false;
  private readyResolve!: (outcome: ReadyOutcome) => void;
  readonly readyPromise: Promise<ReadyOutcome>;
  private pending: ((result: WindowsListenResult) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;

  constructor(command: { file: string; args: string[] }) {
    this.readyPromise = new Promise<ReadyOutcome>((resolve) => {
      this.readyResolve = resolve;
    });
    this.proc = spawn(command.file, command.args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => this.onData(chunk));
    // stderr solo se vacía para que el proceso no se bloquee; su contenido no se registra.
    this.proc.stderr.on("data", () => undefined);
    this.proc.stdin.on("error", () => undefined);
    this.proc.on("error", () => this.die());
    this.proc.on("exit", () => this.die());

    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.readyDone) return;
      this.kill();
      this.finishReady({
        ok: false,
        failure: { status: "unavailable", text: "", message: "El reconocedor de voz de Windows tardó demasiado en arrancar." },
      });
    }, READY_TIMEOUT_MS);
  }

  /** Espera a que el auxiliar esté listo (o falle). */
  ready(): Promise<ReadyOutcome> {
    return this.readyPromise;
  }

  /** Pide una frase. Solo una escucha a la vez (el llamador lo garantiza). */
  listen(): Promise<WindowsListenResult> {
    return new Promise<WindowsListenResult>((resolve) => {
      if (!this.alive) {
        resolve({ status: "error", text: "", message: CRASHED_MESSAGE });
        return;
      }
      this.pending = resolve;
      this.proc.stdin.write("listen\n");
    });
  }

  /** Corta la escucha en curso: el resultado llega como "cancelled". */
  stop(): void {
    if (this.alive && this.pending) this.proc.stdin.write("stop\n");
  }

  /** Pide salir y, si no sale, lo mata. */
  dispose(): void {
    if (!this.alive) return;
    this.proc.stdin.write("quit\n");
    const timer = setTimeout(() => this.kill(), KILL_DELAY_MS);
    timer.unref();
  }

  private kill(): void {
    try {
      this.proc.kill();
    } catch {
      // Ya terminado.
    }
  }

  private finishReady(outcome: ReadyOutcome): void {
    if (this.readyDone) return;
    this.readyDone = true;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.readyResolve(outcome);
  }

  private die(): void {
    if (!this.alive) return;
    this.alive = false;
    this.finishReady({
      ok: false,
      failure: { status: "error", text: "", message: CRASHED_MESSAGE },
    });
    const pending = this.pending;
    this.pending = null;
    pending?.({ status: "error", text: "", message: CRASHED_MESSAGE });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl).replace(/^\uFEFF/, "").trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line !== "") this.onLine(line);
      nl = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let msg: HelperMessage;
    try {
      msg = JSON.parse(line) as HelperMessage;
    } catch {
      return; // Ruido que no es JSON: se ignora.
    }
    if (msg.type === "ready") {
      if (msg.language !== undefined && !msg.language.startsWith("es")) {
        this.finishReady({ ok: false, failure: { status: "unavailable", text: "", message: UNAVAILABLE_MESSAGE } });
        this.kill();
        return;
      }
      this.finishReady({ ok: true });
    } else if (msg.type === "fatal") {
      const failure =
        msg.code === "privacy"
          ? { status: "privacy" as const, text: "", message: PRIVACY_MESSAGE }
          : msg.code === "unavailable"
            ? { status: "unavailable" as const, text: "", message: UNAVAILABLE_MESSAGE }
            : { status: "error" as const, text: "", message: safeMessage(msg.message) };
      this.finishReady({ ok: false, failure });
    } else if (msg.type === "result") {
      const pending = this.pending;
      this.pending = null;
      pending?.(toListenResult(msg));
    }
  }
}

function safeMessage(message: string | undefined): string {
  return message && message.trim() !== "" ? message : "No pude escuchar con el reconocedor de Windows.";
}

function toListenResult(msg: { status?: string; text?: string; message?: string; reason?: string }): WindowsListenResult {
  switch (msg.status) {
    case "ok": {
      const text = typeof msg.text === "string" ? msg.text.trim() : "";
      return text === "" ? { status: "silence", text: "" } : { status: "ok", text };
    }
    case "silence":
      return { status: "silence", text: "" };
    case "cancelled":
      return { status: "cancelled", text: "" };
    case "privacy":
      return { status: "privacy", text: "", message: PRIVACY_MESSAGE };
    default:
      if (msg.reason !== undefined && SERVICE_FAILURES.has(msg.reason)) {
        return { status: "error", text: "", message: SERVICE_MESSAGE };
      }
      return { status: "error", text: "", message: safeMessage(msg.message) };
  }
}

export class WindowsSpeech {
  private helper: Helper | null = null;
  private busy = false;
  private stopping = false;
  private stopTimer?: NodeJS.Timeout;

  /** Escucha una frase. No arranca el auxiliar hasta que se pide (y nunca fuera de Windows). */
  async listen(): Promise<WindowsListenResult> {
    if (process.platform !== "win32") {
      return { status: "unavailable", text: "", message: NOT_WINDOWS_MESSAGE };
    }
    if (this.busy) return { status: "error", text: "", message: BUSY_MESSAGE };
    this.busy = true;
    this.stopping = false;
    try {
      if (!this.helper || !this.helper.alive) this.helper = new Helper(helperCommand());
      const helper = this.helper;
      const outcome = await helper.ready();
      if (!outcome.ok) {
        // Un arranque fallido no se reutiliza: la siguiente escucha vuelve a intentarlo.
        this.helper = null;
        helper.dispose();
        return outcome.failure;
      }
      if (this.stopping) return { status: "cancelled", text: "" };
      return await helper.listen();
    } catch {
      return { status: "error", text: "", message: "No pude iniciar el reconocedor de voz de Windows." };
    } finally {
      clearTimeout(this.stopTimer);
      this.busy = false;
    }
  }

  /** Corta la escucha en curso (listen resuelve con "cancelled"). */
  stop(): void {
    if (!this.busy || this.stopping) return;
    this.stopping = true;
    this.helper?.stop();
    this.stopTimer = setTimeout(() => this.dispose(), 3000);
  }

  /** Cierra el auxiliar al salir de Lemo. */
  dispose(): void {
    this.helper?.dispose();
    this.helper = null;
  }
}
