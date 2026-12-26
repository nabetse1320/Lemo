// Prueba opcional de windows_ui con la ventana activa: abre una ventana de prueba, que toma el foco unos segundos,
// y usa lemo-input.exe --ui-serve como lo hace Lemo. Comprueba efecto, foco y tiempo de cada acción.
// Solo actúa sobre esa ventana. Si Windows no le da el foco, espera a que hagas clic en ella.
// Uso: node scripts/test-windows-ui.mjs   (el respaldo de PowerShell se prueba con test-windows-ui.ps1)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const native = join(dirname(fileURLToPath(import.meta.url)), "..", "native", "input-host");
const exe = join(native, "target", "release", "lemo-input.exe");
/** Sin el foco, UI Automation espera 2 s por acción: con la ventana activa tiene que ir muy por debajo. */
const MAX_ACTION_MS = 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function onLines(proc, handle) {
  let buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let nl; (nl = buffer.indexOf("\n")) >= 0; ) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) handle(line);
    }
  });
}

if (!existsSync(exe)) {
  console.error("Falta lemo-input.exe: cargo build --release --manifest-path native/input-host/Cargo.toml");
  process.exit(1);
}
const events = [];
let hwnd = "";
const win = spawn("powershell.exe",
  ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", join(native, "tests", "ui-fixture.ps1"), "-Activate"],
  { stdio: ["pipe", "pipe", "inherit"] });
const ui = spawn(exe, ["--ui-serve"], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
const waiting = [];
onLines(ui, (line) => waiting.shift()?.(JSON.parse(line)));
const opened = new Promise((resolve) => onLines(win, (line) => {
  if (hwnd) events.push(JSON.parse(line));
  else { hwnd = line; resolve(); }
}));

async function ask(request) {
  const start = performance.now();
  const reply = await new Promise((resolve) => { waiting.push(resolve); ui.stdin.write(`${JSON.stringify({ id: 1, ...request })}\n`); });
  return { reply, ms: Math.round(performance.now() - start) };
}
/** Controles de la ventana activa, solo si es la de prueba. */
async function mine() {
  const { reply } = await ask({});
  const items = reply.items ?? [];
  return items.length > 0 && items.every((i) => i.key.startsWith(`${hwnd}/`)) ? items : null;
}
async function act(name, extra, reply, event) {
  const items = await mine();
  assert.ok(items, "La ventana de prueba dejó de estar activa.");
  const item = items.find((i) => i.name === name);
  assert.ok(item, `No aparece «${name}».`);
  const result = await ask({ key: item.key, ...extra });
  await sleep(150);
  const seen = events.splice(0);
  assert.deepEqual(result.reply, { id: 1, ok: true, ...reply }, name);
  if (event) assert.ok(seen.some((e) => e.what === event[0] && e.value === event[1]), `${name}: la ventana vio ${JSON.stringify(seen)}`);
  else assert.equal(seen.filter((e) => e.what !== "focus").length, 0, `${name}: cambio inesperado`);
  assert.ok(result.ms < MAX_ACTION_MS, `${name} tardó ${result.ms} ms`);
  console.log(`ok: ${name} en ${result.ms} ms`);
  return seen;
}

try {
  await opened;
  await sleep(300);
  for (let i = 0; !(await mine()); i++) {
    if (i === 0) console.log("Haz clic en la ventana «Lemo UI test» para darle el foco (20 s)…");
    assert.ok(i < 40, "La ventana de prueba no llegó a estar activa: no se probó nada.");
    await sleep(500);
  }
  await act("Guardar", {}, { activated: true }, ["save", true]);
  await act("Avisos", {}, { activated: true, state: "on" }, ["check", true]);
  await act("Idioma", {}, { activated: true, state: "expanded" });
  await act("Aleman", {}, { activated: true }, ["combo", "Aleman"]);
  const seen = await act("Ciudad", { text: "Cali" }, { written: true, matches: true }, ["city", "Cali"]);
  assert.ok(seen.some((e) => e.what === "focus"), "El campo no recibió el foco al escribir.");
  await act("Notas", { text: "x" }, { written: false, reason: "filled" });
  await act("Notas", { text: "nuevo", replace: true }, { written: true, matches: true }, ["notes", "nuevo"]);
  console.log("ok: controles de Windows con la ventana activa");
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  win.stdin.end();
  ui.stdin.end();
  await sleep(500);
  win.kill();
  ui.kill();
}
