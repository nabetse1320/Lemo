// Herramientas de tareas programadas comunes a los tres motores: scheduled_tasks (programar y
// consultar tareas del host) y notify_user (avisar al móvil; solo en el cerebro del host). Aquí están
// los nombres, descripciones, esquemas, la sección del prompt y el despacho; la lógica está en tasks.ts.
import type { ITasks } from "./tasks";

export const TASKS_TOOL_NAME = "scheduled_tasks";
export const NOTIFY_TOOL_NAME = "notify_user";

/** Texto de un aviso al móvil: el máximo de la notificación del host. */
export const NOTIFY_TEXT_MAX = 500;
const NOTIFY_TITLE_MAX = 120;
const UNKNOWN_TOOL = "Herramienta desconocida.";

export type NotifyFn = (title: string, text: string) => void;

export const TASKS_TOOL_DESCRIPTION =
  "Tareas programadas: Lemo las ejecuta sola en el portátil del usuario a la hora indicada, aunque su PC esté apagado. " +
  "Las horas son la hora local del portátil (la indica la primera línea de cada resultado). " +
  "action: list (ver tareas con su id y su próxima ejecución), create (title, prompt, schedule; notify, enabled y bot opcionales), " +
  "update (id y los campos a cambiar), delete (id), run_now (id: ejecutar ya, sin cambiar el horario). " +
  "schedule.kind: once (at «YYYY-MM-DDTHH:MM»), daily (time «HH:MM», days opcional: 0 = domingo … 6 = sábado), " +
  "interval (minutes, entre 15 y 10080) o watch (se activa cuando pasa algo, sin gastar IA mientras espera). El prompt debe ser autosuficiente: cada ejecución empieza sin conversación previa. " +
  "Para fechas relativas («mañana», «el lunes») llama antes a list. Para avisar solo si pasa algo, usa notify «auto» " +
  "y redacta el prompt para que la propia ejecución decida («revisa X y avísame solo si…»); notify «always» avisa siempre. " +
  "Usa watch para «avísame si cambia…», «cuando llegue un archivo…», «cuando termine…» o «si se cae mi web…», en vez de un interval que lo revise. " +
  "watch.web: target es la URL; when changes (con text, solo la parte de la página que rodea a ese texto: úsalo para precios y páginas con mucho movimiento), " +
  "appears o disappears (de text), down o up (la página deja de responder o vuelve). Para un repositorio de GitHub vigila su feed: " +
  "https://github.com/DUEÑO/REPO/commits/RAMA.atom o …/releases.atom. Si algo cambia a cada rato (una cotización), usa interval. " +
  "watch.folder: archivos que llegan a una carpeta (text: «*.pdf» o parte del nombre). " +
  "watch.file: when changes, appears (se crea; con text, le añaden una línea con ese texto, como un error en un registro) o disappears. " +
  "watch.process: termina un proceso; target es su PID o parte de su comando (para una compilación: lánzala en segundo plano guardando la salida en un archivo y vigila el PID; en el prompt di qué archivo leer). " +
  "Carpetas, archivos y procesos son los del portátil, no los del PC. En watch el prompt es opcional: déjalo vacío si basta con avisar (no gasta IA); " +
  "si lo pones, es lo que harás cuando ocurra, y recibirás lo que ha pasado. " +
  "Si es trabajo de uno de los bots del usuario, pon su nombre en bot: la hará él, con su modelo y lo que sabe, y contará el resultado en su conversación. " +
  "No pidas permiso para crear, cambiar, borrar o ejecutar tareas, pero confirma en tu respuesta qué quedó programado.";

export const TASKS_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["list", "create", "update", "delete", "run_now"],
      description: "Qué hacer.",
    },
    id: {
      type: "string",
      description: "Solo update, delete y run_now: id de la tarea (sale en list).",
    },
    title: {
      type: "string",
      description: "Título corto de la tarea (create; update opcional).",
    },
    prompt: {
      type: "string",
      description: "Lo que Lemo debe hacer en cada ejecución (create; update opcional). Con schedule.kind watch puede ir vacío: solo avisa.",
    },
    schedule: {
      type: "object",
      description: "Cuándo se ejecuta (create; update opcional).",
      properties: {
        kind: { type: "string", enum: ["once", "daily", "interval", "watch"], description: "Tipo de horario, o watch para esperar a que pase algo." },
        at: { type: "string", description: "Solo once: «YYYY-MM-DDTHH:MM» (hora local del portátil)." },
        time: { type: "string", description: "Solo daily: «HH:MM» en 24 horas." },
        days: {
          type: "array",
          items: { type: "integer", minimum: 0, maximum: 6 },
          description: "Solo daily, opcional: días de la semana (0 = domingo … 6 = sábado). Sin días, cada día.",
        },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: 10080,
          description:
            "interval: cada cuántos minutos (mínimo 15). watch, opcional: cada cuánto mira (web: mínimo 5, por defecto 15; lo demás: 1).",
        },
        watch: { type: "string", enum: ["web", "folder", "file", "process"], description: "Solo watch: qué se vigila." },
        target: { type: "string", description: "Solo watch: URL, ruta en el portátil, o PID o parte del comando del proceso." },
        when: {
          type: "string",
          enum: ["changes", "appears", "disappears", "down", "up"],
          description: "Solo watch: qué debe pasar (por defecto changes en web y file; folder y process no lo necesitan).",
        },
        text: { type: "string", description: "Solo watch: texto que buscar, o filtro de nombres en una carpeta." },
        once: { type: "boolean", description: "Solo watch: true para que deje de vigilar tras la primera vez." },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    notify: {
      type: "string",
      enum: ["auto", "always"],
      description: "auto (por defecto): avisa solo si la IA llama a notify_user. always: avisa al terminar.",
    },
    enabled: {
      type: "boolean",
      description: "Si la tarea está activa (por defecto sí).",
    },
    bot: {
      type: "string",
      description: "create y update, opcional: nombre del bot que la hará. «Lemo» se la quita al bot. Sin él, quien la crea.",
    },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

export const NOTIFY_TOOL_DESCRIPTION =
  "Envía una notificación push al móvil del usuario (Lemo Host). Úsala en tareas programadas cuando haya algo que contar, " +
  "o cuando el usuario te pidió que le avisaras. Título corto y texto breve.";

export const NOTIFY_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    title: { type: "string", description: "Título corto del aviso." },
    text: { type: "string", description: `Texto del aviso (máximo ${NOTIFY_TEXT_MAX} caracteres).` },
  },
  required: ["text"],
  additionalProperties: false,
} as const;

/** Sección «## Tareas programadas» del prompt de sistema (2-4 líneas). */
export function tasksPromptSection(withNotify: boolean): string {
  const lines = [
    "## Tareas programadas",
    "Puedes programar tareas (scheduled_tasks) que Lemo ejecuta sola en el portátil, aunque el PC esté apagado: a una hora, " +
      "cada cierto tiempo o cuando pase algo (cambia una página, llega un archivo, termina un proceso). " +
      "Las horas son las del portátil: para fechas relativas consulta list antes.",
    "- No pidas permiso para crear, cambiar, borrar o ejecutar tareas; confirma en tu respuesta qué quedó programado.",
  ];
  if (withNotify) {
    lines.push("- Para avisar al móvil usa notify_user con un resumen breve (en una tarea programada, cuando haya algo que contar).");
  }
  return lines.join("\n");
}

/** Lo que el motor necesita para atender las herramientas (lo que haya en EngineDeps). */
export interface TasksToolDeps {
  tasks?: ITasks;
  notify?: NotifyFn;
}

export interface TasksToolResult {
  /** Etiqueta para la línea de estado. */
  label: string;
  text: string;
  isError: boolean;
}

export function isTasksToolName(name: string): boolean {
  return name === TASKS_TOOL_NAME || name === NOTIFY_TOOL_NAME;
}

/**
 * Ejecuta scheduled_tasks o notify_user (argumentos ya parseados como objeto). Nunca lanza.
 * Sin tasks/notify en las dependencias, devuelve un error para el modelo (el motor no debe romperse).
 */
export async function runTasksTool(name: string, input: Record<string, unknown>, deps: TasksToolDeps): Promise<TasksToolResult> {
  if (name === NOTIFY_TOOL_NAME) {
    if (!deps.notify) return { label: "Avisando al móvil", text: UNKNOWN_TOOL, isError: true };
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (text === "") return { label: "Avisando al móvil", text: "Error: el aviso necesita un texto.", isError: true };
    const title = typeof input.title === "string" && input.title.trim() !== "" ? input.title.trim() : "Lemo";
    deps.notify(title.slice(0, NOTIFY_TITLE_MAX), text.slice(0, NOTIFY_TEXT_MAX));
    return { label: "Avisando al móvil", text: "Aviso enviado al móvil.", isError: false };
  }
  if (name === TASKS_TOOL_NAME) {
    const tasks = deps.tasks;
    if (!tasks || !tasks.isAvailable()) {
      return {
        label: "Tareas programadas",
        text: "Error: las tareas programadas necesitan un Lemo Host emparejado.",
        isError: true,
      };
    }
    const result = await tasks.run(input);
    return { label: tasks.describe(input), text: result.text, isError: result.isError };
  }
  return { label: "", text: UNKNOWN_TOOL, isError: true };
}
