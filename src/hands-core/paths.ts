// Resolución de rutas de las herramientas. Usa path.posix o path.win32 según el "flavor" pedido,
// porque el escritorio en Windows también resuelve rutas del host (posix).
import { posix, win32 } from "node:path";
import { ToolError } from "./errors";

export type PathFlavor = "posix" | "win32";

export interface PathContext {
  workspace: string;
  home: string;
}

type PlatformPath = typeof posix;

export function pathLib(flavor: PathFlavor): PlatformPath {
  return flavor === "win32" ? win32 : posix;
}

/**
 * "~" y "~/x" (también "~\x" en win32) → carpeta personal; relativa → carpeta de trabajo;
 * absoluta tal cual. El resultado va normalizado.
 */
export function resolveToolPath(input: string, ctx: PathContext, flavor: PathFlavor): string {
  if (typeof input !== "string") throw new ToolError("bad_request", "La ruta debe ser un texto.");
  const raw = input.trim();
  if (raw === "" || raw.includes("\0")) throw new ToolError("bad_request", "La ruta está vacía o no es válida.");
  const p = pathLib(flavor);

  if (raw === "~") return p.resolve(ctx.home);
  if (raw.startsWith("~/") || (flavor === "win32" && raw.startsWith("~\\"))) {
    return p.resolve(ctx.home, raw.slice(2));
  }
  if (p.isAbsolute(raw)) return p.resolve(raw);
  return p.resolve(ctx.workspace, raw);
}

/** ¿`child` está dentro de `parent` (o es la misma ruta)? Sin distinguir mayúsculas en win32. */
export function isInside(child: string, parent: string, flavor: PathFlavor): boolean {
  const p = pathLib(flavor);
  let c = p.resolve(child);
  let par = p.resolve(parent);
  if (flavor === "win32") {
    c = c.toLowerCase();
    par = par.toLowerCase();
  }
  const rel = p.relative(par, c);
  if (rel === "") return true;
  if (p.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(".." + p.sep);
}

/** Igualdad de rutas absolutas según el sistema (win32: sin distinguir mayúsculas). */
export function samePath(a: string, b: string, flavor: PathFlavor): boolean {
  return flavor === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
