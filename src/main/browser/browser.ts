// Navegador del Lemo Host para los motores: la herramienta "browser" (tool.ts). Firefox vive en el
// host emparejado; aquí solo se valida la llamada, se pide permiso para las acciones que tocan la
// página, se envía al host y se devuelve el texto para el modelo. run() nunca lanza.
import {
  BROWSER_ACTIONS,
  BROWSER_KEYS,
  type BrowserActionName,
  type BrowserActionRequest,
  type BrowserKey,
} from "../../shared/host-protocol";
import type { AssistantEvent, Settings } from "../../shared/types";
import { HostAbortedError, type HostClient } from "../host/client";

/** Aprobación compartida por las llamadas de una misma petición (como `approved` del computer use). */
export interface BrowserApproval {
  approved: boolean;
}

export interface IBrowser {
  /** true si hay un host emparejado (el navegador vive en el host). */
  isAvailable(): boolean;
  /** Sección «## Navegador del portátil» del prompt de sistema. */
  promptSection(): string;
  /** Etiqueta para la línea de estado: "Abriendo example.com", "Leyendo la página", "Haciendo clic en [12]", "Escribiendo en [3]", "Pulsando Enter", "Bajando la página", "Volviendo atrás", "Adelante". */
  describe(input: Record<string, unknown>): string;
  /** Ejecuta una llamada. Nunca lanza: errores con isError. */
  run(input: Record<string, unknown>, signal: AbortSignal, approval: BrowserApproval): Promise<{ text: string; isError: boolean }>;
}

export interface HostBrowserToolDeps {
  getSettings: () => Settings;
  host: {
    getClient: () => HostClient | null;
    hostName: () => string | undefined;
  };
  /** Pide permiso al usuario (tarjeta de aprobación del chat). Resuelve true/false. */
  requestApproval: (summary: string) => Promise<boolean>;
  /** Para emitir remote_screen (la vista previa de la página del host). */
  emit: (e: AssistantEvent) => void;
}

const NO_HOST_TEXT = "No hay un Lemo Host emparejado: el navegador vive en el portátil.";
const DENIED_TEXT = "El usuario no dio permiso.";
const ABORTED_TEXT = "Detenido por el usuario.";
const DEFAULT_HOST_NAME = "Lemo Host";
/** Acciones que tocan la página (escriben o pulsan): piden permiso si settings.requireApproval. */
const APPROVAL_ACTIONS: ReadonlySet<string> = new Set(["click", "type", "key"]);
const BROWSER_ACTION_SET: ReadonlySet<string> = new Set<string>(BROWSER_ACTIONS);
const BROWSER_KEY_SET: ReadonlySet<string> = new Set<string>(BROWSER_KEYS);

const PROMPT_SECTION = [
  "## Navegador del portátil",
  "Tienes un navegador Firefox propio en el portátil del usuario (herramienta browser). Úsalo para todo lo que sea web " +
    "(buscar, leer páginas, rellenar formularios, comparar…) en lugar del computer use, que queda para los demás programas. " +
    "El usuario lo ve en la pantalla del portátil.",
  "- Empieza con open; para buscar usa https://html.duckduckgo.com/html/?q=<búsqueda>. Los elementos de la página llevan " +
    "números [n] para click y type; vuelve a leer (read) tras cambios grandes.",
  "- Nunca escribas contraseñas ni datos de pago. Si una página pide iniciar sesión, pide al usuario que lo haga él " +
    "(en el portátil o con «Tomar el control del portátil») y espera; la sesión queda guardada en ese navegador.",
  "- Antes de enviar, comprar, publicar o borrar algo en una web, confírmalo con el usuario.",
].join("\n");

function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === "string" ? v : undefined;
}

/** Entero válido para un campo (ref ≥ 1, offset ≥ 0); undefined si no lo es. */
function int(input: Record<string, unknown>, key: string, min: number): number | undefined {
  const v = input[key];
  return typeof v === "number" && Number.isInteger(v) && v >= min ? v : undefined;
}

/** Quita el esquema y la ruta de una URL para el texto de estado ("https://example.com/a" → "example.com"). */
function hostOf(url: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname || url;
  } catch {
    return url;
  }
}

/** Construye la petición al host solo con los campos conocidos y de tipo correcto. */
function toRequest(input: Record<string, unknown>): BrowserActionRequest | string {
  const action = input.action;
  if (typeof action !== "string" || !BROWSER_ACTION_SET.has(action)) {
    return "Acción de browser no válida.";
  }
  const req: BrowserActionRequest = { action: action as BrowserActionName };
  const url = str(input, "url");
  if (url !== undefined) req.url = url;
  const ref = int(input, "ref", 1);
  if (ref !== undefined) req.ref = ref;
  const text = str(input, "text");
  if (text !== undefined) req.text = text;
  if (typeof input.submit === "boolean") req.submit = input.submit;
  const key = str(input, "key");
  if (key !== undefined && BROWSER_KEY_SET.has(key)) req.key = key as BrowserKey;
  const direction = str(input, "direction");
  if (direction === "up" || direction === "down") req.direction = direction;
  const offset = int(input, "offset", 0);
  if (offset !== undefined) req.offset = offset;
  return req;
}

export class HostBrowserTool implements IBrowser {
  constructor(private readonly deps: HostBrowserToolDeps) {}

  isAvailable(): boolean {
    return this.deps.host.getClient() !== null;
  }

  promptSection(): string {
    return PROMPT_SECTION;
  }

  describe(input: Record<string, unknown>): string {
    const action = input.action;
    switch (action) {
      case "open": {
        const url = str(input, "url");
        return url ? `Abriendo ${hostOf(url)}` : "Abriendo una página";
      }
      case "read":
        return "Leyendo la página";
      case "click": {
        const ref = int(input, "ref", 1);
        return ref !== undefined ? `Haciendo clic en [${ref}]` : "Haciendo clic";
      }
      case "type": {
        const ref = int(input, "ref", 1);
        return ref !== undefined ? `Escribiendo en [${ref}]` : "Escribiendo";
      }
      case "key": {
        const key = str(input, "key");
        return key ? `Pulsando ${key}` : "Pulsando una tecla";
      }
      case "scroll":
        return input.direction === "up" ? "Subiendo la página" : "Bajando la página";
      case "back":
        return "Volviendo atrás";
      case "forward":
        return "Adelante";
      default:
        return "Usando el navegador";
    }
  }

  async run(
    input: Record<string, unknown>,
    signal: AbortSignal,
    approval: BrowserApproval,
  ): Promise<{ text: string; isError: boolean }> {
    try {
      return await this.execute(input, signal, approval);
    } catch (err) {
      if (signal.aborted || err instanceof HostAbortedError) return { text: ABORTED_TEXT, isError: true };
      const message = err instanceof Error ? err.message : String(err);
      return { text: `Error: ${message}`, isError: true };
    }
  }

  private async execute(
    input: Record<string, unknown>,
    signal: AbortSignal,
    approval: BrowserApproval,
  ): Promise<{ text: string; isError: boolean }> {
    const req = toRequest(input);
    if (typeof req === "string") return { text: req, isError: true };
    const client = this.deps.host.getClient();
    if (!client) return { text: NO_HOST_TEXT, isError: true };
    if (signal.aborted) return { text: ABORTED_TEXT, isError: true };

    if (APPROVAL_ACTIONS.has(req.action) && this.deps.getSettings().requireApproval && !approval.approved) {
      const granted = await this.deps.requestApproval("Usar el navegador del portátil: " + this.describe(input));
      if (!granted) return { text: DENIED_TEXT, isError: true };
      approval.approved = true;
    }

    const res = await client.browserAction({ ...req, preview: true }, signal);
    if (res.preview) {
      this.deps.emit({
        type: "remote_screen",
        dataUrl: `data:image/jpeg;base64,${res.preview.data}`,
        hostName: this.deps.host.hostName() ?? DEFAULT_HOST_NAME,
        width: res.preview.width,
        height: res.preview.height,
      });
    }
    return { text: res.text, isError: false };
  }
}
