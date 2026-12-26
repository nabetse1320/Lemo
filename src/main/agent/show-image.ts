// Herramienta show_image: manda al chat una imagen que el modelo YA recibió, tal como le llegó.
// Sale del propio historial de la conversación, así que no toma capturas nuevas ni salta ninguna
// protección (formularios seguros, guardComputer, contraseñas tapadas).

export const SHOW_IMAGE_TOOL_NAME = "show_image";

export const SHOW_IMAGE_TOOL = {
  name: SHOW_IMAGE_TOOL_NAME,
  description:
    "Muestra al usuario en el chat una imagen que ya recibiste (captura, cámara, teléfono, PC), cuando verla ayude: " +
    "resultado de una prueba, lo que hay en pantalla, un antes y después. Con una frase, sin abusar. Para enseñar " +
    "solo una parte, haz zoom antes.",
  parameters: {
    type: "object" as const,
    properties: {
      caption: { type: "string", description: "Pie de la imagen, una frase." },
      back: { type: "integer", minimum: 0, maximum: 3, description: "0 = la última que viste (por defecto); 1 = la anterior…" },
    },
    required: [] as string[],
    additionalProperties: false,
  },
};

/** Imágenes por petición del usuario. */
export const SHOW_IMAGE_PER_TURN = 6;

export interface SeenImage {
  /** Base64 sin prefijo. */
  data: string;
  mediaType: string;
}

export type ShowImage = (image: SeenImage, caption?: string) => Promise<void>;

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null;
const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/s;

/** La imagen de un bloque, en cualquiera de los tres formatos (Claude, Chat Completions y Responses). */
function imageOf(part: Row): SeenImage | undefined {
  if (part.type === "image" && isRow(part.source) && part.source.type === "base64" && typeof part.source.data === "string") {
    return { data: part.source.data, mediaType: String(part.source.media_type) };
  }
  const url = part.type === "input_image" ? part.image_url
    : part.type === "image_url" && isRow(part.image_url) ? part.image_url.url : undefined;
  const m = typeof url === "string" ? DATA_URL.exec(url) : null;
  return m ? { data: m[2], mediaType: m[1] } : undefined;
}

/**
 * Las imágenes que le llegaron al modelo, de la más vieja a la más nueva y sin repetir seguidas. Lo
 * que se está ejecutando ahora aún no está en el historial, y lo recortado o resumido ya no está.
 */
export function seenImages(history: readonly unknown[]): SeenImage[] {
  const out: SeenImage[] = [];
  const visit = (parts: unknown) => {
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      if (!isRow(part)) continue;
      const found = imageOf(part);
      if (found && out.at(-1)?.data !== found.data) out.push(found);
      else if (part.type === "tool_result") visit(part.content);
    }
  };
  for (const item of history) if (isRow(item) && item.role !== "assistant") visit(item.content);
  return out;
}

/** Enviadas en cada petición: el AbortSignal es uno por petición. */
const sent = new WeakMap<AbortSignal, number>();

export async function runShowImage(
  input: Record<string, unknown>,
  history: readonly unknown[],
  show: ShowImage,
  signal: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  const fail = (text: string) => ({ text, isError: true });
  if (signal.aborted) return fail("Detenido por el usuario.");
  const count = sent.get(signal) ?? 0;
  if (count >= SHOW_IMAGE_PER_TURN) return fail(`Ya enviaste ${SHOW_IMAGE_PER_TURN} imágenes en esta petición. No envíes más.`);
  const back = input.back === undefined || input.back === null ? 0 : input.back;
  if (typeof back !== "number" || !Number.isInteger(back) || back < 0 || back > 3) return fail("back debe ser un número del 0 al 3.");
  const images = seenImages(history);
  const image = images[images.length - 1 - back];
  if (!image) {
    return fail(images.length === 0
      ? "No hay ninguna imagen que enviar: en esta conversación no has recibido ninguna (o ya salió del contexto). Mira primero (captura) y llama de nuevo en el paso siguiente."
      : `Solo tienes ${images.length} imagen(es): usa back entre 0 y ${images.length - 1}.`);
  }
  sent.set(signal, count + 1);
  try {
    await show(image, typeof input.caption === "string" ? input.caption : undefined);
  } catch (e) {
    sent.set(signal, count);
    return fail("No se pudo enviar la imagen: " + (e instanceof Error ? e.message : String(e)));
  }
  return { text: "Imagen enviada al chat.", isError: false };
}
