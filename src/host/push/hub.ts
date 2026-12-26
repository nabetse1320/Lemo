// Avisos al móvil por FCM: qué eventos del cerebro despiertan a qué móvil, y con qué contenido.
//
// El móvil se registra con su token de FCM y una clave que solo conocen él y este host: Google
// transporta el aviso cifrado y no puede leerlo. Si el móvil está conectado al flujo de eventos,
// confirma lo que recibe; solo si no confirma a tiempo se le manda también por FCM (su conexión puede
// estar muerta sin que se note). Protocolo: sección «Avisos por FCM» de shared/host-protocol.ts.
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  AGENT_APPROVAL_TIMEOUT_MS,
  PUSH_EVENT_TYPES,
  type AgentEnvelope,
  type PushRegisterResponse,
} from "../../shared/host-protocol";
import { HANDOFF_APPROVAL_TIMEOUT_MS } from "../../shared/types";
import { openJson, sealJson } from "../storage";
import { HostError, isNotFound, isRecord, SerialQueue, writeFileAtomic } from "../util";
import type { FcmMessage, FcmResult } from "./fcm";

/** Lo que espera la confirmación de un móvil conectado antes de mandar el aviso por FCM. */
const ACK_TIMEOUT_MS = 8_000;
/** FCM admite 4096 bytes por mensaje; en base64 y con el sello, el JSON se queda en esto. */
const MAX_PLAIN_BYTES = 2_900;
const DAY_PART_SECONDS = 12 * 60 * 60;
const MAX_WAITING_SESSIONS = 50;
const MAX_SENT_APPROVALS = 100;

interface Registration {
  token: string;
  /** Clave AES-256 del móvil, en base64. */
  key: string;
}

interface State {
  devices: Record<string, Registration>;
  /** Conversación → móvil que espera su respuesta → mensajes suyos en cola que Lemo aún no ha leído. */
  waiting: Record<string, Record<string, string[]>>;
}

interface Outgoing {
  event: Record<string, unknown>;
  /** Campo con el texto largo, que es el que se recorta si no cabe. */
  long?: string;
  urgent: boolean;
  ttlSeconds: number;
}

export interface PushHubOptions {
  file: string;
  key: Buffer;
  sender: { available(): boolean; send(m: FcmMessage): Promise<FcmResult> };
  /** Dispositivos emparejados ahora (se pueden revocar desde la terminal). */
  paired: () => string[];
  titleOf: (sessionId: string) => string;
  log: (msg: string) => void;
  ackTimeoutMs?: number;
}

export class PushHub {
  private state: State = { devices: {}, waiting: {} };
  private readonly queue = new SerialQueue();
  /** Conexiones de eventos abiertas por dispositivo. */
  private readonly open = new Map<string, number>();
  /** Avisos que esperan la confirmación del móvil: «dispositivo epoch:seq». */
  private readonly unconfirmed = new Map<string, { timer: NodeJS.Timeout; approvalId: string }>();
  /** Permisos avisados por FCM y a quién: al resolverse hay que quitarles la notificación. */
  private readonly sentApprovals = new Map<string, Set<string>>();
  private disposed = false;

  constructor(private readonly opts: PushHubOptions) {
    this.state = this.load();
  }

  // ---------- Rutas ----------

  /** PUT /v1/agent/push. Sin clave de Firebase en este host no se guarda nada: el móvil usa su conexión. */
  async register(deviceId: string, raw: unknown): Promise<PushRegisterResponse> {
    if (!isRecord(raw) || typeof raw.token !== "string" || !/^[\w:.-]{20,4096}$/.test(raw.token)) {
      throw new HostError(400, "bad_request", "Falta el token de avisos.");
    }
    if (typeof raw.key !== "string" || Buffer.from(raw.key, "base64").length !== 32) {
      throw new HostError(400, "bad_request", "La clave de los avisos no es válida.");
    }
    if (!this.opts.sender.available()) {
      await this.unregister(deviceId);
      return { available: false };
    }
    const { token, key } = raw;
    const current = this.state.devices[deviceId];
    if (current?.token === token && current.key === key) return { available: true };
    // El mismo móvil emparejado otra vez: su registro anterior sobra.
    for (const [id, d] of Object.entries(this.state.devices)) if (d.token === token) this.drop(id);
    this.state.devices[deviceId] = { token, key };
    await this.save();
    return { available: true };
  }

  async unregister(deviceId: string): Promise<void> {
    if (!this.state.devices[deviceId]) return;
    this.drop(deviceId);
    await this.save();
  }

  /** El móvil recibió ese evento por su conexión: no hace falta FCM. */
  ack(deviceId: string, raw: unknown): void {
    if (!isRecord(raw) || typeof raw.epoch !== "string" || typeof raw.seq !== "number") {
      throw new HostError(400, "bad_request", "Falta el evento recibido.");
    }
    this.settle(waitKey(deviceId, raw.epoch, raw.seq));
  }

  /** Se abrió una conexión de eventos. Devuelve cómo anotar que se cerró. */
  opened(deviceId: string): () => void {
    this.open.set(deviceId, (this.open.get(deviceId) ?? 0) + 1);
    return () => {
      const left = (this.open.get(deviceId) ?? 1) - 1;
      if (left > 0) this.open.set(deviceId, left);
      else this.open.delete(deviceId);
    };
  }

  /** Este dispositivo mandó un mensaje y espera la respuesta (en una llamada no: la oye). */
  expectReply(sessionId: string, deviceId: string, sent: { clientId?: string; queued?: boolean; voiceCall?: boolean }): void {
    if (!this.state.devices[deviceId]) return;
    if (sent.voiceCall) {
      this.forget(sessionId, deviceId);
      return;
    }
    const waiting = this.state.waiting[sessionId] ?? {};
    const before = sent.queued ? waiting[deviceId] ?? [] : [];
    waiting[deviceId] = sent.queued && sent.clientId ? [...before, sent.clientId] : before;
    // Al final: las más antiguas salen primero si se pasa del tope.
    delete this.state.waiting[sessionId];
    this.state.waiting[sessionId] = waiting;
    const ids = Object.keys(this.state.waiting);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_WAITING_SESSIONS))) delete this.state.waiting[id];
    void this.save();
  }

  /** Lo detuvo él mismo: ya no espera nada. */
  forget(sessionId: string, deviceId: string): void {
    const waiting = this.state.waiting[sessionId];
    if (!waiting || !(deviceId in waiting)) return;
    delete waiting[deviceId];
    if (Object.keys(waiting).length === 0) delete this.state.waiting[sessionId];
    void this.save();
  }

  /** Prueba desde la terminal: un aviso a cada móvil registrado. */
  async test(): Promise<Array<{ deviceId: string; result: FcmResult }>> {
    const event = { type: "notification", id: randomBytes(9).toString("base64url"), title: "Lemo", text: "Los avisos funcionan." };
    const env = { seq: 0, epoch: "", sessionId: "", at: Date.now(), event };
    const out: Array<{ deviceId: string; result: FcmResult }> = [];
    for (const deviceId of this.targets()) {
      out.push({ deviceId, result: await this.send(deviceId, env, { event, urgent: true, ttlSeconds: 600 }) });
    }
    return out;
  }

  /** Móviles registrados que siguen emparejados. */
  targets(): string[] {
    const paired = new Set(this.opts.paired());
    return Object.keys(this.state.devices).filter((id) => paired.has(id));
  }

  // ---------- Eventos del cerebro ----------

  /** Mira cada evento publicado. Nunca lanza ni frena al resto. */
  observe(env: AgentEnvelope): void {
    const { type } = env.event;
    if (this.disposed) return;
    if (type === "interjection_read" || type === "interjection_dropped") {
      this.markRead(env.sessionId, env.event.ids);
      return;
    }
    if (!(PUSH_EVENT_TYPES as readonly string[]).includes(type)) return;
    // En un grupo se avisa una vez, cuando han acabado todos.
    if (env.event.more) return;
    if (type === "approval_resolved" || type === "secure_form_resolved") {
      this.resolved(env, String(env.event.id));
      return;
    }
    const out = outgoing(env);
    const reply = type === "message_done" || type === "error";
    const approvalId = type === "approval_request" || type === "secure_form_request" ? String(env.event.id) : "";
    for (const deviceId of reply ? this.takeWaiting(env.sessionId) : this.targets()) {
      if (!this.open.has(deviceId)) {
        this.dispatch(deviceId, env, out, approvalId);
        continue;
      }
      const id = waitKey(deviceId, env.epoch, env.seq);
      const timer = setTimeout(() => {
        this.unconfirmed.delete(id);
        this.dispatch(deviceId, env, out, approvalId);
      }, this.opts.ackTimeoutMs ?? ACK_TIMEOUT_MS);
      this.unconfirmed.set(id, { timer, approvalId });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.unconfirmed.keys()]) this.settle(id);
  }

  /** Espera a que lo pendiente esté guardado (para las pruebas). */
  flushed(): Promise<void> {
    return this.queue.run(async () => undefined);
  }

  // ---------- Internos ----------

  private dispatch(deviceId: string, env: AgentEnvelope, out: Outgoing, approvalId: string): void {
    if (approvalId) {
      const to = this.sentApprovals.get(approvalId) ?? new Set<string>();
      this.sentApprovals.set(approvalId, to.add(deviceId));
      if (this.sentApprovals.size > MAX_SENT_APPROVALS) this.sentApprovals.delete([...this.sentApprovals.keys()][0]);
    }
    void this.send(deviceId, env, out);
  }

  /** El permiso se respondió o caducó: si el móvil llegó a avisar por FCM, que quite la notificación. */
  private resolved(env: AgentEnvelope, id: string): void {
    for (const [wait, w] of [...this.unconfirmed]) if (w.approvalId === id) this.settle(wait);
    const sentTo = this.sentApprovals.get(id);
    this.sentApprovals.delete(id);
    // Sin prioridad alta: no enseña nada, y Google acaba frenando los mensajes urgentes que no se ven.
    for (const deviceId of sentTo ?? []) void this.send(deviceId, env, { event: { type: env.event.type, id }, urgent: false, ttlSeconds: DAY_PART_SECONDS });
  }

  private async send(deviceId: string, env: AgentEnvelope, out: Outgoing): Promise<FcmResult> {
    const target = this.state.devices[deviceId];
    if (!target) return "failed";
    const body = seal(target.key, deviceId, fit(env, this.opts.titleOf(env.sessionId), out));
    const result = await this.opts.sender.send({ token: target.token, data: { e: body }, urgent: out.urgent, ttlSeconds: out.ttlSeconds });
    if (result === "gone" && this.state.devices[deviceId]?.token === target.token) {
      this.opts.log("Un móvil ya no admite avisos por FCM: se olvida su registro.");
      await this.unregister(deviceId);
    } else if (result === "sent" && out.urgent) {
      this.opts.log("Aviso enviado al móvil por FCM.");
    }
    return result;
  }

  private settle(id: string): void {
    const w = this.unconfirmed.get(id);
    if (!w) return;
    clearTimeout(w.timer);
    this.unconfirmed.delete(id);
  }

  private markRead(sessionId: string, ids: unknown): void {
    const waiting = this.state.waiting[sessionId];
    if (!waiting || !Array.isArray(ids)) return;
    for (const [deviceId, queued] of Object.entries(waiting)) waiting[deviceId] = queued.filter((id) => !ids.includes(id));
    void this.save();
  }

  /** Móviles cuya petición acaba de terminar. Con mensajes suyos en cola, Lemo sigue con ellos. */
  private takeWaiting(sessionId: string): string[] {
    const waiting = this.state.waiting[sessionId];
    if (!waiting) return [];
    const done = Object.keys(waiting).filter((id) => waiting[id].length === 0);
    for (const id of done) this.forget(sessionId, id);
    const targets = new Set(this.targets());
    return done.filter((id) => targets.has(id));
  }

  private drop(deviceId: string): void {
    delete this.state.devices[deviceId];
    for (const sessionId of Object.keys(this.state.waiting)) this.forget(sessionId, deviceId);
  }

  private save(): Promise<void> {
    return this.queue
      .run(() => writeFileAtomic(this.opts.file, sealJson(this.opts.key, this.state)))
      .catch(() => this.opts.log("No se pudo guardar el registro de avisos."));
  }

  private load(): State {
    const empty: State = { devices: {}, waiting: {} };
    let raw: unknown;
    try {
      raw = openJson(this.opts.key, readFileSync(this.opts.file, "utf8"));
    } catch (err) {
      if (!isNotFound(err)) this.opts.log("El registro de avisos está dañado: los móviles se registrarán de nuevo al abrir Lemo.");
      return empty;
    }
    if (!isRecord(raw) || !isRecord(raw.devices)) return empty;
    for (const [id, d] of Object.entries(raw.devices)) {
      if (isRecord(d) && typeof d.token === "string" && typeof d.key === "string") empty.devices[id] = { token: d.token, key: d.key };
    }
    for (const [sessionId, waiting] of Object.entries(isRecord(raw.waiting) ? raw.waiting : {})) {
      if (!isRecord(waiting)) continue;
      const kept = Object.entries(waiting).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[0] in empty.devices);
      if (kept.length > 0) empty.waiting[sessionId] = Object.fromEntries(kept);
    }
    return empty;
  }
}

const waitKey = (deviceId: string, epoch: string, seq: number): string => `${deviceId} ${epoch}:${seq}`;

/** Lo mínimo de cada evento para que el móvil pinte la notificación. */
function outgoing(env: AgentEnvelope): Outgoing {
  const e = env.event;
  const base = { type: e.type, id: e.id };
  switch (e.type) {
    case "approval_request": {
      const choices = Array.isArray(e.choices) && e.choices.length > 0;
      return {
        // Las opciones se eligen dentro de la app: al aviso le basta saber que las hay.
        event: { ...base, summary: e.summary, ...(e.kind ? { kind: e.kind } : {}), ...(choices ? { choices: [""] } : {}) },
        long: "summary",
        urgent: true,
        ttlSeconds: (choices || e.kind === "handoff" ? HANDOFF_APPROVAL_TIMEOUT_MS : AGENT_APPROVAL_TIMEOUT_MS) / 1000,
      };
    }
    case "secure_form_request":
      return {
        event: { ...base, title: e.title, deadline: e.deadline, fields: [] },
        long: "title",
        urgent: true,
        ttlSeconds: (Number(e.deadline) - env.at) / 1000,
      };
    case "message_done": {
      const rest = typeof e.rest === "string" && e.rest.trim() !== "" ? e.rest : e.text;
      return { event: { type: e.type, text: rest }, long: "text", urgent: true, ttlSeconds: DAY_PART_SECONDS };
    }
    case "error":
      return { event: { type: e.type, message: e.message }, long: "message", urgent: true, ttlSeconds: DAY_PART_SECONDS };
    default:
      return {
        event: { ...base, title: e.title, text: e.text, ...(e.taskId ? { taskId: e.taskId } : {}) },
        long: "text",
        urgent: true,
        ttlSeconds: DAY_PART_SECONDS,
      };
  }
}

/** El aviso como JSON, recortando el texto largo hasta que quepa en un mensaje de FCM. */
function fit(env: AgentEnvelope, sessionTitle: string, out: Outgoing): string {
  const event = { ...out.event };
  const json = (): string => JSON.stringify({ sessionId: env.sessionId, at: env.at, title: sessionTitle.slice(0, 120), event });
  if (out.long) {
    const full = String(event[out.long] ?? "");
    for (let size = full.length; Buffer.byteLength(json(), "utf8") > MAX_PLAIN_BYTES && size > 0; ) {
      size = Math.min(MAX_PLAIN_BYTES, Math.floor(size * 0.85));
      // Sin partir un emoji por la mitad.
      event[out.long] = full.slice(0, size).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
    }
  }
  return json();
}

/** iv (12) + cifrado + sello (16), en base64. El id del dispositivo va atado: en otro móvil no se abre. */
function seal(key: string, deviceId: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  cipher.setAAD(Buffer.from(deviceId, "utf8"));
  return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}
