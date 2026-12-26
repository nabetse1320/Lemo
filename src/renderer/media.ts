// Vista previa de imágenes y vídeos en el chat: miniatura con su pie, ampliada dentro de la ventana
// y vídeos con controles. Los bytes se piden a main por id; aquí no hay rutas.
import type { SharedFile } from "../shared/types";

/** Los vídeos más grandes se cargan solo si se piden; los enormes, solo se descargan. */
const AUTO_VIDEO_BYTES = 40 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const BOX_WIDTH = 320;
const BOX_HEIGHT = 240;

export function previewKind(file: SharedFile): "image" | "video" | null {
  const mime = file.mime ?? "";
  const kind = /^image\/(jpeg|png|webp|gif)$/.test(mime) || (!mime && /\.(jpe?g|png|webp|gif)$/i.test(file.name)) ? "image"
    : mime.startsWith("video/") || (!mime && /\.(mp4|m4v|mov|webm|mkv|3gp|avi)$/i.test(file.name)) ? "video" : null;
  if (!kind || file.size > (kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES)) return null;
  return kind;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Menos que esto al pulsar es un clic, no un arrastre. */
const DRAG_PX = 4;

/**
 * A tamaño real, la imagen se mueve arrastrando con el botón izquierdo o con la rueda pulsada.
 * Devuelve si lo último fue un arrastre, para que el clic que llega al soltar no cambie el tamaño.
 */
function dragToMove(scroll: HTMLElement, surface: HTMLElement): () => boolean {
  let from: { x: number; y: number; left: number; top: number } | undefined;
  let dragged = false;
  surface.addEventListener("mousedown", (e) => {
    // Sin el desplazamiento automático de Chromium al pulsar la rueda.
    if (e.button === 1) e.preventDefault();
  });
  surface.addEventListener("pointerdown", (e) => {
    dragged = false;
    // Con el dedo ya se desplaza solo.
    if (e.button > 1 || e.pointerType === "touch" || !scroll.classList.contains("actual")) return;
    from = { x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
    surface.setPointerCapture(e.pointerId);
  });
  surface.addEventListener("pointermove", (e) => {
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!dragged && Math.hypot(dx, dy) < DRAG_PX) return;
    dragged = true;
    scroll.classList.add("dragging");
    scroll.scrollTo(from.left - dx, from.top - dy);
  });
  // Llega siempre: al soltar, al cancelarse o al cerrar el visor.
  surface.addEventListener("lostpointercapture", () => {
    from = undefined;
    scroll.classList.remove("dragging");
  });
  return () => dragged;
}

export class MediaViews {
  private readonly urls = new Map<HTMLElement, string>();
  /** Como mucho dos cargas a la vez (las del portátil van por la red). */
  private loading = 0;
  private readonly waiting: Array<() => void> = [];
  private viewer?: HTMLDialogElement;
  private readonly observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      this.observer.unobserve(entry.target);
      this.pending.get(entry.target)?.();
    }
  });
  private readonly pending = new WeakMap<Element, () => void>();

  constructor() {
    // Antes que el Escape del chat, que cerraría el panel o detendría la tarea.
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.viewer?.open) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.viewer.close();
    }, { capture: true });
  }

  /** Vista previa de un archivo compartido, o null si no es una imagen ni un vídeo. */
  preview(file: SharedFile): HTMLElement | null {
    const kind = previewKind(file);
    if (!kind) return null;
    const figure = make("figure", "media");
    const box = make("div", "media-box");
    // El hueco se reserva antes de cargar, para que el chat no salte.
    const ratio = file.width && file.height ? Math.min(3, Math.max(0.4, file.width / file.height)) : 16 / 10;
    box.style.width = `${Math.round(Math.min(BOX_WIDTH, BOX_HEIGHT * ratio))}px`;
    box.style.aspectRatio = String(ratio);
    figure.append(box);
    if (file.caption) figure.append(make("figcaption", "media-caption", file.caption));
    const load = () => void this.load(file, kind, figure, box);
    if (kind === "video" && file.size > AUTO_VIDEO_BYTES) {
      const play = make("button", "media-play interactive", "▶ Ver el vídeo");
      play.type = "button";
      play.addEventListener("click", () => {
        play.textContent = "Cargando…";
        play.disabled = true;
        load();
      });
      box.append(play);
    } else {
      box.append(make("span", "media-wait", "Cargando…"));
      this.pending.set(box, load);
      this.observer.observe(box);
    }
    return figure;
  }

  private async load(file: SharedFile, kind: "image" | "video", figure: HTMLElement, box: HTMLElement): Promise<void> {
    if (this.loading >= 2) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.loading++;
    try {
      if (!figure.isConnected) return;
      const data = await window.lemo.sharedPreview(file.id);
      // Sin vista previa (borrado, host apagado): queda la tarjeta de siempre.
      if (!data || data.kind !== kind || !figure.isConnected) {
        figure.remove();
        return;
      }
      const url = URL.createObjectURL(new Blob([data.data as BlobPart], { type: data.mime }));
      this.urls.set(figure, url);
      const label = file.caption || file.name;
      if (kind === "video") {
        const video = make("video", "media-video interactive");
        video.controls = true;
        video.preload = "metadata";
        video.setAttribute("aria-label", `Vídeo: ${label}`);
        video.addEventListener("error", () => this.drop(figure));
        video.src = url;
        box.replaceChildren(video);
        return;
      }
      const button = make("button", "media-zoom interactive");
      button.type = "button";
      button.title = "Ampliar";
      button.setAttribute("aria-haspopup", "dialog");
      const image = make("img", "media-image");
      image.alt = label;
      image.addEventListener("error", () => this.drop(figure));
      image.src = url;
      button.append(image);
      button.addEventListener("click", () => this.open(url, label));
      box.replaceChildren(button);
    } catch {
      figure.remove();
    } finally {
      this.loading--;
      this.waiting.shift()?.();
    }
  }

  private drop(figure: HTMLElement): void {
    const url = this.urls.get(figure);
    if (url) URL.revokeObjectURL(url);
    this.urls.delete(figure);
    figure.remove();
  }

  /** La imagen ocupa la ventana; al pulsarla pasa a tamaño real, para leer los detalles, y se mueve arrastrando. */
  private open(url: string, label: string): void {
    const viewer = this.viewer ?? document.body.appendChild(make("dialog", "lightbox interactive"));
    this.viewer = viewer;
    viewer.setAttribute("aria-label", label);
    const bar = make("div", "lightbox-bar");
    const close = make("button", "icon-btn interactive", "✕");
    close.type = "button";
    close.title = "Cerrar (Esc)";
    close.setAttribute("aria-label", "Cerrar la imagen");
    close.addEventListener("click", () => viewer.close());
    bar.append(make("span", "lightbox-title", label), close);
    const scroll = make("div", "lightbox-scroll");
    const zoom = make("button", "lightbox-zoom interactive");
    zoom.type = "button";
    zoom.setAttribute("aria-label", "Ver a tamaño real");
    zoom.setAttribute("aria-pressed", "false");
    const image = make("img");
    image.src = url;
    image.alt = label;
    image.draggable = false;
    zoom.append(image);
    const wasDrag = dragToMove(scroll, zoom);
    zoom.addEventListener("click", (e) => {
      // Con el teclado (detail 0) no hay arrastre que valga.
      if (e.detail > 0 && wasDrag()) return;
      zoom.setAttribute("aria-pressed", String(scroll.classList.toggle("actual")));
    });
    scroll.append(zoom);
    viewer.replaceChildren(bar, scroll);
    if (!viewer.open) viewer.showModal();
  }

  /** Libera lo de un mensaje que sale del chat. */
  release(element: Element): void {
    for (const [figure, url] of this.urls) {
      if (!element.contains(figure)) continue;
      URL.revokeObjectURL(url);
      this.urls.delete(figure);
    }
  }

  /** Conversación nueva u otra: fuera todo. */
  reset(): void {
    this.viewer?.close();
    this.viewer?.replaceChildren();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.observer.disconnect();
  }
}
