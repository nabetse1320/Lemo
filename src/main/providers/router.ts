// Elige el motor (Claude, OpenAI Responses o Chat Completions) según el proveedor activo y lo reinicia al cambiar de proveedor, modelo o visión.

import { getProvider, type AssistantEvent, type ProviderId, type SessionTurn } from "../../shared/types";
import { RecoveryRun, type RecoverySlot, type Recovery } from "../agent/recovery";
import { compatibleBackups, exhaustedQuota, TurnProgress } from "./quota";
import { excludesLearning } from "../skill-learning";
import { Subagents } from "../agent/subagents";
import { Assistant } from "../agent/assistant";
import { ChatAssistant } from "./openai-chat";
import { ResponsesAssistant } from "./openai-responses";
import type { EngineDeps, IAssistant } from "./types";
import type { EngineAttachment } from "./attachments";
import { MAIN_CONTEXT_LIMIT } from "../../shared/main-thread";
import { joinInterjections, type Interjection } from "./interject";

interface ActiveEngine {
  engine: IAssistant;
  provider: ProviderId;
  model: string;
  vision: boolean;
  /** Conversación a la que pertenece su historial y cuántos turnos tenía al terminar el último envío. */
  session?: string;
  turns?: number;
}

/** Motores de conversaciones recientes que se dejaron (ver park). */
const PARKED_MAX = 3;
const PARKED_TTL_MS = 30 * 60_000;

export interface RouterOptions {
  recovery?:()=>RecoverySlot|undefined;
  /** Mensajes de la conversación en curso, para sembrar un motor nuevo al cambiar de proveedor o modelo. */
  getTranscript?: () => SessionTurn[];
  /** Mensajes con los que se compara un motor apartado, si no son todos los de getTranscript. */
  turnCount?: () => number | undefined;
  /** Un motor acaba de recibir getTranscript(). */
  seeded?: () => void;
  /** Conversación principal (ver EngineDeps.news y longThread). */
  news?: () => SessionTurn[];
  longThread?: () => boolean;
  /** Quien escribe el diario de la principal: espera a que no haya nada en curso y lo deja si llega algo. */
  diary?: Pick<import("../sessions/diary").DiaryKeeper, "start" | "cancel">;
  /** Id de la conversación abierta (null si aún no se ha guardado). */
  sessionId?: () => string | null;
}

function isResponsesProvider(p: ProviderId): p is "openai" | "chatgpt" {
  return p === "openai" || p === "chatgpt";
}

export class AssistantRouter implements IAssistant {
  private active: ActiveEngine | null = null;
  /** Historial pedido antes de que exista ningún motor; se aplica al primero que se cree. */
  private pendingSeed: (() => SessionTurn[]) | null = null;
  /** Mensajes escritos mientras se trabaja, a la espera de que el motor los recoja (ver interject.ts). */
  private queue: Interjection[] = [];
  private skillOptOut = new AbortController();
  /** true durante send(), también entre una petición y la siguiente con lo que quedó en cola. */
  private running = false;
  private progress?:TurnProgress;
  private backup?:ProviderId;
  private next?:ProviderId;
  private tried = new Set<ProviderId>();
  private cancelled = false;
  /**
   * Al salir de una conversación su motor se aparta tal cual (con herramientas y capturas) en vez de
   * reiniciarse. Si se vuelve pronto, se retoma sin reconstruir el historial desde el texto guardado:
   * el modelo recuerda lo que hizo y el proveedor puede servir el mismo prefijo desde su caché.
   */
  private parked = new Map<string, { active: ActiveEngine; at: number }>();

  constructor(
    private readonly deps: EngineDeps,
    private readonly options: RouterOptions = {},
  ) {}

  get busy(): boolean {
    return this.running || (this.active?.engine.busy ?? false);
  }

  /**
   * Mensaje del usuario mientras se trabaja: queda en cola y el motor lo recoge en su siguiente paso
   * (o, si termina antes, va como petición nueva al acabar). false si no hay nada en curso: envíalo con send().
   */
  interject(item: Interjection): boolean {
    if (!this.busy) return false;
    if (excludesLearning(item.text)) this.skillOptOut.abort();
    this.progress?.recovery?.finish(); // A queued change supersedes the saved intent immediately.
    this.queue.push(item);
    return true;
  }

  /** Nunca lanza: los problemas se notifican como evento de error. */
  async send(text: string, attachments?: readonly EngineAttachment[], restored?:Recovery): Promise<void> {
    // Ya hay una en curso: el motor responde que está ocupado (y no se toca `running` de la otra).
    if (this.running) {
      this.deps.emit({type:"error",message:"Hay una tarea en curso. Espera a que termine o pulsa detener."});
      return;
    }
    this.running = true;
    this.cancelled = false;
    this.options.diary?.cancel();
    try {
      await this.sendOnce(text, attachments,restored);
      // Lo que se escribió mientras el modelo daba su última respuesta va como petición nueva.
      while (this.queue.length > 0) {
        const items = this.take();
        const joined = joinInterjections(items);
        await this.sendOnce(joined.text, joined.attachments);
      }
    } finally {
      this.running = false;
      this.tagActive();
      const engine = this.active?.engine;
      if (engine && this.options.longThread?.()) this.options.diary?.start((...query) => engine.ask(...query));
    }
  }

  /** Apunta a qué conversación (y con cuántos turnos) corresponde el historial del motor activo. */
  private tagActive(): void {
    const active = this.active;
    const id = this.options.sessionId?.();
    if (!active || !id || active.engine.busy) return;
    active.session = id;
    active.turns = this.turnCount();
  }

  private turnCount(): number | undefined {
    return this.options.turnCount?.() ?? this.options.getTranscript?.().length;
  }

  /** Aparta el motor de una conversación que se deja; si no se puede retomar, se reinicia. */
  private park(entry: ActiveEngine): void {
    const id = entry.session;
    if (!id || entry.turns === undefined || entry.engine.busy) {
      entry.engine.reset();
      return;
    }
    this.dropParked(id);
    this.parked.set(id, { active: entry, at: Date.now() });
    const now = Date.now();
    for (const [key, p] of this.parked) {
      if (this.parked.size > PARKED_MAX || now - p.at > PARKED_TTL_MS) this.dropParked(key);
    }
  }

  private dropParked(id: string): void {
    const p = this.parked.get(id);
    if (!p) return;
    this.parked.delete(id);
    p.active.engine.reset();
  }

  /** Olvida los motores apartados (de una conversación borrada o de todas). */
  forgetParked(id?: string): void {
    if (id !== undefined) this.dropParked(id);
    else for (const key of [...this.parked.keys()]) this.dropParked(key);
  }

  /**
   * Retoma el motor apartado de la conversación abierta si sigue igual: mismo proveedor, modelo y
   * visión, no ha caducado y la conversación guardada no cambió (mismo número de turnos).
   */
  private unpark(provider: ProviderId, model: string, vision: boolean): ActiveEngine | undefined {
    const id = this.options.sessionId?.();
    const p = id ? this.parked.get(id) : undefined;
    if (!id || !p) return undefined;
    this.parked.delete(id);
    const a = p.active;
    const fresh = Date.now() - p.at <= PARKED_TTL_MS;
    if (fresh && a.provider === provider && a.model === model && a.vision === vision
      && a.turns === this.turnCount()) return a;
    a.engine.reset();
    return undefined;
  }

  /** Saca la cola y avisa de que esos mensajes ya le llegan al modelo. */
  private take(): Interjection[] {
    const items = this.queue;
    this.queue = [];
    if (items.length > 0) {
      if (this.progress) {
        for (const item of items) this.progress.lessons?.correction(item.text);
        this.progress.corrections.push(...items.map(i=>i.text));
        this.progress.files.push(...items.flatMap(i=>i.attachments));
      }
      this.deps.emit({ type: "interjection_read", ids: items.map((i) => i.id), text: joinInterjections(items).record });
    }
    return items;
  }

  /** Descarta la cola (al detener o reiniciar) y avisa a la UI. */
  private dropQueue(): void {
    const items = this.queue;
    this.queue = [];
    if (items.length > 0) this.deps.emit({ type: "interjection_dropped", ids: items.map((i) => i.id) });
  }

  private chosenBackup() { return this.next; }

  private async sendOnce(text: string, attachments?: readonly EngineAttachment[], restored?:Recovery): Promise<void> {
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
      if (!this.active?.engine.busy) this.skillOptOut = new AbortController();
      if (this.active?.engine.busy) {
        await this.active.engine.send(text,attachments);
        return;
      }
      this.tried = new Set([provider]);
      const slot = this.options.recovery?.();
      if (slot && !restored) slot.store.clear(slot.id);
      if (restored && (!slot || slot.id!==restored.id || slot.at!==restored.at)) return;
      this.progress = new TurnProgress();
      if (slot && settings.saveHistory && !attachments?.length && !this.queue.length) {
        this.progress.recovery = new RecoveryRun(slot,settings,text,restored);
        if (restored) this.deps.emit({type:"notice",text:"Recuperé una tarea interrumpida. Voy a revisar el estado antes de continuar."});
      }
      if (this.progress) this.progress.files = [...attachments ?? []];
      try {
        for (;;) {
          this.next = undefined;
          const active = this.active;
          await active?.engine.send(text,this.progress?.inputs ?? attachments);
          const target = this.chosenBackup();
          if (!target || !this.progress || this.cancelled || active !== this.active) break;
          const live = this.deps.getSettings();
          if (this.queue.length) {
            this.take();
            this.progress.work?.redirect();
          }
          this.progress.transfer();
          if (live.provider !== provider || !compatibleBackups(live,this.deps,this.tried,this.progress.inputs,this.progress.visual).includes(target)) {
            this.deps.emit({type:"error",message:"La configuración de respaldo cambió. Se detuvo la transferencia."});
            this.deps.emit({type:"message_done",text:this.progress.parts.join("\n\n"),rest:""});
            this.deps.emit({type:"state",state:"idle"});
            break;
          }
          this.tried.add(target);
          this.backup = target;
          this.next = undefined;
          const cfg = live.providers[target];
          this.deps.emit({type:"notice",text:"Cuota agotada en " + getProvider(active!.provider).label +
            ". Continúo esta tarea con " + getProvider(target).label + " · " + cfg.model + "."});
          this.switchEngine(target,cfg.model,cfg.vision,true);
        }
        const p=this.progress;
        if (p?.lessons && !this.cancelled && !this.skillOptOut.signal.aborted && p.answered && !p.failed) {
          const verified=!!p.work && p.work.canLearn;
          await this.deps.skills?.saveLessons?.(p.lessons.changes(verified),this.skillOptOut.signal).catch(()=>{
            this.deps.emit({type:"notice",text:"No pude guardar el aprendizaje local de esta tarea."});
          });
        }
      } finally {
        this.next = undefined;
        this.backup = undefined;
        this.progress?.recovery?.finish(this.progress.disconnected);
        this.progress = undefined;
      }
    } catch (err) {
      this.deps.emit({ type: "error", message: err instanceof Error ? err.message : "Error inesperado." });
      this.deps.emit({ type: "message_done", text: "" });
      this.deps.emit({ type: "state", state: "idle" });
    }
  }

  /** Consulta suelta al motor de la conversación. */
  ask(...query: Parameters<IAssistant["ask"]>): Promise<string> {
    if (!this.active) return Promise.reject(new Error("Aún no hay ningún modelo en uso."));
    return this.active.engine.ask(...query);
  }

  stop(preserve=false): void {
    this.progress?.recovery?.finish(preserve);
    this.cancelled = true;
    this.next = undefined;
    this.dropQueue();
    this.active?.engine.stop();
  }

  reset(reason = "Conversación reiniciada."): void {
    this.dropQueue();
    this.deps.hands.clearResults?.();
    this.pendingSeed = null;
    this.detachBusyEngine();
    if (this.active?.session) {
      // Nueva conversación: la anterior queda apartada por si se vuelve a ella.
      this.park(this.active);
      this.active = null;
      this.deps.emit({ type: "conversation_reset", reason });
    } else if (this.active) this.active.engine.reset(reason);
    else this.deps.emit({ type: "conversation_reset", reason });
  }

  /** Sustituye la conversación por una guardada, en silencio (ver IAssistant.loadHistory). */
  loadHistory(turns: readonly SessionTurn[]): void {
    this.dropQueue();
    this.deps.hands.clearResults?.();
    this.detachBusyEngine();
    if (this.active) {
      this.pendingSeed = null;
      this.active.engine.loadHistory(turns);
      this.options.seeded?.();
    } else {
      const snapshot = [...turns];
      this.pendingSeed = () => snapshot;
    }
  }

  /** Abrir la vista previa no requiere un motor ni leer todo el historial anterior. */
  resume(): void {
    this.dropQueue();
    this.deps.hands.clearResults?.();
    this.detachBusyEngine();
    this.progress?.recovery?.finish();
    const previous = this.active;
    this.active = null;
    if (previous) this.park(previous);
    this.pendingSeed = this.options.getTranscript ?? null;
  }

  /** Un resumen o una herramienta pueden terminar después de abrir otro chat. Desconectar
   * primero evita que su message_done se grabe en la sesión que acaba de abrirse. */
  private detachBusyEngine(): void {
    if (!this.active?.engine.busy) return;
    this.progress?.recovery?.finish();
    const previous = this.active;
    this.active = null;
    previous.engine.stop();
    this.deps.emit({ type: "state", state: "idle" });
  }

  // ---------------------------------------------------------------------------

  /**
   * Sustituye el motor activo. El anterior se reinicia en silencio: sus eventos se descartan
   * porque `this.active` ya no apunta a él. El motor nuevo recibe la conversación en curso y el
   * usuario ve una nota ("Ahora hablas con …"), sin que se borre el historial.
   */
  private switchEngine(provider: ProviderId, model: string, vision: boolean, quiet=false): void {
    if (!this.active && this.pendingSeed) {
      const resumed = this.unpark(provider, model, vision);
      if (resumed) {
        this.active = resumed;
        this.pendingSeed = null;
        return;
      }
    }
    const previous = this.active;
    const seed = previous ? this.options.getTranscript?.() ?? [] : this.pendingSeed?.();
    this.active = null;
    if (previous) previous.engine.reset();

    const engine = this.createEngine(provider);
    this.active = { engine, provider, model, vision };

    if (seed) {
      engine.loadHistory(seed);
      this.options.seeded?.();
    }
    if (previous && !quiet) {
      const label = getProvider(provider).label;
      this.deps.emit({
        type: "notice",
        text: `Ahora hablas con ${label}${model ? " · " + model : ""}.`,
      });
    }
    this.pendingSeed = null;
  }

  private createEngine(provider: ProviderId): IAssistant {
    const holder: { engine: IAssistant | null } = { engine: null };
    const current = () => holder.engine !== null && this.active?.engine === holder.engine;
    const readHistory = this.deps.history;
    // Los eventos del motor solo llegan a la UI mientras sea el motor activo.
    const deps: EngineDeps = {
      ...this.deps,
      progress: () => current() ? this.progress : undefined,
      getSettings: () => {
        let s = this.deps.getSettings();
        if (this.options.longThread?.()) s = {...s,contextLimit:s.contextLimit ? Math.min(s.contextLimit,MAIN_CONTEXT_LIMIT) : MAIN_CONTEXT_LIMIT};
        return this.backup === provider ? {...s,provider,autoModel:false} : s;
      },
      quotaFailure: error => {
        const p = this.progress;
        if (!current() || !p || this.cancelled || !this.deps.getSettings().quotaBackups?.length || !exhaustedQuota(error)) return;
        const s = this.deps.getSettings();
        this.next = compatibleBackups(s,this.deps,this.tried,p.files,p.visual)[0];
        if (!this.next) this.deps.emit({type:"notice",text:"No quedan respaldos configurados compatibles con esta tarea."});
      },
      history: readHistory ? () => (current() ? readHistory() : []) : undefined,
      getSummary: () => current() ? this.deps.getSummary?.() : undefined,
      news: () => current() ? this.options.news?.() ?? [] : [],
      longThread: () => this.options.longThread?.() ?? false,
      saveCheckpoint: (summary, previous) => {
        if (current()) this.deps.saveCheckpoint?.(summary, previous);
      },
      emit: (e: AssistantEvent) => {
        if (!current() || this.next) return;
        const p = this.progress;
        if (p) {
          if (e.type==="error") p.failed=true;
          if (e.type==="message_done") p.answered=!!e.text.trim();
          if (e.type === "text_delta") p.partial += e.text;
          if (e.type === "message_part") {p.parts.push(e.text); p.partial = "";}
          if (e.type === "message_done" && p.resumed)
            e = {...e,text:[...p.parts,e.rest ?? e.text].filter(Boolean).join("\n\n")};
        }
        this.deps.emit(e);
        if (e.type==="message_done" && !this.cancelled && p?.work?.summary)
          this.deps.emit({type:"notice",verification:true,text:p.work.summary});
      },
      // Solo el motor activo recoge la cola.
      skillOptOut: () => this.skillOptOut.signal,
      takeInterjections: () => current() ? this.take() : [],
    };

    deps.subagents = new Subagents(deps, provider, buildEngine);
    const engine = buildEngine(provider, deps);
    holder.engine = engine;
    return engine;
  }
}

/** El motor de un proveedor. También hace los de los subagentes, que no pasan por el router. */
export function buildEngine(provider: ProviderId, deps: EngineDeps): IAssistant {
  switch (getProvider(provider).engine) {
    case "anthropic":
      return new Assistant(deps);
    case "responses":
      if (!isResponsesProvider(provider)) throw new Error("Proveedor no compatible con la API de Responses.");
      return new ResponsesAssistant(deps, provider);
    case "chat":
      return new ChatAssistant(deps, provider);
  }
}
