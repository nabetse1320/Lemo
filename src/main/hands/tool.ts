// Herramientas "files" y "run_command" comunes a todos los motores (esquemas y descripciones).
import { EXEC_MAX_TIMEOUT_MS } from "../../shared/host-protocol";
import { COMMAND_TOOL_NAME, FILES_TOOL_NAME } from "./types";

export const FILES_TOOL_DESCRIPTION =
  "Ver y cambiar archivos y carpetas del equipo del usuario. Por defecto actúa en el Lemo Host emparejado; " +
  'usa machine "pc" solo si el usuario pide explícitamente su propio ordenador («en mi PC», «en este equipo»). ' +
  "Las rutas relativas van dentro de la carpeta de trabajo; «~» es la carpeta personal. " +
  "action: list (contenido de una carpeta), read (texto; start_line y end_line para un tramo), " +
  "write (crea o reemplaza el archivo con content), edit (cambia old_text, que debe aparecer una sola vez, por new_text), " +
  "mkdir, move (mueve o renombra a «to»), delete (lo manda a la papelera, nunca lo borra del todo), " +
  "stat (si existe, tipo, tamaño y fecha), copy (copia un archivo de machine a «to» en to_machine; sin límite de tamaño), " +
  "share (deja el archivo en el chat, para verlo o descargarlo). Algunas acciones piden confirmación al usuario.";

/** Esquema JSON de los argumentos de files (válido como parameters de OpenAI y como input_schema de Claude). */
export const FILES_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["list", "read", "write", "edit", "mkdir", "move", "delete", "stat", "copy", "share"],
      description: "Qué hacer.",
    },
    path: {
      type: "string",
      description: "Ruta del archivo o carpeta (absoluta, «~/…» o relativa a la carpeta de trabajo).",
    },
    machine: {
      type: "string",
      enum: ["host", "pc"],
      description: 'Equipo. Por defecto, el host emparejado (o el PC si no hay host). "pc" solo si el usuario lo pide.',
    },
    to: {
      type: "string",
      description: "Destino (move y copy). En copy es la ruta dentro de to_machine.",
    },
    to_machine: {
      type: "string",
      enum: ["host", "pc"],
      description: "Solo copy: equipo del destino. Por defecto, el mismo que machine.",
    },
    content: { type: "string", description: "Contenido del archivo (write)." },
    old_text: {
      type: "string",
      description: "Texto exacto a reemplazar (edit). Debe aparecer exactamente una vez en el archivo.",
    },
    new_text: { type: "string", description: "Texto que lo sustituye (edit). Puede ser vacío." },
    start_line: { type: "integer", minimum: 1, description: "Primera línea a leer (read, 1 = la primera)." },
    end_line: { type: "integer", minimum: 1, description: "Última línea a leer (read, inclusiva)." },
    overwrite: {
      type: "boolean",
      description: "Permite reemplazar un destino que ya existe (write, move y copy). En copy, por defecto false.",
    },
  },
  required: ["action", "path"],
  additionalProperties: false,
} as const;

const { path, machine, start_line, end_line } = FILES_TOOL_PARAMETERS.properties;
const WORKER_MACHINE = { ...machine, description: "Equipo que indique el encargo. Por defecto, el host emparejado (o el PC si no hay host)." };
/** files de los subagentes que solo miran. */
export const FILES_READ_TOOL = {
  name: FILES_TOOL_NAME,
  description:
    "Mira archivos y carpetas del equipo que indique el encargo, sin cambiar nada. " +
    "action: list (contenido de una carpeta), read (texto; start_line y end_line para un tramo) y stat (si existe, tipo, tamaño y fecha). " +
    "Las rutas relativas van dentro de la carpeta de trabajo; «~» es la carpeta personal.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "read", "stat"], description: "Qué hacer." },
      path,
      machine: WORKER_MACHINE,
      start_line,
      end_line,
    },
    required: ["action", "path"],
    additionalProperties: false,
  },
} as const;

/** files de los subagentes que hacen cambios: todo menos dejar archivos en el chat, que lo hace el principal. */
export const FILES_CHANGE_TOOL = {
  name: FILES_TOOL_NAME,
  description:
    "Mira y cambia archivos y carpetas del equipo que indique el encargo. " +
    "Las rutas relativas van dentro de la carpeta de trabajo; «~» es la carpeta personal. " +
    "action: list, read (texto; start_line y end_line para un tramo), stat, write (crea o reemplaza el archivo con content), " +
    "edit (cambia old_text, que debe aparecer una sola vez, por new_text), mkdir, move (mueve o renombra a «to»), " +
    "delete (lo manda a la papelera) y copy (copia un archivo de machine a «to» en to_machine). Algunas acciones piden confirmación al usuario.",
  parameters: {
    ...FILES_TOOL_PARAMETERS,
    properties: {
      ...FILES_TOOL_PARAMETERS.properties,
      action: { ...FILES_TOOL_PARAMETERS.properties.action, enum: FILES_TOOL_PARAMETERS.properties.action.enum.filter((a) => a !== "share") },
      machine: WORKER_MACHINE,
    },
  },
};

export const COMMAND_TOOL_DESCRIPTION =
  "Ejecuta un comando no interactivo y devuelve su código de salida y su salida. En el host se usa bash; " +
  'en el PC, PowerShell. Por defecto actúa en el Lemo Host emparejado; usa machine "pc" solo si el usuario pide ' +
  "su propio ordenador. El comando no puede pedir nada por teclado: usa opciones como -y o --yes cuando haga falta. " +
  "Se ejecuta en cwd (por defecto, la carpeta de trabajo). Siempre pide confirmación al usuario.";

/** Esquema JSON de los argumentos de run_command. */
export const COMMAND_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    command: { type: "string", description: "Comando a ejecutar, tal como se escribiría en la terminal." },
    machine: {
      type: "string",
      enum: ["host", "pc"],
      description: 'Equipo. Por defecto, el host emparejado (o el PC si no hay host). "pc" solo si el usuario lo pide.',
    },
    cwd: {
      type: "string",
      description: "Carpeta donde se ejecuta (absoluta, «~/…» o relativa a la carpeta de trabajo). Por defecto, la de trabajo.",
    },
    timeout_seconds: {
      type: "integer",
      minimum: 1,
      maximum: EXEC_MAX_TIMEOUT_MS / 1000,
      description: "Tiempo máximo en segundos (por defecto 60, máximo 600).",
    },
  },
  required: ["command"],
  additionalProperties: false,
} as const;

/** run_command de los subagentes que hacen cambios. */
export const COMMAND_WORKER_TOOL = {
  name: COMMAND_TOOL_NAME,
  description:
    "Ejecuta un comando no interactivo en el equipo que indique el encargo y devuelve su código de salida y su salida. " +
    "En el host se usa bash; en el PC, PowerShell. No puede pedir nada por teclado: usa opciones como -y o --yes cuando haga falta. " +
    "Se ejecuta en cwd (por defecto, la carpeta de trabajo). Puede pedir confirmación al usuario.",
  parameters: { ...COMMAND_TOOL_PARAMETERS, properties: { ...COMMAND_TOOL_PARAMETERS.properties, machine: WORKER_MACHINE } },
};
