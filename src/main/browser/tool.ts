// Herramienta "browser": navegador Firefox propio del Lemo Host, común a todos los motores
// (esquemas y descripción). La lógica está en browser.ts.
import { BROWSER_ACTIONS, BROWSER_KEYS } from "../../shared/host-protocol";

export const BROWSER_TOOL_NAME = "browser";

/** Acciones que resuelve el engine (sin llamar al host). */
const ENGINE_ACTIONS = ["handoff"] as const;

export const BROWSER_TOOL_DESCRIPTION =
  "Navegador Firefox propio del portátil del usuario (Lemo Host), visible en su pantalla. Úsalo para todo lo que sea web: " +
  "buscar, abrir y leer páginas, hacer clic, rellenar formularios. action: open (url; para buscar usa " +
  "https://html.duckduckgo.com/html/?q=<búsqueda>), read (texto con elementos numerados [n]; offset para seguir), " +
  "click (ref), type (ref y text, reemplaza el contenido; submit=true pulsa Enter), key (key), scroll (direction), back, " +
  "forward, download (ref de un enlace o url: el archivo se comparte solo en el chat), tabs (lista pestañas), new_tab (url), " +
  "switch_tab (tab), close_tab (tab opcional), handoff (text: lo que el usuario debe hacer él, p. ej. iniciar sesión, un " +
  "captcha o un código; espera a que termine). Los números [n] cambian en cada lectura: usa los de la última. Nunca escribe " +
  "contraseñas ni las pide en el chat.";

/** Esquema JSON de los argumentos de browser (válido como parameters de OpenAI y como input_schema de Claude). */
export const BROWSER_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...BROWSER_ACTIONS, ...ENGINE_ACTIONS],
      description: "Qué hacer.",
    },
    url: {
      type: "string",
      description: "Solo open, new_tab y download: dirección (sin esquema se usa https://).",
    },
    ref: {
      type: "integer",
      minimum: 1,
      description: "Solo click, type y download: número [n] del elemento (download: un enlace) en la última lectura.",
    },
    text: {
      type: "string",
      description: "Solo type: texto que reemplaza el contenido del campo. Solo handoff: qué debe hacer el usuario, en una frase.",
    },
    tab: {
      type: "integer",
      minimum: 1,
      description: "Solo switch_tab (obligatorio) y close_tab (opcional): número de pestaña de la última lista (tabs).",
    },
    submit: {
      type: "boolean",
      description: "Solo type: pulsar Enter al terminar de escribir.",
    },
    key: {
      type: "string",
      enum: [...BROWSER_KEYS],
      description: "Solo key: tecla a pulsar.",
    },
    direction: {
      type: "string",
      enum: ["up", "down"],
      description: "Solo scroll: hacia dónde bajar o subir la página.",
    },
    offset: {
      type: "integer",
      minimum: 0,
      description: "Solo read: carácter desde el que seguir en páginas largas (lo indica la lectura anterior).",
    },
  },
  required: ["action"],
  additionalProperties: false,
} as const;
