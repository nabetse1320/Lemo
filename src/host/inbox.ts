// Carpeta del portátil donde se guardan los archivos que el usuario manda desde el chat del móvil.
import { homedir } from "node:os";
import { join } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { isInside } from "../hands-core";
import { hostFlavor } from "./tools";

/** ~/Lemo/Recibidos (AGENT_INBOX_DIR de host-protocol). */
export function agentInboxDir(): string {
  return join(homedir(), "Lemo", "Recibidos");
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
