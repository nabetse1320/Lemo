// Errores de las herramientas de archivos y comandos: código del protocolo + mensaje en español.
import type { ToolErrorCode } from "../shared/host-protocol";

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

/** Estado HTTP que corresponde a cada código de error de herramienta. */
export function toolErrorStatus(code: ToolErrorCode): number {
  switch (code) {
    case "tools_disabled":
    case "permission_denied":
      return 403;
    case "not_found":
      return 404;
    case "exists":
    case "edit_no_match":
    case "edit_ambiguous":
      return 409;
    case "too_large":
      return 413;
    case "io_error":
      return 500;
    default:
      return 400;
  }
}

/** Traduce un error de Node (fs, child_process) a ToolError. `path` es la ruta implicada, para el mensaje. */
export function toToolError(err: unknown, path: string): ToolError {
  if (err instanceof ToolError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOENT":
      return new ToolError("not_found", `No existe: ${path}`);
    case "EACCES":
    case "EPERM":
      return new ToolError("permission_denied", `Sin permiso para acceder a: ${path}`);
    case "EISDIR":
      return new ToolError("is_a_directory", `Es una carpeta: ${path}`);
    case "ENOTDIR":
      return new ToolError("not_a_directory", `No es una carpeta: ${path}`);
    case "EEXIST":
      return new ToolError("exists", `Ya existe: ${path}`);
    default:
      return new ToolError("io_error", `Error de lectura o escritura en ${path}.`);
  }
}
