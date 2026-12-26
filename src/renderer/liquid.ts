// Cristal líquido para el panel: una capa detrás del contenido de un elemento que dobla lo que
// tiene debajo (los mensajes) como el canto de una lente. Usa un filtro SVG de desplazamiento en
// `backdrop-filter`, que Chromium admite: el mapa de desplazamiento, la silueta (máscara) y los
// brillos del canto se calculan aquí a partir de una o dos formas redondeadas; dos formas cercanas
// se funden en una sola gota (unión suave de sus campos de distancia).
//
// Solo dobla lo que hay DENTRO de la ventana de Lemo: el escritorio de Windows no le llega a la
// página, así que el panel en sí sigue siendo cristal esmerilado.

import { currentTheme, onTheme } from "./theme";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Forma en coordenadas del elemento anfitrión (px CSS). */
export interface LensShape {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export interface LensOptions {
  /** Cuánto dobla el canto (px). */
  depth: number;
  /** Ancho del canto curvo (px). */
  bevel: number;
  /** Difuminado previo (px). */
  blur: number;
  /** Cuánto se funden dos formas (px). */
  smooth: number;
}

let defs: SVGDefsElement | null = null;
let seq = 0;

function ensureDefs(): SVGDefsElement {
  if (defs) return defs;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.position = "absolute";
  svg.style.pointerEvents = "none";
  defs = document.createElementNS(SVG_NS, "defs");
  svg.append(defs);
  document.body.append(svg);
  return defs;
}

function sdBox(px: number, py: number, s: LensShape): number {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const bx = s.w / 2;
  const by = s.h / 2;
  const r = Math.min(s.r, bx, by);
  const qx = Math.abs(px - cx) - bx + r;
  const qy = Math.abs(py - cy) - by + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

function smin(a: number, b: number, k: number): number {
  const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1);
  return b * (1 - h) + a * h - k * h * (1 - h);
}

/** Capa de cristal líquido detrás del contenido de `host` (que debe estar posicionado). */
export class LiquidLens {
  private readonly layer: HTMLDivElement;
  private readonly feImage: SVGFEImageElement;
  private readonly disp: SVGFEDisplacementMapElement;
  private readonly filter: SVGFilterElement;
  private lastKey = "";

  constructor(
    private readonly host: HTMLElement,
    private readonly shapes: () => LensShape[],
    private readonly opts: LensOptions,
  ) {
    const id = `lemo-lens-${++seq}`;
    this.filter = document.createElementNS(SVG_NS, "filter");
    this.filter.id = id;
    this.filter.setAttribute("color-interpolation-filters", "sRGB");
    this.filter.setAttribute("filterUnits", "userSpaceOnUse");
    this.filter.setAttribute("primitiveUnits", "userSpaceOnUse");
    this.feImage = document.createElementNS(SVG_NS, "feImage");
    this.feImage.setAttribute("result", "map");
    this.feImage.setAttribute("preserveAspectRatio", "none");
    this.feImage.setAttribute("x", "0");
    this.feImage.setAttribute("y", "0");
    this.disp = document.createElementNS(SVG_NS, "feDisplacementMap");
    this.disp.setAttribute("in", "SourceGraphic");
    this.disp.setAttribute("in2", "map");
    this.disp.setAttribute("xChannelSelector", "R");
    this.disp.setAttribute("yChannelSelector", "G");
    this.disp.setAttribute("scale", String(opts.depth * 2));
    this.filter.append(this.feImage, this.disp);
    ensureDefs().append(this.filter);

    this.layer = document.createElement("div");
    this.layer.className = "liquid-lens";
    this.layer.setAttribute("aria-hidden", "true");
    const bf = `blur(${opts.blur}px) url(#${id}) saturate(1.5)`;
    this.layer.style.setProperty("backdrop-filter", bf);
    this.layer.style.setProperty("-webkit-backdrop-filter", bf);
    host.prepend(this.layer);
    host.classList.add("liquid");

    const ro = new ResizeObserver(() => this.update());
    ro.observe(host);
    for (const child of Array.from(host.children)) if (child !== this.layer) ro.observe(child);
    // Enviar ↔ detener se alternan con `hidden`: cambia la segunda forma.
    new MutationObserver(() => this.update()).observe(host, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      this.lastKey = "";
      this.update();
    });
    onTheme(() => {
      this.lastKey = "";
      this.update();
    });
    this.update();
  }

  update(): void {
    const w = this.host.offsetWidth;
    const h = this.host.offsetHeight;
    if (!w || !h) return;
    const shapes = this.shapes().filter((s) => s.w > 0 && s.h > 0);
    if (!shapes.length) return;
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const key = JSON.stringify([w, h, shapes, dark]);
    if (key === this.lastKey) return;
    this.lastKey = key;

    const { depth, bevel, smooth } = this.opts;
    const sdf = (x: number, y: number): number => {
      let d = sdBox(x, y, shapes[0]);
      for (let i = 1; i < shapes.length; i++) d = smin(d, sdBox(x, y, shapes[i]), smooth);
      return d;
    };

    // Mapa de desplazamiento (1 px por px CSS) y, a resolución de pantalla, silueta y brillos.
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    const map = document.createElement("canvas");
    map.width = w;
    map.height = h;
    const mctx = map.getContext("2d")!;
    const mimg = mctx.createImageData(w, h);
    const W = Math.round(w * dpr);
    const H = Math.round(h * dpr);
    const mask = document.createElement("canvas");
    mask.width = W;
    mask.height = H;
    const shade = document.createElement("canvas");
    shade.width = W;
    shade.height = H;
    const kctx = mask.getContext("2d")!;
    const sctx = shade.getContext("2d")!;
    const kimg = kctx.createImageData(W, H);
    const simg = sctx.createImageData(W, H);

    const normal = (x: number, y: number): [number, number] => {
      const nx = sdf(x + 0.5, y) - sdf(x - 0.5, y);
      const ny = sdf(x, y + 0.5) - sdf(x, y - 0.5);
      const l = Math.hypot(nx, ny) || 1;
      return [nx / l, ny / l];
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const d = sdf(px, py);
        let r = 0.5;
        let g = 0.5;
        if (d < 0) {
          const s = 1 - Math.min(-d / bevel, 1);
          const bend = 1 - Math.sqrt(Math.max(1 - s * s, 0));
          const [nx, ny] = normal(px, py);
          // El canto tira de lo que hay hacia dentro: desplazamiento = -n · bend · depth.
          r = 0.5 - (nx * bend) / 2;
          g = 0.5 - (ny * bend) / 2;
        }
        const o = (y * w + x) * 4;
        mimg.data[o] = Math.round(r * 255);
        mimg.data[o + 1] = Math.round(g * 255);
        mimg.data[o + 2] = 128;
        mimg.data[o + 3] = 255;
      }
    }
    mctx.putImageData(mimg, 0, 0);

    // El color no es un borde duro: un velo ancho y suave que entra desde el canto y una línea fina, del
    // color de con quién se habla arriba a la izquierda y del segundo tono abajo a la derecha (como en el móvil).
    const keyLight = [-0.55, -0.85];
    const fillLight = [0.6, 0.8];
    const toneDir = [-0.6 / Math.hypot(0.6, 0.8), -0.8 / Math.hypot(0.6, 0.8)];
    const theme = currentTheme();
    const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const top = channels(dark ? theme.toneDark : theme.accent);
    const bottom = channels(theme.fillEnd);
    const rim = dark ? 0.9 : 1.0;
    const lineW = 2.2;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const px = (x + 0.5) / dpr;
        const py = (y + 0.5) / dpr;
        const d = sdf(px, py);
        const cover = Math.min(Math.max(0.5 - d * dpr, 0), 1);
        const o = (y * W + x) * 4;
        kimg.data[o + 3] = Math.round(cover * 255);
        if (cover <= 0) continue;
        const [nx, ny] = normal(px, py);
        const key = Math.max(nx * keyLight[0] + ny * keyLight[1], 0);
        const fill = Math.max(nx * fillLight[0] + ny * fillLight[1], 0);
        const lit = 0.3 + 0.7 * Math.max(key, fill * 0.8);
        const tone = Math.min(Math.max(0.5 - 0.5 * (nx * toneDir[0] + ny * toneDir[1]), 0), 1);
        const t = Math.min(Math.max((tone - 0.1) / 0.8, 0), 1);
        const k = t * t * (3 - 2 * t);
        const reach = Math.min(Math.max(1 - -d / (bevel * 1.7), 0), 1);
        const veil = Math.pow(reach, 2.4) * lit * rim;
        const line = Math.min(Math.max(1 - -d / lineW, 0), 1) * (0.55 + 0.45 * lit) * rim;
        const a = Math.min(veil * 0.42 + line * 0.9, 0.92) * cover;
        simg.data[o] = Math.round(top[0] + (bottom[0] - top[0]) * k);
        simg.data[o + 1] = Math.round(top[1] + (bottom[1] - top[1]) * k);
        simg.data[o + 2] = Math.round(top[2] + (bottom[2] - top[2]) * k);
        simg.data[o + 3] = Math.round(a * 255);
      }
    }
    kctx.putImageData(kimg, 0, 0);
    sctx.putImageData(simg, 0, 0);

    this.filter.setAttribute("x", "0");
    this.filter.setAttribute("y", "0");
    this.filter.setAttribute("width", String(w));
    this.filter.setAttribute("height", String(h));
    this.feImage.setAttribute("width", String(w));
    this.feImage.setAttribute("height", String(h));
    this.feImage.setAttribute("href", map.toDataURL());
    this.disp.setAttribute("scale", String(depth * 2));

    const maskUrl = `url(${mask.toDataURL()})`;
    this.layer.style.setProperty("mask-image", maskUrl);
    this.layer.style.setProperty("-webkit-mask-image", maskUrl);
    this.layer.style.setProperty("--lens-shade", `url(${shade.toDataURL()})`);
  }
}

/** Rectángulo de `el` relativo a `host` (sin transformaciones: el panel se escala al abrirse). */
export function shapeOf(el: HTMLElement, host: HTMLElement, pad = 0, radius?: number): LensShape {
  let x = 0;
  let y = 0;
  let n: HTMLElement | null = el;
  while (n && n !== host) {
    x += n.offsetLeft;
    y += n.offsetTop;
    n = n.offsetParent as HTMLElement | null;
  }
  const w = el.offsetWidth + pad * 2;
  const h = el.offsetHeight + pad * 2;
  return { x: x - pad, y: y - pad, w, h, r: radius ?? Math.min(w, h) / 2 };
}
