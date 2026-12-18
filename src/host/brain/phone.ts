// Puente de la herramienta phone en el cerebro del host: el teléfono emparejado avisa de qué ha
// encendido el usuario (POST /v1/agent/phone/status), el cerebro le pide acciones por el flujo de
// eventos (phone_request) y el móvil responde con POST /v1/agent/phone/result. Nunca registra el
// texto tecleado ni las capturas.
import { randomBytes } from "node:crypto";
import {
  PHONE_RESULT_TIMEOUT_MS,
  PHONE_STATUS_TTL_MS,
  type PhoneAction,
  type PhoneResultRequest,
  type PhoneStatusRequest,
} from "../../shared/host-protocol";
import type { ApprovalOptions } from "../../shared/types";
import {
  PHONE_READ_ONLY,
  parsePhoneAction,
  phoneApprovalSummary,
  phoneLabel,
  type IPhone,
  type PhoneRunResult,
} from "../../main/phone";
import type { AdbBridge, AdbResult } from "../adb";
import { hasPlaceholder, type SecretVault } from "../../main/secure-form";
import type { AgentEventPayload } from "./events";
import { BrainError } from "./types";

const STOPPED = "Detenido por el usuario.";
const DENIED =
  "El usuario no dio permiso para usar su teléfono. Pregúntale qué prefiere o explícale cómo hacerlo él mismo.";
const OFF =
  "El control del teléfono está apagado. Dile al usuario que abra Lemo en el móvil, toque «Lemo flotante» en Ajustes y encienda " +
  "«Ver la pantalla» (para mirar) y «Controlar el teléfono» (para tocar y escribir), o «Control por ADB» si conectó el " +
  "teléfono al portátil por cable o por depuración inalámbrica.";
const NO_SEE =
  "«Ver la pantalla» está apagado en el teléfono. Usa ui_tree si el control está encendido, o pide al usuario que lo encienda en Lemo flotante.";
const NO_CONTROL =
  "«Controlar el teléfono» está apagado (servicio de accesibilidad de Lemo). Pide al usuario que lo active en Lemo flotante → Controlar el teléfono.";
const TEXT_MAX = 60_000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface PhoneState extends PhoneStatusRequest {
  at: number;
}

interface Waiting {
  sessionId: string;
  timer: ReturnType<typeof setTimeout>;
  done: (r: PhoneResultRequest) => void;
  /** type de un formulario seguro: el móvil lo recoge una vez con POST /v1/agent/phone/secret. */
  secret?: { text: string; password: boolean };
}

export interface HostPhoneDeps {
  publish: (sessionId: string, event: AgentEventPayload) => void;
  /** settings.requireApproval del cerebro (como las acciones del portátil). */
  requireApproval: () => boolean;
  log: (msg: string) => void;
  /** Control por ADB (como con el cable USB), si el usuario lo encendió. */
  adb?: AdbBridge;
  adbEnabled?: () => boolean;
  /** Solo pruebas. */
  timeoutMs?: number;
  now?: () => number;
}

/** Estado y peticiones en curso del teléfono. Un solo teléfono a la vez (el último que avisó). */
export class HostPhone {
  private state: PhoneState | null = null;
  private readonly waiting = new Map<string, Waiting>();
  /** Conversaciones con permiso concedido para la petición en curso (se limpia en cada mensaje nuevo). */
  private readonly approved = new Set<string>();

  constructor(private readonly deps: HostPhoneDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Estado vigente del teléfono, o null si no avisó hace poco. */
  current(): PhoneState | null {
    const s = this.state;
    if (!s || this.now() - s.at > PHONE_STATUS_TTL_MS) return null;
    return s;
  }

  setStatus(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Record<string, unknown>;
    if (typeof r.see !== "boolean" || typeof r.control !== "boolean") throw bad("Faltan see y control.");
    const width = typeof r.width === "number" && Number.isFinite(r.width) ? Math.round(r.width) : 0;
    const height = typeof r.height === "number" && Number.isFinite(r.height) ? Math.round(r.height) : 0;
    const device = typeof r.device === "string" ? r.device.slice(0, 60) : undefined;
    const was = this.current();
    this.state = { see: r.see, control: r.control, width, height, ...(device ? { device } : {}), at: this.now() };
    if (!was || was.see !== r.see || was.control !== r.control) {
      this.deps.log(`Teléfono: ver ${r.see ? "sí" : "no"}, controlar ${r.control ? "sí" : "no"}.`);
    }
    // Apagado del todo: lo que esperaba ya no va a llegar.
    if (!r.see && !r.control) this.cancelAll("El usuario apagó el control del teléfono.");
  }

  /** Resultado de una acción. false si esa acción ya no esperaba (404). */
  setResult(raw: unknown): boolean {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) throw bad("Id no válido.");
    if (typeof r.ok !== "boolean") throw bad("Falta ok.");
    const text = typeof r.text === "string" ? r.text.slice(0, TEXT_MAX) : "";
    const image = typeof r.image === "string" && r.image.length > 0 ? r.image : undefined;
    if (image !== undefined && !/^[A-Za-z0-9+/=\r\n]+$/.test(image)) throw bad("Captura no válida.");
    const width = typeof r.width === "number" ? Math.round(r.width) : undefined;
    const height = typeof r.height === "number" ? Math.round(r.height) : undefined;
    const w = this.waiting.get(r.id);
    if (!w) return false;
    w.done({ id: r.id, ok: r.ok, text, ...(image ? { image, width, height } : {}) });
    return true;
  }

  /** Nuevo mensaje del usuario en la conversación: el permiso de la petición anterior ya no vale. */
  newRequest(sessionId: string): void {
    this.approved.delete(sessionId);
  }

  /** Detener: cancela lo que espera esa conversación y olvida su permiso. */
  stop(sessionId: string): void {
    this.approved.delete(sessionId);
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

  /** IPhone de una conversación. `requestApproval` es el de esa conversación. */
  forSession(
    sessionId: string,
    requestApproval: (summary: string, opts?: ApprovalOptions) => Promise<boolean>,
    vault?: SecretVault,
  ): IPhone {
    return {
      describe: (input) => phoneLabel(input),
      run: async (input, signal) => {
        const result = await this.run(sessionId, requestApproval, input, signal, vault);
        return vault ? { ...result, text: vault.scrub(result.text) } : result;
      },
    };
  }

  /** POST /v1/agent/phone/secret: el texto de un type de formulario seguro, una sola vez. null si no hay. */
  takeSecret(raw: unknown): { text: string; password: boolean } | null {
    if (typeof raw !== "object" || raw === null) throw bad("El cuerpo debe ser un objeto JSON.");
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== "string" || !ID_RE.test(id)) throw bad("Id no válido.");
    const w = this.waiting.get(id);
    const secret = w?.secret;
    if (!w || !secret) return null;
    delete w.secret;
    return secret;
  }

  private async run(
    sessionId: string,
    requestApproval: (summary: string, opts?: ApprovalOptions) => Promise<boolean>,
    input: Record<string, unknown>,
    signal: AbortSignal,
    vault?: SecretVault,
  ): Promise<PhoneRunResult> {
    const label = phoneLabel(input);
    const fail = (text: string): PhoneRunResult => ({ label, text, isError: true });
    if (signal.aborted) return fail(STOPPED);
    const parsed = parsePhoneAction(input);
    if (typeof parsed === "string") return fail(parsed);
    let action: PhoneAction = parsed;
    // Formularios seguros: el valor no va en el evento; el móvil lo recoge aparte (takeSecret).
    let secret: { text: string; password: boolean } | undefined;
    if (action.action === "type" && hasPlaceholder(action.text)) {
      const resolved = vault?.resolve(action.text);
      if (!resolved) return fail("No hay valores de formularios en esta conversación: pídelos con secure_form.");
      if (!resolved.ok) return fail(resolved.error);
      if (resolved.secret) {
        secret = { text: resolved.text, password: resolved.password };
        action = { ...action, text: "", secret: resolved.password ? "password" : "text" };
      } else {
        action = { ...action, text: resolved.text };
      }
    }
    const state = this.current();
    const appOn = !!state && (state.see || state.control);
    // Los valores de formularios seguros solo los escribe la app (ADB los dejaría en la línea de órdenes).
    const serial = !secret && this.deps.adb && this.deps.adbEnabled?.() ? await this.deps.adb.ready() : null;
    if (!appOn && !serial) return fail(OFF);
    const readOnly = PHONE_READ_ONLY.has(action.action);
    // La app escribe con tildes y encuentra las apps por su nombre: si su control está encendido, esas dos van por ella.
    const appControl = !!state?.control;
    const viaApp = !serial || (appControl && (action.action === "open_app" || (action.action === "type" && !/^[\x20-\x7e\n]*$/.test(action.text ?? ""))));
    if (viaApp) {
      if (!state) return fail(OFF);
      if (action.action === "screenshot" && !state.see) return fail(NO_SEE);
      if (action.action !== "screenshot" && action.action !== "wait" && !state.control) return fail(NO_CONTROL);
    }

    if (!readOnly && this.deps.requireApproval() && !this.approved.has(sessionId)) {
      const ok = await requestApproval(
        `${phoneApprovalSummary(action)}\nSi lo permites, podrá seguir usando el teléfono durante esta petición. Lo detienes con «Detener».`,
      );
      if (signal.aborted) return fail(STOPPED);
      if (!ok) return fail(DENIED);
      this.approved.add(sessionId);
    }

    let result: PhoneResultRequest | AdbResult;
    let mediaType: "image/jpeg" | "image/png" = "image/jpeg";
    if (!viaApp && serial && this.deps.adb) {
      if (signal.aborted) return fail(STOPPED);
      // Tras una acción, la captura de después va siempre: por ADB no hace falta «Ver la pantalla».
      const adbResult = await this.deps.adb.exec(serial, action, !readOnly);
      if (signal.aborted) return fail(STOPPED);
      if (!adbResult.ok && adbResult.needsApp) {
        return fail(`${adbResult.text} Enciende «Controlar el teléfono» en Lemo flotante para eso, o hazlo de otra forma.`);
      }
      result = adbResult;
      if (adbResult.image?.startsWith("iVBOR")) mediaType = "image/png";
    } else {
      result = await this.send(sessionId, action, signal, secret);
    }
    if (!result.ok) return fail(result.text || "El teléfono no pudo hacerlo.");
    const out: PhoneRunResult = { label, text: result.text || "Hecho.", isError: false };
    if (result.image && result.width && result.height) {
      out.image = { data: result.image.replace(/\s+/g, ""), mediaType, width: result.width, height: result.height };
    }
    return out;
  }

  private send(
    sessionId: string,
    request: PhoneAction,
    signal: AbortSignal,
    secret?: { text: string; password: boolean },
  ): Promise<PhoneResultRequest> {
    const id = randomBytes(9).toString("base64url");
    const timeout = this.deps.timeoutMs ?? PHONE_RESULT_TIMEOUT_MS;
    const extra = request.action === "wait" ? (request.seconds ?? 1) * 1000 : 0;
    return new Promise<PhoneResultRequest>((resolve) => {
      const done = (r: PhoneResultRequest): void => {
        if (!this.waiting.has(id)) return;
        this.waiting.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (!r.ok) this.deps.publish(sessionId, { type: "phone_cancel", id });
        resolve(r);
      };
      const onAbort = (): void => done({ id, ok: false, text: STOPPED });
      const timer = setTimeout(
        () => done({ id, ok: false, text: "El teléfono no respondió a tiempo. ¿Está Lemo flotante encendido y conectado?" }),
        timeout + extra,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiting.set(id, { sessionId, timer, done, ...(secret ? { secret } : {}) });
      this.deps.publish(sessionId, { type: "phone_request", id, request, deadline: this.now() + timeout + extra });
    });
  }
}

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}
