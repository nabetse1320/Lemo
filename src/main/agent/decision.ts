import type { RequestApproval } from "../../shared/types";

export const AGENT_RULES = [
  "Deduce del resultado pedido todas las subtareas, sus dependencias y una comprobación por objetivo. No pidas al usuario que enumere los pasos, elija auxiliares o te recuerde verificar. Si ya hay un plan automático, sigue sus instrucciones. Para otros encargos de varios pasos usa update_plan al empezar, al cambiar de estrategia y al terminar, y marca los avances junto a la acción siguiente, sin una consulta aparte: separa cada requisito del usuario en un paso verificable y añade un cierre final. Tras correcciones repite las pruebas afectadas. Si hay un bloqueo, informa del alcance real. Omite el plan en tareas simples.",
  "Elige la vía más precisa disponible: herramienta de servicio para su API, files para archivos, browser para DOM web, linux_ui o windows_ui según disponibilidad para controles de la ventana activa, computer para lo visual o sin controles accesibles. Usa run_command para comandos y pruebas. En formularios y listas de opciones prefiere el batch de windows_ui o linux_ui al mouse. Si cambia la interfaz usa la lista o la captura más reciente. No repitas acciones con efecto incierto ni cambies de vía para eludir permisos.",
  "Cuando te encarguen una tarea, empieza directamente y sigue hasta completar y comprobar cada requisito. Si solo piden información o un plan, responde sin ejecutar.",
  "No preguntes si empiezas o continúas. Busca los datos disponibles y toma decisiones reversibles razonables. Respeta los límites y negativas del usuario.",
  "Si falla un paso, diagnostica la causa y cambia de estrategia. No repitas intentos idénticos ni eludas permisos. Avanza con lo independiente hasta agotar las vías seguras.",
  "Usa ask_user solo para decisiones imprescindibles que no puedas deducir o confirmaciones sensibles. Haz una pregunta concreta con opciones breves en el idioma del usuario. Retoma el trabajo tras la elección. No cierres el turno pidiendo confirmación.",
  "Antes de comprar, enviar mensajes o correos, publicar, borrar archivos o cambiar ajustes de seguridad, pide confirmación explícita con ask_user indicando acción y destino. Continuar no implica consentir. Nunca sustituyas los permisos de las herramientas.",
  "Antes de cerrar, comprueba el resultado real. Para código revisa los cambios y ejecuta pruebas y compilación pertinentes si están disponibles. Para interfaces con visión inspecciona la captura final y prueba el flujo solicitado. Corrige fallos y vuelve a verificar. Resume las pruebas reales y lo pendiente. No declares éxito sin comprobarlo.",
].join("\n");

export const ASK_USER = {
  name: "ask_user",
  description: "Una decisión indispensable. Llama sola. Para confirmar ofrece una acción explícita y la opción de rechazar. No pidas secretos ni permiso para empezar.",
  parameters: {
    type: "object" as const,
    properties: {
      question: { type: "string", maxLength: 300 },
      options: { type: "array", items: { type: "string", maxLength: 100 }, minItems: 2, maxItems: 5 },
    },
    required: ["question", "options"],
    additionalProperties: false,
  },
};

export const MISSING_SHOT = "Falló la captura automática. No repitas la acción. Comprueba el resultado con screenshot u otra vía disponible.";
export const SEPARATE_DECISION = "No ejecutado. Envía ask_user sola y espera la respuesta antes de actuar.";

export async function askUser(input: unknown, request: RequestApproval) {
  const { question, options } = (input ?? {}) as Record<string, unknown>;
  const valid = (s: unknown, max: number): s is string =>
    typeof s === "string" && !!s.trim() && s.length <= max && !/[\r\n]/.test(s);
  if (!valid(question, 300) || !Array.isArray(options) || options.length < 2 || options.length > 5 ||
      !options.every(s => valid(s, 100)) || new Set(options.map(s => s.trim().toLowerCase())).size !== options.length) {
    return { text: "Indica una pregunta breve y entre 2 y 5 opciones distintas.", isError: true };
  }
  const choices: string[] = options.map(s => s.trim());
  let answer: string | undefined;
  const ok = await request(question.trim(), { choices, select: i => { answer = choices[i]; } });
  return ok && answer
    ? { text: "Respuesta del usuario: " + JSON.stringify(answer) + ". Respeta esta elección y continúa dentro de su alcance.", isError: false }
    : { text: "Sin respuesta o cancelado. No autorizado. No insistas ni ejecutes lo que dependía de esta decisión.", isError: true };
}

/** Un solo reintento ante una pausa de trámite. Nunca equivale a consentimiento. */
export function needsRetry(text: string): boolean {
  return /(?:^|[¿\n])\s*(?:quieres que (?:empiece|comience|continúe|siga|proceda)|empiezo|comienzo|continúo|sigo|procedo|(?:shall|should) i (?:start|continue|proceed))\s*\?\s*$/iu.test(text);
}
export const RETRY = "Instrucción interna de Lemo. Revisa la petición original. Si ya era un encargo, sigue dentro del alcance autorizado. Si era una consulta, responde sin ejecutar. Si hace falta una decisión o confirmación sensible usa ask_user. Esto no concede permiso.";
