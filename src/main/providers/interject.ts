// Mensajes que el usuario escribe mientras Lemo trabaja. El router los guarda en cola y los motores
// los recogen (deps.takeInterjections) después de cada lote de herramientas: van al modelo junto a los
// resultados, para que los lea en su siguiente paso sin esperar a que termine la tarea.
import type { EngineAttachment } from "./attachments";

export interface Interjection {
  /** Id que puso el chat a su burbuja (para quitarle la marca «en cola»). */
  id: string;
  /** Lo que recibe el modelo (texto del usuario o el aviso de solo adjuntos). */
  text: string;
  /** Lo que se guarda en la conversación (texto y nombres de los adjuntos). */
  record: string;
  attachments: EngineAttachment[];
}

const HEADER = "[El usuario te escribió esto mientras trabajabas. Léelo ahora y ajusta lo que estás haciendo: si cambia o cancela la tarea, hazle caso; si solo añade algo, tenlo en cuenta y sigue.]";

/** Une varios mensajes en cola en uno solo para el modelo. */
export function joinInterjections(items: readonly Interjection[]): { text: string; record: string; attachments: EngineAttachment[] } {
  return {
    text: items.map((i) => i.text.trim()).filter(Boolean).join("\n\n"),
    record: items.map((i) => i.record.trim()).filter(Boolean).join("\n\n"),
    attachments: items.flatMap((i) => i.attachments),
  };
}

/** Texto para el modelo cuando el mensaje llega a mitad de la tarea. */
export function interjectionPrompt(text: string): string {
  return `${HEADER}\n\n${text}`;
}
