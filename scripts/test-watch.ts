// Pruebas de las vigilancias: páginas de un servidor local, carpetas, archivos y procesos de verdad, y el
// recorrido completo (crear → pasa algo → aviso o ejecución). Las ejecuta scripts/test-watch.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_WATCH_FIRES_PER_DAY, type ScheduledTask, type TasksResponse, type WatchSchedule } from "../src/shared/host-protocol";
import { BrainError } from "../src/host/brain/types";
import { TaskRunLog } from "../src/host/tasks/runs";
import { TaskScheduler, TASK_BUSY_GIVE_UP_MS, type TaskRunOutcome, type TaskRunner } from "../src/host/tasks/scheduler";
import { TaskStore } from "../src/host/tasks/store";
import { parseTaskCreate, parseTaskPatch } from "../src/host/tasks/validate";
import { checkWatch, nameFilter, pageLines, startWatch, type WatchDeps, type WatchEvent, type WatchState } from "../src/host/tasks/watch";
import { TaskWatcher } from "../src/host/tasks/watcher";
import { HostTasks } from "../src/main/tasks/tasks";
import { watchText } from "../src/shared/watch-text";

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? (err.stack ?? err.message).split("\n").slice(0, 6).join("\n      ") : String(err)}`);
  }
}

const root = mkdtempSync(join(tmpdir(), "lemo-watch-"));
let folders = 0;
function folder(): string {
  const dir = join(root, `d${++folders}`);
  mkdirSync(dir);
  return dir;
}

// ---------- Servidor de pruebas ----------

let page: (res: ServerResponse, n: number) => void = (res) => res.end("vacía");
let hits = 0;
let sent: string[] = [];
const server = createServer((req, res) => {
  sent.push(`${req.method} ${req.headers["if-none-match"] ?? ""}`.trim());
  page(res, ++hits);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/precios`;
const html = (body: string) => (res: ServerResponse) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><html><head><title>Tienda</title><style>p{color:red}</style></head><body>${body}</body></html>`);
};

let clock = 1_800_000_000_000;
let waited = 0;
let onWait: (() => void) | null = null;
let internet = true;
const deps: WatchDeps = {
  fetch: (input, init) => fetch(input, init),
  wait: async () => {
    waited++;
    onWait?.();
    await new Promise((r) => setTimeout(r, 5));
  },
  now: () => clock,
  online: async () => internet,
};

function watch(raw: Record<string, unknown>): WatchSchedule {
  return parseTaskCreate({ title: "t", schedule: { kind: "watch", ...raw } }, clock).schedule as WatchSchedule;
}
async function refused(p: Promise<unknown> | (() => unknown), re: RegExp): Promise<void> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (err) {
    assert.match((err as Error).message, re);
    return;
  }
  assert.fail("debía fallar");
}
/** Mira una vez y devuelve lo ocurrido, con el estado pasado por JSON como en el disco. */
class Watching {
  state!: WatchState;
  constructor(readonly s: WatchSchedule) {}
  async start(): Promise<this> {
    this.state = JSON.parse(JSON.stringify(await startWatch(this.s, deps))) as WatchState;
    return this;
  }
  async look(): Promise<WatchEvent | undefined> {
    const probe = await checkWatch(this.s, this.state, deps);
    this.state = JSON.parse(JSON.stringify(probe.state)) as WatchState;
    return probe.event;
  }
}

// ---------- Validación ----------

await test("validación: valores por defecto y límites", async () => {
  assert.deepEqual(watch({ watch: "web", target: "ejemplo.com/a#b" }), {
    kind: "watch", watch: "web", target: "https://ejemplo.com/a", when: "changes", minutes: 15, once: false,
  });
  assert.equal(watch({ watch: "folder", target: "~/Descargas", when: "changes" }).when, "appears");
  assert.equal(watch({ watch: "process", target: 1234 }).once, true);
  assert.equal(watch({ watch: "file", target: "a.log", when: "appears", text: "ERROR" }).once, false);
  assert.equal(watch({ watch: "file", target: "a.zip", when: "appears" }).once, true);
  const bad = (raw: Record<string, unknown>, re: RegExp) => refused(() => watch(raw), re);
  await bad({ watch: "luna", target: "x" }, /debe ser «web»/);
  await bad({ watch: "web" }, /Falta qué vigilar/);
  await bad({ watch: "web", target: "file:///etc/passwd" }, /http o https/);
  await bad({ watch: "web", target: "https://ana:clave@x.com" }, /usuario ni contraseña/);
  await bad({ watch: "web", target: "x.com", when: "appears" }, /Falta el texto/);
  await bad({ watch: "web", target: "x.com", minutes: 1 }, /entre 5 minutos/);
  await bad({ watch: "folder", target: "x", minutes: 0 }, /entre 1 minuto /);
  await bad({ watch: "process", target: "ab" }, /al menos 3 letras/);
  await bad({ watch: "file", target: "x", when: "down" }, /when debe ser/);
});

await test("validación: solo las vigilancias pueden no llevar instrucción", async () => {
  assert.equal(parseTaskCreate({ title: "t", schedule: { kind: "watch", watch: "folder", target: "x" } }, clock).prompt, "");
  await refused(() => parseTaskCreate({ title: "t", prompt: "", schedule: { kind: "interval", minutes: 60 } }, clock), /entre 1 y/);
  assert.equal(parseTaskPatch({ prompt: "" }, clock).prompt, "");
});

// ---------- Texto de una página ----------

await test("página: solo el texto visible, también si el HTML está roto", () => {
  const lines = pageLines(
    "<html><head><script>var a='<p>no</p>'</script></head><body><!-- no --><h1>Ofertas &amp; m&aacute;s</h1><p>Precio: <b>12</b><span>,50&nbsp;&euro;</span></p><ul><li>Uno<li>Dos</ul>5 < 6",
    "text/html",
  );
  assert.deepEqual(lines, ["Ofertas & más", "Precio: 12,50 €", "Uno", "Dos", "5 < 6"]);
  assert.deepEqual(pageLines('{"b":[1,2]}', "application/json"), ["{", '"b": [', "1,", "2", "]", "}"]);
  assert.deepEqual(pageLines("<?xml version='1.0'?><feed><title><![CDATA[v1.2 <lista>]]></title><id>x</id></feed>", "application/atom+xml"), ["v1.2 <lista>", "x"]);
  const started = Date.now();
  pageLines("<script".repeat(300_000), "text/html");
  pageLines("<a href=x".repeat(200_000), "text/html");
  assert.ok(Date.now() - started < 1_500, `una página rota no puede bloquear (${Date.now() - started} ms)`);
});

// ---------- Web ----------

await test("web: igual no avisa; un cambio real dice qué cambió", async () => {
  page = html("<h1>Zapatos</h1><p>Precio: 100 €</p>");
  const w = await new Watching(watch({ watch: "web", target: url })).start();
  assert.equal(await w.look(), undefined);
  page = html("<h1>Zapatos</h1><p>Precio: 80 €</p>");
  const e = await w.look();
  assert.match(e?.headline ?? "", /^Ha cambiado 127\.0\.0\.1\/precios: Precio: 80 €$/);
  assert.equal(e?.detail, "Nuevo:\n- Precio: 80 €\nYa no está:\n- Precio: 100 €");
  assert.equal(await w.look(), undefined, "no se repite");
});

await test("web: un contador que cambia en cada visita no es una novedad, pero el precio sí", async () => {
  let price = 100;
  page = (res, n) => html(`<p>Visitas: ${n}</p><p>Token a${n}f9</p><p>Precio: ${price} €</p>`)(res);
  const w = await new Watching(watch({ watch: "web", target: url })).start();
  assert.equal(await w.look(), undefined, "primera vez: aprende el ruido");
  const before = waited;
  assert.equal(await w.look(), undefined);
  assert.equal(waited, before, "ya no necesita confirmar");
  price = 90;
  const e = await w.look();
  assert.equal(e?.detail, "Nuevo:\n- Precio: 90 €\nYa no está:\n- Precio: 100 €");
});

await test("web: con text solo cuenta lo que lo rodea", async () => {
  let extra = "nada";
  let price = 100;
  page = (res) => html(`<p>Portada</p><p>${extra}</p><p>a</p><p>b</p><p>c</p><p>Precio final: ${price} €</p>`)(res);
  const w = await new Watching(watch({ watch: "web", target: url, text: "precio FINAL" })).start();
  extra = "Noticia nueva";
  assert.equal(await w.look(), undefined);
  price = 70;
  assert.match((await w.look())?.headline ?? "", /Precio final: 70 €/);
  await refused(new Watching(watch({ watch: "web", target: url, text: "no existe" })).start(), /No encuentro «no existe»/);
});

await test("web: aparece y desaparece un texto (sin importar acentos ni mayúsculas)", async () => {
  page = html("<p>Entradas agotadas</p>");
  const s = watch({ watch: "web", target: url, when: "appears", text: "Entradas dispoNÍbles" });
  const w = await new Watching(s).start();
  assert.equal(await w.look(), undefined);
  page = html("<p>¡Entradas <b>disponibles</b>!</p>");
  assert.match((await w.look())?.headline ?? "", /ya aparece «Entradas dispoNÍbles»/);
  assert.equal(await w.look(), undefined);
  await refused(new Watching(s).start(), /ya está en la página/);
  const gone = await new Watching(watch({ watch: "web", target: url, when: "disappears", text: "entradas" })).start();
  page = html("<p>Cerrado</p>");
  assert.match((await gone.look())?.headline ?? "", /ya no está «entradas»/);
});

await test("web: caída y vuelta; un tropiezo suelto o quedarse sin internet no cuentan", async () => {
  page = html("<p>ok</p>");
  const down = await new Watching(watch({ watch: "web", target: url, when: "down" })).start();
  let fail = 1;
  page = (res) => {
    if (fail-- > 0) res.statusCode = 503;
    res.end("x");
  };
  assert.equal(await down.look(), undefined, "un fallo suelto");
  page = (res) => void ((res.statusCode = 500), res.end("x"));
  internet = false;
  await refused(down.look(), /no tiene internet/);
  internet = true;
  assert.match((await down.look())?.headline ?? "", /ha dejado de funcionar: responde con el error 500/);
  assert.equal(await down.look(), undefined, "sigue caída: no se repite");
  const up = await new Watching(watch({ watch: "web", target: url, when: "up" })).start();
  assert.equal(await up.look(), undefined);
  page = html("<p>ok</p>");
  assert.match((await up.look())?.headline ?? "", /ya responde/);
  assert.equal(await down.look(), undefined, "volver no es caerse");
  page = (res) => void res.destroy();
  assert.match((await down.look())?.headline ?? "", /no se puede conectar/);
});

await test("web: un error de la página no se confunde con un cambio, y usa ETag", async () => {
  page = (res) => {
    res.setHeader("etag", '"v1"');
    html("<p>Texto de la página</p>")(res);
  };
  const w = await new Watching(watch({ watch: "web", target: url })).start();
  sent = [];
  page = (res) => void ((res.statusCode = 304), res.end());
  assert.equal(await w.look(), undefined);
  assert.deepEqual(sent, ['GET "v1"']);
  page = (res) => void ((res.statusCode = 502), res.end("Bad gateway"));
  await refused(w.look(), /error 502/);
  page = html("<div id=app></div><script src=a.js></script>");
  await refused(new Watching(watch({ watch: "web", target: url })).start(), /JavaScript/);
});

// ---------- Carpeta ----------

await test("carpeta: archivos nuevos sí; renombrar, descargas a medias y carpetas no", async () => {
  const dir = folder();
  writeFileSync(join(dir, "viejo.pdf"), "a");
  const w = await new Watching(watch({ watch: "folder", target: dir })).start();
  assert.equal(await w.look(), undefined);
  renameSync(join(dir, "viejo.pdf"), join(dir, "renombrado.pdf"));
  mkdirSync(join(dir, "Facturas"));
  writeFileSync(join(dir, "peli.mkv.part"), "a medias");
  assert.equal(await w.look(), undefined);
  writeFileSync(join(dir, "factura.pdf"), "hola");
  const e = await w.look();
  assert.match(e?.headline ?? "", /^Ha llegado «factura\.pdf» a d\d+\.$/);
  assert.match(e?.detail ?? "", /- factura\.pdf \(4 B\)/);
  assert.equal(await w.look(), undefined);
  renameSync(join(dir, "factura.pdf"), join(dir, "Facturas", "factura.pdf"));
  assert.equal(await w.look(), undefined, "clasificarlo no vuelve a avisar");
  renameSync(join(dir, "peli.mkv.part"), join(dir, "peli.mkv"));
  writeFileSync(join(dir, "b.txt"), "b");
  assert.match((await w.look())?.headline ?? "", /Han llegado 2 archivos/);
});

await test("carpeta: espera a que terminen de copiarlo, y filtra por nombre", async () => {
  const dir = folder();
  const w = await new Watching(watch({ watch: "folder", target: dir, text: "*.pdf" })).start();
  writeFileSync(join(dir, "nota.txt"), "x");
  assert.equal(await w.look(), undefined);
  const file = join(dir, "Grande.PDF");
  writeFileSync(file, "1");
  onWait = () => appendFileSync(file, "otro trozo");
  assert.equal(await w.look(), undefined, "aún crece");
  onWait = null;
  assert.match((await w.look())?.headline ?? "", /Grande\.PDF/);
  writeFileSync(join(dir, "vacio.pdf"), "");
  assert.equal(await w.look(), undefined, "vacío: a la siguiente");
  assert.match((await w.look())?.headline ?? "", /vacio\.pdf/);
  rmSync(dir, { recursive: true });
  await refused(w.look(), /No encuentro esa carpeta/);
  assert.ok(nameFilter("*.jpg, *.png")("Foto.PNG"));
  assert.ok(!nameFilter("factura")("nota.txt"));
  assert.ok(nameFilter("factura")("2026 Factura luz.pdf"));
});

// ---------- Archivo ----------

await test("archivo: cambia de contenido (tocarlo sin cambiarlo no cuenta) y desaparece", async () => {
  const file = join(folder(), "datos.csv");
  writeFileSync(file, "a,b");
  const w = await new Watching(watch({ watch: "file", target: file })).start();
  writeFileSync(file, "a,b");
  assert.equal(await w.look(), undefined);
  writeFileSync(file, "a,b,c");
  assert.match((await w.look())?.headline ?? "", /^Ha cambiado «datos\.csv»/);
  unlinkSync(file);
  assert.equal(await w.look(), undefined, "quizá lo están guardando");
  assert.match((await w.look())?.headline ?? "", /ya no está/);
  assert.equal(await w.look(), undefined);
  writeFileSync(file, "otra vez");
  assert.match((await w.look())?.headline ?? "", /Ha cambiado/);
});

await test("archivo: un registro que recibe una línea con el texto (y solo las nuevas)", async () => {
  const file = join(folder(), "app.log");
  writeFileSync(file, "ERROR antiguo\n");
  const w = await new Watching(watch({ watch: "file", target: file, when: "appears", text: "error" })).start();
  appendFileSync(file, "todo bien\n");
  assert.equal(await w.look(), undefined);
  appendFileSync(file, "12:00 ERR");
  assert.equal(await w.look(), undefined, "línea a medias");
  appendFileSync(file, "OR de disco\nfin\n");
  assert.equal((await w.look())?.detail, "- 12:00 ERROR de disco");
  assert.equal(await w.look(), undefined);
  writeFileSync(file, "error tras vaciarlo\n");
  assert.equal((await w.look())?.detail, "- error tras vaciarlo");
});

await test("archivo: se crea", async () => {
  const file = join(folder(), "listo.zip");
  const w = await new Watching(watch({ watch: "file", target: file, when: "appears" })).start();
  assert.equal(await w.look(), undefined);
  writeFileSync(file, "zip");
  assert.match((await w.look())?.headline ?? "", /Ya existe «listo\.zip»/);
  await refused(new Watching(watch({ watch: "file", target: file, when: "appears" })).start(), /ya existe/);
  await refused(new Watching(watch({ watch: "file", target: join(root, "nada.txt") })).start(), /No encuentro ese archivo/);
  await refused(new Watching(watch({ watch: "file", target: root })).start(), /es una carpeta/);
});

// ---------- Proceso ----------

await test("proceso: avisa cuando termina, por número y por nombre", async () => {
  const mark = `lemo-prueba-${process.pid}`;
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", mark], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 200));
  const w = await new Watching(watch({ watch: "process", target: String(child.pid) })).start();
  const byName = process.platform === "linux" ? await new Watching(watch({ watch: "process", target: mark })).start() : null;
  assert.equal(await w.look(), undefined);
  assert.equal(await byName?.look(), undefined);
  const closed = new Promise((r) => child.once("exit", r));
  child.kill();
  await closed;
  assert.match((await w.look())?.headline ?? "", /Ha terminado el proceso \d+/);
  if (byName) assert.match((await byName.look())?.headline ?? "", new RegExp(`Ha terminado «${mark}»`));
  await refused(new Watching(watch({ watch: "process", target: String(child.pid) })).start(), /No encuentro ese proceso/);
  if (process.platform !== "linux") await refused(new Watching(watch({ watch: "process", target: mark })).start(), /por su número/);
});

// ---------- Recorrido completo ----------

class Runner implements TaskRunner {
  configured = true;
  busy = false;
  starts: Array<{ task: ScheduledTask; event?: WatchEvent; resolve: (o: TaskRunOutcome) => void }> = [];
  notes: Array<{ title: string; text: string; taskId?: string }> = [];
  isConfigured = () => this.configured;
  async startTask(task: ScheduledTask, event?: WatchEvent) {
    if (this.busy) throw new BrainError("busy", 409, "ocupado");
    let resolve!: (o: TaskRunOutcome) => void;
    const done = new Promise<TaskRunOutcome>((r) => (resolve = r));
    this.starts.push({ task, event, resolve });
    return { sessionId: "s1", done };
  }
  notify(_sessionId: string, title: string, text: string, taskId?: string): void {
    this.notes.push({ title, text, taskId });
  }
}

let ids = 0;
function world(dir = folder(), toolsOn = () => true) {
  const runner = new Runner();
  const make = () => {
    const watcher = new TaskWatcher({
      dir: join(dir, "watches"),
      log: () => undefined,
      workspace: () => {
        if (!toolsOn()) throw Object.assign(new Error("Las herramientas están desactivadas en este host."), { code: "tools_disabled" });
        return dir;
      },
      deps,
    });
    const store = new TaskStore(join(dir, "tasks.json"), () => undefined, { now: () => clock, newId: () => `t${++ids}`, watcher });
    store.load();
    const runs = new TaskRunLog(join(dir, "runs"), () => undefined, { now: () => clock });
    runs.load();
    return { watcher, store, runs, scheduler: new TaskScheduler({ store, runner, log: () => undefined, runs, watcher, now: () => clock }) };
  };
  return { dir, runner, make, ...make() };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
/** Pasa el tiempo y deja que se mire. */
async function pass(w: { scheduler: TaskScheduler }, minutes = 1): Promise<void> {
  clock += minutes * 60_000;
  w.scheduler.tick();
  await settle();
}

await test("sin instrucción: solo avisa, aunque no haya IA conectada", async () => {
  const w = world();
  const inbox = folder();
  w.runner.configured = false;
  const task = await w.store.create({ title: "Descargas", schedule: { kind: "watch", watch: "folder", target: inbox } });
  await pass(w);
  assert.equal(w.runner.notes.length, 0);
  writeFileSync(join(inbox, "a.pdf"), "a");
  writeFileSync(join(inbox, "b.pdf"), "b");
  await pass(w);
  assert.equal(w.runner.starts.length, 0);
  assert.match(w.runner.notes[0].text, /^Han llegado 2 archivos a d\d+\.\n- a\.pdf \(1 B\)\n- b\.pdf \(1 B\)$/);
  assert.equal(w.runner.notes[0].taskId, task.id);
  const run = w.runs.list(task.id)[0];
  assert.deepEqual([run.trigger, run.status, run.notified, run.sessionId], ["event", "ok", true, null]);
  assert.equal(w.store.find(task.id).enabled, true);
  await refused(w.scheduler.runNow(task.id), /solo avisa/);
  await pass(w);
  assert.equal(w.runner.notes.length, 1);
});

await test("con instrucción: la IA recibe lo ocurrido; ocupada, se guarda y sobrevive a un reinicio", async () => {
  const w = world();
  const inbox = folder();
  const task = await w.store.create({ title: "Clasificar", prompt: "Clasifícalo", schedule: { kind: "watch", watch: "folder", target: inbox } });
  w.runner.busy = true;
  writeFileSync(join(inbox, "a.pdf"), "a");
  await pass(w);
  assert.equal(w.runner.starts.length, 0);
  // Se reinicia Lemo Host con la novedad sin atender.
  const again = { ...w, ...w.make() };
  w.runner.busy = false;
  await pass(again);
  assert.equal(w.runner.starts.length, 1);
  assert.match(w.runner.starts[0].event?.headline ?? "", /Ha llegado «a\.pdf»/);
  // Mientras trabaja no se mira; lo que llega entretanto se cuenta después.
  writeFileSync(join(inbox, "b.pdf"), "b");
  await pass(again);
  assert.equal(w.runner.starts.length, 1);
  w.runner.starts[0].resolve({ ok: true, reply: "Hecho", notified: false });
  await settle();
  assert.equal(again.store.find(task.id).lastStatus, "ok");
  await pass(again);
  assert.match(w.runner.starts[1].event?.headline ?? "", /Ha llegado «b\.pdf»/);
  assert.equal(w.runner.notes.length, 0, "decide la IA si avisa");
});

await test("lo que cambia con el portátil apagado se cuenta al encenderlo", async () => {
  const w = world();
  const inbox = folder();
  await w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox } });
  await settle();
  writeFileSync(join(inbox, "nocturno.txt"), "a");
  const again = { ...w, ...w.make() };
  await pass(again, 600);
  assert.match(w.runner.notes[0]?.text ?? "", /nocturno\.txt/);
});

await test("la IA no puede: se avisa igualmente de lo que ha pasado", async () => {
  const w = world();
  const inbox = folder();
  await w.store.create({ title: "Clasificar", prompt: "Clasifícalo", schedule: { kind: "watch", watch: "folder", target: inbox } });
  w.runner.configured = false;
  writeFileSync(join(inbox, "a.pdf"), "a");
  await pass(w);
  assert.match(w.runner.notes[0].text, /^Ha llegado «a\.pdf» a d\d+\.\nNo pude hacer la tarea «Clasificar»: el cerebro no tiene/);
  w.runner.configured = true;
  w.runner.busy = true;
  writeFileSync(join(inbox, "b.pdf"), "a");
  await pass(w);
  await pass(w, TASK_BUSY_GIVE_UP_MS / 60_000);
  assert.match(w.runner.notes[1].text, /«b\.pdf»[^]*ocupado demasiado tiempo/);
  await pass(w);
  assert.equal(w.runner.notes.length, 2);
});

await test("una sola vez: se desactiva y deja de guardar estado; reactivar parte de lo que hay", async () => {
  const w = world();
  const inbox = folder();
  const task = await w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox, once: true } });
  const file = join(w.dir, "watches", `${task.id}.json`);
  await settle();
  assert.ok(existsSync(file));
  writeFileSync(join(inbox, "a.pdf"), "a");
  await pass(w);
  assert.equal(w.runner.notes.length, 1);
  assert.equal(w.store.find(task.id).enabled, false);
  assert.ok(!existsSync(file));
  writeFileSync(join(inbox, "b.pdf"), "a");
  await pass(w);
  await w.store.update(task.id, { enabled: true });
  await pass(w);
  assert.equal(w.runner.notes.length, 1, "b.pdf ya estaba al reactivarla");
  await w.store.remove(task.id);
  await settle();
  assert.ok(!existsSync(file));
});

await test("se activa sin parar: se frena, avisa una vez y sigue al día siguiente", async () => {
  const w = world();
  const inbox = folder();
  await w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox } });
  const drop = (n: number) => writeFileSync(join(inbox, `f${n}`), "a");
  for (let i = 0; i < MAX_WATCH_FIRES_PER_DAY + 3; i++) {
    drop(i);
    await pass(w);
  }
  assert.equal(w.runner.notes.length, MAX_WATCH_FIRES_PER_DAY + 1);
  assert.match(w.runner.notes.at(-1)?.text ?? "", /demasiadas veces en un día/);
  await pass(w, 25 * 60);
  assert.equal(w.runner.notes.length, MAX_WATCH_FIRES_PER_DAY + 2);
});

await test("no puede mirar: se ve en la lista, avisa una vez pasada una hora y se recupera", async () => {
  const w = world();
  page = html("<p>Texto uno</p>");
  const task = await w.store.create({ title: "Web", schedule: { kind: "watch", watch: "web", target: url } });
  page = (res) => void ((res.statusCode = 503), res.end());
  for (let i = 0; i < 8; i++) await pass(w, 15);
  assert.match(w.watcher.status(task.id).error ?? "", /error 503/);
  assert.equal(w.runner.notes.length, 1);
  assert.match(w.runner.notes[0].text, /sin poder mirarlo: la página responde con el error 503/);
  page = html("<p>Texto dos</p>");
  await pass(w, 15);
  assert.equal(w.watcher.status(task.id).error, undefined);
  assert.match(w.runner.notes[1].text, /Texto dos/);
});

await test("se respeta el interruptor de archivos y comandos del portátil", async () => {
  let on = false;
  const w = world(folder(), () => on);
  const inbox = folder();
  await refused(w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox } }), /desactivadas/);
  on = true;
  const task = await w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox } });
  on = false;
  writeFileSync(join(inbox, "a"), "a");
  await pass(w);
  assert.equal(w.runner.notes.length, 0);
  assert.match(w.watcher.status(task.id).error ?? "", /desactivadas/);
});

await test("crear algo que no se puede vigilar falla al momento y no deja nada", async () => {
  const w = world();
  await refused(w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: "no-existe" } }), /No encuentro esa carpeta/);
  assert.equal(w.store.list().length, 0);
  const task = await w.store.create({ title: "x", prompt: "haz", schedule: { kind: "interval", minutes: 60 } });
  await refused(w.store.update(task.id, { prompt: "" }), /necesita una instrucción/);
  await w.store.update(task.id, { schedule: { kind: "watch", watch: "folder", target: "~" }, prompt: "" });
  const changed = w.store.find(task.id);
  assert.equal(changed.nextRunAt, null);
  assert.notEqual((changed.schedule as WatchSchedule).target, "~", "la ruta queda completa");
  await refused(w.store.update(task.id, { schedule: { kind: "interval", minutes: 60 } }), /necesita una instrucción/);
});

await test("borrarla o pausarla mientras mira no lanza nada", async () => {
  const w = world();
  const inbox = folder();
  const task = await w.store.create({ title: "x", schedule: { kind: "watch", watch: "folder", target: inbox } });
  writeFileSync(join(inbox, "a"), "a");
  clock += 60_000;
  w.scheduler.tick();
  await w.store.update(task.id, { enabled: false });
  await settle();
  assert.equal(w.runner.notes.length, 0);
});

await test("lo que lee la IA y el panel", async () => {
  assert.equal(watchText(watch({ watch: "web", target: "https://www.tienda.com/zapatos", text: "Precio" })), "cuando cambie «Precio» en tienda.com/zapatos");
  assert.equal(watchText(watch({ watch: "folder", target: "/home/ana/Descargas", text: "*.pdf" })), "cuando llegue un archivo «*.pdf» a Descargas");
  assert.equal(watchText(watch({ watch: "process", target: "321" })), "cuando termine el proceso 321");
  const w = world();
  const inbox = folder();
  const clockNow = { timeZone: "America/Bogota", now: "2026-12-22T10:00", weekday: 2 };
  const list = async (): Promise<TasksResponse> => ({ ...clockNow, items: w.store.list().map((t) => ({ ...t, watch: w.watcher.status(t.id) })) });
  const tool = new HostTasks({
    isAvailable: () => true, list, create: (r) => w.store.create(r), update: (i, p) => w.store.update(i, p),
    remove: (i) => w.store.remove(i), run: (i) => w.scheduler.runNow(i),
  });
  const made = await tool.run({ action: "create", title: "Facturas", schedule: { kind: "watch", watch: "folder", target: inbox } });
  assert.equal(made.isError, false, made.text);
  assert.match(made.text, /cuando llegue un archivo a d\d+ \(.+\), mirando cada 1 min · activa · /);
  assert.match((await tool.run({ action: "list" })).text, /activa · vigilando · sin ejecuciones · solo avisa, sin usar IA/);
  const wrong = await tool.run({ action: "create", title: "x", schedule: { kind: "watch", watch: "file", target: "nada.txt" } });
  assert.match(wrong.text, /Error: No encuentro ese archivo/);
});

server.closeAllConnections();
server.close();
rmSync(root, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`Fallan ${failures.length} de ${passed + failures.length} pruebas:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`Todas las pruebas de vigilancias pasan (${passed}).`);
}
