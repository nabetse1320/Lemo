// Cómo va un trabajo que se hace en otra conversación (un encargo, algo que un bot hace para otro), para su tarjeta.
import type { AssistantEvent, SharedFile } from "../../shared/types";

/** Cada cuánto, como mucho, se dice qué está haciendo. */
export const LABEL_EVERY_MS = 1_000;
const MAX_FILES = 10;
const STARTING = "Empezando";

export const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

/** Solo importa mientras trabaja: no se guarda. */
export class Progress {
  /** Lo que compartió en el chat. */
  readonly files: SharedFile[] = [];
  private step = "";
  private stopped = false;
  private readonly asking = new Set<string>();

  constructor(private label = STARTING) {}

  get stopping(): boolean {
    return this.stopped;
  }

  get asks(): boolean {
    return this.asking.size > 0;
  }

  stop(): void {
    this.stopped = true;
    this.label = "Deteniendo";
  }

  /** true si cambió lo que se enseña. */
  observe(e: AssistantEvent): boolean {
    if (this.stopped) return false;
    if (e.type === "file_shared") {
      if (this.files.length < MAX_FILES) this.files.push(e.file);
      return false;
    }
    const plan = e.type === "notice" ? /^Plan · (\d{1,2})\/(\d{1,2})\n/.exec(e.text) : undefined;
    if (plan) this.step = `Paso ${Math.min(Number(plan[1]) + 1, Number(plan[2]))} de ${plan[2]}`;
    else if (e.type === "action") this.label = clip(e.label.replace(/\s+/g, " "), 80);
    else return false;
    return true;
  }

  /** Pidió un permiso o un dato (`on`), o ya lo tiene. true si cambió algo. */
  ask(request: string, on: boolean): boolean {
    if (this.asking.has(request) === on) return false;
    if (on) this.asking.add(request);
    else this.asking.delete(request);
    return true;
  }

  get text(): string {
    if (this.stopped) return this.label;
    return this.asks ? "Espera tu respuesta" : [this.step, this.step && this.label === STARTING ? "" : this.label].filter(Boolean).join(" · ");
  }
}
