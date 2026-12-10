// Descarga de un archivo compartido (botón «Descargar» del chat) a una ruta de este PC.
import { promises as fsp } from "node:fs";
import type { SharedFile } from "../../shared/types";
import { HostApiError, HostNetworkError, HostAbortedError, type HostClient } from "../host/client";

export interface DownloadDeps {
  getClient: () => HostClient | null;
}

/**
 * Guarda `file` en `destFile`. Archivos del host: por streaming desde el host. Archivos del PC: copia
 * local. Lanza Error con mensaje en español si no se puede.
 */
export async function downloadToPc(
  file: SharedFile,
  destFile: string,
  deps: DownloadDeps,
  signal?: AbortSignal,
): Promise<void> {
  if (file.machine === "pc") {
    try {
      await fsp.copyFile(file.path, destFile);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("El archivo ya no existe.");
      const message = err instanceof Error ? err.message : "error desconocido";
      throw new Error(`No pude guardar el archivo: ${message}`);
    }
    return;
  }

  const name = file.hostName ?? "host";
  const client = deps.getClient();
  if (!client) throw new Error("No hay ningún host emparejado: no puedo descargar el archivo.");
  try {
    await client.download(file.path, destFile, signal);
  } catch (err) {
    if (err instanceof HostAbortedError) throw err;
    if (err instanceof HostNetworkError) throw new Error(`El portátil (${name}) no responde.`);
    if (err instanceof HostApiError && err.code === "not_found") throw new Error("El archivo ya no existe.");
    throw err;
  }
}
