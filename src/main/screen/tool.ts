// Herramienta use_screen: elige qué pantalla controla el computer use (el portátil Lemo Host o este PC).

export const SCREEN_TOOL_DESCRIPTION =
  "Cambia la pantalla que controla el computer use: machine \"host\" (el portátil o servidor del usuario, " +
  'emparejado con Lemo) o machine "pc" (el ordenador donde está el usuario). ' +
  'Cambia a "pc" solo cuando el usuario lo pida explícitamente («en mi PC», «en esta pantalla»). ' +
  "Después de cambiar, toma una captura de pantalla antes de actuar.";

/** Esquema JSON de los argumentos de use_screen (válido como parameters de OpenAI y como input_schema de Claude). */
export const SCREEN_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    machine: {
      type: "string",
      enum: ["host", "pc"],
      description: '"host": el portátil o servidor emparejado. "pc": este ordenador (solo si el usuario lo pide).',
    },
  },
  required: ["machine"],
  additionalProperties: false,
} as const;
