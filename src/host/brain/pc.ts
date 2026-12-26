// Puente de la herramienta ask_pc en el cerebro del host: el Lemo del PC avisa de si acepta encargos
// (POST /v1/agent/pc/status), el cerebro le manda el encargo por el flujo de eventos (pc_request) y el PC
// responde al terminar con POST /v1/agent/pc/result. Los permisos que pida el PC mientras tanto llegan
// por POST /v1/agent/pc/approval y salen en la conversación del portátil que hizo el encargo.
// Nunca registra el texto de los encargos ni las respuestas.
import { randomBytes } from "node:crypto";
import {
  PC_STATUS_TTL_MS,
  PC_TASK_TIMEOUT_MS,
  type PcApprovalResponse,
  type PcResultRequest,
  type PcStatusRequest,
} from "../../shared/host-protocol";
import type { ApprovalOptions } from "../../shared/types";
import { parsePcTask, pcLabel, type IPc, type PcRunResult } from "../../main/pc";
import type { AgentEventPayload } from "./events";
import { BrainError } from "./types";

const STOPPED = "Detenido por el usuario.";
const DENIED = "El usuario no quiso que el Lemo del PC hiciera ese encargo.";
const OFFLINE =
  "El Lemo del PC no está conectado ahora (el PC está apagado, Lemo cerrado o sin el portátil emparejado). Díselo al usuario.";
const DISABLED =
  "El Lemo del PC está conectado pero no acepta encargos del portátil. Dile al usuario que en el PC abra Ajustes → Dispositivos y, " +
  "en «Avisos y encargos», encienda «Aceptar encargos del portátil».";
const TEXT_MAX = 60_000;
const SUMMARY_MAX = 2_000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface PcState extends PcStatusRequest {
  at: number;
}

interface Waiting {
  sessionId: string;
  timer: ReturnType<typeof setTimeout>;
  done: (r: PcResultRequest) => void;
  /** Permisos del PC pendientes en esta conversación (se cancelan al terminar el encargo). */
  approvals: Set<AbortController>;
}

type RequestApproval = (summary: string, opts?: ApprovalOptions, signal?: AbortSignal) => Promise<boolean>;

export interface HostPcDeps {
  publish: (sessionId: string, event: AgentEventPayload) => void;
  /** settings.requireApproval del cerebro. */
  requireApproval: () => boolean;
  /** Permiso en una conversación (con cancelación). */
  requestApproval: (sessionId: string, summary: string, opts?: ApprovalOptions, signal?: AbortSignal) => Promise<boolean>;
  log: (msg: string) => void;
  /** Solo pruebas. */
  timeoutMs?: number;
  now?: () => number;
}

/** Estado y encargos en curso del PC. Un solo PC a la vez (el último que avisó). */
export class HostPc {
  private state: PcState | null = null;
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly deps: HostPcDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Estado vigente del PC, o null si no avisó hace poco. */
  current(): PcState | null {
    const s = this.state;
    if (!s || this.now() - s.at > PC_STATUS_TTL_MS) return null;
    return s;
  }

  /** true si el PC está conectado y acepta encargos (entonces se ofrece la herramienta). */
  available(): boolean {
    return this.current()?.enabled === true;
  }

  setStatus(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Record<string, unknown>;
    if (typeof r.enabled !== "boolean") throw bad("Falta enabled.");
    const name = typeof r.name === "string" ? r.name.slice(0, 60) : undefined;
    const was = this.current();
    this.state = { enabled: r.enabled, busy: r.busy === true, ...(name ? { name } : {}), at: this.now() };
    if (!was || was.enabled !== r.enabled) this.deps.log(`PC: ${r.enabled ? "acepta" : "no acepta"} encargos.`);
    if (!r.enabled) this.cancelAll("El usuario dejó de aceptar encargos en el PC.");
  }

  /** Resultado de un encargo. false si ya no esperaba (404). */
  setResult(raw: unknown): boolean {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) throw bad("Id no válido.");
    if (typeof r.ok !== "boolean") throw bad("Falta ok.");
    const text = typeof r.text === "string" ? r.text.slice(0, TEXT_MAX) : "";
    const image = typeof r.image === "string" && r.image.length > 0 ? r.image : undefined;
    if (image !== undefined && !/^[A-Za-z0-9+/=\r\n]+$/.test(image)) throw bad("Captura no válida.");
    const mediaType = r.mediaType === "image/png" ? "image/png" : "image/jpeg";
    const width = typeof r.width === "number" ? Math.round(r.width) : undefined;
    const height = typeof r.height === "number" ? Math.round(r.height) : undefined;
    const w = this.waiting.get(r.id);
    if (!w) return false;
    w.done({ id: r.id, ok: r.ok, text, ...(image ? { image, mediaType, width, height } : {}) });
    return true;
  }

  /**
   * Permiso o pregunta del Lemo del PC durante un encargo: sale en la conversación que lo hizo y espera la
   * respuesta. `signal` se dispara si el PC cierra la petición (ya lo respondieron allí). 404 si el encargo
   * ya no está en curso.
   */
  async approval(raw: unknown, signal: AbortSignal): Promise<PcApprovalResponse> {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) throw bad("Id no válido.");
    if (typeof r.summary !== "string" || r.summary.trim() === "") throw bad("Falta summary.");
    let choices: string[] | undefined;
    if (r.choices !== undefined) {
      if (!Array.isArray(r.choices) || r.choices.length < 2 || r.choices.length > 5 || !r.choices.every((c) => typeof c === "string")) {
        throw bad("Opciones no válidas.");
      }
      choices = (r.choices as string[]).map((c) => c.slice(0, 200));
    }
    const kind = r.kind === "handoff" ? "handoff" : undefined;
    const w = this.waiting.get(r.id);
    if (!w) throw new BrainError("not_found", 404, "Ese encargo del PC ya no está en curso.");

    const ac = new AbortController();
    const onAbort = (): void => ac.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    w.approvals.add(ac);
    let choice: number | undefined;
    try {
      const allow = await this.deps.requestApproval(
        w.sessionId,
        `Lemo del PC: ${r.summary.slice(0, SUMMARY_MAX)}`,
        { ...(choices ? { choices, select: (i: number) => { choice = i; } } : {}), ...(kind ? { kind } : {}) },
        ac.signal,
      );
      return { allow, ...(choice !== undefined ? { choice } : {}) };
    } finally {
      signal.removeEventListener("abort", onAbort);
      w.approvals.delete(ac);
    }
  }

  /** Detener: cancela los encargos de esa conversación. */
  stop(sessionId: string): void {
    for (const [id, w] of [...this.waiting]) {
      if (w.sessionId === sessionId) w.done({ id, ok: false, text: STOPPED });
    }
  }

  dispose(): void {
    this.cancelAll("Lemo Host se está parando.");
  }

  private cancelAll(text: string): void {
    for (const [id, w] of [...this.waiting]) w.done({ id, ok: false, text });
  }

  /** IPc de una conversación. */
  forSession(sessionId: string, requestApproval: RequestApproval): IPc {
    return {
      describe: (input) => pcLabel(input),
      run: (input, signal) => this.run(sessionId, requestApproval, input, signal),
    };
  }

  private async run(sessionId: string, requestApproval: RequestApproval, input: Record<string, unknown>, signal: AbortSignal): Promise<PcRunResult> {
    const label = pcLabel(input);
    const fail = (text: string): PcRunResult => ({ label, text, isError: true });
    if (signal.aborted) return fail(STOPPED);
    const parsed = parsePcTask(input);
    if (typeof parsed === "string") return fail(parsed);
    const state = this.current();
    if (!state) return fail(OFFLINE);
    if (!state.enabled) return fail(DISABLED);

    if (this.deps.requireApproval()) {
      const where = state.name ? ` (${state.name})` : "";
      const ok = await requestApproval(`Encargarle al Lemo del PC${where}:\n${parsed.task.slice(0, SUMMARY_MAX)}`);
      if (signal.aborted) return fail(STOPPED);
      if (!ok) return fail(DENIED);
    }

    const result = await this.send(sessionId, parsed.task, parsed.screenshot, signal);
    if (!result.ok) return fail(result.text || "El Lemo del PC no pudo hacerlo.");
    const out: PcRunResult = { label, text: result.text || "El Lemo del PC terminó sin decir nada.", isError: false };
    if (result.image && result.width && result.height) {
      out.image = {
        data: result.image.replace(/\s+/g, ""),
        mediaType: result.mediaType === "image/png" ? "image/png" : "image/jpeg",
        width: result.width,
        height: result.height,
      };
    }
    return out;
  }

  private send(sessionId: string, task: string, screenshot: boolean, signal: AbortSignal): Promise<PcResultRequest> {
    const id = randomBytes(9).toString("base64url");
    const timeout = this.deps.timeoutMs ?? PC_TASK_TIMEOUT_MS;
    return new Promise<PcResultRequest>((resolve) => {
      const approvals = new Set<AbortController>();
      const done = (r: PcResultRequest): void => {
        if (!this.waiting.has(id)) return;
        this.waiting.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        for (const ac of approvals) ac.abort();
        if (!r.ok) this.deps.publish(sessionId, { type: "pc_cancel", id });
        resolve(r);
      };
      const onAbort = (): void => done({ id, ok: false, text: STOPPED });
      const timer = setTimeout(
        () => done({ id, ok: false, text: "El Lemo del PC no terminó a tiempo (30 min). Lo detuve." }),
        timeout,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.set(id, { sessionId, timer, done, approvals });
      this.deps.publish(sessionId, { type: "pc_request", id, task, screenshot, deadline: this.now() + timeout });
    });
  }
}

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}
