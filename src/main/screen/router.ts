// Reparte el computer use entre la pantalla de este PC y la del Lemo Host emparejado.
import type { ScreenInfo } from "../../shared/host-protocol";
import type { AssistantEvent, ScreenTarget } from "../../shared/types";
import { afterInput, type BatchProbe, type BatchStart, type BatchWait, type ExecuteOptions, type IComputer, type ToolOutput } from "../computer/types";
import type { HostClient } from "../host/client";
import { RemoteComputer, SCREEN_DISABLED_MESSAGE, hostFailure, type RemoteShot } from "./remote";
import { type IScreenRouter, type ScreenRouterDeps } from "./types";

/** Como mucho un evento remote_screen cada este tiempo; el último siempre se envía. */
const REMOTE_EVENT_INTERVAL_MS = 700;
const DEFAULT_HOST_NAME = "Lemo Host";
const PC_UNAVAILABLE_TEXT = "Ahora trabajo desde el portátil: no puedo usar tu PC desde aquí.";
const NO_HOST_SCREEN_TEXT = "no hay un Lemo Host emparejado.";


/**
 * Etiqueta en español cuando no hay pantalla del PC que la describa (cerebro del portátil): sale en el
 * chat y en el historial de las tareas. Sin coordenadas ni texto tecleado.
 */
const HOST_ONLY_LABELS: Record<string, string> = {
  screenshot: "Mirando la pantalla",
  zoom: "Haciendo zoom",
  left_click: "Haciendo clic",
  right_click: "Haciendo clic derecho",
  middle_click: "Haciendo clic central",
  double_click: "Haciendo doble clic",
  triple_click: "Haciendo triple clic",
  left_click_drag: "Arrastrando el mouse",
  mouse_move: "Moviendo el mouse",
  left_mouse_down: "Manteniendo presionado el botón izquierdo",
  left_mouse_up: "Soltando el botón izquierdo",
  cursor_position: "Consultando la posición del cursor",
  scroll: "Desplazando la pantalla",
  type: "Escribiendo",
  key: "Pulsando teclas",
  hold_key: "Manteniendo una tecla",
  wait: "Esperando",
};

function hostOnlyLabel(name: string): string {
  return HOST_ONLY_LABELS[name] ?? `Acción: ${name}`;
}

export class ScreenRouter implements IScreenRouter {
  private tgt: ScreenTarget = "pc";
  /** Último estado de la pantalla del host (reset o use_screen). */
  private info: ScreenInfo | null = null;
  /** Por qué el host existe pero no se usa, fijado al empezar la conversación. */
  private unusable: string | null = null;
  private remote: RemoteComputer | null = null;
  private remoteClient: HostClient | null = null;
  private lastShotAt = 0;
  private pendingShot: RemoteShot | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: ScreenRouterDeps) {}

  /** false si este router no puede usar el PC (ver ScreenRouterDeps.pcAvailable). */
  private get pcOk(): boolean {
    return this.deps.pcAvailable !== false;
  }

  target(): ScreenTarget {
    return this.tgt;
  }

  isLocal(): boolean {
    return this.tgt === "pc";
  }

  targetLabel(): string {
    return this.tgt === "pc" ? "tu PC" : `${this.hostName()} (portátil)`;
  }

  async reset(): Promise<void> {
    if (!this.pcOk) return this.resetHostOnly();
    try {
      this.info = null;
      this.unusable = null;
      const client = this.deps.host.getClient();
      let next: ScreenTarget = "pc";
      if (this.deps.getSettings().screenDefault === "host" && client) {
        try {
          const info = await client.screenInfo();
          this.info = info;
          if (info.enabled && info.available) next = "host";
          else this.unusable = unusableReason(info);
        } catch (err) {
          this.unusable = hostFailure(err, this.hostName()).message;
        }
      }
      this.setTarget(next, true);
    } catch {
      // Nunca lanza: si algo falla, se queda en este PC.
      this.setTarget("pc", true);
    }
  }

  /** reset() sin PC: siempre el host; si no responde, se dice en promptSection. Nunca lanza. */
  private async resetHostOnly(): Promise<void> {
    this.info = null;
    this.unusable = null;
    this.setTarget("host", true);
    try {
      const client = this.deps.host.getClient();
      if (!client) {
        this.unusable = NO_HOST_SCREEN_TEXT;
        return;
      }
      const info = await client.screenInfo();
      this.info = info;
      if (!(info.enabled && info.available)) this.unusable = unusableReason(info);
    } catch (err) {
      this.unusable = hostFailure(err, this.hostName()).message;
    }
  }

  promptSection(): string {
    if (!this.pcOk) return this.hostOnlyPromptSection();
    const lines = ["## Pantalla"];
    const hasHost = this.deps.host.getClient() !== null;
    if (this.tgt === "host") {
      const size = this.info ? ` (capturas de ${this.info.shotWidth}×${this.info.shotHeight} px)` : "";
      lines.push(
        `Ahora controlas la pantalla de ${this.hostName()} (portátil)${size}. Las coordenadas son las de su última captura.`,
        "En esa pantalla el usuario no la ve en directo: solo ve una vista previa pequeña en el chat. " +
          "Cuando termines, di qué hiciste y qué se ve.",
      );
      lines.push('Si el usuario pide su propio ordenador («en mi PC», «en esta pantalla»), cámbiate con use_screen (machine "pc").');
    } else {
      lines.push("Ahora controlas la pantalla de este PC, la que ve el usuario.");
      if (hasHost && this.unusable) {
        lines.push(
          `El Lemo Host (${this.hostName()}) no se puede usar para la pantalla: ${this.unusable}. ` +
            'Si el usuario lo pide, puedes cambiar a él con use_screen (machine "host") cuando esté disponible.',
        );
      } else if (hasHost) {
        lines.push(
          'Si el usuario pide controlar el portátil («en el host», «en el portátil»), cámbiate con use_screen (machine "host").',
        );
      }
    }
    lines.push("Antes de actuar, toma una captura de pantalla para ver el estado actual.");
    return lines.join("\n");
  }

  /** Sección de pantalla sin PC: solo la del host, o el motivo por el que no se puede usar. */
  private hostOnlyPromptSection(): string {
    if (this.tgt === "host" && !this.unusable && this.info) {
      return [
        "## Pantalla",
        `Ahora controlas la pantalla de ${this.hostName()} (portátil) (capturas de ${this.info.shotWidth}×${this.info.shotHeight} px). Las coordenadas son las de su última captura.`,
        "En esa pantalla el usuario no la ve en directo: solo ve una vista previa pequeña en el chat. Cuando termines, di qué hiciste y qué se ve.",
        "Antes de actuar, toma una captura de pantalla para ver el estado actual.",
      ].join("\n");
    }
    return [
      "## Pantalla",
      `No puedo controlar la pantalla ahora: ${this.unusable ?? NO_HOST_SCREEN_TEXT} No intentes usar el mouse ni el teclado; dile al usuario qué pasa.`,
    ].join("\n");
  }

  async runSwitch(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const machine = input.machine;
    if (machine === "pc" && !this.pcOk) {
      return { text: PC_UNAVAILABLE_TEXT, isError: true };
    }
    if (machine === "pc") {
      this.setTarget("pc", false);
      return { text: "Ahora controlas la pantalla de tu PC. Toma una captura antes de actuar.", isError: false };
    }
    if (machine !== "host") {
      return { text: 'Indica machine: "host" o "pc".', isError: true };
    }
    const client = this.deps.host.getClient();
    if (!client) {
      return { text: "No hay un Lemo Host emparejado, así que no puedo usar su pantalla.", isError: true };
    }
    let info: ScreenInfo;
    try {
      info = await client.screenInfo();
    } catch (err) {
      return { text: hostFailure(err, this.hostName()).message, isError: true };
    }
    this.info = info;
    if (!info.enabled) return { text: SCREEN_DISABLED_MESSAGE, isError: true };
    if (!info.available) return { text: unusableReason(info), isError: true };
    this.setTarget("host", false);
    return {
      text: `Ahora controlas la pantalla de ${this.hostName()} (${info.shotWidth}×${info.shotHeight}). Toma una captura antes de actuar.`,
      isError: false,
    };
  }

  // ---------- IComputer: delega en la pantalla actual ----------

  afterInput(signal: AbortSignal) {
    return afterInput(this.current(), signal);
  }

  screenshot(): ReturnType<IComputer["screenshot"]> {
    return this.current().screenshot();
  }

  execute(name: string, input: Record<string, unknown>, options?: ExecuteOptions): Promise<ToolOutput> {
    return this.current().execute(name, input, options);
  }

  async beginBatch(points: Array<[number, number]>, signal: AbortSignal): Promise<BatchStart | undefined> {
    return this.current().beginBatch?.(points, signal);
  }

  async probe(point: [number, number] | undefined, wait: BatchWait, signal: AbortSignal): Promise<BatchProbe> {
    const probe = await this.current().probe?.(point, wait, signal);
    if (!probe) throw new Error("Esta pantalla no se puede comprobar entre acciones.");
    return probe;
  }

  describe(name: string, input: Record<string, unknown>): string {
    if (this.tgt === "host" && this.deps.host.getClient()) return this.remoteFor().describe(name, input);
    if (!this.pcOk) return this.deps.host.getClient() ? this.remoteFor().describe(name, input) : name;
    return this.deps.local.describe(name, input);
  }

  dispose(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.pendingShot = null;
    if (this.pcOk) this.deps.local.dispose();
  }

  // ---------- Internos ----------

  private current(): IComputer {
    return this.tgt === "pc" && this.pcOk ? this.deps.local : this.remoteFor();
  }

  private hostName(): string {
    return this.deps.host.hostName() ?? DEFAULT_HOST_NAME;
  }

  /** RemoteComputer del host emparejado; se recrea si cambia el cliente (emparejar de nuevo). */
  private remoteFor(): RemoteComputer {
    const client = this.deps.host.getClient();
    if (!client) throw new Error("No hay un Lemo Host emparejado.");
    if (!this.remote || this.remoteClient !== client) {
      this.remote = new RemoteComputer({
        client,
        hostName: this.hostName(),
        describeLocal: (name, input) => (this.pcOk ? this.deps.local.describe(name, input) : hostOnlyLabel(name)),
        onImage: (shot) => this.onHostShot(shot),
      });
      this.remoteClient = client;
    }
    return this.remote;
  }

  private setTarget(next: ScreenTarget, always: boolean): void {
    const changed = next !== this.tgt;
    this.tgt = next;
    if (changed || always) {
      this.deps.emit({ type: "screen_target", target: next, label: this.targetLabel() });
    }
  }

  /** Vista previa del host: como mucho un evento cada 700 ms, y siempre se envía la última captura. */
  private onHostShot(shot: RemoteShot): void {
    this.pendingShot = shot;
    const wait = this.lastShotAt + REMOTE_EVENT_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      this.flushShot();
      return;
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushShot();
      }, wait);
    }
  }

  private flushShot(): void {
    const shot = this.pendingShot;
    if (!shot) return;
    this.pendingShot = null;
    this.lastShotAt = Date.now();
    this.deps.emit({
      type: "remote_screen",
      dataUrl: `data:image/jpeg;base64,${shot.data}`,
      hostName: this.hostName(),
      width: shot.width,
      height: shot.height,
    });
  }
}

/** Motivo en español por el que el host no puede controlar la pantalla. */
function unusableReason(info: ScreenInfo): string {
  if (!info.enabled) return SCREEN_DISABLED_MESSAGE;
  return info.reason ?? "no hay una sesión gráfica disponible";
}
