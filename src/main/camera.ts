// Cámara del PC (herramienta camera): Lemo mira la vida real cuando el usuario se lo pide.
// La foto la toma la ventana de Lemo (getUserMedia), que enseña la vista previa mientras mira:
// main le pide una foto por IPC (IPC.cameraRequest) y espera la respuesta (IPC.cameraResult).
import type { CameraResult } from "../shared/types";

export const CAMERA_TOOL_NAME = "camera";

export const CAMERA_TOOL_DESCRIPTION =
  "Cámara web de este PC: toma una foto ahora y te la devuelve para que veas lo que hay delante (el usuario, un objeto, " +
  "un papel, su entorno). Úsala SOLO cuando el usuario te pida que mires algo de la vida real («mira esto», «¿qué ves?», " +
  "«¿qué tengo en la mano?»); nunca por tu cuenta ni para vigilar. Mientras miras, el usuario ve la vista previa y la foto queda en el chat. " +
  "Si la foto sale oscura, movida o no se ve lo que pidió, dile cómo colocarlo y vuelve a mirar. No es la pantalla: para la pantalla usa computer.";

export const CAMERA_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    reason: {
      type: "string",
      description: "Qué vas a mirar, en pocas palabras (se muestra al usuario mientras miras), p. ej. «lo que tienes en la mano».",
    },
  },
  additionalProperties: false,
} as const;

export interface CameraImage {
  data: string;
  mediaType: "image/jpeg";
  width: number;
  height: number;
}

export interface CameraRunResult {
  label: string;
  text: string;
  isError: boolean;
  image?: CameraImage;
}

export interface ICamera {
  /** Toma una foto con la cámara del PC. Nunca lanza. */
  run(input: Record<string, unknown>, signal: AbortSignal): Promise<CameraRunResult>;
}

/** Lo que tarda como mucho la ventana en abrir la cámara y hacer la foto. */
const CAPTURE_TIMEOUT_MS = 25_000;
const REASON_MAX = 80;

export class RendererCamera implements ICamera {
  private readonly pending = new Map<string, (r: CameraResult) => void>();
  private seq = 0;

  /** `request` manda la petición a la ventana de Lemo; false si no hay ventana. */
  constructor(private readonly request: (id: string, reason: string) => boolean) {}

  /** Respuesta de la ventana (IPC.cameraResult). */
  resolve(id: unknown, result: unknown): void {
    if (typeof id !== "string") return;
    const done = this.pending.get(id);
    if (!done) return;
    this.pending.delete(id);
    done(isCameraResult(result) ? result : { ok: false, error: "La foto no llegó bien." });
  }

  async run(input: Record<string, unknown>, signal: AbortSignal): Promise<CameraRunResult> {
    const label = "Mirando por la cámara";
    if (signal.aborted) return { label, text: "Detenido por el usuario.", isError: true };
    const raw = typeof input.reason === "string" ? input.reason.trim() : "";
    const reason = raw.length > REASON_MAX ? `${raw.slice(0, REASON_MAX - 1)}…` : raw;
    const id = `cam-${Date.now()}-${++this.seq}`;

    const result = await new Promise<CameraResult>((resolve) => {
      const finish = (r: CameraResult): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        resolve(r);
      };
      const onAbort = (): void => finish({ ok: false, error: "Detenido por el usuario." });
      const timer = setTimeout(() => finish({ ok: false, error: "La cámara no respondió a tiempo." }), CAPTURE_TIMEOUT_MS);
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, finish);
      if (!this.request(id, reason)) finish({ ok: false, error: "La ventana de Lemo no está lista." });
    });

    if (!result.ok) {
      return { label, text: `No pude usar la cámara: ${result.error}`, isError: true };
    }
    return {
      label,
      text: `Foto de la cámara (${result.width}x${result.height}).`,
      isError: false,
      image: { data: result.data, mediaType: "image/jpeg", width: result.width, height: result.height },
    };
  }
}

function isCameraResult(v: unknown): v is CameraResult {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  if (r.ok === true) {
    return typeof r.data === "string" && r.data.length > 0 && typeof r.width === "number" && typeof r.height === "number";
  }
  return r.ok === false && typeof r.error === "string";
}
