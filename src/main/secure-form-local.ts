// Formularios seguros del cerebro de este PC (herramienta secure_form). Muestra la tarjeta en el chat
// (secure_form_request, solo la definición de los campos), espera a que la ventana mande los valores por
// IPC y los guarda en la bóveda en memoria: el modelo recibe marcadores. Nunca registra ni guarda los
// valores (ni en el historial ni en los registros).
import { randomBytes } from "node:crypto";
import { SECURE_FORM_TIMEOUT_MS, type SecureFormSpec } from "../shared/host-protocol";
import type { AssistantEvent } from "../shared/types";
import { parseSecureForm, parseSecureValues, secureFormLabel, SecretVault, type ISecureForm } from "./secure-form";

const STOPPED = "Detenido por el usuario.";
const CANCELLED = "El usuario cerró el formulario sin enviarlo. No insistas: pregúntale qué prefiere hacer.";
const EXPIRED = "El usuario no rellenó el formulario a tiempo.";

interface Pending {
  spec: SecureFormSpec;
  done: (values: Record<string, string> | null, why: string) => void;
}

export interface LocalSecureFormsDeps {
  /** A la ventana de Lemo (no al historial: los eventos de formulario no se guardan). */
  emit: (event: AssistantEvent) => void;
  /** Cambió el número de formularios abiertos (para proteger la ventana de capturas y mostrarla). */
  onChange: (open: number) => void;
  log: (msg: string) => void;
  /** Solo pruebas. */
  timeoutMs?: number;
}

export class LocalSecureForms {
  /** Valores de la conversación en curso. Se vacía al cambiar de conversación. */
  readonly vault = new SecretVault();
  private readonly pending = new Map<string, Pending>();

  readonly secureForm: ISecureForm = {
    describe: (input) => secureFormLabel(input),
    request: (input, signal) => this.request(input, signal),
  };

  constructor(private readonly deps: LocalSecureFormsDeps) {}

  get open(): number {
    return this.pending.size;
  }

  /**
   * Respuesta de la ventana. values null = cancelar. false si ese formulario ya no está pendiente.
   * Lanza Error con el motivo si los valores no valen (la tarjeta sigue abierta).
   */
  submit(id: unknown, values: unknown): boolean {
    if (typeof id !== "string") return false;
    const p = this.pending.get(id);
    if (!p) return false;
    if (values === null) {
      p.done(null, CANCELLED);
      return true;
    }
    const parsed = parseSecureValues(p.spec, values);
    if (typeof parsed === "string") throw new Error(parsed);
    p.done(parsed, "");
    return true;
  }

  /** Detener: cierra los formularios abiertos (los valores ya guardados siguen). */
  stop(): void {
    for (const p of [...this.pending.values()]) p.done(null, STOPPED);
  }

  /** Cambio de conversación: cierra los formularios y olvida los valores. */
  reset(): void {
    this.stop();
    this.vault.clear();
  }

  private request(input: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
    const spec = parseSecureForm(input);
    if (typeof spec === "string") return Promise.resolve({ text: spec, isError: true });
    if (signal.aborted) return Promise.resolve({ text: STOPPED, isError: true });
    const id = randomBytes(9).toString("base64url");
    const timeout = this.deps.timeoutMs ?? SECURE_FORM_TIMEOUT_MS;
    return new Promise((resolve) => {
      const done = (values: Record<string, string> | null, why: string): void => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        this.deps.emit({ type: "secure_form_cancelled", id });
        this.deps.onChange(this.pending.size);
        if (values === null) {
          resolve({ text: why, isError: true });
          return;
        }
        this.deps.log(`Formulario seguro rellenado (${spec.fields.length} campos).`);
        resolve({ text: this.vault.store(id, spec, values), isError: false });
      };
      const onAbort = (): void => done(null, STOPPED);
      const timer = setTimeout(() => done(null, EXPIRED), timeout);
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { spec, done });
      this.deps.onChange(this.pending.size);
      this.deps.emit({ type: "secure_form_request", id, deadline: Date.now() + timeout, ...spec });
    });
  }
}
