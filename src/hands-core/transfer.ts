// Transferencias por streaming (descarga y subida de archivos grandes, sin pasar por JSON).
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, type ReadStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { TRANSFER_MAX_BYTES } from "../shared/host-protocol";
import { ToolError, toToolError } from "./errors";
import { pathLib, type PathFlavor, resolveToolPath } from "./paths";

export interface TransferContext {
  workspace: string;
  home: string;
  flavor: PathFlavor;
}

/** Resuelve una ruta de transferencia con las mismas reglas que /v1/tools/fs. */
export function resolveForTransfer(input: string, ctx: TransferContext): string {
  return resolveToolPath(input, ctx, ctx.flavor);
}

/** Abre un archivo para descargar. Carpeta → is_a_directory; inexistente → not_found. */
export async function openForDownload(abs: string): Promise<{ size: number; stream: ReadStream }> {
  try {
    const st = await stat(abs);
    if (st.isDirectory()) throw new ToolError("is_a_directory", `Es una carpeta: ${abs}`);
    if (!st.isFile()) throw new ToolError("bad_request", `No es un archivo normal: ${abs}`);
    return { size: st.size, stream: createReadStream(abs) };
  } catch (err) {
    throw toToolError(err, abs);
  }
}

/**
 * Escribe `source` (exactamente `length` bytes) en `abs` a través de un temporal junto al destino.
 * Si el número de bytes no coincide, la conexión falla o el destino existe con overwrite=false,
 * no deja nada: borra el temporal y lanza ToolError.
 */
export async function streamToFile(
  abs: string,
  source: AsyncIterable<Buffer>,
  length: number,
  overwrite: boolean,
  flavor: PathFlavor,
): Promise<{ size: number; created: boolean }> {
  if (length > TRANSFER_MAX_BYTES) {
    throw new ToolError("too_large", `El archivo supera el límite de ${TRANSFER_MAX_BYTES} bytes.`);
  }
  const lib = pathLib(flavor);
  let created = true;
  try {
    const st = await stat(abs).catch(() => null);
    if (st) {
      if (st.isDirectory()) throw new ToolError("is_a_directory", `Es una carpeta: ${abs}`);
      if (!overwrite) throw new ToolError("exists", `Ya existe: ${abs}`);
      created = false;
    }
    await mkdir(lib.dirname(abs), { recursive: true });
  } catch (err) {
    throw toToolError(err, abs);
  }

  const tmp = `${abs}.${randomBytes(6).toString("hex")}.part`;
  let received = 0;
  try {
    const out = createWriteStream(tmp, { flags: "wx" });
    async function* counted(): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        received += chunk.length;
        if (received > length) throw new ToolError("bad_request", "El cuerpo es mayor que Content-Length.");
        yield chunk as Buffer;
      }
    }
    await pipeline(counted(), out);
    if (received !== length) {
      throw new ToolError("bad_request", `Se recibieron ${received} bytes y Content-Length indicaba ${length}.`);
    }
    await rename(tmp, abs);
    return { size: received, created };
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    if (err instanceof ToolError) throw err;
    // La conexión se cortó a mitad de la subida: no es un fallo del host.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ERR_STREAM_UNABLE_TO_PIPE") {
      throw new ToolError("bad_request", "La conexión se cortó antes de recibir todo el archivo.");
    }
    throw toToolError(err, abs);
  }
}

