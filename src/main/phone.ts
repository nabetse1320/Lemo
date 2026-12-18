// Teléfono del usuario (herramienta phone): Lemo ve y controla el móvil Android emparejado cuando el
// usuario lo pide. Solo la ofrece el cerebro del Lemo Host (ver host/brain/phone.ts): el host reenvía
// cada acción al móvil por el flujo de eventos (phone_request) y el móvil responde con
// POST /v1/agent/phone. Las acciones que cambian algo piden permiso como las del portátil.
import type { PhoneAction } from "../shared/host-protocol";

export type { PhoneAction };

export const PHONE_TOOL_NAME = "phone";

export const PHONE_TOOL_DESCRIPTION =
  "Teléfono Android del usuario (el móvil desde el que te escribe). Úsalo SOLO cuando el usuario te pida mirar o hacer algo en su teléfono " +
  "(«mira mi pantalla», «abre WhatsApp en el móvil», «pulsa ahí»); nunca por tu cuenta. El usuario te escribe desde ese teléfono: si pide abrir una app, ir a los ajustes, tocar o escribir algo sin decir dónde, se refiere al teléfono (usa esta herramienta, no el portátil); el portátil solo si lo nombra o no es algo de un móvil. El usuario tiene que haber encendido en la app " +
  "«Ver la pantalla» (capturas) y/o «Controlar el teléfono» (accesibilidad); si no, la herramienta te lo dice y le explicas cómo hacerlo.\n" +
  "Acciones: screenshot (captura de la pantalla del móvil), ui_tree (elementos visibles con texto y coordenadas, más fiable que adivinar " +
  "por la imagen), tap {x,y}, long_press {x,y}, swipe {x,y,x2,y2,duration_ms?}, type {text} (escribe en el campo con el foco; " +
  "submit:true pulsa Intro/enviar), key {key: back|home|recents|notifications}, open_app {app: nombre visible o paquete}, wait {seconds}.\n" +
  "Las coordenadas son píxeles de la última captura o de ui_tree (el mismo sistema). Antes de tocar, mira con screenshot o ui_tree. " +
  "Tras cada acción que cambia algo recibes una captura nueva si «Ver la pantalla» está encendido. No escribas contraseñas ni pagues nada: " +
  "si hace falta, pide al usuario que lo haga él. Cuando termines, di qué hiciste.";

export const PHONE_ACTIONS = [
  "screenshot",
  "ui_tree",
  "tap",
  "long_press",
  "swipe",
  "type",
  "key",
  "open_app",
  "wait",
] as const;

export type PhoneActionName = PhoneAction["action"];

/** Acciones que solo miran: no piden permiso. */
export const PHONE_READ_ONLY: ReadonlySet<string> = new Set(["screenshot", "ui_tree", "wait"]);

export const PHONE_KEYS = ["back", "home", "recents", "notifications"] as const;

export const PHONE_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...PHONE_ACTIONS], description: "Qué hacer en el teléfono." },
    x: { type: "number", description: "tap/long_press/swipe: x en píxeles de la captura." },
    y: { type: "number", description: "tap/long_press/swipe: y en píxeles de la captura." },
    x2: { type: "number", description: "swipe: x final." },
    y2: { type: "number", description: "swipe: y final." },
    duration_ms: { type: "number", description: "swipe: duración (100–3000 ms, 300 por defecto)." },
    text: { type: "string", description: "type: texto a escribir." },
    submit: { type: "boolean", description: "type: pulsar Intro/enviar al terminar." },
    key: { type: "string", enum: [...PHONE_KEYS], description: "key: botón del sistema." },
    app: { type: "string", description: "open_app: nombre visible de la app (p. ej. «WhatsApp») o paquete." },
    seconds: { type: "number", description: "wait: segundos (0.5–10)." },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

export interface PhoneImage {
  data: string;
  mediaType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

export interface PhoneRunResult {
  label: string;
  text: string;
  isError: boolean;
  image?: PhoneImage;
}

export interface IPhone {
  /** Ejecuta una acción en el teléfono. Nunca lanza. */
  run(input: Record<string, unknown>, signal: AbortSignal): Promise<PhoneRunResult>;
  /** Etiqueta en español para el chat (sin texto tecleado ni coordenadas). */
  describe(input: Record<string, unknown>): string;
}

const LABELS: Record<string, string> = {
  screenshot: "Mirando la pantalla del teléfono",
  ui_tree: "Leyendo la pantalla del teléfono",
  tap: "Tocando la pantalla del teléfono",
  long_press: "Manteniendo pulsado en el teléfono",
  swipe: "Deslizando en el teléfono",
  type: "Escribiendo en el teléfono",
  key: "Pulsando un botón del teléfono",
  open_app: "Abriendo una app en el teléfono",
  wait: "Esperando al teléfono",
};

export function phoneLabel(input: Record<string, unknown>): string {
  const action = typeof input.action === "string" ? input.action : "";
  return LABELS[action] ?? "Usando el teléfono";
}

const TEXT_MAX = 2000;
const APP_MAX = 100;

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Valida la entrada del modelo. Devuelve la acción o un mensaje de error en español. */
export function parsePhoneAction(input: Record<string, unknown>): PhoneAction | string {
  const action = input.action;
  if (typeof action !== "string" || !(PHONE_ACTIONS as readonly string[]).includes(action)) {
    return `Acción desconocida. Usa una de: ${PHONE_ACTIONS.join(", ")}.`;
  }
  const a = action as PhoneActionName;
  const point = (): { x: number; y: number } | string => {
    const x = num(input.x);
    const y = num(input.y);
    if (x === undefined || y === undefined || x < 0 || y < 0) return "Faltan x e y (píxeles de la captura).";
    return { x: Math.round(x), y: Math.round(y) };
  };
  switch (a) {
    case "screenshot":
    case "ui_tree":
      return { action: a };
    case "tap":
    case "long_press": {
      const p = point();
      return typeof p === "string" ? p : { action: a, ...p };
    }
    case "swipe": {
      const p = point();
      if (typeof p === "string") return p;
      const x2 = num(input.x2);
      const y2 = num(input.y2);
      if (x2 === undefined || y2 === undefined || x2 < 0 || y2 < 0) return "Faltan x2 e y2 (punto final del deslizamiento).";
      const d = num(input.duration_ms) ?? 300;
      return { action: a, ...p, x2: Math.round(x2), y2: Math.round(y2), duration_ms: Math.round(Math.min(3000, Math.max(100, d))) };
    }
    case "type": {
      if (typeof input.text !== "string" || input.text === "") return "Falta text.";
      if (input.text.length > TEXT_MAX) return `El texto es demasiado largo (máximo ${TEXT_MAX} caracteres).`;
      return { action: a, text: input.text, ...(input.submit === true ? { submit: true } : {}) };
    }
    case "key": {
      const key = input.key;
      if (typeof key !== "string" || !(PHONE_KEYS as readonly string[]).includes(key)) {
        return `Falta key: ${PHONE_KEYS.join(", ")}.`;
      }
      return { action: a, key: key as PhoneAction["key"] };
    }
    case "open_app": {
      const app = typeof input.app === "string" ? input.app.trim() : "";
      if (!app) return "Falta app (nombre visible o paquete).";
      return { action: a, app: app.slice(0, APP_MAX) };
    }
    case "wait": {
      const s = num(input.seconds) ?? 1;
      return { action: a, seconds: Math.min(10, Math.max(0.5, s)) };
    }
  }
}

/** Resumen para la tarjeta de permiso del móvil. Nunca incluye el texto tecleado completo. */
export function phoneApprovalSummary(a: PhoneAction): string {
  switch (a.action) {
    case "tap":
      return "Lemo quiere tocar la pantalla de tu teléfono.";
    case "long_press":
      return "Lemo quiere mantener pulsado en la pantalla de tu teléfono.";
    case "swipe":
      return "Lemo quiere deslizar en la pantalla de tu teléfono.";
    case "type": {
      if (a.secret) return "Lemo quiere escribir en tu teléfono un dato del formulario seguro (sin verlo).";
      const text = a.text ?? "";
      const preview = text.length > 60 ? `${text.slice(0, 59)}…` : text;
      return `Lemo quiere escribir en tu teléfono: «${preview}».`;
    }
    case "key":
      return `Lemo quiere pulsar «${a.key}» en tu teléfono.`;
    case "open_app":
      return `Lemo quiere abrir «${a.app}» en tu teléfono.`;
    default:
      return "Lemo quiere usar tu teléfono.";
  }
}
