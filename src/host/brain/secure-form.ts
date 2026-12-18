// Formularios seguros en el cerebro del host (herramienta secure_form). El cerebro publica la tarjeta
// (secure_form_request, solo la definición de los campos), el móvil o el PC manda los valores con
// POST /v1/agent/secure-form y se quedan en la bóveda en memoria de la conversación: el modelo recibe
// marcadores. Nunca registra ni guarda los valores.
import { randomBytes } from "node:crypto";
import { SECURE_FORM_TIMEOUT_MS, type SecureFormSpec, type SecureFormSubmit } from "../../shared/host-protocol";
import {
  parseSecureForm,
  parseSecureValues,
  secureFormLabel,
  type ISecureForm,
  type SecretVault,
} from "../../main/secure-form";
import type { AgentEventPayload } from "./events";
import { BrainError } from "./types";

const ID_RE = /^[A-Za-z0-9_-]{6,24}$/;
const STOPPED = "Detenido por el usuario.";
const CANCELLED = "El usuario cerró el formulario sin enviarlo. No insistas: pregúntale qué prefiere hacer.";
const EXPIRED = "El usuario no rellenó el formulario a tiempo.";

interface Pending {
  id: string;
  sessionId: string;
  spec: SecureFormSpec;
  at: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  done: (values: Record<string, string> | null, why: string) => void;
}

export interface HostSecureFormsDeps {
  publish: (sessionId: string, event: AgentEventPayload) => void;
  log: (msg: string) => void;
  /** Solo pruebas. */
  timeoutMs?: number;
  now?: () => number;
}

export class HostSecureForms {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly deps: HostSecureFormsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  forSession(sessionId: string, vault: SecretVault): ISecureForm {
    return {
      describe: (input) => secureFormLabel(input),
      request: (input, signal) => this.request(sessionId, vault, input, signal),
    };
  }

  /** Formularios pendientes, para el estado del cerebro (al abrir la app). */
  list(): Array<SecureFormSpec & { id: string; sessionId: string; at: number; deadline: number }> {
    return [...this.pending.values()].map((p) => ({ ...p.spec, id: p.id, sessionId: p.sessionId, at: p.at, deadline: p.deadline }));
  }

  /** POST /v1/agent/secure-form. false si ese formulario ya no está pendiente (404). */
  submit(raw: unknown): boolean {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Partial<SecureFormSubmit>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) throw bad("Id no válido.");
    const p = this.pending.get(r.id);
    if (!p) return false;
    if (r.cancel === true) {
      p.done(null, CANCELLED);
      return true;
    }
    const values = parseSecureValues(p.spec, r.values);
    if (typeof values === "string") throw bad(values);
    p.done(values, "");
    return true;
  }

  /** Detener: cierra los formularios de esa conversación. */
  stop(sessionId: string): void {
    for (const p of [...this.pending.values()]) if (p.sessionId === sessionId) p.done(null, STOPPED);
  }

  dispose(): void {
    for (const p of [...this.pending.values()]) p.done(null, STOPPED);
  }

  private request(
    sessionId: string,
    vault: SecretVault,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    const spec = parseSecureForm(input);
    if (typeof spec === "string") return Promise.resolve({ text: spec, isError: true });
    if (signal.aborted) return Promise.resolve({ text: STOPPED, isError: true });
    const id = randomBytes(9).toString("base64url");
    const timeout = this.deps.timeoutMs ?? SECURE_FORM_TIMEOUT_MS;
    const at = this.now();
    const deadline = at + timeout;
    return new Promise((resolve) => {
      const done = (values: Record<string, string> | null, why: string): void => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        this.deps.publish(sessionId, { type: "secure_form_resolved", id, ok: values !== null });
        if (values === null) {
          resolve({ text: why, isError: true });
          return;
        }
        this.deps.log(`Formulario seguro rellenado (${spec.fields.length} campos).`);
        resolve({ text: vault.store(id, spec, values), isError: false });
      };
      const onAbort = (): void => done(null, STOPPED);
      const timer = setTimeout(() => done(null, EXPIRED), timeout);
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { id, sessionId, spec, at, deadline, timer, done });
      this.deps.publish(sessionId, { type: "secure_form_request", id, deadline, ...spec });
    });
  }
}

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}
