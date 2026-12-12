// Adjuntos que el usuario manda desde el chat del escritorio: los valida, guarda en el PC los que
// no tienen ruta (pegados o arrastrados desde el navegador) y lee los bytes de los que el modelo puede recibir.
import fs from "node:fs/promises";
import path from "node:path";
import {
  ATTACHMENTS_MAX_COUNT,
  ATTACHMENT_MAX_BYTES,
  MODEL_LIMIT_BYTES,
  attachmentKind,
  formatBytes,
  guessMime,
  safeFileName,
} from "../shared/attachments";
import type { OutgoingAttachment } from "../shared/types";
import type { EngineAttachment } from "./providers/attachments";

/** Convierte lo recibido por IPC en adjuntos para el motor. Lanza Error en español si algo no sirve. */
export async function receiveAttachments(raw: unknown, dir: string): Promise<EngineAttachment[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("Los adjuntos no son válidos.");
  if (raw.length > ATTACHMENTS_MAX_COUNT) throw new Error(`Puedes adjuntar como mucho ${ATTACHMENTS_MAX_COUNT} archivos por mensaje.`);
  const out: EngineAttachment[] = [];
  for (const item of raw as OutgoingAttachment[]) {
    if (typeof item !== "object" || item === null || typeof item.name !== "string") {
      throw new Error("Los adjuntos no son válidos.");
    }
    const name = safeFileName(item.name);
    const mime = guessMime(name, typeof item.mime === "string" ? item.mime : "");
    let filePath: string;
    let size: number;
    if (typeof item.path === "string" && item.path.trim() !== "") {
      filePath = path.resolve(item.path);
      const st = await fs.stat(filePath).catch(() => null);
      if (!st || !st.isFile()) throw new Error(`No encontré el archivo ${name}.`);
      size = st.size;
    } else {
      const bytes = toBuffer(item.data);
      size = bytes.byteLength;
      if (size > ATTACHMENT_MAX_BYTES) throw new Error(`${name} supera el máximo de ${formatBytes(ATTACHMENT_MAX_BYTES)}.`);
      filePath = await saveUnique(dir, name, bytes);
    }
    if (size > ATTACHMENT_MAX_BYTES) throw new Error(`${name} supera el máximo de ${formatBytes(ATTACHMENT_MAX_BYTES)}.`);
    out.push(await loadAttachment(filePath, name, mime, size, "pc"));
  }
  return out;
}

/**
 * Adjunto de un archivo ya guardado. Lee los bytes solo si el modelo podría recibirlo (dentro del
 * límite de su clase; del texto, solo el principio). También lo usa el cerebro del Lemo Host.
 */
export async function loadAttachment(
  filePath: string,
  name: string,
  mime: string,
  size: number,
  machine: "pc" | "host",
): Promise<EngineAttachment> {
  const kind = attachmentKind(name, mime);
  const att: EngineAttachment = { name, mime, size, kind, path: filePath, machine };
  const limit = MODEL_LIMIT_BYTES[kind];
  if (kind === "text") att.data = await readHead(filePath, limit + 1);
  else if (limit > 0 && size <= limit) att.data = await fs.readFile(filePath);
  return att;
}

function toBuffer(data: unknown): Buffer {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("Un adjunto no tiene contenido.");
}

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Guarda los bytes en dir/<fecha>/<nombre>, añadiendo « (2)», « (3)»… si ya existe. */
async function saveUnique(dir: string, name: string, bytes: Buffer): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const folder = path.join(dir, day);
  await fs.mkdir(folder, { recursive: true });
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = path.join(folder, n === 1 ? name : `${stem} (${n})${ext}`);
    try {
      await fs.writeFile(candidate, bytes, { flag: "wx" });
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error(`No pude guardar ${name}.`);
}
