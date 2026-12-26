// Carpeta del portátil donde se guardan los archivos que el usuario manda desde el chat del móvil.
import { homedir } from "node:os";
import { join } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { isInside } from "../hands-core";
import { hostFlavor } from "./tools";
import { dataHome } from "./util";

/** ~/Lemo/Recibidos (AGENT_INBOX_DIR de host-protocol). */
export function agentInboxDir(): string {
  return join(homedir(), "Lemo", "Recibidos");
}

/**
 * ~/Lemo/Imagenes: las imágenes que Lemo muestra en el chat (ver main/media/outbox.ts). Con
 * LEMO_HOST_HOME (pruebas, otra instalación) van dentro de esa carpeta, para no cruzarse.
 */
export function agentImagesDir(): string {
  return process.env.LEMO_HOST_HOME?.trim() ? join(dataHome(), "Imagenes") : join(homedir(), "Lemo", "Imagenes");
}

/**
 * Comprueba que `path` es un archivo de la carpeta de recibidos y devuelve su ruta real y tamaño,
 * o null si no lo es (no existe, es una carpeta o está fuera).
 */
export async function inboxFile(path: string): Promise<{ path: string; size: number } | null> {
  try {
    const real = await realpath(path);
    const base = await realpath(agentInboxDir());
    if (!isInside(real, base, hostFlavor())) return null;
    const st = await stat(real);
    return st.isFile() ? { path: real, size: st.size } : null;
  } catch {
    return null;
  }
}
