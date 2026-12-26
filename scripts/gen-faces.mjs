// Pasa las caras de src/shared/faces.ts a Kotlin, para que el móvil dibuje las mismas: node scripts/gen-faces.mjs
// Con --check no escribe: falla si el archivo de Kotlin está atrasado.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "android/app/src/main/java/app/lemo/android/protocol/Faces.kt");

const out = await build({ entryPoints: [join(root, "src/shared/faces.ts")], bundle: true, format: "esm", write: false, logLevel: "error" });
const { FACES } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString("base64")}`);

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const num = (n) => `${n}f`;
const shape = (s) => {
  const parts = [`"${s.d}"`];
  if (s.fill) parts.push(`fill = FaceInk.${cap(s.fill)}`);
  if (s.stroke) parts.push(`stroke = FaceInk.${cap(s.stroke)}`);
  if (s.w !== undefined) parts.push(`width = ${num(s.w)}`);
  if (s.opacity !== undefined) parts.push(`opacity = ${num(s.opacity)}`);
  return `            FaceShape(${parts.join(", ")}),`;
};
const list = (name, shapes) => (shapes?.length ? [`        ${name} = listOf(`, ...shapes.map(shape), "        ),"] : []);

const lines = [
  "package app.lemo.android.protocol",
  "",
  "// Generado por scripts/gen-faces.mjs a partir de src/shared/faces.ts: no se edita a mano.",
  "",
  "val FACES: List<FaceDef> = listOf(",
  ...FACES.flatMap((f) => [
    "    FaceDef(",
    `        id = "${f.id}",`,
    `        label = "${f.label}",`,
    ...list("top", f.top),
    ...list("front", f.front),
    ...list("left", f.left),
    ...list("right", f.right),
    ...list("extra", f.extra),
    `        mouth = "${f.mouth}",`,
    ...list("mouthExtra", f.mouthExtra),
    `        blush = ${f.blush},`,
    ...(f.sways ? ["        sways = true,"] : []),
    "    ),",
  ]),
  ")",
  "",
];
const text = lines.join("\n");

if (process.argv.includes("--check")) {
  const now = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  if (now !== text) {
    console.error("Faces.kt está atrasado: node scripts/gen-faces.mjs");
    process.exit(1);
  }
  console.log("Faces.kt está al día.");
} else {
  writeFileSync(target, text);
  console.log(`${FACES.length} caras en ${target}`);
}
