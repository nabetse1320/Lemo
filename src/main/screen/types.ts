// Contrato de la pantalla que controla Lemo: la de este PC (Computer, computer/computer.ts) o la
// del host emparejado (RemoteComputer, por HTTPS). ScreenRouter implementa IComputer y reparte.
import type { AssistantEvent, ScreenTarget, Settings } from "../../shared/types";
import type { IComputer } from "../computer/types";
import type { HostClient } from "../host/client";

export const SCREEN_TOOL_NAME = "use_screen";

export interface ScreenRouterDeps {
  getSettings: () => Settings;
  /** El Computer local de siempre (este PC). */
  local: IComputer;
  host: {
    getClient: () => HostClient | null;
    hostName: () => string | undefined;
  };
  /** Para emitir remote_screen (cada captura del host) y screen_target. */
  emit: (e: AssistantEvent) => void;
  /**
   * false = este cerebro no puede usar el PC (cerebro del Lemo Host): reset() usa siempre el host,
   * runSwitch a "pc" falla y `local` nunca se llama. Por defecto true (la app de escritorio).
   */
  pcAvailable?: boolean;
}

/**
 * Lo que usan los motores además de IComputer (que siguen llamando igual: execute, describe,
 * screenshot):
 * - Al empezar cada conversación (historial vacío y en loadHistory) llaman `await router.reset()`:
 *   elige la pantalla según settings.screenDefault y la disponibilidad del host (GET
 *   /v1/screen/info, 3 s) y emite screen_target. Fija también `promptSection()` para esa conversación.
 * - Ofrecen la herramienta use_screen (SCREEN_TOOL_DESCRIPTION/PARAMETERS en tool.ts) siempre que
 *   ofrezcan computer use y haya host emparejado. Ejecutan sus llamadas con `router.runSwitch(input)`.
 * - Antes de pedir permiso para mouse/teclado, añaden `router.targetLabel()` al resumen
 *   ("… en antix (portátil)").
 * - Solo llaman a onWorkingChange (que hace la ventana de Lemo transparente a clics) cuando
 *   `router.isLocal()`: en el host no hace falta apartar la ventana.
 */
export interface IScreenRouter extends IComputer {
  /** Pantalla actual. */
  target(): ScreenTarget;
  isLocal(): boolean;
  /** "tu PC" o "antix (portátil)". */
  targetLabel(): string;
  /** Elige la pantalla inicial de una conversación (ver arriba). Nunca lanza. */
  reset(): Promise<void>;
  /** Sección "## Pantalla" del prompt de sistema para esta conversación. */
  promptSection(): string;
  /**
   * Ejecuta use_screen { machine: "host" | "pc" }. Devuelve texto para el modelo ("Ahora controlas
   * la pantalla de … (1366×768). Toma una captura antes de actuar.") e isError si no se puede
   * (sin host, pantalla del host desactivada o sin sesión gráfica, host sin conexión).
   */
  runSwitch(input: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}
