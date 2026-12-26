/**
 * Formateador de Markdown mínimo y seguro.
 * Construye nodos DOM con createElement/textContent: nunca usa innerHTML con texto del modelo.
 */

import { parseWidget, widgetBlock } from "../shared/widgets";
import { parseMini } from "../shared/mini";
import { renderWidget } from "./widgets";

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
export function renderMarkdown(text:string):DocumentFragment {
  const result=document.createDocumentFragment();
  let start=0, count=0;
  for(const m of text.matchAll(widgetBlock)) {
    result.append(renderText(text.slice(start,m.index)));
    const w=++count<=4 && parseWidget(m[1]);
    const app=!w && count<=4 && parseMini(m[1]);
    if(app) {
      const panel=document.createElement("section");
      panel.className="lw mini-panel";
      const title=document.createElement("strong");
      title.textContent=app.title;
      const toggle=document.createElement("button");
      toggle.textContent="Ampliar";
      const frame=document.createElement("iframe");
      frame.title=app.title;
      frame.setAttribute("sandbox","allow-scripts");
      frame.referrerPolicy="no-referrer";
      frame.src="./mini.html";
      frame.onload=()=>frame.contentWindow?.postMessage(m[1],"*");
      toggle.onclick=()=>{toggle.textContent=panel.classList.toggle("expanded")?"Reducir":"Ampliar";};
      panel.append(title,toggle,frame);
      result.append(panel);
    } else if(w) result.append(renderWidget(w));
    else {
      const details=document.createElement("details");
      const title=document.createElement("summary");
      title.textContent="Visualización no disponible · ver datos";
      details.append(title,document.createTextNode(m[1].slice(0,12000)));
      result.append(details);
    }
    start=m.index!+m[0].length;
  }
  result.append(renderText(text.slice(start)));
  return result;
}
function renderText(text: string): DocumentFragment {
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

/**
 * Las líneas de un Markdown en una sola, sin marcas de lista, título, cita ni tabla. Cada punto de una lista
 * y cada título termina en punto: si no, al leerlos se dicen de corrido.
 */
function joinLines(text: string): string {
  let out = "";
  let gap = false;
  for (const raw of text.split("\n")) {
    const table = /^\s*\|.*\|\s*$/.test(raw);
    if (raw.trim() === "" || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(raw) || (table && /^[\s|:-]+$/.test(raw))) {
      gap = true;
      continue;
    }
    const line = raw.replace(/^(?:\s*>)+\s?/, "").replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "");
    const clean = (table ? line.trim().slice(1, -1).split("|").map((c) => c.trim()).filter(Boolean).join(", ") : line).trim();
    if (!clean) continue;
    // Una línea que sigue en minúscula es la misma frase, partida.
    const same = !gap && line === raw && !table && /^\s*\p{Ll}/u.test(raw);
    out += (out === "" ? "" : same || /[.,:;!?…]["»”’)\]*_]*$/.test(out) ? " " : ". ") + clean;
    gap = false;
  }
  return out;
}

/** Quita los símbolos de Markdown para que el TTS no los lea. */
export function stripMarkdown(text: string): string {
  return joinLines(text.replace(/```[\s\S]*?```/g, "\n\n"))
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
