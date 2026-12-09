/**
 * Formateador de Markdown mínimo y seguro.
 * Construye nodos DOM con createElement/textContent: nunca usa innerHTML con texto del modelo.
 */

const INLINE_TOKEN = /`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*/g;
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** Añade texto con formato inline (código, negrita, cursiva) al nodo padre. */
function appendInline(parent: Node, source: string): void {
  // Los enlaces se muestran solo como su texto (no son clicables).
  const text = source.replace(LINK, "$1");
  let last = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    const start = match.index ?? 0;
    const token = match[0];
    if (start > last) {
      parent.appendChild(document.createTextNode(text.slice(last, start)));
    }
    let node: HTMLElement;
    if (token.startsWith("`")) {
      node = document.createElement("code");
      node.textContent = token.slice(1, -1);
    } else if (token.startsWith("**")) {
      node = document.createElement("strong");
      node.textContent = token.slice(2, -2);
    } else {
      node = document.createElement("em");
      node.textContent = token.slice(1, -1);
    }
    parent.appendChild(node);
    last = start + token.length;
  }
  if (last < text.length) {
    parent.appendChild(document.createTextNode(text.slice(last)));
  }
}

/** Convierte texto de Markdown en un fragmento DOM seguro. */
export function renderMarkdown(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let paragraph: string[] = [];
  let list: HTMLUListElement | HTMLOListElement | null = null;
  let listKind = "";

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    const p = document.createElement("p");
    paragraph.forEach((line, i) => {
      if (i > 0) p.appendChild(document.createElement("br"));
      appendInline(p, line);
    });
    frag.appendChild(p);
    paragraph = [];
  };

  const flushList = (): void => {
    if (list) frag.appendChild(list);
    list = null;
    listKind = "";
  };

  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");

    if (line.trim() === "") {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (heading) {
      flushParagraph();
      flushList();
      const p = document.createElement("p");
      const strong = document.createElement("strong");
      appendInline(strong, heading[1] ?? "");
      p.appendChild(strong);
      frag.appendChild(p);
      continue;
    }

    const bullet = /^\s*-\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const kind = bullet ? "ul" : "ol";
      const content = (bullet ?? numbered)?.[1] ?? "";
      if (!list || listKind !== kind) {
        flushList();
        list = document.createElement(kind);
        listKind = kind;
      }
      const li = document.createElement("li");
      appendInline(li, content);
      list.appendChild(li);
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  flushParagraph();
  flushList();
  return frag;
}

/** Quita los símbolos de Markdown para que el TTS no los lea. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
