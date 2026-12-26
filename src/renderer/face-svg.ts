// Dibuja las caras de shared/faces.ts en SVG: las piezas del personaje grande y la cara pequeña de listas y títulos.
import { faceDef, facePalette, type FaceInk, type FacePalette, type FaceShape } from "../shared/faces";

/** Variables que tiñen el SVG. Sin ellas se ven los colores de Lemo. */
export function paletteVars(p: FacePalette): Record<string, string> {
  return {
    "--face-shell-top": p.shellTop, "--face-shell-bottom": p.shellBottom, "--face-edge": p.edge, "--face-ear": p.ear, "--face-stem": p.stem,
    "--face-deep": p.deep, "--face-tint": p.tint, "--face-glow": p.glow, "--face-soft": p.soft, "--face-screen-top": p.screenTop, "--face-screen-bottom": p.screenBottom,
  };
}

const INKS: Record<Exclude<FaceInk, "shell">, string> = {
  edge: "var(--face-edge, #A7B2C1)", stem: "var(--face-stem, #8C98AA)", deep: "var(--face-deep, #7A45F0)", tint: "var(--face-tint, #B98CFF)",
  glow: "var(--face-glow, #B98CFF)", soft: "var(--face-soft, #E2C8FF)", shine: "#E8F8FF", white: "#FFFFFF", ink: "var(--face-screen-bottom, #0B0620)",
};

/** `shell`: el id del degradado de la carcasa en ese SVG. */
export function shapesSvg(shapes: readonly FaceShape[] | undefined, shell = "lemo-case-grad"): string {
  const ink = (name: FaceInk | undefined) => (name === undefined ? "none" : name === "shell" ? `url(#${shell})` : INKS[name]);
  return (shapes ?? []).map((s) =>
    `<path d="${s.d}" style="fill:${ink(s.fill)};stroke:${ink(s.stroke)}"${s.w ? ` stroke-width="${s.w}" stroke-linecap="round" stroke-linejoin="round"` : ""}${s.opacity !== undefined ? ` opacity="${s.opacity}"` : ""}/>`).join("");
}

let serial = 0;

/** La cabeza sola, quieta. Decorativa: el nombre va siempre al lado. */
export function faceSvg(face: string, color: string): string {
  const f = faceDef(face);
  const p = facePalette(color);
  const id = `lemo-mini-${++serial}`;
  const vars = Object.entries(paletteVars(p)).map(([k, v]) => `${k}:${v}`).join(";");
  return `<svg class="mini-face" viewBox="4 -3 152 128" style="${vars}" aria-hidden="true" focusable="false">
<defs><linearGradient id="${id}" x1="0" y1="28" x2="0" y2="122" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${p.shellTop}"/><stop offset="1" stop-color="${p.shellBottom}"/></linearGradient>
<linearGradient id="${id}-s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.screenTop}"/><stop offset="1" stop-color="${p.screenBottom}"/></linearGradient></defs>
${shapesSvg(f.top, id)}<rect x="10" y="60" width="10" height="26" rx="4" fill="${p.ear}"/><rect x="140" y="60" width="10" height="26" rx="4" fill="${p.ear}"/>
<rect x="16" y="28" width="128" height="94" rx="20" fill="url(#${id})" stroke="${p.edge}" stroke-width="1.2"/><rect x="28" y="40" width="104" height="70" rx="11" fill="url(#${id}-s)"/>
${f.blush ? `<g fill="${p.glow}" opacity="0.35"><rect x="35" y="89" width="13" height="4" rx="2"/><rect x="112" y="89" width="13" height="4" rx="2"/></g>` : ""}
${shapesSvg(f.extra, id)}${shapesSvg(f.left, id)}${shapesSvg(f.right, id)}<path d="${f.mouth}" fill="none" stroke="${p.glow}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>${shapesSvg(f.mouthExtra, id)}${shapesSvg(f.front, id)}
</svg>`;
}
