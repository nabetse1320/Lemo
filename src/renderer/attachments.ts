// Bandeja de adjuntos del chat: archivos elegidos con el clip, arrastrados o pegados, con su aviso
// si el modelo activo no puede recibirlos (se mandan igual: Lemo los guarda y sabe que los enviaste).
import {
  ATTACHMENTS_MAX_COUNT,
  ATTACHMENT_MAX_BYTES,
  attachmentKind,
  attachmentSupport,
  formatBytes,
  guessMime,
  modelLabel,
  unsupportedReason,
  type AttachmentKind,
} from "../shared/attachments";
import type { OutgoingAttachment, PublicSettings } from "../shared/types";

export const ATTACH_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 11.5 12.4 19.6a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"/></svg>';

const KIND_EMOJI: Record<AttachmentKind, string> = {
  image: "🖼️",
  pdf: "📄",
  audio: "🎵",
  video: "🎬",
  text: "📝",
  other: "📎",
};

interface Pending {
  file: File;
  name: string;
  mime: string;
  kind: AttachmentKind;
  preview?: string;
  chip: HTMLElement;
  warning: HTMLElement;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Chip de un adjunto (miniatura o icono, nombre y tamaño). */
function chipFor(name: string, size: number, kind: AttachmentKind, preview?: string): HTMLElement {
  const chip = make("div", "attach-chip");
  if (preview) {
    const img = make("img", "attach-thumb");
    img.src = preview;
    img.alt = "";
    chip.append(img);
  } else {
    chip.append(make("span", "attach-icon", KIND_EMOJI[kind]));
  }
  const text = make("div", "attach-text");
  const nameEl = make("span", "attach-name", name);
  nameEl.title = name;
  text.append(nameEl, make("span", "attach-meta", formatBytes(size)));
  chip.append(text);
  return chip;
}

export class AttachmentTray {
  readonly el: HTMLElement;
  private readonly picker: HTMLInputElement;
  private items: Pending[] = [];
  private settings: PublicSettings | null = null;

  constructor(private readonly onChange: () => void) {
    this.el = make("div", "attach-tray interactive");
    this.el.hidden = true;
    this.picker = make("input");
    this.picker.type = "file";
    this.picker.multiple = true;
    this.picker.hidden = true;
    this.picker.addEventListener("change", () => {
      if (this.picker.files) this.add(Array.from(this.picker.files));
      this.picker.value = "";
    });
    this.el.append(this.picker);
    this.el.addEventListener("wheel", (event) => {
      if (event.deltaX || !event.deltaY || this.el.scrollWidth <= this.el.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.el.clientWidth : 1;
      this.el.scrollLeft += event.deltaY * unit;
    }, { passive: false });
  }

  get count(): number {
    return this.items.length;
  }

  openPicker(): void {
    this.picker.click();
  }

  /** Proveedor y modelo activos: recalcula los avisos. */
  setSettings(s: PublicSettings): void {
    this.settings = s;
    for (const item of this.items) this.updateWarning(item);
  }

  add(files: File[]): void {
    for (const file of files) {
      if (this.items.length >= ATTACHMENTS_MAX_COUNT) {
        this.flash(`Puedes adjuntar como mucho ${ATTACHMENTS_MAX_COUNT} archivos por mensaje.`);
        break;
      }
      if (file.size > ATTACHMENT_MAX_BYTES) {
        this.flash(`${file.name} supera el máximo de ${formatBytes(ATTACHMENT_MAX_BYTES)}.`);
        continue;
      }
      const name = file.name || `imagen-pegada-${Date.now()}.png`;
      const mime = guessMime(name, file.type);
      const kind = attachmentKind(name, mime);
      const preview = kind === "image" ? URL.createObjectURL(file) : undefined;
      const chip = chipFor(name, file.size, kind, preview);
      chip.classList.add("is-pending");
      const warning = make("span", "attach-warning");
      chip.querySelector(".attach-text")?.append(warning);
      const remove = make("button", "attach-remove interactive", "×");
      remove.type = "button";
      remove.title = "Quitar";
      remove.setAttribute("aria-label", `Quitar ${name}`);
      chip.append(remove);
      const item: Pending = { file, name, mime, kind, preview, chip, warning };
      remove.addEventListener("click", () => this.remove(item));
      this.items.push(item);
      this.updateWarning(item);
      this.el.append(chip);
    }
    this.refresh();
    this.el.scrollLeft = this.el.scrollWidth;
  }

  /** Vacía la bandeja y devuelve los adjuntos listos para mandar y los chips para la burbuja del mensaje. */
  async take(pathForFile: (f: File) => string): Promise<{ attachments: OutgoingAttachment[]; chips: HTMLElement[] }> {
    const items = this.items;
    this.items = [];
    this.el.querySelectorAll(".attach-chip").forEach((c) => c.remove());
    this.refresh();
    const attachments: OutgoingAttachment[] = [];
    const chips: HTMLElement[] = [];
    for (const item of items) {
      const path = pathForFile(item.file);
      const out: OutgoingAttachment = { name: item.name, mime: item.mime };
      if (path) out.path = path;
      else out.data = await item.file.arrayBuffer();
      attachments.push(out);
      // La miniatura sigue viva en la burbuja (no se revoca la URL).
      chips.push(chipFor(item.name, item.file.size, item.kind, item.preview));
    }
    return { attachments, chips };
  }

  private remove(item: Pending): void {
    this.items = this.items.filter((x) => x !== item);
    item.chip.remove();
    if (item.preview) URL.revokeObjectURL(item.preview);
    this.refresh();
  }

  private refresh(): void {
    this.el.hidden = this.items.length === 0 && !this.el.querySelector(".attach-flash");
    this.onChange();
  }

  private updateWarning(item: Pending): void {
    const s = this.settings;
    let reason: string | null = null;
    if (s) {
      const cfg = s.providers[s.provider];
      const support = attachmentSupport(s.provider, cfg.model, cfg.vision);
      reason = unsupportedReason(support, { name: item.name, mime: item.mime, size: item.file.size }, modelLabel(s.provider, cfg.model));
    }
    item.warning.textContent = reason ? `${reason} Lemo lo recibirá guardado, sin verlo.` : "";
    item.chip.classList.toggle("is-unsupported", reason !== null);
    item.chip.title = reason ? item.warning.textContent : item.name;
  }

  /** Aviso breve en la bandeja (límite de archivos o tamaño). */
  private flash(text: string): void {
    const note = make("div", "attach-flash", text);
    this.el.querySelector(".attach-flash")?.remove();
    this.el.append(note);
    window.setTimeout(() => {
      note.remove();
      this.refresh();
    }, 4000);
  }
}

/** Fila de chips para la burbuja de un mensaje enviado. */
export function sentAttachmentsRow(chips: HTMLElement[]): HTMLElement {
  const row = make("div", "msg-attachments");
  row.append(...chips);
  return row;
}
