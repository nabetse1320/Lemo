// Herramienta ask_pc: el cerebro del portátil le encarga una tarea al Lemo del PC de Windows (si está
// conectado y el usuario lo permitió en el PC). El Lemo del PC la hace con sus propias herramientas
// (pantalla, archivos, navegador, servicios…) y devuelve su respuesta final y, si se pide, una captura.
// Este archivo solo define la herramienta y su contrato: el puente vive en host/brain/pc.ts.
import { PC_TASK_MAX_CHARS } from "../shared/host-protocol";

export const PC_TOOL_NAME = "ask_pc";

export const PC_TOOL_DESCRIPTION =
  "Encarga una tarea al Lemo del PC de Windows del usuario, que la hace en ese PC con sus propias herramientas " +
  "(ver y usar su pantalla, mouse y teclado, archivos, navegador, servicios conectados…) y te devuelve su respuesta final. " +
  "Úsala cuando el usuario pida algo que hay que hacer en su PC (no en este portátil ni en el teléfono), p. ej. «abre el " +
  "Excel de ventas en mi PC», «¿qué tengo abierto en el PC?». Escribe en `task` el encargo completo y autocontenido, en " +
  "español, con todo lo que el Lemo del PC necesita saber (no ve esta conversación). Espera hasta que termine (puede " +
  "tardar minutos). Si la respuesta dice que no está conectado o no acepta encargos, explícale al usuario cómo activarlo: " +
  "en el PC, Ajustes → General → Avisos → «Aceptar encargos del portátil».";

export const PC_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    task: {
      type: "string",
      description: "El encargo completo para el Lemo del PC: qué hacer y qué responder al terminar.",
      maxLength: PC_TASK_MAX_CHARS,
    },
    screenshot: {
      type: "boolean",
      description: "true para recibir una captura de la pantalla del PC al terminar (para comprobar el resultado).",
    },
  },
  required: ["task"],
  additionalProperties: false,
} as const;

/** Igual, sin la captura: para modelos sin visión. */
export const PC_TOOL_PARAMETERS_TEXT = {
  type: "object",
  properties: { task: PC_TOOL_PARAMETERS.properties.task },
  required: ["task"],
  additionalProperties: false,
} as const;

export interface PcImage {
  data: string;
  mediaType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

export interface PcRunResult {
  label: string;
  text: string;
  isError: boolean;
  image?: PcImage;
}

export interface IPc {
  /** Encarga la tarea al PC y espera su respuesta. Nunca lanza. */
  run(input: Record<string, unknown>, signal: AbortSignal): Promise<PcRunResult>;
  /** Etiqueta en español para el chat. */
  describe(input: Record<string, unknown>): string;
}

/** Valida los argumentos: el encargo limpio o un error en español. */
export function parsePcTask(input: Record<string, unknown>): { task: string; screenshot: boolean } | string {
  const task = typeof input.task === "string" ? input.task.trim() : "";
  if (task === "") return "Falta «task»: escribe el encargo para el Lemo del PC.";
  if (task.length > PC_TASK_MAX_CHARS) return `El encargo es demasiado largo (máximo ${PC_TASK_MAX_CHARS} caracteres).`;
  return { task, screenshot: input.screenshot === true };
}

export function pcLabel(input: Record<string, unknown>): string {
  const task = typeof input.task === "string" ? input.task.trim().replace(/\s+/g, " ") : "";
  return task ? `Encargando al PC: ${task.length > 60 ? task.slice(0, 57) + "…" : task}` : "Encargando una tarea al PC";
}
