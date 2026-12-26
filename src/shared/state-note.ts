// Lemo pasa al modelo el estado de la tarea entre etiquetas <estado_…> (ver main/agent/note.ts). A veces el modelo
// las imita y escribe su propia nota: aquí se quita de su respuesta. Vale para las etiquetas de cualquier
// arranque, porque puede copiarlas de una conversación guardada.

/** Entre comillas o como código es una mención («qué es `<estado_…>`»), no una nota. */
const TAG = /(?<![`"'«“])<(\/?)estado_[0-9a-f]{10}>/;
const CLOSE = /<\/estado_[0-9a-f]{10}>/;

/** Lo que va desde el último «<» aún puede acabar siendo una etiqueta. */
function pendingTag(text: string): number {
  const at = text.lastIndexOf("<");
  if (at < 0) return -1;
  const tail = text.slice(at);
  return "<estado_".startsWith(tail) || "</estado_".startsWith(tail) || /^<\/?estado_[0-9a-f]{0,10}$/.test(tail) ? at : -1;
}

/** Quita las notas de un texto que llega a trozos. Hay que llamar a end() al terminar. */
export class NoteFilter {
  /** Recibido y todavía sin mostrar: una nota abierta o lo que puede ser el principio de una etiqueta. */
  private held = "";
  private inside = false;
  private last = "";
  private seen = false;
  private removed = "";

  /** Lo que ya se puede mostrar. */
  push(delta: string): string {
    this.held += delta;
    let out = "";
    for (;;) {
      if (this.inside) {
        const close = CLOSE.exec(this.held);
        if (!close) return out;
        this.removed += this.held.slice(0, close.index);
        this.held = this.held.slice(close.index + close[0].length);
        this.inside = false;
      }
      // El carácter anterior puede haber salido ya: hace falta para saber si es una mención.
      const tag = TAG.exec(this.last + this.held);
      if (!tag) {
        const at = pendingTag(this.held);
        return out + this.show(at < 0 ? this.held.length : at);
      }
      out += this.show(tag.index - this.last.length);
      this.held = this.held.slice(tag[0].length);
      this.inside = !tag[1];
    }
  }

  /**
   * Lo que quedaba por mostrar. Una nota sin cerrar sale sin su etiqueta: podría llevar detrás la respuesta.
   * Con `answer` (no hay herramientas pendientes), si toda la respuesta era una nota, se enseña su contenido.
   */
  end(answer: boolean): string {
    const rest = this.show(this.held.length);
    this.inside = false;
    return this.seen || !answer ? rest : rest + this.removed.trim();
  }

  private show(length: number): string {
    const text = this.held.slice(0, length);
    this.held = this.held.slice(length);
    if (text) this.last = text.slice(-1);
    this.seen ||= text.trim() !== "";
    return text;
  }
}

/** Lo mismo con una respuesta completa. Sin notas, la devuelve tal cual. */
export function stripNotes(text: string, answer = true): string {
  if (!TAG.test(text)) return text;
  const notes = new NoteFilter();
  return (notes.push(text) + notes.end(answer)).trim();
}

/** Lo mismo con una respuesta repartida en bloques. Quita los bloques de texto que se quedan vacíos. */
export function stripNoteBlocks<T extends { type: string }>(blocks: T[], answer: boolean): T[] {
  const texts = blocks.filter((b): b is T & { type: "text"; text: string } => b.type === "text");
  if (!TAG.test(texts.map((b) => b.text).join(""))) return blocks;
  const notes = new NoteFilter();
  return blocks.flatMap((block) => {
    const at = texts.indexOf(block as (typeof texts)[number]);
    if (at < 0) return [block];
    const text = notes.push(texts[at].text) + (at === texts.length - 1 ? notes.end(answer) : "");
    return text.trim() ? [{ ...block, text }] : [];
  });
}
