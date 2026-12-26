// Avisos del portátil en Windows (main process). Mantiene UNA conexión SSE con el cerebro del host
// emparejado y convierte lo que pasa allí en avisos del sistema y en tarjetas de permiso del chat:
//   - notification (tareas programadas, notify_user): aviso de Windows; al pulsarlo se abre la conversación.
//   - approval_request (permiso o petición de ayuda de una conversación del portátil): tarjeta en el chat y,
//     si Lemo no está delante, aviso de Windows. La respuesta vuelve al portátil (id con prefijo "host:").
//   - approval_resolved: se cierran la tarjeta y su aviso.
//   - secure_form_request / secure_form_resolved: igual, con la tarjeta de formulario seguro. Los valores
//     se mandan al portátil (submitSecureForm) y no se guardan aquí.
//   - pc_request / pc_cancel: encargos del portátil para este PC (van a PcTasks, ver pc-tasks.ts).
// Empieza «desde ahora»: no reproduce el historial. Tras una caída reconecta con el cursor (after + epoch).
import { Notification, nativeImage } from "electron";
import type { AgentEnvelope, BrainStatus, SecureFormField, SecureFormSpec } from "../../shared/host-protocol";
import { threadOf } from "../../shared/main-thread";
import type { ErrandView } from "../../shared/notices";
import type { AssistantEvent } from "../../shared/types";
import { HostAbortedError, HostApiError, HostError, type HostClient } from "./client";
import {
  EnvelopeCursor,
  RETRY_MIN_MS,
  RecentIds,
  clipText,
  isOlderThan,
  nextRetryDelay,
  type EnvelopeVerdict,
} from "./event-stream";

/** Prefijo de los ids de permisos del portátil en el chat: respondApproval los envía al host. */
export const HOST_APPROVAL_PREFIX = "host:";

/** Eventos más viejos que esto (reloj del host) no se avisan: son un reenvío tras reconectar. */
const MAX_EVENT_AGE_MS = 2 * 60_000;
/** Al conectar se muestran los permisos pendientes de los últimos 30 min. */
const PENDING_MAX_AGE_MS = 30 * 60_000;
/** Ids recordados para no avisar dos veces. */
const REMEMBERED_IDS = 200;
const NOTIFY_TEXT_MAX = 250;
const TITLE_MAX = 120;
const SESSION_TITLE_MAX = 80;
const APPROVAL_BODY_MAX = 200;

export interface HostAlertsDeps {
  /** Cliente del host emparejado (cambia al emparejar o desvincular), o null. */
  getClient: () => HostClient | null;
  /** true si hace falta la conexión (ajuste hostAlerts o acceptHostTasks). */
  enabled: () => boolean;
  /** Ajuste hostAlerts: avisos y tarjetas de permiso. Sin él, la conexión solo sirve para los encargos. */
  alerts: () => boolean;
  /** Encargos del portátil (pc_request y pc_cancel). */
  onPcEvent: (event: Record<string, unknown>) => void;
  /** Se conectó (o reconectó) con el host. */
  onConnected: () => void;
  /** Se escribió en la conversación principal desde el móvil. */
  onThreadsChanged?: () => void;
  /** Envía un evento a la ventana de Lemo (no pasa por el historial de conversaciones). */
  emit: (event: AssistantEvent) => void;
  /** true si Lemo está visible y con el foco: entonces no hace falta aviso de Windows para sus permisos. */
  lemoInFront: () => boolean;
  /** Muestra Lemo (al pulsar un aviso de permiso). */
  showLemo: () => void;
  /** Muestra una conversación guardada (al pulsar un aviso de una tarea). */
  openSession: (sessionId: string) => void;
  /** Icono de la app para los avisos. */
  iconPath: string;
  /** Encargos del portátil sin terminar (lista completa; vacía al perder la conexión). */
  onErrands?: (list: ErrandView[]) => void;
  /** Cambió el número de formularios seguros del portátil en el chat. */
  onFormsChange?: (open: number) => void;
}

/** Formulario seguro del portátil que está en el chat y sin cerrar. */
interface PendingForm {
  spec: SecureFormSpec;
  deadline: number;
  sessionTitle?: string;
}

/** Lee la definición de un formulario de un evento o del estado del host (nunca trae valores). */
function formSpec(raw: Record<string, unknown>): SecureFormSpec | null {
  const title = str(raw.title);
  if (!title || !Array.isArray(raw.fields)) return null;
  const fields: SecureFormField[] = [];
  for (const f of raw.fields) {
    if (typeof f !== "object" || f === null) continue;
    const r = f as Record<string, unknown>;
    const name = str(r.name);
    const label = str(r.label);
    const kind = r.kind === "email" || r.kind === "password" || r.kind === "code" ? r.kind : "text";
    if (!name || !label) continue;
    fields.push({ name, label, kind, secret: r.secret === true });
  }
  if (fields.length === 0) return null;
  return {
    title,
    ...(str(raw.reason) ? { reason: str(raw.reason) } : {}),
    ...(str(raw.site) ? { site: str(raw.site) } : {}),
    fields,
  };
}

function formEvent(hostId: string, form: PendingForm): AssistantEvent {
  return {
    type: "secure_form_request",
    id: HOST_APPROVAL_PREFIX + hostId,
    deadline: form.deadline,
    source: "host",
    ...(form.sessionTitle ? { sessionTitle: form.sessionTitle } : {}),
    ...form.spec,
  };
}

/** Permiso del portátil que está en el chat y sin cerrar. */
interface PendingCard {
  summary: string;
  kind?: "handoff";
  choices?: string[];
  sessionTitle?: string;
}

interface ApprovalRequest {
  id: string;
  sessionId: string;
  summary: string;
  kind?: "handoff";
  choices?: string[];
}

/** Lo que está en marcha en el portátil. Los encargos van sin enlace: su conversación aún no ha llegado entera a este PC. */
function openWork(errands: unknown, bots: unknown): ErrandView[] {
  const list = (value: unknown): ErrandView[] =>
    Array.isArray(value) ? value.filter((e) => typeof e?.id === "string" && typeof e.title === "string" && typeof e.label === "string") : [];
  return [
    ...list(errands).map((e) => ({ ...e, linked: false })),
    ...list(bots).filter((e) => typeof e.bot?.thread === "string" && typeof e.bot.from === "string"),
  ];
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Primera línea con texto del resumen (el resto son detalles: comando, rutas…). */
function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

function cardEvent(hostId: string, card: PendingCard): AssistantEvent {
  return {
    type: "approval_request",
    id: HOST_APPROVAL_PREFIX + hostId,
    summary: card.summary,
    choices: card.choices,
    ...(card.kind ? { kind: card.kind } : {}),
    source: "host",
    ...(card.sessionTitle ? { sessionTitle: card.sessionTitle } : {}),
  };
}

export class HostAlerts {
  private client: HostClient | null = null;
  private controller: AbortController | null = null;
  private readonly cursor = new EnvelopeCursor();
  /** Hora del host menos la de este equipo (ms), medida con la cabecera Date. */
  private clockOffsetMs = 0;
  /** Avisos y permisos ya tratados (para no repetirlos al reconectar). Clave: "n:<id>" o "a:<id>". */
  private readonly seen = new RecentIds(REMEMBERED_IDS);
  /** Permisos ya cerrados (respondidos, cancelados o caducados), por id del host. */
  private readonly closed = new RecentIds(REMEMBERED_IDS);
  /** Tarjetas de permiso en el chat y sin cerrar, por id del host. */
  private readonly cards = new Map<string, PendingCard>();
  /** Formularios seguros en el chat y sin cerrar, por id del host. */
  private readonly forms = new Map<string, PendingForm>();
  /**
   * Avisos de Windows abiertos, por clave. Hay que guardar la referencia: si no, Electron los recoge y
   * dejan de llegar sus clics.
   */
  private readonly toasts = new Map<string, Notification>();
  private disposed = false;

  constructor(private readonly deps: HostAlertsDeps) {}

  /**
   * Ajusta la conexión a lo que toca: una sola si hay host emparejado y el ajuste está activo, ninguna si
   * no. Llamar al arrancar, al cambiar ajustes, al cambiar el estado del host y al emparejar o desvincular.
   */
  refresh(): void {
    if (this.disposed) return;
    const next = this.deps.enabled() ? this.deps.getClient() : null;
    if (next === this.client) return;
    this.stop();
    this.client = next;
    if (next) this.start(next);
  }

  /**
   * Respuesta de un permiso del portátil (id "host:<id>") desde el chat. 404 = ya estaba respondido o
   * caducado: se cierra. Otro fallo: el permiso sigue pendiente en el portátil y la tarjeta vuelve a salir.
   */
  async respond(id: string, allow: boolean, choice?: number): Promise<void> {
    if (!id.startsWith(HOST_APPROVAL_PREFIX)) return;
    const hostId = id.slice(HOST_APPROVAL_PREFIX.length);
    const client = this.deps.getClient();
    if (!client) {
      this.closeApproval(hostId);
      return;
    }
    try {
      await client.respondAgentApproval({ id: hostId, allow, choice });
      this.closeApproval(hostId);
    } catch (err) {
      if (err instanceof HostApiError && err.status === 404) {
        this.closeApproval(hostId);
        return;
      }
      const card = this.cards.get(hostId);
      if (card) this.deps.emit(cardEvent(hostId, card));
      this.deps.emit({ type: "error", message: "No pude enviar tu respuesta al portátil. El permiso sigue pendiente." });
    }
  }

  /**
   * Valores (o, con null, cancelación) de un formulario del portátil (id "host:<id>"). true si llegó o ya
   * no estaba pendiente (404: se cierra). false si falló: la tarjeta sigue y se puede reintentar.
   */
  async submitForm(id: string, values: Record<string, string> | null): Promise<boolean> {
    if (!id.startsWith(HOST_APPROVAL_PREFIX)) return false;
    const hostId = id.slice(HOST_APPROVAL_PREFIX.length);
    const client = this.deps.getClient();
    if (!client) {
      this.closeForm(hostId);
      return true;
    }
    try {
      await client.submitSecureForm(values === null ? { id: hostId, cancel: true } : { id: hostId, values });
      this.closeForm(hostId);
      return true;
    } catch (err) {
      if (err instanceof HostApiError && err.status === 404) {
        this.closeForm(hostId);
        return true;
      }
      this.deps.emit({ type: "error", message: "No pude enviar el formulario al portátil. Sigue pendiente: vuelve a intentarlo." });
      return false;
    }
  }

  /** Apaga la conexión y cierra los avisos (al salir de la app). */
  dispose(): void {
    this.disposed = true;
    this.stop();
    this.client = null;
    // Los avisos (recordatorios, resultados) se quedan en el centro de notificaciones de Windows;
    // los permisos se quitan porque ya no se pueden responder desde aquí.
    for (const key of [...this.toasts.keys()]) if (key.startsWith("a:") || key.startsWith("f:")) this.closeToast(key);
    this.toasts.clear();
  }

  // ---------- Conexión ----------

  private start(client: HostClient): void {
    this.controller = new AbortController();
    this.cursor.reset();
    void this.loop(client, this.controller.signal);
  }

  private stop(): void {
    if (this.controller) this.deps.onErrands?.([]);
    this.controller?.abort();
    this.controller = null;
    this.cursor.reset();
  }

  /** Bucle de conexión: reconecta con espera creciente (2 s → 60 s) hasta que se cancele. */
  private async loop(client: HostClient, signal: AbortSignal): Promise<void> {
    let delay = RETRY_MIN_MS;
    while (!signal.aborted) {
      try {
        await client.streamAgentEvents(
          this.cursor.query(),
          {
            onOpen: (hostNow) => {
              if (signal.aborted) return;
              delay = RETRY_MIN_MS;
              if (hostNow !== undefined) this.clockOffsetMs = hostNow - Date.now();
              this.deps.onConnected();
              void this.syncPending(client, signal);
            },
            onEnvelope: (envelope) => this.onEnvelope(client, envelope, signal),
          },
          signal,
        );
        if (signal.aborted) return;
        this.deps.onErrands?.([]);
        console.log("Avisos del portátil: se cerró la conexión; reconecto.");
      } catch (err) {
        if (signal.aborted || err instanceof HostAbortedError) return;
        this.deps.onErrands?.([]);
        console.warn(`Avisos del portátil: sin conexión (${err instanceof HostError ? err.message : "error"}).`);
      }
      await sleep(delay, signal);
      delay = nextRetryDelay(delay);
    }
  }

  private hostNow(): number {
    return Date.now() + this.clockOffsetMs;
  }

  private onEnvelope(client: HostClient, envelope: AgentEnvelope, signal: AbortSignal): void {
    if (signal.aborted) return;
    const verdict: EnvelopeVerdict = this.cursor.accept(envelope);
    if (verdict === "duplicate") return;
    // El host reinició (otro epoch): el estado de los permisos se recarga; los sobres viejos no se avisan.
    if (verdict === "epoch") {
      void this.syncPending(client, signal);
      return;
    }
    if (isOlderThan(envelope.at, this.hostNow(), MAX_EVENT_AGE_MS)) return;

    const event = envelope.event;
    if (event.type === "pc_request" || event.type === "pc_cancel") {
      this.deps.onPcEvent(event);
      return;
    }
    if (!this.deps.alerts()) return;
    switch (event.type) {
      case "notification":
        this.onNotification(envelope.sessionId, event);
        break;
      case "approval_request": {
        const id = str(event.id);
        if (id === undefined) break;
        void this.showApproval(
          client,
          {
            id,
            sessionId: envelope.sessionId,
            summary: str(event.summary) ?? "",
            choices: Array.isArray(event.choices) ? event.choices.filter((v): v is string => typeof v === "string") : undefined,
            ...(event.kind === "handoff" ? { kind: "handoff" as const } : {}),
          },
          true,
          signal,
        );
        break;
      }
      case "approval_resolved": {
        const id = str(event.id);
        if (id !== undefined) this.closeApproval(id);
        break;
      }
      case "secure_form_request": {
        const id = str(event.id);
        const spec = formSpec(event);
        if (id === undefined || !spec) break;
        const deadline = typeof event.deadline === "number" ? event.deadline : this.hostNow() + 10 * 60_000;
        void this.showForm(client, id, envelope.sessionId, spec, deadline, true, signal);
        break;
      }
      case "secure_form_resolved": {
        const id = str(event.id);
        if (id !== undefined) this.closeForm(id);
        break;
      }
      case "resync":
        void this.syncPending(client, signal);
        break;
      case "errands":
        this.deps.onErrands?.(openWork(event.list, event.bots));
        break;
      case "session_updated":
      case "main_changed":
        if (threadOf(envelope.sessionId) !== undefined) this.deps.onThreadsChanged?.();
        break;
      case "bots_changed":
        this.deps.onThreadsChanged?.();
        break;
      default:
        // tasks_changed… no avisan.
        break;
    }
  }

  // ---------- Avisos y permisos ----------

  private onNotification(sessionId: string, event: Record<string, unknown>): void {
    const id = str(event.id);
    if (id === undefined || !this.seen.add(`n:${id}`)) return;
    const title = clipText(str(event.title) ?? "", TITLE_MAX) || "Lemo";
    const text = clipText(str(event.text) ?? "", NOTIFY_TEXT_MAX);
    this.toast(`n:${id}`, title, text, () => {
      if (sessionId !== "") this.deps.openSession(sessionId);
      else this.deps.showLemo();
    });
    console.log("Aviso del portátil recibido.");
  }

  /**
   * Muestra la tarjeta de un permiso del portátil y, si Lemo no está delante y `notify`, un aviso de
   * Windows. El título de la conversación se pide al host (si falla, la tarjeta sale sin él).
   */
  private async showApproval(client: HostClient, req: ApprovalRequest, notify: boolean, signal: AbortSignal): Promise<void> {
    if (this.closed.has(req.id) || !this.seen.add(`a:${req.id}`)) return;
    const sessionTitle = await this.titleOf(client, req.sessionId);
    // Respondido o cerrado mientras se pedía el título: no hay nada que mostrar.
    if (signal.aborted || this.closed.has(req.id)) return;

    const card: PendingCard = {
      summary: req.summary,
      choices: req.choices,
      ...(req.kind ? { kind: req.kind } : {}),
      ...(sessionTitle ? { sessionTitle } : {}),
    };
    this.cards.set(req.id, card);
    this.deps.emit(cardEvent(req.id, card));

    if (notify && !this.deps.lemoInFront()) {
      const line = firstLine(req.summary);
      const body = sessionTitle ? `${line} · ${sessionTitle}` : line;
      this.toast(
        `a:${req.id}`,
        req.choices ? "Lemo tiene una pregunta" : req.kind === "handoff" ? "Lemo necesita tu ayuda" : "Lemo pide permiso",
        clipText(body, APPROVAL_BODY_MAX),
        () => this.deps.showLemo(),
      );
    }
  }

  /** Muestra la tarjeta de un formulario del portátil y, si Lemo no está delante y `notify`, un aviso. */
  private async showForm(
    client: HostClient,
    hostId: string,
    sessionId: string,
    spec: SecureFormSpec,
    deadline: number,
    notify: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.closed.has(hostId) || !this.seen.add(`f:${hostId}`)) return;
    const sessionTitle = await this.titleOf(client, sessionId);
    if (signal.aborted || this.closed.has(hostId)) return;
    // El plazo llega con el reloj del host: se pasa al de este equipo.
    const form: PendingForm = { spec, deadline: deadline - this.clockOffsetMs, ...(sessionTitle ? { sessionTitle } : {}) };
    this.forms.set(hostId, form);
    this.deps.onFormsChange?.(this.forms.size);
    this.deps.emit(formEvent(hostId, form));
    if (notify && !this.deps.lemoInFront()) {
      this.toast(`f:${hostId}`, "Lemo te pide datos", clipText(spec.title, APPROVAL_BODY_MAX), () => this.deps.showLemo());
    }
  }

  private closeForm(hostId: string): void {
    this.closed.add(hostId);
    const had = this.forms.delete(hostId);
    this.closeToast(`f:${hostId}`);
    this.deps.emit({ type: "secure_form_cancelled", id: HOST_APPROVAL_PREFIX + hostId });
    if (had) this.deps.onFormsChange?.(this.forms.size);
  }

  /** Permisos pendientes del host (GET /v1/brain/status) que aún no se mostraron. */
  private async syncPending(client: HostClient, signal: AbortSignal): Promise<void> {
    if (!this.deps.alerts()) return;
    let status: BrainStatus;
    try {
      status = await client.brainStatus();
    } catch {
      // Se volverá a mirar al reconectar.
      return;
    }
    if (signal.aborted) return;
    this.deps.onErrands?.(openWork(status.errands, status.botWork));
    const now = this.hostNow();
    for (const pending of status.approvals ?? []) {
      if (isOlderThan(pending.at, now, PENDING_MAX_AGE_MS)) continue;
      // Al arrancar, solo un handoff tiene aviso de Windows: el resto, solo la tarjeta.
      await this.showApproval(
        client,
        {
          id: pending.id,
          sessionId: pending.sessionId,
          summary: pending.summary,
          choices: pending.choices,
          ...(pending.kind === "handoff" ? { kind: "handoff" as const } : {}),
        },
        pending.kind === "handoff",
        signal,
      );
    }
    for (const form of status.secureForms ?? []) {
      if (now >= form.deadline) continue;
      const spec = formSpec(form as unknown as Record<string, unknown>);
      if (spec) await this.showForm(client, form.id, form.sessionId, spec, form.deadline, false, signal);
    }
  }

  private async titleOf(client: HostClient, sessionId: string): Promise<string | undefined> {
    if (sessionId === "") return undefined;
    try {
      const { items } = await client.agentSessions();
      const found = items.find((s) => s.id === sessionId);
      return found?.title ? clipText(found.title, SESSION_TITLE_MAX) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Cierra un permiso: quita su tarjeta y su aviso, y lo avisa a la ventana. */
  private closeApproval(hostId: string): void {
    this.closed.add(hostId);
    this.cards.delete(hostId);
    this.closeToast(`a:${hostId}`);
    this.deps.emit({ type: "approval_cancelled", id: HOST_APPROVAL_PREFIX + hostId });
  }

  // ---------- Avisos de Windows ----------

  private toast(key: string, title: string, body: string, onClick: () => void): void {
    if (!Notification.isSupported()) return;
    this.closeToast(key);
    const toast = new Notification({
      title,
      body,
      icon: nativeImage.createFromPath(this.deps.iconPath),
      silent: false,
    });
    this.toasts.set(key, toast);
    toast.on("click", () => {
      if (this.toasts.get(key) === toast) this.toasts.delete(key);
      onClick();
    });
    toast.on("close", () => {
      if (this.toasts.get(key) === toast) this.toasts.delete(key);
    });
    toast.show();
  }

  private closeToast(key: string): void {
    const toast = this.toasts.get(key);
    if (!toast) return;
    this.toasts.delete(key);
    toast.close();
  }
}
