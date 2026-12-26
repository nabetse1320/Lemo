// Los colores de la ventana se leen con cualquier color de bot.
import assert from "node:assert/strict";
import { BOT_COLORS } from "../src/shared/bots";
import { LEMO_COLOR } from "../src/shared/faces";
import { themeOf } from "../src/renderer/theme";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05].sort((p, q) => q - p);
  return x / y;
}

for (const color of [undefined, ...BOT_COLORS, "#ffee00", "#101010", "#808080", "#ffffff"]) {
  const t = themeOf(color);
  for (const value of Object.values(t)) assert.match(value, /^#[0-9a-f]{6}$/, `${color}: ${value}`);
  assert.ok(contrast(t.fill, t.onFill) >= 4.5, `${color}: la letra no se lee sobre ${t.fill}`);
  assert.ok(contrast(t.fillEnd, t.onFill) >= 4.5, `${color}: la letra no se lee sobre ${t.fillEnd}`);
  assert.ok(contrast(t.toneLight, "#f1edf8") >= 4.5, `${color}: ${t.toneLight} no se lee de día`);
  assert.ok(contrast(t.toneDark, "#1c1826") >= 4.5, `${color}: ${t.toneDark} no se lee de noche`);
}
// El color de su cara y no haber elegido ninguno son lo mismo: el violeta de Lemo.
assert.deepEqual(themeOf(LEMO_COLOR), themeOf());
assert.deepEqual(themeOf("rojo"), themeOf());
assert.notEqual(themeOf("#3b82f6").fill, themeOf().fill);
console.log("Colores de la ventana: bien");
