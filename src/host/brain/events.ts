// Flujo de eventos del cerebro del host: búfer en memoria con reenvío tras reconectar (SSE).
import { randomBytes } from "node:crypto";
import { AGENT_EVENT_BUFFER, type AgentEnvelope, type AgentHostEvent } from "../../shared/host-protocol";
import type { AssistantEvent } from "../../shared/types";
import type { AgentEventHub, AgentSubscription } from "./types";

/** Lo que se publica: eventos del asistente y los propios del host. */
export type AgentEventPayload = AssistantEvent | AgentHostEvent;

export class AgentEvents implements AgentEventHub {
  /** Id aleatorio del arranque: si cambia, el cliente recarga el estado. */
  readonly epoch: string = randomBytes(9).toString("base64url");
  private seq = 0;
  /** Último seq que salió del búfer por su tamaño (no cuentan los sustituidos por otro más nuevo). */
  private evictedSeq = 0;
  private buffer: AgentEnvelope[] = [];
  private readonly listeners = new Set<(e: AgentEnvelope) => void>();
  /** Entregas pendientes: quien recibe un evento puede publicar otro, y todos deben verlos en su orden. */
  private readonly outbox: Array<{ envelope: AgentEnvelope; to: Array<(e: AgentEnvelope) => void> }> = [];
  private delivering = false;

  /** Publica un evento de una conversación ("" para los globales). Nunca lanza. */
  publish(sessionId: string, event: AgentEventPayload): void {
    this.seq += 1;
    const envelope: AgentEnvelope = {
      seq: this.seq,
      epoch: this.epoch,
      sessionId,
      at: Date.now(),
      event: event as AgentEnvelope["event"],
    };
    // De cada conversación, solo la última captura de la pantalla del host y la última lista de encargos.
    if ((event.type === "remote_screen" || event.type === "errands") && sessionId !== "") {
      this.buffer = this.buffer.filter((e) => !(e.sessionId === sessionId && e.event.type === event.type));
    }
    this.buffer.push(envelope);
    while (this.buffer.length > AGENT_EVENT_BUFFER) {
      const old = this.buffer.shift();
      if (old) this.evictedSeq = Math.max(this.evictedSeq, old.seq);
    }
    this.outbox.push({ envelope, to: [...this.listeners] });
    if (this.delivering) return;
    this.delivering = true;
    for (let next = this.outbox.shift(); next; next = this.outbox.shift()) {
      for (const listener of next.to) {
        if (!this.listeners.has(listener)) continue;
        try {
          listener(next.envelope);
        } catch {
          // Un cliente que falla no debe romper el flujo de los demás.
        }
      }
    }
    this.delivering = false;
  }

  subscribe(
    after: number | undefined,
    epoch: string | undefined,
    listener: (e: AgentEnvelope) => void,
  ): AgentSubscription {
    let replay: AgentEnvelope[];
    if (epoch !== undefined && epoch !== this.epoch) {
      replay = [this.resync()];
    } else if (after === undefined) {
      replay = [];
    } else if (epoch === undefined || after > this.seq || after < this.evictedSeq) {
      // El cliente pidió eventos que ya no existen (o nunca existieron): que recargue el estado.
      replay = [this.resync()];
    } else {
      replay = this.buffer.filter((e) => e.seq > after);
    }
    this.listeners.add(listener);
    return {
      replay,
      close: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /** Eventos que quedan en el búfer (para pruebas y diagnóstico). */
  size(): number {
    return this.buffer.length;
  }

  private resync(): AgentEnvelope {
    return {
      seq: this.seq,
      epoch: this.epoch,
      sessionId: "",
      at: Date.now(),
      event: { type: "resync" },
    };
  }
}
