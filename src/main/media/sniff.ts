// Tipo y medidas de una imagen o un vídeo según sus primeros bytes (nunca por el nombre).
// Solo ráster (jpeg, png, webp, gif) y vídeo: nada de SVG ni HTML.
import { closeSync, openSync, readSync, statSync } from "node:fs";

export interface Media {
  kind: "image" | "video";
  mime: string;
  ext: string;
  /** Demuxer de ffmpeg: se fuerza para que no adivine otro formato (lista, concat…). */
  demuxer: string;
}

/** Largo máximo del pie de una imagen. */
export const MAX_CAPTION = 300;
/** Bytes del principio que bastan para el tipo y, casi siempre, las medidas. */
export const HEAD_BYTES = 256 * 1024;

const image = (mime: string, ext: string, demuxer: string): Media => ({ kind: "image", mime, ext, demuxer });
const video = (mime: string, ext: string, demuxer: string): Media => ({ kind: "video", mime, ext, demuxer });
/** Marcas «ftyp» que son fotos o solo audio, no vídeo. */
const NOT_VIDEO = /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|avif|avis|M4A |M4B )$/;

export function sniffMedia(head: Buffer): Media | undefined {
  if (head.length < 12) return undefined;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return image("image/jpeg", "jpg", "jpeg_pipe");
  if (head.readUInt32BE(0) === 0x89504e47 && head.readUInt32BE(4) === 0x0d0a1a0a) return image("image/png", "png", "png_pipe");
  const magic = head.toString("latin1", 0, 6);
  if (magic === "GIF87a" || magic === "GIF89a") return image("image/gif", "gif", "gif");
  if (magic.startsWith("RIFF")) {
    const form = head.toString("latin1", 8, 12);
    if (form === "WEBP") return image("image/webp", "webp", "webp_pipe");
    if (form === "AVI ") return video("video/x-msvideo", "avi", "avi");
    return undefined;
  }
  if (head.toString("latin1", 4, 8) === "ftyp") {
    const brand = head.toString("latin1", 8, 12);
    if (NOT_VIDEO.test(brand)) return undefined;
    if (brand === "qt  ") return video("video/quicktime", "mov", "mov");
    return brand.startsWith("3g") ? video("video/3gpp", "3gp", "mov") : video("video/mp4", "mp4", "mov");
  }
  if (head.readUInt32BE(0) === 0x1a45dfa3) {
    return head.subarray(0, 64).includes("webm") ? video("video/webm", "webm", "matroska") : video("video/x-matroska", "mkv", "matroska");
  }
  return undefined;
}

/** Medidas de una imagen según su cabecera; undefined si no se pueden leer. */
export function imageSize(head: Buffer): { width: number; height: number } | undefined {
  const size = (width: number, height: number) => (width > 0 && height > 0 && width <= 100_000 && height <= 100_000 ? { width, height } : undefined);
  const mime = sniffMedia(head)?.mime;
  if (mime === "image/png") return head.length >= 24 ? size(head.readUInt32BE(16), head.readUInt32BE(20)) : undefined;
  if (mime === "image/gif") return size(head.readUInt16LE(6), head.readUInt16LE(8));
  if (mime === "image/webp") {
    if (head.length < 30) return undefined;
    const chunk = head.toString("latin1", 12, 16);
    if (chunk === "VP8X") return size(head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1);
    if (chunk === "VP8 ") return size(head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff);
    if (chunk === "VP8L") {
      const bits = head.readUInt32LE(21);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    return undefined;
  }
  if (mime !== "image/jpeg") return undefined;
  let at = 2;
  while (at + 9 < head.length) {
    if (head[at] !== 0xff) return undefined;
    const marker = head[at + 1];
    if (marker === 0xff) { at++; continue; }
    // SOF0…SOF15, menos las tablas DHT (C4), JPG (C8) y DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return size(head.readUInt16BE(at + 7), head.readUInt16BE(at + 5));
    }
    at += 2 + head.readUInt16BE(at + 2);
  }
  return undefined;
}

/** Primeros bytes de un archivo normal (nunca una tubería ni un dispositivo, que dejarían la lectura colgada). */
export function readHead(path: string, bytes = HEAD_BYTES): Buffer {
  const st = statSync(path);
  if (!st.isFile()) throw new Error("No es un archivo.");
  const buffer = Buffer.alloc(Math.min(bytes, st.size));
  const fd = openSync(path, "r");
  try {
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(fd);
  }
}

/** Campos de SharedFile para un archivo local; {} si no es imagen ni vídeo o no se puede leer. */
export function describeMedia(path: string): { mime?: string; width?: number; height?: number } {
  try {
    const head = readHead(path);
    const media = sniffMedia(head);
    return media ? { mime: media.mime, ...imageSize(head) } : {};
  } catch {
    return {};
  }
}
