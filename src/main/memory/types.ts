// Contrato de la memoria a largo plazo (main process).
import type { MemoryItem } from "../../shared/types";

/** Máximo de recuerdos guardados. A la IA solo le llegan los que vienen al caso (ver tool.ts). */
export const MAX_MEMORIES = 1_000;
/** Máximo de caracteres por recuerdo. */
export const MAX_MEMORY_TEXT = 500;

export interface IMemory {
  /** En la conversación de un bot, quién es: lo que se guarda sin decir otra cosa es solo suyo (ver view.ts). */
  readonly own?: { id: string; name: string };
  /** Copia de los recuerdos, del más antiguo al más reciente. */
  list(): MemoryItem[];
  /**
   * Añade un recuerdo y lo guarda cifrado. Recorta espacios; lanza Error (en español) si el
   * texto queda vacío, supera MAX_MEMORY_TEXT o ya hay MAX_MEMORIES. Si ya existe uno con el
   * mismo texto (sin distinguir mayúsculas), lo devuelve sin duplicarlo.
   */
  add(text: string): Promise<MemoryItem>;
  /** Cambia el texto de un recuerdo. Lanza Error si el id no existe o el texto no es válido. */
  update(id: string, text: string): Promise<MemoryItem>;
  /** Borra un recuerdo. Lanza Error si el id no existe. */
  remove(id: string): Promise<void>;
  /** Borra todos los recuerdos. */
  clear(): Promise<void>;
}
