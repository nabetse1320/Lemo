// Ayudante nativo que avisa de sucesos de Windows (scripts/pc-events.cs). Solo corre si alguna regla lo necesita.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

export interface PcWatch { notify: boolean; programs: boolean; power: boolean }
export type PcEvent =
  | { type: "notification"; app: string; id: string }
  | { type: "program"; name: string; change: "opened" | "closed" }
  | { type: "power"; percent: number; plugged: boolean }
  | { type: "access"; status: string };

const RETRY_MS = 5000;
const unpack = (text = "-") => text === "-" ? "" : Buffer.from(text, "base64").toString("utf8");

export function parsePcEvent(line: string): PcEvent | undefined {
  const [kind, a, b] = line.trim().split(" ");
  switch (kind) {
    case "NOTIFY": return { type: "notification", app: unpack(a), id: unpack(b) };
    case "OPENED": return { type: "program", name: unpack(a), change: "opened" };
    case "CLOSED": return { type: "program", name: unpack(a), change: "closed" };
    case "POWER": return { type: "power", percent: Number(a), plugged: b === "1" };
    case "ACCESS": return { type: "access", status: a ?? "" };
    default: return undefined;
  }
}

export class PcEvents {
  private child?: ChildProcessWithoutNullStreams;
  private want: PcWatch = { notify: false, programs: false, power: false };
  private retry?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly on: (event: PcEvent) => void,
    private readonly executable = path.join(__dirname, "pc-events.exe"), private readonly args: string[] = []) {}

  watch(want: PcWatch): void {
    this.want = want;
    if (want.notify || want.programs || want.power) this.start();
    else this.stop();
  }

  media(key: string): boolean {
    this.start();
    return this.child?.stdin.write(`MEDIA ${key}\n`) !== undefined;
  }

  close(): void {
    this.closed = true;
    this.stop();
  }

  private stop(): void {
    clearTimeout(this.retry);
    const child = this.child;
    this.child = undefined;
    child?.stdin.end(); // Termina solo al cerrarse su entrada.
  }

  private start(): void {
    if (this.closed) return;
    if (!this.child) {
      const child = spawn(this.executable, this.args, { windowsHide: true, stdio: "pipe" });
      this.child = child;
      child.stderr.resume();
      const failed = () => {
        if (this.child !== child) return;
        this.child = undefined;
        clearTimeout(this.retry);
        this.retry = setTimeout(() => this.watch(this.want), RETRY_MS);
      };
      child.once("error", failed);
      child.once("close", failed);
      child.stdin.on("error", failed);
      createInterface({ input: child.stdout }).on("line", line => {
        const event = this.child === child ? parsePcEvent(line) : undefined;
        if (event) this.on(event);
      });
    }
    for (const [name, on] of [["NOTIFY", this.want.notify], ["PROGRAMS", this.want.programs], ["POWER", this.want.power]] as const) {
      this.child.stdin.write(`WATCH ${name} ${on ? 1 : 0}\n`);
    }
  }
}
