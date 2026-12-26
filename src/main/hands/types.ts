// Contrato de las "manos" de Lemo: herramientas de archivos (files) y comandos (run_command)
// comunes a todos los motores. Actúan en el host emparejado (por defecto) o en este PC.
import type { RequestApproval, SharedFile, Settings } from "../../shared/types";
import type { HostClient } from "../host/client";

export const FILES_TOOL_NAME = "files";
export const COMMAND_TOOL_NAME = "run_command";
export const HANDS_TOOL_NAMES: ReadonlySet<string> = new Set([FILES_TOOL_NAME, COMMAND_TOOL_NAME]);

/** Equipo donde actúa una llamada. */
export type Machine = "host" | "pc";

/**
 * Reserva las rutas absolutas que se van a cambiar, para que dos subagentes no se pisen. Devuelve el
 * motivo si ya son de otro, o cómo soltarlas si al final no se hizo nada.
 */
export type ClaimPaths = (machine: Machine, paths: readonly string[], flavor: "win32" | "posix") => string | (() => void);

/** Resultado de una llamada, listo para el tool_result. Nunca lleva imágenes. */
export interface HandsCallResult {
  version?:string;
  reused?:boolean;
  /** Texto para el modelo (ya recortado a un tamaño razonable). */
  text: string;
  isError: boolean;
}

export interface HandsDeps {
  getSettings: () => Settings;
  /** Pide permiso al usuario (tarjeta de aprobación del chat). Resuelve true/false. */
  requestApproval: RequestApproval;
  /** Solo en subagentes: ver ClaimPaths. */
  claim?: ClaimPaths;
  /** Acceso al host emparejado. */
  host: {
    /** Cliente fijado al host, o null si no hay host emparejado. */
    getClient: () => HostClient | null;
    /** Nombre del host emparejado ("antix"), o undefined. */
    hostName: () => string | undefined;
  };
  /** Manda un archivo o carpeta de este PC a la papelera del sistema (Electron shell.trashItem). */
  trashLocal: (absPath: string) => Promise<void>;
  /**
   * Muestra un archivo en el chat con botón «Descargar» (acción share). main guarda id → archivo
   * y emite { type: "file_shared", file } a la respuesta en curso.
   */
  shareFile: (file: SharedFile) => void;
  /**
   * false = este equipo no es un PC que pueda usarse desde aquí (el cerebro del Lemo Host): solo
   * actúa el host. Por defecto true (la app de escritorio).
   */
  pcAvailable?: boolean;
}

/**
 * Lo que usan los motores (assistant.ts, openai-chat.ts, openai-responses.ts):
 * - Al empezar cada conversación (historial vacío, y en loadHistory) fijan `active = hands.isEnabled()`
 *   y, si está activo, `section = await hands.promptSection()` (se añade al prompt de sistema durante
 *   toda la conversación, como la memoria) y ofrecen las dos herramientas con
 *   FILES_TOOL_DESCRIPTION/PARAMETERS y COMMAND_TOOL_DESCRIPTION/PARAMETERS (en tool.ts).
 * - Por cada llamada a files o run_command: emit({type:"action", label: hands.describe(name, input)}),
 *   luego `await hands.run(name, input, signal)` y devuelven su text/isError como resultado.
 *   No cuentan para el "approved" ni el "failed" del computer use, ni ponen la ventana en modo trabajo.
 */
export interface IHands {
  clearResults?():void;
  /** settings.handsTools. */
  isEnabled(): boolean;
  /**
   * Sección "## Archivos y comandos" del prompt de sistema: qué equipos hay, cuál es el de por
   * defecto, sus carpetas de trabajo y sistemas, y las reglas (en mi PC solo si lo pide). Consulta
   * el host (GET /v1/tools/info, 3 s como máximo); si no responde, lo dice y no falla. Con worker es
   * la de un subagente: "read" solo mira y "change" también cambia y ejecuta.
   */
  promptSection(worker?: "read" | "change"): Promise<string>;
  /** Las mismas manos para un subagente: otra vía de permisos, reservas propias y su memoria de lecturas. */
  forWorker(requestApproval: RequestApproval, claim: ClaimPaths): IHands;
  /** Etiqueta corta en español para la línea de estado, p. ej. "Ejecutando en antix: npm test". */
  describe(name: string, input: Record<string, unknown>): string;
  /**
   * Ejecuta una llamada de files o run_command. Gestiona la aprobación (según el equipo y la
   * operación) y el enrutado al host o al PC. Nunca lanza: los errores vuelven con isError.
   * Si `signal` se aborta, cancela (en el host, cerrando la petición) y devuelve "Detenido por el usuario.".
   */
  run(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<HandsCallResult>;
}
