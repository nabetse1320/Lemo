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

/**
 * Captura tras una acción. still = la pantalla seguía cambiando al tomarla (animación en curso);
 * unchanged = no se vio ningún cambio respecto a justo antes de la acción.
 */
export type AfterInputShot = Awaited<ReturnType<IComputer["screenshot"]>> & { still?: boolean; unchanged?: boolean };

/** Texto para el modelo cuando la captura tras actuar se tomó con la pantalla aún cambiando. */
export const STILL_MOVING =
  "La pantalla seguía cambiando al tomar esta captura (puede haber una animación o carga en curso). " +
  "Si el resultado no es el esperado, espera un momento y vuelve a capturar antes de dar la acción por fallida.";

/** Texto para el modelo cuando la pantalla no cambió tras actuar. */
export const NO_VISIBLE_CHANGE =
  "No se detectaron cambios en la pantalla tras la acción. Puede que no surtiera efecto, que el cambio sea " +
  "muy pequeño o que la app tarde más en responder: compruébalo en la captura antes de repetirla.";

/** Nota para el modelo sobre cómo se tomó la captura tras actuar, o undefined si no hace falta. */
export function shotNote(shot: AfterInputShot): string | undefined {
  return shot.still ? STILL_MOVING : shot.unchanged ? NO_VISIBLE_CHANGE : undefined;
}

export async function afterInput(computer: IComputer, signal: AbortSignal): Promise<AfterInputShot> {
  signal.throwIfAborted();
  if (computer.afterInput) return computer.afterInput(signal);
  await new Promise(resolve => setTimeout(resolve, 600));
  signal.throwIfAborted();
  return computer.screenshot();
}

export interface IComputer {
  afterInput?(signal: AbortSignal): Promise<AfterInputShot>;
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
