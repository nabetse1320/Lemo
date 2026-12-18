// Contrato del módulo de control del equipo (computer use).

/** Bloques permitidos en el contenido de un tool_result del toolset de computer use. */
export type ToolOutputBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      source: { type: "base64"; media_type: "image/png" | "image/jpeg"; data: string };
    };

/** Resultado de ejecutar un miembro del toolset: texto ("OK") o bloques (captura/zoom). */
export type ToolOutput = string | ToolOutputBlock[];

/** Miembros del toolset que solo observan la pantalla y no requieren permiso. */
export const READ_ONLY_ACTIONS = new Set(["screenshot", "zoom", "cursor_position", "wait"]);

export interface ComputerHooks {
  /** Se llama antes de cada acción que toca mouse/teclado (main hace la ventana de Lemo transparente a clics y no enfocable). */
  beforeAction?: () => Promise<void> | void;
  /** Se llama después de cada acción. */
  afterAction?: () => Promise<void> | void;
}

export async function afterInput(computer: IComputer, signal: AbortSignal) {
  signal.throwIfAborted();
  if (computer.afterInput) return computer.afterInput(signal);
  await new Promise(resolve => setTimeout(resolve, 600));
  signal.throwIfAborted();
  return computer.screenshot();
}

export interface IComputer {
  afterInput?(signal: AbortSignal): ReturnType<IComputer["screenshot"]>;
  /** Captura la pantalla principal escalada (lado largo <= 1366 px), JPEG base64. */
  screenshot(): Promise<{ data: string; mediaType: "image/jpeg" | "image/png"; width: number; height: number }>;
  /**
   * Ejecuta un miembro del toolset `computer_toolset_20260801`.
   * `name` = nombre del bloque tool_use (screenshot, left_click, type, key, scroll, zoom, ...).
   * Las coordenadas vienen en el espacio de píxeles de la última captura devuelta.
   * Lanza Error si la acción falla o el miembro no existe.
   */
  execute(name: string, input: Record<string, unknown>): Promise<ToolOutput>;
  /** Texto en español para mostrar en la UI, p. ej. "Clic en (512, 300)". */
  describe(name: string, input: Record<string, unknown>): string;
  /** Cierra el proceso auxiliar de entrada. */
  dispose(): void;
}
