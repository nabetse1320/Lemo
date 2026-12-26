// Inicio de la ventana: diez conversaciones al abrir y veinte más con cada «Ver más». En una ventana oculta
// de Electron con conversaciones inventadas. Uso: node scripts/test-home.mjs [captura.png]
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

const dir = mkdtempSync(join(tmpdir(), "lemo-inicio-"));
const shot = process.argv[2] ? resolve(process.argv[2]) : "";
try {
  writeFileSync(join(dir, "test.html"), '<!doctype html><meta charset="utf-8"><body><script src="ui.js"></script></body>');
  await build({ stdin: { resolveDir: process.cwd(), contents: 'export { SessionsPanel } from "./src/renderer/sessions"; export { MAIN_ID } from "./src/shared/main-thread";' },
    globalName: "TestUI", bundle: true, outfile: join(dir, "ui.js"), platform: "browser" });
  writeFileSync(join(dir, "test.cjs"), `
    const { app, BrowserWindow } = require("electron"), fs = require("fs");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false, width: 420, height: 520, webPreferences: { offscreen: true } });
      win.webContents.on("console-message", (e) => console.log(e.message));
      await win.loadFile(__dirname + "/test.html");
      await win.webContents.insertCSS(fs.readFileSync(${JSON.stringify(resolve("src/renderer/styles.css"))}, "utf8"));
      await win.webContents.executeJavaScript(${JSON.stringify(`(${smoke})()`)});
      const shot = ${JSON.stringify(shot)};
      if (shot) { await new Promise((r) => setTimeout(r, 700)); fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG()); }
      console.log("ok: 10 al abrir, 20 más cada vez, y al buscar se busca en todas");
      app.exit(0);
    }).catch((e) => { console.error(e); app.exit(1); });
  `);
  const result = spawnSync(electron, ["--user-data-dir=" + dir, join(dir, "test.cjs")], { stdio: "inherit", timeout: 30000, windowsHide: true });
  if (result.status !== 0) throw result.error ?? new Error("Falló la prueba del inicio");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}

async function smoke() {
  const { SessionsPanel, MAIN_ID } = TestUI;
  const session = (id, title, ago) => ({ id, title, updatedAt: Date.now() - ago * 7_200_000, messageCount: 2, preview: "Hola" });
  let count = 45;
  const list = () => ({
    currentId: null,
    items: [...Array.from({ length: count }, (_, i) => session("s" + i, "Charla " + (i + 1), i + 1)), session(MAIN_ID, "Lemo", 90)],
    bots: [{ bot: { id: "b1", name: "Cocina", instructions: "", color: "#e8590c" }, session: session("bot-b1", "Cocina", 99) }],
    groups: [],
  });
  window.lemo = { onHostStatus() {}, getHostStatus: async () => null, listSessions: async () => list() };
  const panel = new SessionsPanel({ onOpen() {}, onClose() {}, onNew() {}, onLook() {} });
  const frame = document.body.appendChild(document.createElement("div"));
  frame.className = "chat-panel open expanded";
  frame.style.cssText = "width:360px;height:480px;max-height:none";
  frame.append(panel.el);

  const rows = () => panel.el.querySelectorAll(".session-row").length;
  const more = () => panel.el.querySelector(".sessions-more");
  const check = (what, expected, button) => {
    if (rows() !== expected || !!more() !== button) throw Error(`${what}: ${rows()} filas, botón ${!!more()}; se esperaban ${expected} y ${button}`);
    if (!panel.el.querySelector(".stage-card") || panel.el.querySelectorAll(".crew-card").length !== 1) throw Error(`${what}: Lemo y los bots salen siempre y no cuentan`);
  };

  await panel.show();
  check("Al abrir", 10, true);
  const scroll = panel.el.querySelector(".sessions-scroll");
  scroll.scrollTop = scroll.scrollHeight;
  const place = scroll.scrollTop;
  if (!place) throw Error("La lista debería desplazarse");
  more().click();
  check("Primer «Ver más»", 30, true);
  if (scroll.scrollTop !== place) throw Error("La lista saltó de sitio");
  if (document.activeElement !== panel.el.querySelectorAll(".session-open")[10]) throw Error("El foco no pasó a la primera nueva");
  await panel.refresh();
  check("Al llegar cambios", 30, true);
  more().click();
  check("Segundo «Ver más»", 45, false);

  await panel.show();
  check("Al volver a abrir", 10, true);
  const search = panel.el.querySelector(".sessions-search");
  const find = (text) => { search.value = text; search.dispatchEvent(new Event("input")); };
  find("charla 4");
  if (rows() !== 7 || more()) throw Error(`Buscar: ${rows()} filas`);
  find("charla");
  if (rows() !== 45 || more()) throw Error(`Buscar en todas: ${rows()} filas`);
  find("");
  check("Al borrar la búsqueda", 10, true);

  count = 10;
  await panel.refresh();
  check("Justo diez", 10, false);
  count = 45;
  await panel.refresh();
  scroll.scrollTop = scroll.scrollHeight;
}
