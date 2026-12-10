// Pantalla del Lemo Host: implementa IComputer enviando cada acción por HTTPS (/v1/screen/action).
import type { ScreenActionRequest, ScreenActionResponse } from "../../shared/host-protocol";
import type { IComputer, ToolOutput, ToolOutputBlock } from "../computer/types";
import { HostAbortedError, HostApiError, HostNetworkError, type HostClient } from "../host/client";

export const SCREEN_DISABLED_MESSAGE = "La pantalla del host está desactivada. En el host: «lemo-host screen on».";

/** Captura del host que se muestra en el chat (vista previa en vivo). */
export interface RemoteShot {
  /** JPEG en base64, sin prefijo. */
  data: string;
  width: number;
  height: number;
}

export interface RemoteComputerDeps {
  client: HostClient;
  /** Nombre del host para mensajes y descripciones. */
  hostName: string;
  /** Descripción de la acción en la pantalla local (la de Computer.describe). */
  describeLocal: (name: string, input: Record<string, unknown>) => string;
  /** Se llama con cada captura o zoom del host (para la vista previa en el chat). */
  onImage?: (shot: RemoteShot) => void;
}

/**
 * Convierte un error del cliente del host en un Error con mensaje en español para el usuario y el
 * modelo. Los errores de cancelación, certificado o token se devuelven tal cual.
 */
export function hostFailure(err: unknown, hostName: string): Error {
  if (err instanceof HostAbortedError) return err;
  if (err instanceof HostNetworkError) return new Error(`El portátil (${hostName}) no responde.`);
  if (err instanceof HostApiError) {
    if (err.code === "screen_disabled") return new Error(SCREEN_DISABLED_MESSAGE);
    if (err.code === "screen_unavailable") return new Error(err.message);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export class RemoteComputer implements IComputer {
  private readonly client: HostClient;
  private readonly hostName: string;
  private readonly describeLocal: (name: string, input: Record<string, unknown>) => string;
  private readonly onImage: ((shot: RemoteShot) => void) | undefined;

  constructor(deps: RemoteComputerDeps) {
    this.client = deps.client;
    this.hostName = deps.hostName;
    this.describeLocal = deps.describeLocal;
    this.onImage = deps.onImage;
  }

  async screenshot(): Promise<{ data: string; mediaType: "image/jpeg"; width: number; height: number }> {
    const res = await this.act({ name: "screenshot", input: {} });
    if (!res.image) throw new Error("El host no devolvió ninguna captura.");
    return { data: res.image.data, mediaType: "image/jpeg", width: res.image.width, height: res.image.height };
  }

  async execute(name: string, input: Record<string, unknown>): Promise<ToolOutput> {
    const res = await this.act({ name, input });
    const blocks: ToolOutputBlock[] = [];
    if (res.text !== undefined && res.text !== "") blocks.push({ type: "text", text: res.text });
    if (res.image) {
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: res.image.data },
      });
    }
    if (blocks.length === 0) return "OK";
    if (blocks.length === 1 && blocks[0].type === "text") return blocks[0].text;
    return blocks;
  }

  describe(name: string, input: Record<string, unknown>): string {
    return `${this.describeLocal(name, input)} en ${this.hostName}`;
  }

  /** Nada que liberar: cada petición usa su propia conexión. */
  dispose(): void {}

  /** Envía una acción al host, traduce los errores y avisa de las capturas. */
  private async act(req: ScreenActionRequest): Promise<ScreenActionResponse> {
    let res: ScreenActionResponse;
    try {
      res = await this.client.screenAction(req);
    } catch (err) {
      throw hostFailure(err, this.hostName);
    }
    // La vista previa del chat muestra la pantalla completa: los recortes de zoom no.
    if (res.image && this.onImage && req.name === "screenshot") {
      this.onImage({ data: res.image.data, width: res.image.width, height: res.image.height });
    }
    return res;
  }
}
