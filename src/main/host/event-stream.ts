// Piezas puras del flujo de eventos del cerebro del host (sin Electron): parser SSE, cursor de sobres,
// deduplicación, antigüedad y reintentos. Las usan client.ts (streamAgentEvents) y host-alerts.ts; las
// prueba scripts/test-host-alerts.ts.
import type { AgentEnvelope } from "../../shared/host-protocol";

/** Bloque SSE completo: `event` e `id` si vienen, y `data` (líneas data unidas con saltos de línea). */
export interface SseBlock {
  event?: string;
  id?: string;
  data: string;
}

/** Tope de una línea sin salto de línea: protege la memoria si el host envía basura. */
const MAX_SSE_LINE_CHARS = 2 * 1024 * 1024;

/** Interpreta text/event-stream trozo a trozo. Ignora los comentarios (": ping") y los bloques sin data. */
export class SseParser {
  private pending = "";
  private event: string | undefined;
  private id: string | undefined;
  private data: string[] = [];

  /** Añade texto del flujo y devuelve los bloques que quedaron completos. Lanza Error si una línea es demasiado larga. */
  push(text: string): SseBlock[] {
    this.pending += text;
    const blocks: SseBlock[] = [];
    let start = 0;
    let end = this.pending.indexOf("\n", start);
    while (end !== -1) {
      let line = this.pending.slice(start, end);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.line(line, blocks);
      start = end + 1;
      end = this.pending.indexOf("\n", start);
    }
    this.pending = this.pending.slice(start);
    if (this.pending.length > MAX_SSE_LINE_CHARS) throw new Error("Línea SSE demasiado larga.");
    return blocks;
  }

  private line(line: string, blocks: SseBlock[]): void {
    if (line === "") {
      if (this.data.length > 0) blocks.push({ event: this.event, id: this.id, data: this.data.join("\n") });
      this.event = undefined;
      this.id = undefined;
      this.data = [];
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.data.push(value);
    else if (field === "event") this.event = value;
    else if (field === "id") this.id = value;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sobre AgentEnvelope a partir del campo data de un bloque SSE. undefined si no tiene la forma esperada. */
export function parseAgentEnvelope(data: string): AgentEnvelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { seq, epoch, sessionId, at, event } = value;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) return undefined;
  if (typeof epoch !== "string" || typeof sessionId !== "string" || typeof at !== "number") return undefined;
  if (!isRecord(event) || typeof event.type !== "string") return undefined;
  return { seq, epoch, sessionId, at, event: event as AgentEnvelope["event"] };
}

export type EnvelopeVerdict = "fresh" | "duplicate" | "epoch";

/**
 * Último seq y epoch aceptados del flujo de un host. Decide si un sobre es nuevo, repetido o de otro
 * arranque del host (en ese caso el host manda un resync y el cursor empieza de nuevo).
 */
export class EnvelopeCursor {
  private seq = 0;
  private epoch: string | undefined;

  accept(envelope: Pick<AgentEnvelope, "seq" | "epoch">): EnvelopeVerdict {
    if (this.epoch === undefined) {
      this.epoch = envelope.epoch;
      this.seq = envelope.seq;
      return "fresh";
    }
    if (envelope.epoch !== this.epoch) {
      this.epoch = envelope.epoch;
      this.seq = envelope.seq;
      return "epoch";
    }
    if (envelope.seq <= this.seq) return "duplicate";
    this.seq = envelope.seq;
    return "fresh";
  }

  /**
   * Parámetros para reconectar. after va siempre con epoch (sin epoch el host responde resync). Sin
   * ningún sobre aceptado todavía, vacío: el host envía solo lo nuevo.
   */
  query(): { after?: number; epoch?: string } {
    if (this.epoch === undefined) return {};
    return { after: this.seq, epoch: this.epoch };
  }

  reset(): void {
    this.seq = 0;
    this.epoch = undefined;
  }
}

/** Conjunto acotado de ids recientes: al pasar de max se olvida el más antiguo. */
export class RecentIds {
  private readonly ids = new Set<string>();

  constructor(private readonly max: number) {}

  /** true si era nuevo (y queda recordado); false si ya estaba. */
  add(id: string): boolean {
    if (this.ids.has(id)) return false;
    this.ids.add(id);
    if (this.ids.size > this.max) {
      const oldest = this.ids.values().next();
      if (!oldest.done) this.ids.delete(oldest.value);
    }
    return true;
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  get size(): number {
    return this.ids.size;
  }
}

/** Un evento es viejo si su marca (reloj del host) está más de maxAgeMs antes de `hostNow`. */
export function isOlderThan(at: number, hostNow: number, maxAgeMs: number): boolean {
  return hostNow - at > maxAgeMs;
}

export const RETRY_MIN_MS = 2_000;
export const RETRY_MAX_MS = 60_000;

/** Espera del siguiente reintento: el doble de la anterior, sin pasar de RETRY_MAX_MS. */
export function nextRetryDelay(currentMs: number): number {
  return Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, currentMs * 2));
}

/** Hora del host según la cabecera Date (ms), o undefined si no es válida. Tiene precisión de segundos. */
export function parseHttpDate(value: string | string[] | undefined): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Texto para un aviso: sin espacios sobrantes y con tope de caracteres (acaba en «…» si se corta). */
export function clipText(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}
