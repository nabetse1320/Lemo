// Elige el motor (Claude, OpenAI Responses o Chat Completions) según el proveedor activo y lo reinicia al cambiar de proveedor, modelo o visión.

import { getProvider, type AssistantEvent, type ProviderId } from "../../shared/types";
import { Assistant } from "../agent/assistant";
import { ChatAssistant } from "./openai-chat";
import { ResponsesAssistant } from "./openai-responses";
import type { EngineDeps, IAssistant } from "./types";

interface ActiveEngine {
  engine: IAssistant;
  provider: ProviderId;
  model: string;
  vision: boolean;
}

function isResponsesProvider(p: ProviderId): p is "openai" | "chatgpt" {
  return p === "openai" || p === "chatgpt";
}

export class AssistantRouter implements IAssistant {
  private active: ActiveEngine | null = null;

  constructor(private readonly deps: EngineDeps) {}

  get busy(): boolean {
    return this.active?.engine.busy ?? false;
  }

  /** Nunca lanza: los problemas se notifican como evento de error. */
  async send(text: string): Promise<void> {
    try {
      const settings = this.deps.getSettings();
      const provider = settings.provider;
      const config = settings.providers[provider];
      const model = config.model;
      const vision = config.vision;

      const current = this.active;
      if (!current || current.provider !== provider || current.model !== model || current.vision !== vision) {
        this.switchEngine(provider, model, vision);
      }
      await this.active?.engine.send(text);
    } catch (err) {
      this.deps.emit({ type: "error", message: err instanceof Error ? err.message : "Error inesperado." });
      this.deps.emit({ type: "message_done", text: "" });
      this.deps.emit({ type: "state", state: "idle" });
    }
  }

  stop(): void {
    this.active?.engine.stop();
  }

  reset(reason = "Conversación reiniciada."): void {
    if (this.active) this.active.engine.reset(reason);
    else this.deps.emit({ type: "conversation_reset", reason });
  }

  // ---------------------------------------------------------------------------

  /**
   * Sustituye el motor activo. El anterior se reinicia en silencio: sus eventos se descartan
   * porque `this.active` ya no apunta a él. Solo se avisa al usuario con un único conversation_reset.
   */
  private switchEngine(provider: ProviderId, model: string, vision: boolean): void {
    const previous = this.active;
    this.active = null;
    if (previous) previous.engine.reset();

    this.active = { engine: this.createEngine(provider), provider, model, vision };

    if (previous) {
      const label = getProvider(provider).label;
      this.deps.emit({
        type: "conversation_reset",
        reason: `Ahora hablas con ${label}${model ? " · " + model : ""}.`,
      });
    }
  }

  private createEngine(provider: ProviderId): IAssistant {
    const holder: { engine: IAssistant | null } = { engine: null };
    // Los eventos del motor solo llegan a la UI mientras sea el motor activo.
    const deps: EngineDeps = {
      ...this.deps,
      emit: (e: AssistantEvent) => {
        if (holder.engine !== null && this.active?.engine === holder.engine) this.deps.emit(e);
      },
    };

    const engineKind = getProvider(provider).engine;
    let engine: IAssistant;
    switch (engineKind) {
      case "anthropic":
        engine = new Assistant(deps);
        break;
      case "responses":
        if (!isResponsesProvider(provider)) throw new Error("Proveedor no compatible con la API de Responses.");
        engine = new ResponsesAssistant(deps, provider);
        break;
      case "chat":
        engine = new ChatAssistant(deps, provider);
        break;
    }
    holder.engine = engine;
    return engine;
  }
}
