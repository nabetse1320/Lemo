// Operaciones de archivos de las herramientas (Lemo Host y, más adelante, el escritorio en Windows).
// Toda operación valida la petición, resuelve la ruta y traduce los errores de Node a ToolError.
import { createHash, randomBytes, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, lstat, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import type { CheckedFsResponse, FsEntry, FsRequest, FsResponse } from "../shared/host-protocol";
import {
  FS_BINARY_MAX_BYTES,
  FS_LIST_MAX_ENTRIES,
  FS_READ_MAX_BYTES,
} from "../shared/host-protocol";
import { ToolError, toToolError } from "./errors";
import { isInside, pathLib, type PathFlavor, resolveToolPath, samePath } from "./paths";

export interface FsContext {
  workspace: string;
  home: string;
  flavor: PathFlavor;
  /** Manda una ruta absoluta a la papelera y devuelve dónde quedó. Nunca borra de verdad. */
  trash: (absPath: string) => Promise<string>;
}

type Dict = Record<string, unknown>;

const OPS: Record<FsRequest["op"], readonly string[]> = {
  list: ["op", "path"],
  read: ["op", "path", "encoding", "start_line", "end_line"],
  write: ["op", "path", "content", "encoding", "overwrite"],
  edit: ["op", "path", "old_text", "new_text"],
  mkdir: ["op", "path"],
  move: ["op", "path", "to", "overwrite"],
  delete: ["op", "path"],
  stat: ["op", "path"],
};

function bad(msg: string): never {
  throw new ToolError("bad_request", msg);
}

function reqStr(o: Dict, key: string): string {
  const v = o[key];
  if (typeof v !== "string") bad(`«${key}» debe ser un texto.`);
  return v;
}

function optBool(o: Dict, key: string): boolean | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") bad(`«${key}» debe ser true o false.`);
  return v;
}

function optEncoding(o: Dict): "utf8" | "base64" | undefined {
  const v = o.encoding;
  if (v === undefined) return undefined;
  if (v !== "utf8" && v !== "base64") bad("«encoding» debe ser \"utf8\" o \"base64\".");
  return v;
}

function optLine(o: Dict, key: string): number | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) bad(`«${key}» debe ser un número de línea mayor que 0.`);
  return v;
}

/** Valida la forma de la petición (tipos y campos permitidos por operación). */
function parseFsRequest(raw: unknown): FsRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) bad("La petición de archivos debe ser un objeto JSON.");
  const o = raw as Dict;
  const op = o.op;
  if (typeof op !== "string" || !Object.prototype.hasOwnProperty.call(OPS, op)) bad("Operación de archivos no válida.");
  const opName = op as FsRequest["op"];
  const allowed = OPS[opName];
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) bad(`Campo no admitido en «${op}»: ${k}.`);
  }
  const path = reqStr(o, "path");

  switch (opName) {
    case "list":
    case "mkdir":
    case "delete":
    case "stat":
      return { op: opName, path };
    case "read": {
      const encoding = optEncoding(o);
      const start_line = optLine(o, "start_line");
      const end_line = optLine(o, "end_line");
      if (encoding === "base64" && (start_line !== undefined || end_line !== undefined)) {
        bad("Los rangos de líneas solo valen con encoding utf8.");
      }
      if (start_line !== undefined && end_line !== undefined && start_line > end_line) {
        bad("start_line no puede ser mayor que end_line.");
      }
      return { op: opName, path, encoding, start_line, end_line };
    }
    case "write": {
      const content = reqStr(o, "content");
      return { op: opName, path, content, encoding: optEncoding(o), overwrite: optBool(o, "overwrite") };
    }
    case "edit": {
      const old_text = reqStr(o, "old_text");
      if (old_text === "") bad("old_text no puede estar vacío.");
      return { op: opName, path, old_text, new_text: reqStr(o, "new_text") };
    }
    case "move":
      return { op: opName, path, to: reqStr(o, "to"), overwrite: optBool(o, "overwrite") };
  }
  bad("Operación de archivos no válida.");
}

function kindOf(x: { isDirectory(): boolean; isSymbolicLink(): boolean; isFile(): boolean }): FsEntry["type"] {
  if (x.isSymbolicLink()) return "link";
  if (x.isDirectory()) return "dir";
  if (x.isFile()) return "file";
  return "other";
}

/** lstat/stat que devuelve null si no existe (ENOENT o ENOTDIR). Otros errores se propagan. */
async function statOrNull(p: string, follow = false) {
  try {
    return follow ? await stat(p) : await lstat(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
}

/** Rechaza archivos binarios: un byte NUL en los primeros 8 KB. */
async function assertText(abs: string, size: number): Promise<void> {
  if (size === 0) return;
  const fh = await open(abs, "r");
  try {
    const buf = Buffer.alloc(Math.min(8192, size));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (buf.subarray(0, bytesRead).includes(0)) {
      throw new ToolError("not_text", "Es un archivo binario: léelo en base64.");
    }
  } finally {
    await fh.close();
  }
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/**
 * Recorre un archivo grande por bytes: cuenta todas las líneas y guarda las del rango [start, end]
 * hasta `budget` bytes (en cuanto no cabe una, se corta el texto para no dejar huecos).
 */
async function scanLines(
  abs: string,
  start: number,
  end: number,
  budget: number,
  digest?: Hash,
): Promise<{ text: string; total: number; truncated: boolean }> {
  const parts: string[] = [];
  let bytes = 0;
  let lineNo = 0;
  let truncated = false;
  const handle = (line: Buffer): void => {
    lineNo++;
    if (truncated || lineNo < start || lineNo > end) return;
    if (bytes + line.length + 1 > budget) {
      truncated = true;
      return;
    }
    parts.push(line.toString("utf8"));
    bytes += line.length + 1;
  };

  let carry: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(abs) as AsyncIterable<Buffer>) {
    digest?.update(chunk);
    const buf = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
    let pos = 0;
    let idx: number;
    while ((idx = buf.indexOf(0x0a, pos)) !== -1) {
      handle(buf.subarray(pos, idx));
      pos = idx + 1;
    }
    carry = Buffer.from(buf.subarray(pos));
  }
  if (carry.length > 0) handle(carry);
  return { text: parts.join("\n"), total: lineNo, truncated };
}

/** Escritura atómica: temporal en la misma carpeta y renombrado al final. */
async function writeAtomic(abs: string, data: Buffer): Promise<void> {
  const tmp = `${abs}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, data);
    // Verifica antes de reemplazar el original. El tamaño está limitado por FS_BINARY_MAX_BYTES.
    if (!(await readFile(tmp)).equals(data)) {
      throw new ToolError("io_error", "La escritura no coincide con el contenido esperado. No se reemplazó el archivo.");
    }
    await rename(tmp, abs);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/** ¿La ruta es la carpeta personal, la de trabajo o una carpeta madre de ambas, o la raíz? */
function isProtected(abs: string, ctx: FsContext): boolean {
  return isInside(ctx.home, abs, ctx.flavor) || isInside(ctx.workspace, abs, ctx.flavor);
}

/** Ejecuta una petición de archivos. Lanza ToolError para cualquier fallo esperado. */
export async function runFs(req: FsRequest, ctx: FsContext): Promise<FsResponse> {
  return executeFs(req,ctx);
}

/** Only pure observations have validators. A match never skips path checks or
 * reading the actual bytes. Directory metadata alone misses changes to children. */
export async function checkedFs(req:FsRequest, ctx:FsContext, previous?:string):Promise<CheckedFsResponse> {
  const result = await executeFs(req,ctx,{previous});
  if (result.op !== "list" && result.op !== "stat") return result;
  const version = createHash("sha256").update(JSON.stringify(result)).digest("hex");
  return previous === version ? {op:"unchanged",path:result.path,version} : {...result,version};
}

function executeFs(req:FsRequest,ctx:FsContext):Promise<FsResponse>;
function executeFs(req:FsRequest,ctx:FsContext,check:{previous?:string}):Promise<CheckedFsResponse>;
async function executeFs(req:FsRequest,ctx:FsContext,check?:{previous?:string}):Promise<CheckedFsResponse> {
  const r = parseFsRequest(req);
  const lib = pathLib(ctx.flavor);
  const pctx = { workspace: ctx.workspace, home: ctx.home };
  let abs = r.path;
  try {
    abs = resolveToolPath(r.path, pctx, ctx.flavor);
    switch (r.op) {
      case "list": {
        const st = await stat(abs);
        if (!st.isDirectory()) throw new ToolError("not_a_directory", `No es una carpeta: ${abs}`);
        const dirents = await readdir(abs, { withFileTypes: true });
        dirents.sort((a, b) => {
          const da = a.isDirectory() ? 0 : 1;
          const db = b.isDirectory() ? 0 : 1;
          return da !== db ? da - db : a.name.localeCompare(b.name);
        });
        const truncated = dirents.length > FS_LIST_MAX_ENTRIES;
        const entries: FsEntry[] = [];
        for (const d of dirents.slice(0, FS_LIST_MAX_ENTRIES)) {
          let size = 0;
          let mtime = 0;
          try {
            const l = await lstat(lib.join(abs, d.name));
            size = l.size;
            mtime = l.mtimeMs;
          } catch {
            // Entrada que desapareció mientras listábamos: se devuelve sin tamaño.
          }
          entries.push({ name: d.name, type: kindOf(d), size, mtime });
        }
        return { op: "list", path: abs, entries, truncated };
      }

      case "read": {
        const encoding = r.encoding ?? "utf8";
        const st = await stat(abs);
        if (st.isDirectory()) throw new ToolError("is_a_directory", `Es una carpeta: ${abs}`);
        if (encoding === "base64") {
          if (st.size > FS_BINARY_MAX_BYTES) {
            throw new ToolError("too_large", `El archivo pesa más de ${FS_BINARY_MAX_BYTES} bytes.`);
          }
          const buf = await readFile(abs);
          return { op: "read", path: abs, encoding, content: buf.toString("base64"), size: st.size, truncated: false };
        }

        await assertText(abs, st.size);
        const hasRange = r.start_line !== undefined || r.end_line !== undefined;
        const start = r.start_line ?? 1;
        const end = r.end_line ?? Number.MAX_SAFE_INTEGER;

        // Hash the original bytes, including those outside a selected range.
        // Include the request and the resolved path in the validator.
        const digest = check && st.isFile() ? () => createHash("sha256").update(JSON.stringify([abs,r,st.size])) : undefined;
        if (st.size <= FS_READ_MAX_BYTES) {
          const bytes = await readFile(abs);
          const version = digest?.().update(bytes).digest("hex");
          if (version && version === check?.previous) return {op:"unchanged",path:abs,version};
          const text = bytes.toString("utf8");
          const lines = splitLines(text);
          const content = hasRange ? lines.slice(start - 1, end).join("\n") : text;
          return {
            op: "read",
            path: abs,
            encoding,
            content,
            ...(version ? {version} : {}),
            size: st.size,
            totalLines: lines.length,
            truncated: false,
          };
        }

        // Archivo grande: se recorre por bytes; el texto devuelto se recorta a FS_READ_MAX_BYTES.
        if (digest && check?.previous) {
          const hash = digest();
          for await (const chunk of createReadStream(abs)) hash.update(chunk);
          const version = hash.digest("hex");
          if (version === check.previous) return {op:"unchanged",path:abs,version};
        }
        const hash = digest?.();
        const scan = await scanLines(abs, start, end, FS_READ_MAX_BYTES,hash);
        return {
          op: "read",
          path: abs,
          encoding,
          content: scan.text,
          ...(hash ? {version:hash.digest("hex")} : {}),
          size: st.size,
          totalLines: scan.total,
          truncated: scan.truncated,
        };
      }

      case "write": {
        let data: Buffer;
        if (r.encoding === "base64") {
          const compact = r.content.replace(/\s+/g, "");
          if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
            bad("El contenido base64 no es válido.");
          }
          data = Buffer.from(compact, "base64");
        } else {
          data = Buffer.from(r.content, "utf8");
        }
        if (data.length > FS_BINARY_MAX_BYTES) {
          throw new ToolError("too_large", `El contenido supera los ${FS_BINARY_MAX_BYTES} bytes.`);
        }
        const existing = await statOrNull(abs);
        if (existing) {
          if (existing.isDirectory()) throw new ToolError("is_a_directory", `Es una carpeta: ${abs}`);
          if (r.overwrite === false) throw new ToolError("exists", `Ya existe: ${abs}`);
        }
        await mkdir(lib.dirname(abs), { recursive: true });
        await writeAtomic(abs, data);
        return { op: "write", path: abs, size: data.length, created: !existing, verified: true };
      }

      case "edit": {
        const st = await stat(abs);
        if (st.isDirectory()) throw new ToolError("is_a_directory", `Es una carpeta: ${abs}`);
        if (st.size > FS_BINARY_MAX_BYTES) {
          throw new ToolError("too_large", `El archivo pesa más de ${FS_BINARY_MAX_BYTES} bytes.`);
        }
        await assertText(abs, st.size);
        const text = await readFile(abs, "utf8");
        let oldText = r.old_text;
        let newText = r.new_text;
        // Si el archivo usa CRLF, el texto que llega con LF se adapta para que coincida.
        if (text.includes("\r\n") && !oldText.includes("\r")) {
          oldText = oldText.replace(/\r?\n/g, "\r\n");
          newText = newText.replace(/\r?\n/g, "\r\n");
        }
        const first = text.indexOf(oldText);
        if (first === -1) throw new ToolError("edit_no_match", "No se encuentra el texto a reemplazar.");
        if (text.indexOf(oldText, first + 1) !== -1) {
          throw new ToolError("edit_ambiguous", "El texto a reemplazar aparece más de una vez. Añade más contexto.");
        }
        const out = text.slice(0, first) + newText + text.slice(first + oldText.length);
        const outBuf = Buffer.from(out, "utf8");
        if (outBuf.length > FS_BINARY_MAX_BYTES) {
          throw new ToolError("too_large", `El resultado supera los ${FS_BINARY_MAX_BYTES} bytes.`);
        }
        await writeAtomic(abs, outBuf);
        return { op: "edit", path: abs, size: outBuf.length, verified: true };
      }

      case "mkdir": {
        const existing = await statOrNull(abs);
        if (existing) {
          if (existing.isDirectory()) return { op: "mkdir", path: abs, created: false };
          throw new ToolError("exists", `Ya existe un archivo con ese nombre: ${abs}`);
        }
        await mkdir(abs, { recursive: true });
        return { op: "mkdir", path: abs, created: true };
      }

      case "move": {
        const to = resolveToolPath(r.to, pctx, ctx.flavor);
        const overwrite = r.overwrite ?? false;
        await lstat(abs); // ENOENT → not_found
        if (isProtected(abs, ctx)) {
          throw new ToolError("permission_denied", "No se puede mover la carpeta personal ni la de trabajo.");
        }
        if (samePath(to, abs, ctx.flavor)) return { op: "move", path: abs, to };
        if (isInside(to, abs, ctx.flavor)) {
          bad("No se puede mover una carpeta dentro de sí misma.");
        }
        if (await statOrNull(to)) {
          if (!overwrite) throw new ToolError("exists", `Ya existe: ${to}`);
          // Lo que se sobrescribe no se borra: va a la papelera.
          await ctx.trash(to);
        }
        await mkdir(lib.dirname(to), { recursive: true });
        try {
          await rename(abs, to);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
          await cp(abs, to, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
          await rm(abs, { recursive: true, force: true });
        }
        return { op: "move", path: abs, to };
      }

      case "delete": {
        await lstat(abs); // ENOENT → not_found
        if (isProtected(abs, ctx)) {
          throw new ToolError(
            "permission_denied",
            "No se puede mandar a la papelera la carpeta personal, la de trabajo ni sus carpetas madre.",
          );
        }
        const trashedTo = await ctx.trash(abs);
        return { op: "delete", path: abs, trashedTo };
      }

      case "stat": {
        const st = await statOrNull(abs);
        if (!st) return { op: "stat", path: abs, exists: false };
        return { op: "stat", path: abs, exists: true, type: kindOf(st), size: st.size, mtime: st.mtimeMs };
      }
    }
  } catch (err) {
    throw toToolError(err, abs);
  }
  throw new ToolError("bad_request", "Operación de archivos no válida.");
}
