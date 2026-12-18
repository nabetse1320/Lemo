// Navegador del Lemo Host para los motores: la herramienta "browser" (tool.ts). Firefox vive en el
// host emparejado; aquí solo se valida la llamada, se pide permiso para las acciones que tocan la
// página, se envía al host y se devuelve el texto para el modelo. run() nunca lanza.
import { hasPlaceholder, type SecretVault } from "../secure-form";
import {
  BROWSER_ACTIONS,
  BROWSER_KEYS,
  type BrowserActionName,
  type BrowserActionRequest,
  type BrowserKey,
} from "../../shared/host-protocol";
import { randomBytes } from "node:crypto";
import type { AssistantEvent, RequestApproval, Settings, SharedFile } from "../../shared/types";
import { HostAbortedError, type HostClient } from "../host/client";
import { fmtSize } from "../hands/hands";

/** Aprobación compartida por las llamadas de una misma petición (como `approved` del computer use). */
export interface BrowserApproval {
  approved: boolean;
}

export interface IBrowser {
  /** true si hay un host emparejado (el navegador vive en el host). */
  isAvailable(): boolean;
  /** Sección «## Navegador del portátil» del prompt de sistema. */
  promptSection(): string;
  /** Etiqueta para la línea de estado: "Abriendo example.com", "Leyendo la página", "Haciendo clic en [12]", "Escribiendo en [3]", "Pulsando Enter", "Bajando la página", "Volviendo atrás", "Adelante", "Descargando", "Mirando las pestañas"… */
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
  /** Pide permiso al usuario (tarjeta de aprobación del chat). Resuelve true/false. handoff: el usuario hace algo en el host. */
  requestApproval: RequestApproval;
  /** Comparte en el chat un archivo descargado en el host (como hands al usar share). */
  shareFile: (file: SharedFile) => void;
  /** Para emitir remote_screen (la vista previa de la página del host). */
  emit: (e: AssistantEvent) => void;
  /**
   * Valores de los formularios seguros de la conversación (secure_form): type sustituye sus
   * marcadores al escribir y los resultados no los devuelven nunca.
   */
  vault?: SecretVault;
}

const NO_HOST_TEXT = "No hay un Lemo Host emparejado: el navegador vive en el portátil.";
const DENIED_TEXT = "El usuario no dio permiso.";
const ABORTED_TEXT = "Detenido por el usuario.";
const DEFAULT_HOST_NAME = "Lemo Host";
/** Acciones que tocan la página (escriben o pulsan): piden permiso si settings.requireApproval. */
const APPROVAL_ACTIONS: ReadonlySet<string> = new Set(["click", "type", "key"]);
const BROWSER_ACTION_SET: ReadonlySet<string> = new Set<string>(BROWSER_ACTIONS);
const BROWSER_KEY_SET: ReadonlySet<string> = new Set<string>(BROWSER_KEYS);

/** Longitud máxima de la frase de un handoff en la tarjeta de aprobación. */
const HANDOFF_TEXT_MAX = 300;
const HANDOFF_HINT = "Hazlo en el portátil, desde el móvil («Abrir pantalla») o con «Tomar el control» en el PC, y pulsa «Ya terminé».";

const PROMPT_SECTION = [
  "## Navegador del portátil",
  "Tienes un navegador Firefox propio en el portátil del usuario (herramienta browser). Úsalo para todo lo que sea web " +
    "(buscar, leer páginas, rellenar formularios, comparar…) en lugar del computer use, que queda para los demás programas. " +
    "El usuario lo ve en la pantalla del portátil.",
  "- Empieza con open; para buscar usa https://html.duckduckgo.com/html/?q=<búsqueda>. Los elementos de la página llevan " +
    "números [n] para click y type; vuelve a leer (read) tras cambios grandes.",
  "- Descargas: download (ref de un enlace o url) baja el archivo y lo comparte solo en el chat; si un clic descarga " +
    "algo, también se comparte. No necesitas otra herramienta para compartirlo.",
  "- Pestañas: tabs las lista; new_tab abre una nueva (máximo 8); switch_tab y close_tab cambian o cierran una.",
  "- Inicios de sesión, captchas, códigos de verificación o cualquier cosa que exija al usuario: usa handoff con text " +
    "(qué debe hacer, p. ej. «Inicia sesión en Amazon») y espera. Nunca pidas contraseñas ni códigos en el chat, " +
    "nunca escribas contraseñas ni datos de pago.",
  "- Antes de enviar, comprar, publicar o borrar algo en una web, confírmalo con el usuario.",
].join("\n");

/** Con formularios seguros (cerebro con secure_form): los inicios de sesión los rellena Lemo con los marcadores. */
const PROMPT_SECTION_SECURE = PROMPT_SECTION.replace(
  /- Inicios de sesión[^\n]*/,
  "- Inicios de sesión: pide los datos con secure_form (usuario y contraseña, o el código) y escríbelos con type usando sus " +
    "marcadores {{secret:…}}; la contraseña, en el campo de contraseña. Para captchas o lo que solo pueda hacer el usuario, " +
    "usa handoff con text (qué debe hacer) y espera. Nunca pidas contraseñas ni códigos en el chat ni escribas datos de pago.",
);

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
  const tab = int(input, "tab", 1);
  if (tab !== undefined) req.tab = tab;
  return req;
}

export class HostBrowserTool implements IBrowser {
  constructor(private readonly deps: HostBrowserToolDeps) {}

  isAvailable(): boolean {
    return this.deps.host.getClient() !== null;
  }

  promptSection(): string {
    return this.deps.vault ? PROMPT_SECTION_SECURE : PROMPT_SECTION;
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
      case "download":
        return "Descargando un archivo";
      case "tabs":
        return "Mirando las pestañas";
      case "new_tab": {
        const url = str(input, "url");
        return url ? `Abriendo ${hostOf(url)} en una pestaña nueva` : "Abriendo una pestaña nueva";
      }
      case "switch_tab":
        return "Cambiando de pestaña";
      case "close_tab":
        return "Cerrando una pestaña";
      case "handoff":
        return "Esperando a que el usuario termine";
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
    if (input.action === "handoff") return this.handoff(input, signal);
    const req = toRequest(input);
    if (typeof req === "string") return { text: req, isError: true };
    // Formularios seguros: el marcador se cambia por el valor justo antes de escribirlo.
    if (req.action === "type" && hasPlaceholder(req.text)) {
      const resolved = this.deps.vault?.resolve(req.text);
      if (!resolved) return { text: "No hay valores de formularios en esta conversación: pídelos con secure_form.", isError: true };
      if (!resolved.ok) return { text: resolved.error, isError: true };
      req.text = resolved.text;
      if (resolved.secret) req.secret = resolved.password ? "password" : "text";
    }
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
    let text = res.text;
    const shared = (res.downloads ?? []).map((d) => {
      this.deps.shareFile({
        id: randomBytes(12).toString("base64url"),
        name: d.name,
        size: d.size,
        machine: "host",
        path: d.path,
        hostName: this.deps.host.hostName() ?? DEFAULT_HOST_NAME,
      });
      return `Descargué ${d.name} (${fmtSize(d.size)}) y lo compartí en el chat.`;
    });
    if (shared.length > 0) text = [text, ...shared].join("\n");
    return { text: this.deps.vault?.scrub(text) ?? text, isError: false };
  }

  /**
   * El usuario tiene que hacer algo en el host (iniciar sesión, un captcha…). No llama al host: pide al
   * usuario que pulse «Ya terminé» (o «Cancelar») en la tarjeta del chat.
   */
  private async handoff(input: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
    if (!this.deps.host.getClient()) return { text: NO_HOST_TEXT, isError: true };
    const what = (str(input, "text") ?? "").replace(/\s+/g, " ").trim();
    if (what === "") return { text: "Falta «text»: di qué debe hacer el usuario.", isError: true };
    if (signal.aborted) return { text: ABORTED_TEXT, isError: true };
    const first = what.length > HANDOFF_TEXT_MAX ? what.slice(0, HANDOFF_TEXT_MAX) + "…" : what;
    const done = await this.deps.requestApproval([first, HANDOFF_HINT].join("\n"), { kind: "handoff" });
    return {
      text: done ? "El usuario terminó; sigue." : "El usuario no lo hizo; no sigas con eso y explícaselo.",
      isError: false,
    };
  }
}
