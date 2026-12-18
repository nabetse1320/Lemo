// Vista de Ajustes en Electron con perfil temporal, sin abrir la aplicación del usuario.
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

const dir = mkdtempSync(join(tmpdir(), "lemo-skills-"));
try {
  writeFileSync(join(dir, "test.html"), '<!doctype html><meta charset="utf-8"><body style="display:flex;height:550px"><script src="panel.js"></script></body>');
  await build({ stdin: { resolveDir: process.cwd(), contents: 'export { SettingsPanel } from "./src/renderer/settings"; export { ChatPanel } from "./src/renderer/chat";' }, globalName: "TestUI", bundle: true,
    outfile: join(dir, "panel.js"), platform: "browser" });
  await build({ entryPoints: ["src/main/skills.ts"], bundle: true, platform: "node", outfile: join(dir, "skills.cjs") });
  writeFileSync(join(dir, "test.cjs"), [
    'const {app,BrowserWindow,ipcMain} = require("electron");',
    'const library = new (require("./skills.cjs").SkillLibrary)(__dirname+"/skills");',
    'ipcMain.handle("lemo:list-skills",()=>library.list());',
    'ipcMain.handle("lemo:skill-learning",(_,enabled)=>library.setLearning(enabled));',
    'ipcMain.handle("lemo:preview-skill",(_,name)=>library.preview(name));',
    'ipcMain.handle("lemo:create-skill",(_,source)=>library.create(source));',
    "app.whenReady().then(async()=>{",
    'await library.learn({name:"ventas-mes",description:"Analiza las ventas del mes",body:"Contrasta los importes con el total."},new AbortController().signal);',
    "const win = new BrowserWindow({show:false,width:380,height:550,webPreferences:{preload:" + JSON.stringify(resolve("dist/preload.js")) + "}});",
    'win.webContents.on("console-message",e=>console.log(e.message));',
    'await win.loadFile(__dirname+"/test.html");',
    'await win.webContents.insertCSS(require("fs").readFileSync(' + JSON.stringify(resolve("dist/styles.css")) + ',"utf8"));',
    "await win.webContents.executeJavaScript(" + JSON.stringify("(" + smoke.toString() + ")()") + ");",
    'require("node:assert/strict").deepEqual((await library.resolve("revisa código")).names,["prueba"]);',
    'console.log("ok: Ajustes, creación por IPC, listado y activación automática");app.exit(0);',
    "}).catch(e=>{console.error(e);app.exit(1)});",
  ].join("\n"));
  const result = spawnSync(electron, ["--user-data-dir=" + dir, join(dir, "test.cjs")], { stdio: "inherit", timeout: 30000, windowsHide: true });
  if (result.status !== 0) throw result.error ?? new Error("Falló la prueba del panel");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}

async function smoke() {
  const chat = Object.create(TestUI.ChatPanel.prototype);
  chat.list = document.body.appendChild(document.createElement("div"));
  chat.trimMessages = chat.scrollToEnd = chat.keepAtEnd = () => {};
  chat.showNotice("Plan · 0/2\n→ Abrir\n○ Verificar");
  chat.showNotice("Plan · 2/2\n✓ Abrir\n✓ Verificar");
  if (chat.list.childElementCount !== 1 || !chat.list.innerText.includes("✓ Verificar")) throw Error("Plan duplicado");
  chat.finishMessage("");
  chat.showNotice("Plan · 0/2\n→ Otro\n○ Comprobar");
  if (chat.list.childElementCount !== 2) throw Error("Se mezclaron planes");
  chat.list.remove();
  const panel = new TestUI.SettingsPanel({});
  document.body.append(panel.el);
  panel.el.hidden = false;
  if (panel.autoModel.type !== "checkbox" || panel.hostAutoModel.type !== "checkbox" ||
      !panel.el.contains(panel.autoModel) || !panel.el.contains(panel.hostAutoModel)) throw Error("Controles automáticos ausentes");
  panel.autoModel.click();
  if (!panel.autoModel.checked || panel.hostAutoModel.checked) throw Error("Los selectores deben ser independientes");
  if (panel.providerRouting.disabled || !panel.hostProviderRouting.disabled || panel.providerRouting.options.length !== 3) throw Error("Selección de proveedores no disponible");
  if (panel.stepAccess.options.length !== 3 || panel.stepAccess.disabled || panel.hostStepAccess === panel.stepAccess) throw Error("Permisos de auxiliares");
  const backup = panel.quotaBackups.querySelector("select");
  backup.value = "deepseek";
  backup.dispatchEvent(new Event("change"));
  if (panel.backupIds(panel.quotaBackups).join() !== "deepseek" || panel.backupIds(panel.hostQuotaBackups).length) throw Error("Respaldos mezclados");
  panel.hostAutoModel.click();
  if (panel.hostProviderRouting.disabled) throw Error("Selección del portátil deshabilitada");
  if (!panel.hostAutoModel.checked) throw Error("Modo automático del host no disponible");
  panel.brainInfo = { provider: "chatgpt", configured: true, model: "test", connectedProviders: ["openai", "chatgpt"] };
  panel.state = { auth: { openai: { hasKey: true }, deepseek: { hasKey: true } } };
  panel.renderBrain();
  const actions = panel.brainActions;
  if (actions.querySelectorAll(".brain-provider").length !== 2 ||
      !["En uso", "Guardado", "Actualizar clave", "Guardar clave de DeepSeek"].every(t => actions.textContent.includes(t))) {
    throw Error(actions.textContent);
  }
  actions.querySelector(".brain-provider button.danger").click();
  if (actions.querySelectorAll("button.armed").length !== 1) throw Error("Confirmación de proveedor ambigua");
  panel.state = undefined;
  panel.brainInfo = undefined;
  document.querySelector("#lemo-tab-skills").click();
  const root = document.querySelector("#lemo-panel-skills");
  const click = label => [...root.querySelectorAll("button")].find(b => b.textContent === label).click();
  const waitUntil = async check => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise(done => setTimeout(done, 20));
    }
    throw Error(root.innerText);
  };
  const toggle = document.querySelector("#skill-learning");
  await waitUntil(() => !toggle.disabled && toggle.checked);
  click("Aprendida · Ver pasos");
  await waitUntil(() => root.innerText.includes("Contrasta los importes"));
  toggle.click();
  await waitUntil(() => !toggle.disabled && !toggle.checked);
  click("Recargar");
  await waitUntil(() => !root.innerText.includes("Contrasta los importes"));
  if (toggle.checked) throw Error("La preferencia no persistió");
  toggle.click();
  await waitUntil(() => !toggle.disabled && toggle.checked);
  click("Nueva skill");
  document.querySelector("#skill-name").value = "prueba";
  document.querySelector("#skill-description").value = "Audita el código y encuentra errores";
  document.querySelector("#skill-body").value = "Comprueba los cambios.";
  if (!root.offsetWidth || root.scrollWidth > root.clientWidth + 1) throw Error("Panel fuera de la ventana");
  click("Crear skill");
  for (let i = 0; i < 100; i++) {
    if (root.innerText.includes("$prueba") && root.innerText.includes("Automática")) return true;
    await new Promise(done => setTimeout(done, 20));
  }
  throw Error(root.innerText);
}
