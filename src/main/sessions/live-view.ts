// Lo que se está viendo de una conversación que trabaja y que aún no está guardado (la respuesta a medias, en qué va,
// sus subagentes…), para enseñarlo igual al ponerla delante. En el PC pueden trabajar varias a la vez y la ventana
// solo recibe los eventos de una.
import type { AssistantEvent, LiveSession } from "../../shared/types";

type Of<T extends AssistantEvent["type"]> = Extract<AssistantEvent, { type: T }>;

export class LiveView {
  private state?: Of<"state">;
  private usage?: Of<"context_usage">;
  private target?: Of<"screen_target">;
  private status?: Of<"action" | "progress">;
  private plan?: Of<"notice">;
  private shot?: Of<"remote_screen">;
  /** En un grupo, quién habla. */
  private speaker?: Of<"speaker">;
  private readonly subagents = new Map<string, Of<"subagents">>();
  private text = "";
  /** Lo que escribió el usuario mientras trabaja y Lemo no ha leído. */
  private readonly queued = new Map<string, string>();

  queue(id: string, text: string): void {
    this.queued.set(id, text);
  }

  observe(e: AssistantEvent): void {
    switch (e.type) {
      case "state":
        this.state = e;
        if (e.state === "idle" || e.state === "error") this.done();
        break;
      case "context_usage":
        this.usage = e;
        break;
      case "screen_target":
        this.target = e;
        break;
      case "action":
      case "progress":
        this.status = e;
        break;
      case "notice":
        if (/^Plan · \d/.test(e.text)) this.plan = e;
        break;
      case "remote_screen":
        this.shot = e;
        break;
      case "subagents":
        this.subagents.set(e.id, e);
        break;
      case "text_delta":
        this.text += e.text;
        break;
      case "message_part":
        this.text = "";
        break;
      case "speaker":
        this.done();
        this.speaker = e;
        break;
      case "message_done":
        this.done();
        break;
      case "interjection_read":
      case "interjection_dropped":
        for (const id of e.ids) this.queued.delete(id);
        break;
      case "conversation_reset":
        this.clear();
        break;
      default:
        break;
    }
  }

  private done(): void {
    this.text = "";
    this.status = this.plan = this.shot = this.speaker = undefined;
    this.subagents.clear();
  }

  /** Se abrió otra conversación en su lugar. */
  clear(): void {
    this.done();
    this.state = this.usage = this.target = undefined;
    this.queued.clear();
  }

  snapshot(): LiveSession {
    return {
      events: [
        this.usage, this.target, this.speaker, this.state, this.plan, ...this.subagents.values(), this.shot, this.status,
        this.text ? { type: "text_delta" as const, text: this.text } : undefined,
      ].filter((e) => e !== undefined),
      queued: [...this.queued].map(([id, text]) => ({ id, text })),
    };
  }
}
