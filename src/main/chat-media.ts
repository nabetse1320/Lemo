// Vista previa y memoria de los archivos del chat del escritorio. La interfaz solo manda ids: las
// rutas salen de lo que main compartió o de lo que dice el host.
import { promises as fsp } from "node:fs";
import path from "node:path";
import type { SessionFileEntry } from "../shared/host-protocol";
import type { SharedFile, SharedPreview } from "../shared/types";
import { downloadToPc } from "./hands/transfer";
import type { HostClient } from "./host/client";
import { MAX_CAPTION, sniffMedia } from "./media/sniff";

export const PREVIEW_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
export const PREVIEW_VIDEO_MAX_BYTES = 100 * 1024 * 1024;

/** Los bytes de una imagen o un vídeo compartido; null si no hay vista previa. */
export async function readPreview(
  file: SharedFile,
  deps: { getClient: () => HostClient | null; tempDir: string },
): Promise<SharedPreview | null> {
  if (file.size > PREVIEW_VIDEO_MAX_BYTES) return null;
  let local = file.path;
  let temp: string | undefined;
  try {
    if (file.machine !== "pc") {
      await fsp.mkdir(deps.tempDir, { recursive: true });
      temp = path.join(deps.tempDir, `${file.id.replace(/[^A-Za-z0-9_-]/g, "")}.tmp`);
      await downloadToPc(file, temp, { getClient: deps.getClient });
      local = temp;
    }
    const st = await fsp.stat(local);
    if (!st.isFile() || st.size > PREVIEW_VIDEO_MAX_BYTES) return null;
    const data = await fsp.readFile(local);
    const media = sniffMedia(data);
    if (!media || (media.kind === "image" && data.length > PREVIEW_IMAGE_MAX_BYTES)) return null;
    return { kind: media.kind, mime: media.mime, data };
  } catch {
    return null;
  } finally {
    if (temp) await fsp.rm(temp, { force: true }).catch(() => undefined);
  }
}

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const side = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 100_000;

/**
 * Lo que diga el host solo puede ser un archivo del host: con machine «pc» haría que este equipo
 * leyera una ruta suya elegida desde fuera.
 */
export function hostEntry(raw: SessionFileEntry): SessionFileEntry | undefined {
  const f = raw?.file;
  if (!f || !text(f.id, 64) || !text(f.name, 260) || !text(f.path, 4096) || !Number.isFinite(raw.at)) return undefined;
  return {
    at: raw.at,
    file: {
      id: f.id,
      name: f.name.split(/[\\/]/).pop() || "archivo",
      size: Number.isFinite(f.size) ? f.size : 0,
      machine: "host",
      path: f.path,
      ...(text(f.hostName, 120) ? { hostName: f.hostName } : {}),
      ...(text(f.mime, 100) ? { mime: f.mime } : {}),
      ...(side(f.width) && side(f.height) ? { width: f.width, height: f.height } : {}),
      ...(text(f.caption, MAX_CAPTION) ? { caption: f.caption } : {}),
    },
  };
}

/**
 * Archivos de una conversación al reabrirla: los guardados aquí y los del host (conversaciones que
 * siguieron en el móvil). Si el host no responde o es anterior, valen los de aquí.
 */
export async function conversationFiles(
  sessionId: string,
  local: SessionFileEntry[],
  client: HostClient | null,
): Promise<SessionFileEntry[]> {
  let remote: SessionFileEntry[] = [];
  if (client) {
    try {
      // Con archivos propios que enseñar no se espera a un portátil que tarda.
      const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("tarde")), local.length > 0 ? 3_000 : 15_000).unref?.());
      const res = await Promise.race([client.agentSessionFiles(sessionId), late]);
      remote = (Array.isArray(res.items) ? res.items : []).map(hostEntry).filter((e): e is SessionFileEntry => !!e);
    } catch {
      // Sin host, sin sus archivos.
    }
  }
  const seen = new Set(local.map((e) => e.file.id));
  return [...local, ...remote.filter((e) => !seen.has(e.file.id))].sort((a, b) => a.at - b.at);
}
