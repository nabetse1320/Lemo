// Herramienta end_call: Lemo cuelga la llamada de voz en curso cuando el usuario se lo pide.
// La ventana (src/renderer/call.ts) cuelga al terminar de leer la respuesta, que lleva la despedida.

import type { AssistantEvent } from "../shared/types";

export const END_CALL_TOOL_NAME = "end_call";

/** Indicación para el modelo cuando el mensaje llega por voz en una llamada (no se guarda). */
export const VOICE_CALL_HINT =
  "(Te lo dije por voz en una llamada: responde como en una conversación hablada, breve y natural, en una a tres frases, sin Markdown, listas, emojis ni enlaces; si hace falta algo largo, resúmelo y ofrece seguir.)";

export const END_CALL_TOOL_DESCRIPTION =
  "Cuelga la llamada de voz en curso. Úsala cuando el usuario pida terminar o colgar la llamada, o se despida " +
  "para acabarla («cuelga», «ya está, gracias, adiós», «termina la llamada»). Incluye en tu respuesta una despedida " +
  "breve: la llamada se cuelga cuando termines de decirla. No la uses fuera de una llamada, ni para acabar una tarea, " +
  "ni si el usuario solo se despide de otra persona o habla de colgar otra cosa.";

export const END_CALL_TOOL_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

/** Estado de la llamada de voz de la ventana (main.ts lo mantiene con IPC.callState). */
export interface IVoiceCall {
  active(): boolean;
}

export interface EndCallResult {
  label: string;
  text: string;
  isError: boolean;
}

/** Ejecuta end_call: avisa a la ventana para que cuelgue tras leer la respuesta. */
export function runEndCall(call: IVoiceCall | undefined, emit: (event: AssistantEvent) => void): EndCallResult {
  if (!call?.active()) {
    return { label: "", text: "No hay ninguna llamada de voz en curso.", isError: true };
  }
  emit({ type: "end_call" });
  return {
    label: "Colgando la llamada",
    text: "Hecho: la llamada se colgará en cuanto termines tu respuesta. Despídete en una frase corta y no hagas nada más.",
    isError: false,
  };
}
