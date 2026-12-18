// Encargos del portátil en el PC (main process). Si el usuario encendió «Aceptar encargos del portátil»,
// avisa al cerebro del host cada PC_STATUS_INTERVAL_MS (POST /v1/agent/pc/status) y, cuando llega un
// pc_request por el flujo de eventos (ver host-alerts.ts), lo hace aquí con el Lemo del PC en una
// conversación nueva y devuelve su respuesta final (POST /v1/agent/pc/result). Un encargo a la vez.
// Nunca registra el texto de los encargos ni las respuestas.
import os from "node:os";
import { PC_STATUS_INTERVAL_MS, PC_TASK_MAX_CHARS, type PcResultRequest } from "../../shared/host-protocol";
import { HostApiError, type HostClient } from "./client";
import { RecentIds } from "./event-stream";

const REMEMBERED_IDS = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface PcTaskOutcome {
  ok: boolean;
  text: string;
}

export interface PcTasksDeps {
  getClient: () => HostClient | null;
  /** Ajuste acceptHostTasks. */
  enabled: () => boolean;
  /** Lemo del PC está trabajando (o con permisos pendientes). */
  busy: () => boolean;
  /** Hace el encargo en una conversación nueva y devuelve la respuesta final. Nunca lanza. */
  run: (task: string) => Promise<PcTaskOutcome>;
  /** Detiene lo que esté haciendo Lemo (Detener desde el portátil o el móvil). */
  stop: () => void;
  /** Captura de la pantalla principal para el resultado. */
  screenshot: () => Promise<{ data: string; mediaType: "image/jpeg" | "image/png"; width: number; height: number }>;
}

export class PcTasks {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Encargo en curso. */
  private current: { id: string; cancelled: boolean } | null = null;
  private readonly seen = new RecentIds(REMEMBERED_IDS);
  /** Último estado enviado al host (para avisar una vez al apagarlo). */
  private lastSent: boolean | undefined;
  private oldHost = false;

  constructor(private readonly deps: PcTasksDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), PC_STATUS_INTERVAL_MS);
    void this.tick();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Ajustes cambiados, host emparejado o reconectado: avisa enseguida. */
  refresh(): void {
    this.oldHost = false;
    void this.tick();
  }

  /** Id del encargo en curso (sus permisos se piden en el portátil), o null. */
  activeTaskId(): string | null {
    return this.current && !this.current.cancelled ? this.current.id : null;
  }

  private async tick(): Promise<void> {
    const client = this.deps.getClient();
    if (!client || this.oldHost) return;
    const enabled = this.deps.enabled();
    // Apagado: solo se avisa una vez (para que el portátil deje de ofrecer la herramienta enseguida).
    if (!enabled && this.lastSent !== true) return;
    try {
      await client.pcStatus({ enabled, name: os.hostname().slice(0, 60), busy: this.current !== null || this.deps.busy() });
      this.lastSent = enabled;
    } catch (err) {
      // Lemo Host sin esta función: no se insiste hasta que cambie algo.
      if (err instanceof HostApiError && (err.status === 404 || err.status === 405)) this.oldHost = true;
    }
  }

  /** pc_request del flujo de eventos. */
  onRequest(event: Record<string, unknown>): void {
    const id = typeof event.id === "string" && ID_RE.test(event.id) ? event.id : undefined;
    if (!id || !this.seen.add(id)) return;
    const task = typeof event.task === "string" ? event.task.slice(0, PC_TASK_MAX_CHARS).trim() : "";
    const screenshot = event.screenshot === true;
    if (!this.deps.enabled()) {
      void this.reply({ id, ok: false, text: "El usuario no permite encargos del portátil en este PC." });
      return;
    }
    if (task === "") {
      void this.reply({ id, ok: false, text: "El encargo llegó vacío." });
      return;
    }
    if (this.current || this.deps.busy()) {
      void this.reply({ id, ok: false, text: "El Lemo del PC está ocupado con otra tarea. Inténtalo dentro de un rato." });
      return;
    }
    void this.run(id, task, screenshot);
  }

  /** pc_cancel del flujo de eventos. */
  onCancel(event: Record<string, unknown>): void {
    if (!this.current || event.id !== this.current.id || this.current.cancelled) return;
    this.current.cancelled = true;
    this.deps.stop();
  }

  private async run(id: string, task: string, screenshot: boolean): Promise<void> {
    const job = { id, cancelled: false };
    this.current = job;
    void this.tick();
    console.log("Encargo del portátil recibido.");
    let result: PcResultRequest;
    try {
      const out = await this.deps.run(task);
      result = { id, ok: out.ok, text: out.text };
      if (out.ok && screenshot && !job.cancelled) {
        try {
          const shot = await this.deps.screenshot();
          result = { ...result, image: shot.data, mediaType: shot.mediaType, width: shot.width, height: shot.height };
        } catch {
          result.text += "\n\n(No pude tomar la captura final del PC.)";
        }
      }
    } catch {
      result = { id, ok: false, text: "El Lemo del PC tuvo un error al hacer el encargo." };
    } finally {
      this.current = null;
    }
    if (!job.cancelled) await this.reply(result);
    console.log(job.cancelled ? "Encargo del portátil detenido." : "Encargo del portátil terminado.");
    void this.tick();
  }

  private async reply(result: PcResultRequest): Promise<void> {
    const client = this.deps.getClient();
    if (!client) return;
    try {
      await client.pcResult(result);
    } catch (err) {
      // 404: el portátil ya no lo espera (lo detuvieron o caducó).
      if (!(err instanceof HostApiError && err.status === 404)) console.warn("No pude enviar al portátil la respuesta del encargo.");
    }
  }
}
