// Imagen ampliada del chat en Electron oculto, sin abrir la aplicación del usuario: la forma nativa de la
// ventana (setShape) tiene que cubrir el visor entero al abrirlo y volver al panel y al personaje al cerrarlo.
// Uso: node scripts/test-viewer.mjs [carpeta]   (con carpeta, guarda ahí lo que se vería en pantalla)
import { build } from "esbuild";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

const shots = process.argv[2] ? resolve(process.argv[2]) : "";
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "lemo-viewer-"));
// Chat ancho y alto, con el personaje abajo a la derecha: como en el aviso del fallo.
const PANEL = { width: 510, height: 760 };
try {
  writeFileSync(join(dir, "test.html"),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><body><div id="stage"></div><script src="ui.js"></script></body>');
  await build({ entryPoints: ["src/renderer/styles.css"], outfile: join(dir, "ui.css"), bundle: true, external: ["*.woff2", "*.png", "*.svg"] });
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: 'export { MediaViews } from "./src/renderer/media"; export { trackOverlayRegions } from "./src/renderer/overlay";' +
        'export { setLayout, computePanelPlacement } from "./src/renderer/layout"; export { windowSizeFor, LAYOUT } from "./src/shared/types";',
    },
    globalName: "TestUI", bundle: true, platform: "browser", outfile: join(dir, "ui.js"),
  });
  writeFileSync(join(dir, "test.cjs"), [
    'const {app,BrowserWindow,nativeImage} = require("electron");',
    'const {writeFileSync} = require("node:fs"); const {join} = require("node:path");',
    `const shots = ${JSON.stringify(shots)};`,
    "const pause = ms => new Promise(done => setTimeout(done, ms));",
    `const save = ${save.toString()};`,
    `const drag = ${drag.toString()};`,
    "app.whenReady().then(async()=>{",
    `const win = new BrowserWindow({show:false,frame:false,transparent:true,useContentSize:true,width:${PANEL.width + 32},height:${PANEL.height + 192},webPreferences:{offscreen:true}});`,
    'win.webContents.on("console-message",e=>console.log(e.message));',
    'await win.loadFile(join(__dirname,"test.html"));',
    'const run = (fn,...args) => win.webContents.executeJavaScript("("+fn+")(..."+JSON.stringify(args)+")");',
    `const steps = await run(${JSON.stringify(setup.toString())}, ${JSON.stringify(PANEL)});`,
    "for (const step of steps) {",
    `  const failure = await run(${JSON.stringify(go.toString())}, step).then(()=>null,e=>e);`,
    "  await pause(200);",
    "  if (shots) save(await win.webContents.capturePage(), await win.webContents.executeJavaScript('({regions:window.regions,width:innerWidth})'), join(shots, step + '.png'));",
    "  if (failure) throw failure;",
    "  if (step === 'tamano-real') await drag(win, pause);",
    "}",
    'console.log("ok: el visor se ve entero, a tamaño real se mueve arrastrando y al cerrarlo vuelve la forma del chat");app.exit(0);',
    "}).catch(e=>{console.error(e);app.exit(1)});",
  ].join("\n"));
  const result = spawnSync(electron, ["--user-data-dir=" + dir, join(dir, "test.cjs")], { stdio: "inherit", timeout: 60000, windowsHide: true });
  if (result.status !== 0) throw result.error ?? new Error("Falló la prueba del visor");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}

/** Lo que enseñaría Windows: la página recortada a las zonas de la forma, sobre gris. */
function save(image, { regions, width }, file) {
  const size = image.getSize();
  const scale = size.width / width;
  const pixels = image.toBitmap();
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const at = (y * size.width + x) * 4;
      const inside = regions.some((r) => x >= r.x * scale && x < (r.x + r.width) * scale && y >= r.y * scale && y < (r.y + r.height) * scale);
      const alpha = inside ? pixels[at + 3] / 255 : 0;
      for (let c = 0; c < 3; c++) pixels[at + c] = Math.round((inside ? pixels[at + c] : 0) + 128 * (1 - alpha));
      pixels[at + 3] = 255;
    }
  }
  writeFileSync(file, nativeImage.createFromBitmap(pixels, size).toPNG());
}

/** A tamaño real, con el mouse de verdad: arrastrar mueve la imagen y un clic sin mover sigue cambiando el tamaño. */
async function drag(win, pause) {
  const assert = require("node:assert/strict");
  const state = () => win.webContents.executeJavaScript(
    '(({scrollLeft,scrollTop,classList})=>[scrollLeft,scrollTop,classList.contains("actual"),classList.contains("dragging")])(document.querySelector(".lightbox-scroll"))');
  /** Chromium entrega los movimientos en el siguiente fotograma: se espera a que lleguen, sin depender de cuánto tarde. */
  const reaches = async (expected, what) => {
    let now;
    for (let i = 0; i < 100; i++) {
      now = await state();
      if (JSON.stringify(now) === JSON.stringify(expected)) return;
      await pause(20);
    }
    assert.deepEqual(now, expected, what);
  };
  const press = async (button, [x, y], [toX, toY], dragged) => {
    const modifiers = [button + "ButtonDown"];
    win.webContents.sendInputEvent({ type: "mouseMove", x, y });
    win.webContents.sendInputEvent({ type: "mouseDown", button, x, y, clickCount: 1 });
    for (let i = 1; i <= 5 && (toX !== x || toY !== y); i++) {
      win.webContents.sendInputEvent({ type: "mouseMove", button, modifiers, x: x + ((toX - x) * i) / 5, y: y + ((toY - y) * i) / 5 });
      await pause(20);
    }
    if (dragged) await reaches(dragged, `arrastrar con ${button} mueve la imagen`);
    win.webContents.sendInputEvent({ type: "mouseUp", button, x: toX, y: toY, clickCount: 1 });
    await pause(100);
  };
  // La captura de prueba tiene 95 px de recorrido vertical en esta ventana.
  await press("left", [400, 600], [250, 540], [150, 60, true, true]);
  await reaches([150, 60, true, false], "al soltar se queda ahí y a tamaño real");
  await press("middle", [200, 300], [260, 340], [90, 20, true, true]);
  win.webContents.sendInputEvent({ type: "mouseMove", x: 100, y: 800 });
  await pause(200);
  assert.deepEqual(await state(), [90, 20, true, false], "al soltar la rueda no se sigue moviendo");
  await press("left", [300, 500], [300, 500]);
  assert.equal((await state())[2], false, "un clic sin arrastrar vuelve a ajustarla a la ventana");
  await press("left", [300, 500], [300, 500]);
  assert.equal((await state())[2], true, "otro clic la pone a tamaño real");
}

/** Panel, cola y personaje donde los pone Lemo, y una captura apaisada compartida en el chat. */
async function setup(panelSize) {
  const { LAYOUT, windowSizeFor, setLayout, computePanelPlacement, trackOverlayRegions, MediaViews } = TestUI;
  const canvas = Object.assign(document.createElement("canvas"), { width: 1920, height: 983 });
  const ink = canvas.getContext("2d");
  ink.fillStyle = "#f4f1e8";
  ink.fillRect(0, 0, 1920, 983);
  ink.fillStyle = "#111";
  ink.fillRect(0, 0, 1920, 70);
  ink.font = "48px sans-serif";
  for (let y = 160; y < 980; y += 90) ink.fillText(`Línea ${y}: ${"texto de la captura ".repeat(4)}`, 80, y);
  const png = await new Promise((done) => canvas.toBlob(done, "image/png"));
  const data = new Uint8Array(await png.arrayBuffer());

  window.regions = [];
  window.lemo = {
    setOverlayRegions: (regions) => { window.regions = regions; },
    sharedPreview: async () => ({ kind: "image", mime: "image/png", data }),
  };
  const size = windowSizeFor(panelSize.width, panelSize.height);
  const layout = {
    windowX: 0, windowY: 0, below: false, alignLeft: false, panelWidth: panelSize.width, panelHeight: panelSize.height,
    charX: size.width - LAYOUT.margin - LAYOUT.character, charY: size.height - LAYOUT.margin - LAYOUT.character,
  };
  setLayout(layout);
  const make = (className, parent) => {
    const el = document.createElement("div");
    el.className = className;
    return parent.appendChild(el);
  };
  const stage = document.querySelector("#stage");
  const character = make("lemo-character", stage);
  character.style.left = `${layout.charX}px`;
  character.style.top = `${layout.charY}px`;
  const panel = make("chat-panel expanded open", stage);
  const place = computePanelPlacement(layout, panelSize.height);
  panel.style.left = `${place.left}px`;
  panel.style.top = `${place.top}px`;
  for (const [name, value] of [["--panel-width", `${panelSize.width}px`], ["--panel-height", `${place.maxHeight}px`],
    ["--chat-max-height", `${place.maxHeight}px`], ["--tail-x", `${place.tailX}px`]]) panel.style.setProperty(name, value);
  const tail = make("chat-tail", panel);
  trackOverlayRegions(stage, character, panel, tail);
  panel.append(new MediaViews().preview({ id: "1", name: "vacante.png", mime: "image/png", size: data.length, width: 1920, height: 983,
    caption: "Vacante que me adjuntaste como la que querías que te postulara." }));
  return ["chat", "ampliada", "tamano-real", "cerrada"];
}

/** Da el paso y comprueba la forma. */
async function go(step) {
  const waitUntil = async (what, check) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw Error(`${what}. Forma: ${JSON.stringify(window.regions)}`);
  };
  const viewer = () => document.querySelector("dialog.lightbox");
  /** Todos los puntos del elemento (de 4 en 4 px) quedan dentro de la forma de la ventana. */
  const uncut = (el) => {
    const box = el.getBoundingClientRect();
    if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) return false;
    for (let y = box.top + 1; y < box.bottom - 1; y += 4) {
      for (let x = box.left + 1; x < box.right - 1; x += 4) {
        if (!window.regions.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)) return false;
      }
    }
    return true;
  };
  if (step === "chat") {
    await waitUntil("La miniatura no cargó", () => document.querySelector(".media-image")?.complete);
    await waitUntil("El chat no tiene sus tres zonas", () => window.regions.length === 3);
    window.chatRegions = JSON.stringify(window.regions);
  } else if (step === "ampliada") {
    document.querySelector(".media-zoom").click();
    await waitUntil("La ventana recorta la imagen ampliada", () => viewer()?.open && uncut(viewer()));
  } else if (step === "tamano-real") {
    document.querySelector(".lightbox-zoom").click();
    const scroll = document.querySelector(".lightbox-scroll");
    await waitUntil("A tamaño real no se puede desplazar", () => scroll.scrollWidth >= 1920 && uncut(viewer()));
  } else {
    document.querySelector(".lightbox-bar button").click();
    await waitUntil("Al cerrar no vuelve la forma del chat", () => !viewer().open && JSON.stringify(window.regions) === window.chatRegions);
  }
}
