// Miniaturas para GET /v1/tools/thumb: imágenes reducidas y un fotograma de los vídeos, con ffmpeg.
// Todo es para un portátil viejo: de una en una, con tiempo máximo, salida acotada y una caché pequeña.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { imageSize, readHead, sniffMedia, type Media } from "../main/media/sniff";
import { HostError, SerialQueue } from "./util";

/** Anchos que se generan (el pedido sube al siguiente): así la caché no se llena de variantes. */
const WIDTHS = [160, 320, 480, 720, 1280];
/** Sin ffmpeg, o si la imagen ya es pequeña, se manda tal cual hasta este tamaño. */
const ORIGINAL_MAX_BYTES = 1536 * 1024;
const SMALL_BYTES = 120 * 1024;
/** Imágenes mayores no se decodifican (ffmpeg gastaría la memoria del portátil). */
const IMAGE_MAX_BYTES = 40 * 1024 * 1024;
const IMAGE_MAX_PIXELS = 40_000_000;
const OUTPUT_MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const CACHE_ITEMS = 64;
const CACHE_BYTES = 8 * 1024 * 1024;
/** Peticiones esperando turno como mucho. */
const MAX_WAITING = 24;

export interface Thumb {
  bytes: Buffer;
  mime: string;
  /** Segundos, solo de vídeos. */
  duration?: number;
}

export class Thumbnailer {
  private readonly queue = new SerialQueue();
  private readonly cache = new Map<string, Thumb>();
  private cached = 0;
  private waiting = 0;

  constructor(private readonly ffmpeg = "ffmpeg") {}

  /** `path` ya está comprobado con las mismas reglas que la descarga. */
  async thumb(path: string, width: number): Promise<Thumb> {
    let st;
    try {
      st = await stat(path);
    } catch {
      throw new HostError(404, "not_found", "No existe ese archivo.");
    }
    if (!st.isFile()) throw new HostError(400, "bad_request", "No es un archivo.");
    const w = WIDTHS.find((n) => n >= width) ?? WIDTHS[WIDTHS.length - 1];
    const key = `${path}\n${st.size}\n${st.mtimeMs}\n${w}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (this.waiting >= MAX_WAITING) throw new HostError(503, "busy", "El portátil está ocupado con otras vistas previas.");
    this.waiting++;
    try {
      return await this.queue.run(async () => this.cache.get(key) ?? this.remember(key, await this.make(path, st.size, w)));
    } finally {
      this.waiting--;
    }
  }

  private async make(path: string, size: number, width: number): Promise<Thumb> {
    let head: Buffer;
    try {
      head = readHead(path);
    } catch {
      throw new HostError(404, "not_found", "No pude leer ese archivo.");
    }
    const media = sniffMedia(head);
    if (!media) throw new HostError(415, "thumb_unsupported", "De ese archivo no hay vista previa.");
    if (media.kind === "video") return this.frame(path, media, width);

    const dim = imageSize(head);
    const original = async (): Promise<Thumb> => ({ bytes: await readFile(path), mime: media.mime });
    if (size <= SMALL_BYTES && dim && dim.width <= width) return original();
    if (size <= IMAGE_MAX_BYTES && (!dim || dim.width * dim.height <= IMAGE_MAX_PIXELS)) {
      const out = await this.run(path, media, width, []).catch(() => undefined);
      if (out && out.bytes.length > 0) return { bytes: out.bytes, mime: "image/jpeg" };
    }
    if (size <= ORIGINAL_MAX_BYTES) return original();
    throw new HostError(422, "thumb_unavailable", "No pude hacer la vista previa (¿está instalado ffmpeg en el portátil?).");
  }

  /** Fotograma del segundo 1 (el primero suele ser negro); si el vídeo es más corto, el del principio. */
  private async frame(path: string, media: Media, width: number): Promise<Thumb> {
    for (const seek of [["-ss", "1"], []]) {
      const out = await this.run(path, media, width, seek).catch(() => undefined);
      if (out && out.bytes.length > 0) {
        return { bytes: out.bytes, mime: "image/jpeg", ...(out.duration !== undefined ? { duration: out.duration } : {}) };
      }
    }
    throw new HostError(422, "thumb_unavailable", "No pude sacar un fotograma (¿está instalado ffmpeg en el portátil?).");
  }

  private run(path: string, media: Media, width: number, seek: string[]): Promise<{ bytes: Buffer; duration?: number }> {
    const args = [
      "-hide_banner", "-loglevel", "info", "-nostats", "-nostdin", "-threads", "1",
      // Solo puede leer este archivo local, y con el formato que dicen sus primeros bytes: ni red ni listas.
      "-protocol_whitelist", "file", "-f", media.demuxer, ...seek,
      // «file:» delante: una ruta que empiece por «-» o parezca un protocolo sigue siendo una ruta.
      "-i", `file:${path}`,
      "-frames:v", "1", "-an", "-sn", "-dn",
      "-vf", `scale='min(${width},iw)':'min(${width * 2},ih)':force_original_aspect_ratio=decrease`,
      "-q:v", "5", "-pix_fmt", "yuvj420p", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
    ];
    return new Promise((resolve, reject) => {
      execFile(
        this.ffmpeg,
        args,
        { encoding: "buffer", timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: OUTPUT_MAX_BYTES, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) return reject(err);
          const m = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(stderr.toString("utf8"));
          const duration = m && media.kind === "video" ? Math.round(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) : undefined;
          resolve({ bytes: stdout, duration });
        },
      );
    });
  }

  private remember(key: string, thumb: Thumb): Thumb {
    this.cache.set(key, thumb);
    this.cached += thumb.bytes.length;
    for (const [old, value] of this.cache) {
      if (this.cache.size <= CACHE_ITEMS && this.cached <= CACHE_BYTES) break;
      this.cache.delete(old);
      this.cached -= value.bytes.length;
    }
    return thumb;
  }
}
