// Modo rápido: acciones encadenadas con paradas, varios controles por llamada, verificación única y menos
// razonamiento en los pasos rutinarios. Con pantallas de mentira: no toca el mouse ni el teclado.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateNote } from "../src/main/agent/note";
import { paceLog, readPace, StepClock, summarize, type PaceRow } from "../src/main/agent/pace";
import { Work } from "../src/main/agent/work";
import { MAX_BATCH } from "../src/main/computer/batch";
import type { BatchProbe, ExecuteOptions } from "../src/main/computer/types";
import { lighter, TaskRoute } from "../src/main/providers/auto-model";
import { COMPUTER_TOOL_PARAMETERS, ComputerTurn, runComputerCalls } from "../src/main/providers/shared";
import type { EngineDeps } from "../src/main/providers/types";
import { DEFAULT_SETTINGS } from "../src/shared/types";

type Act = Record<string, unknown> & { action: string };
const signal = new AbortController().signal;
const click = (x: number, y: number): Act => ({ action: "left_click", coordinate: [x, y] });
const type = (text: string): Act => ({ action: "type", text });
const key = (text: string): Act => ({ action: "key", text });

function setup(probes: Partial<BatchProbe>[] | undefined, start = { front: "A", under: [] as string[] }) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.requireApproval = false;
  settings.providers[settings.provider].vision = true;
  const done: string[] = [], options: (ExecuteOptions | undefined)[] = [], waits: number[] = [];
  let begun = 0, shots = 0;
  const computer = {
    isLocal: () => true, describe: () => "acción",
    execute: async (name: string, _input: unknown, o?: ExecuteOptions) => { done.push(name); options.push(o); return "OK"; },
    afterInput: async () => { shots++; return { width: 10, height: 10, data: "test", mediaType: "image/jpeg" }; },
    ...(probes ? {
      beginBatch: async (points: unknown[]) => { begun++; return { front: start.front, under: points.map((_, i) => start.under[i] ?? "A") }; },
      probe: async (point: unknown, wait: { min: number }): Promise<BatchProbe> => {
        waits.push(wait.min);
        const p = probes.shift();
        return { front: "A", screen: 0, ...(point ? { under: "A", target: 0 } : {}), ...p };
      },
    } : {}),
  };
  const deps = { getSettings: () => settings, emit: () => {}, requestApproval: async () => true, computer } as unknown as EngineDeps;
  const ctx = new ComputerTurn("Prueba", signal, deps, settings);
  const run = (acts: Act[]) => runComputerCalls(acts.map((a, i) => ({ id: "c" + i, name: "computer", argumentsJson: JSON.stringify(a) })), ctx);
  return { run, done, options, waits, ctx, deps, get begun() { return begun; }, get shots() { return shots; } };
}

async function checkStops() {
  // Todo sigue igual: se hacen todas, con una sola captura al final y sin pausas propias.
  let s = setup([]);
  let out = await s.run([click(1, 1), type("Ana"), click(1, 2), type("Cali"), key("Return")]);
  assert.deepEqual([s.done.length, s.begun, s.shots, out.images.length, out.attention], [5, 1, 1, 1, false]);
  assert.ok(s.options.every((o) => o?.batched && o.noPause));
  assert.ok(s.waits.every((w) => w > 0) && s.waits.length === 4);

  // Una sola acción no abre lote.
  s = setup([]);
  await s.run([click(1, 1)]);
  assert.deepEqual([s.begun, s.options[0]?.batched, s.options[0]?.noPause], [0, false, true]);

  // Cada motivo de parada: no se ejecuta esa acción ni las siguientes, y se adjunta una captura.
  for (const [probe, why] of [
    [{ front: "B" }, /otra ventana delante/], [{ under: "B" }, /otra ventana en ese punto/],
    [{ target: 0.9 }, /lo que había en ese punto cambió/], [{ screen: 0.6 }, /buena parte de la pantalla/],
  ] as const) {
    s = setup([{}, probe]);
    out = await s.run([click(1, 1), type("x"), click(5, 5), key("Return")]);
    assert.deepEqual(s.done, ["left_click", "type"]);
    assert.match(out.results[2].text, why);
    assert.deepEqual(out.results.map((r) => !!r.skipped), [false, false, true, true]);
    assert.deepEqual([out.images.length, out.attention], [1, "unfinished"]);
  }

  // Un clic puede traer delante la ventana en la que se hizo; otra, no.
  s = setup([{ front: "B" }, { front: "B" }], { front: "A", under: ["B"] });
  await s.run([click(1, 1), type("x"), type("y")]);
  assert.equal(s.done.length, 3);
  // Abrir Ejecutar, escribir y confirmar cambia ventanas porque se ha pedido; lo que venga después, ya no.
  s = setup([{ front: "R", screen: 0.5 }, { front: "R" }, { front: "N", screen: 0.9 }]);
  out = await s.run([key("super+r"), type("notepad"), key("Return"), type("hola")]);
  assert.deepEqual([s.done.length, out.results[3].skipped], [3, true]);

  // Tras desplazar, las coordenadas ya no valen; escribir sí.
  s = setup([]);
  out = await s.run([{ action: "scroll", coordinate: [1, 1], scroll_direction: "down", scroll_amount: 3 }, click(1, 1)]);
  assert.match(out.results[1].text, /se desplazó/);
  // Arrastre a mano: es un solo gesto.
  s = setup([{ target: 1, screen: 0.9 }, { target: 1, screen: 0.9 }]);
  await s.run([{ action: "left_mouse_down", coordinate: [1, 1] }, { action: "mouse_move", coordinate: [5, 5] }, { action: "left_mouse_up", coordinate: [5, 5] }]);
  assert.equal(s.done.length, 3);

  // Pantalla que no se puede vigilar: solo teclado detrás de un clic.
  s = setup(undefined);
  out = await s.run([click(1, 1), type("Ana"), click(2, 2)]);
  assert.deepEqual([s.done, out.results[2].skipped], [["left_click", "type"], true]);
  // Demasiadas seguidas.
  s = setup([]);
  out = await s.run(Array.from({ length: MAX_BATCH + 2 }, () => key("Tab")));
  assert.equal(s.done.length, MAX_BATCH);

  // La captura pedida al final es la asentada, sin otra detrás; el zoom espera a que la acción termine.
  s = setup([]);
  out = await s.run([click(1, 1), type("x"), { action: "screenshot" }]);
  assert.deepEqual([s.shots, out.images.length, s.done], [1, 1, ["left_click", "type"]]);
  s = setup([]);
  await s.run([click(1, 1), { action: "zoom", region: [0, 0, 5, 5] }]);
  assert.equal(s.options[0]?.noPause, false);

  // Lo mismo en una sola llamada (batch), para los modelos que no hacen varias por respuesta.
  s = setup([{}, {}, { front: "B" }]);
  const steps = [click(1, 1), type("Ana"), key("Tab"), type("Cali"), key("Return")];
  out = await s.run([{ action: "batch", steps }]);
  assert.deepEqual([out.results.length, s.done, out.images.length], [1, ["left_click", "type", "key"], 1]);
  assert.match(out.results[0].text, /^Hechas 3 de 5 acciones\.\nPaso 4: .*otra ventana delante/);
  assert.deepEqual([out.observations.length, out.observations.some((o) => o.failed), out.attention], [3, false, "unfinished"]);
  s = setup([]);
  out = await s.run([{ action: "batch", steps: JSON.stringify(steps) }]);
  assert.match(out.results[0].text, /^Hechas 5 de 5 acciones\.$/);
  for (const bad of [undefined, [], [{ action: "batch", steps }], [click(1, 1), { action: "nada" }], Array.from({ length: MAX_BATCH + 1 }, () => key("Tab"))]) {
    s = setup([]);
    out = await s.run([{ action: "batch", steps: bad }]);
    assert.deepEqual([out.results[0].isError, s.done], [true, []]);
  }

  // Lo que no se ejecutó no cuenta como fallo ni deja rastro en la recuperación.
  const seen: string[] = [];
  s = setup([{ screen: 1 }]);
  s.ctx.work.before = (name, input) => { seen.push(name + "/" + String(input.action)); return undefined; };
  await s.run([click(1, 1), click(2, 2), click(3, 3)]);
  assert.deepEqual(seen, ["computer/left_click"]);
  console.log("ok: acciones encadenadas, paradas por cambios, arrastre, desplazamiento y pantalla sin vigilar");
}

async function checkControls() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers[settings.provider].vision = true;
  const acts: string[] = [];
  let prompts = 0, lists = 0, gone = "";
  const fields: Record<string, string> = { nombre: "", ciudad: "Lima" };
  const deps = {
    getSettings: () => settings, emit: () => {}, requestApproval: async () => { prompts++; return true; },
    windowsUI: async (k: string | undefined, _s: AbortSignal, w?: { text: string; replace: boolean }) => {
      if (!k) {
        lists++;
        return { items: [...Object.keys(fields).map((f) => ({ key: f, name: f, kind: "Edit", state: fields[f] ? "filled" : "empty" })),
          { key: "acepto", name: "acepto", kind: "CheckBox", state: "off" }, { key: "guardar", name: "guardar", kind: "Button" }].filter((x) => x.key !== gone) };
      }
      if (k === gone) throw new Error("Changed");
      if (w && fields[k] && !w.replace) return { written: false, reason: "filled" };
      if (w) fields[k] = w.text;
      acts.push(k);
      return w ? { written: true, matches: true } : { activated: true };
    },
    computer: { isLocal: () => true, afterInput: async () => ({ width: 1, height: 1, data: "x", mediaType: "image/jpeg" }) },
  } as unknown as EngineDeps;
  const ctx = new ComputerTurn("Prueba", signal, deps, settings);
  const call = async (input: unknown) => {
    const out = await runComputerCalls([{ id: "u", name: "windows_ui", argumentsJson: JSON.stringify(input) }], ctx);
    return { ...out.results[0], images: out.images.length, attention: out.attention };
  };
  await call({ action: "inspect" });
  // El esquema nombra los campos de cada paso, y un paso incompleto se explica sin hacer ninguno.
  const fieldsOf = (COMPUTER_TOOL_PARAMETERS as any).properties.steps.items.properties;
  assert.ok(["coordinate", "text", "scroll_direction", "start_coordinate", "repeat"].every((f) => f in fieldsOf));
  for (const [bad, why] of [
    [[click(1, 1), { action: "left_click" }], /paso 2 \(left_click\) le falta coordinate/], [[click(1, 1), { action: "type" }], /paso 2 \(type\) le falta text/],
    [[{ action: "left_click_drag", coordinate: [1, 1] }, key("Tab")], /start_coordinate/], [[{ action: "mouse_move" }, key("Tab")], /mouse_move/],
  ] as const) {
    const s = setup([]);
    const out = await s.run([{ action: "batch", steps: bad }]);
    assert.ok(out.results[0].isError && s.done.length === 0);
    assert.match(out.results[0].text, why);
  }
  const moved = setup([]);
  await moved.run([{ action: "batch", steps: [{ action: "mouse_move", coordinate: [5, 5] }, { action: "left_click" }] }]);
  assert.deepEqual(moved.done, ["mouse_move", "left_click"]);
  // Un paso mal pedido no deja nada a medias.
  assert.ok((await call({ action: "batch", steps: [{ id: 1, text: "Ana" }, { id: 99 }] })).isError);
  assert.ok((await call({ action: "batch", steps: [] })).isError);
  assert.deepEqual([acts, prompts], [[], 0]);
  // Todo seguido, con un permiso, una captura y la lista nueva con los mismos números.
  let r = await call({ action: "batch", steps: [{ id: 1, text: "Ana" }, { id: 2, text: "Cali", replace: true }, { id: 3 }, { id: 4 }] });
  assert.deepEqual([acts, prompts, r.images, r.isError, r.attention], [["nombre", "ciudad", "acepto", "guardar"], 1, 1, false, false]);
  assert.match(r.text, /Controles ahora: \[\{"id":1,"name":"nombre","kind":"Edit","state":"filled"\}/);
  assert.equal(lists, 2);
  // Se detiene en cuanto algo no está como se listó y cuenta lo que sí hizo.
  gone = "acepto"; acts.length = 0;
  r = await call({ action: "batch", steps: [{ id: 1, text: "Eva", replace: true }, { id: 3 }, { id: 4 }] });
  assert.deepEqual([acts, r.attention, r.images], [["nombre"], "unfinished", 1]);
  assert.match(r.text, /Me detuve en el paso 2 de 3/);
  gone = ""; acts.length = 0;
  await call({ action: "inspect" });
  r = await call({ action: "batch", steps: [{ id: 1, text: "Otra" }, { id: 4 }] });
  assert.deepEqual([acts, r.attention], [[], "unfinished"]);
  assert.match(r.text, /ya tiene texto y no se cambió/);
  // El plan puede ir en la misma respuesta que los controles; otra acción, no.
  const both = async (...calls: [string, unknown][]) => (await runComputerCalls(calls.map(([name, input], i) => ({ id: "b" + i, name, argumentsJson: JSON.stringify(input) })), ctx)).results;
  await call({ action: "inspect" });
  let two = await both(["update_plan", { steps: ["Pulsar guardar", "Comprobar"], done: 0 }], ["windows_ui", { action: "activate", id: 4 }]);
  assert.deepEqual([acts, two.map((x) => x.isError)], [["guardar"], [false, false]]);
  acts.length = 0;
  two = await both(["computer", { action: "key", text: "Tab" }], ["windows_ui", { action: "activate", id: 4 }]);
  assert.deepEqual([acts, two.every((x) => x.isError)], [[], true]);
  // Justo después de usar controles, una tecla también devuelve la lista; más tarde ya no.
  ctx.work.observe([{ name: "windows_ui", input: { action: "activate", id: 4 }, failed: false, output: "ok" }], true);
  (deps.computer as any).execute = async () => "OK";
  (deps.computer as any).describe = () => "tecla";
  const press = async () => { const [x] = await both(["computer", { action: "key", text: "Return" }]); ctx.work.observe([{ name: "computer", input: { action: "key" }, failed: false, output: "OK" }], true); return x.text.includes("Controles ahora"); };
  assert.deepEqual([await press(), await press(), await press()], [true, true, false]);
  // Una casilla se puede pedir por su estado: si ya está así, no se toca.
  acts.length = 0;
  await call({ action: "inspect" });
  r = await call({ action: "batch", steps: [{ id: 1, text: "Eva", replace: true }, { id: 3, text: "on" }, { id: 4 }] });
  assert.deepEqual([acts, r.isError], [["nombre", "acepto", "guardar"], false]);
  acts.length = 0;
  r = await call({ action: "batch", steps: [{ id: 3, text: "off" }, { id: 4 }] });
  assert.deepEqual([acts, r.isError], [["guardar"], false]);
  assert.match(r.text, /«acepto»: ya estaba off/);
  acts.length = 0;
  r = await call({ action: "batch", steps: [{ id: 3, text: "off" }] });
  assert.deepEqual([acts, r.isError, r.images], [[], false, 0]);
  assert.ok((await call({ action: "batch", steps: [{ id: 3, text: "quizá" }, { id: 4 }] })).isError);
  assert.ok((await call({ action: "batch", steps: [{ id: 4, text: "on" }] })).isError, "un botón sin estado no");
  assert.deepEqual(acts, []);
  console.log("ok: varios controles en una llamada, parada al cambiar uno, permiso único y lista actualizada");
}

async function checkRoutine() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = "custom";
  settings.autoModel = true;
  settings.providers.custom = { ...settings.providers.custom, model: "m", vision: true, reasoningEfforts: ["low", "high", "max"], reasoningEffort: "high" };
  const deps = { getSettings: () => settings, emit: () => {}, computer: { isLocal: () => true }, windowsUI: async () => ({}) } as unknown as EngineDeps;
  const act = (action: string, failed = false) => ({ name: "computer", input: { action }, failed, output: "OK" });

  // Solo se verifica cuando el modelo quiere terminar, no después de cada clic.
  const text = "En la ventana de ajustes que está abierta, activa Modo oscuro y pulsa Aplicar";
  const route = new TaskRoute(settings, deps, text, false);
  const work = new Work(deps);
  await work.begin(route, signal);
  assert.equal(work.calm, false);
  work.observe([act("screenshot")], true);
  assert.equal(work.calm, false);
  for (let i = 0; i < 3; i++) {
    work.observe([act("left_click")], true, "pantalla " + i);
    assert.deepEqual([work.checkOnly, work.calm], [false, true]);
  }
  assert.equal(work.review("Listo"), true);
  assert.equal(work.checkOnly, true);
  work.observe([act("left_click")], true, "otra 1");
  assert.equal(work.checkOnly, false);
  // Mirar no lo cambia; un fallo, una parada, otra herramienta o un mensaje del usuario, sí.
  work.observe([act("zoom")], true);
  assert.equal(work.calm, true);
  work.observe([act("left_click")], true, "parada", true);
  assert.equal(work.calm, false);
  work.observe([act("left_click")], true, "otra 2");
  work.observe([act("left_click", true)], false);
  assert.equal(work.calm, false);
  work.observe([act("left_click")], true, "otra 3");
  assert.equal(work.calm, true);
  work.redirect();
  assert.equal(work.calm, false);

  const effort = async (r: TaskRoute, calm: boolean) => (await r.run(signal, async (s) => s.providers.custom.reasoningEffort, calm)).value;
  assert.deepEqual([await effort(route, true), await effort(route, true), await effort(route, false)], ["high", "low", "high"]);
  // Los encargos que piden pensar no se recortan, ni con la selección automática apagada.
  const deep = new TaskRoute(settings, deps, "Compara las dos ventanas y pulsa la mejor opción", false);
  await effort(deep, true);
  assert.equal(await effort(deep, true), "high");
  settings.autoModel = false;
  const manual = new TaskRoute(settings, deps, text, false);
  await effort(manual, true);
  assert.equal(await effort(manual, true), "high");
  settings.autoModel = true;
  // Si el proveedor rechaza el nivel, se sigue con el del usuario y no se insiste.
  const picky = new TaskRoute(settings, deps, text, false), tried: unknown[] = [];
  for (let i = 0; i < 3; i++) await picky.run(signal, async (s) => {
    tried.push(s.providers.custom.reasoningEffort);
    if (s.providers.custom.reasoningEffort === "low") throw Object.assign(new Error("unsupported reasoning_effort"), { status: 400 });
  }, true);
  assert.deepEqual(tried, ["high", "low", "high", "high"]);
  const at = (reasoningEffort: "auto" | "low" | "max", levels = ["low", "medium", "high", "max"]) => lighter({ ...settings, providers: { ...settings.providers,
    custom: { ...settings.providers.custom, reasoningEffort, reasoningEfforts: levels as never } } })?.providers.custom.reasoningEffort;
  assert.deepEqual([at("max"), at("max", ["high", "max"]), at("low"), at("auto")], ["medium", "high", undefined, undefined]);
  assert.equal(stateNote(""), "");
  console.log("ok: verificación al terminar, razonamiento reducido solo en pasos rutinarios y vuelta al completo");
}

async function checkUnsure() {
  // Un clic que no cambia nada no vale como final: hay que volver a mirar. Y mirando, se puede cerrar.
  const s = setup([]);
  (s.deps.computer as any).afterInput = async () => ({ width: 10, height: 10, data: "test", mediaType: "image/jpeg", unchanged: true });
  const work = s.ctx.work;
  const step = async (act: Act) => {
    const out = await s.run([act]);
    work.observe(out.observations, out.images.length > 0, undefined, out.attention);
    return out.attention;
  };
  assert.equal(await step(click(1, 1)), "unfinished");
  assert.deepEqual([work.incomplete, work.calm], [true, false]);
  assert.match(work.guidance, /no la des por hecha/);
  assert.equal(work.review("Listo, terminado."), true);
  (s.deps.computer as any).execute = async () => [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "eA==" } }];
  assert.equal(await step({ action: "screenshot" }), false);
  assert.deepEqual([work.incomplete, work.review("Listo, terminado.")], [false, false]);
  // Una animación en curso pide atención, pero no obliga a repetir la comprobación.
  (s.deps.computer as any).execute = async () => "OK";
  (s.deps.computer as any).afterInput = async () => ({ width: 10, height: 10, data: "test", mediaType: "image/jpeg", still: true });
  assert.equal(await step(click(2, 2)), true);
  assert.equal(work.incomplete, false);
  console.log("ok: una acción sin efecto visible no se da por hecha");
}

async function checkPace() {
  const dir = await mkdtemp(join(tmpdir(), "lemo-ritmo-"));
  try {
    const rows: PaceRow[] = [];
    const settings = structuredClone(DEFAULT_SETTINGS);
    const clock = new StepClock((r) => rows.push(r));
    clock.start();
    clock.thought(settings, 5, { input: 10, cache: 90, output: 3 });
    clock.acted(4, true);
    clock.start();
    clock.thought(settings, undefined);
    clock.flush();
    clock.flush();
    assert.deepEqual(rows.map((r) => [r.actions, r.attention, r.cache]), [[4, true, 90], [undefined, undefined, undefined]], "un paso, una línea");
    assert.equal(rows[0].task, rows[1].task);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["act", "actions", "at", "attention", "cache", "effort", "first", "input", "model", "output", "provider", "task", "think"], "solo tiempos, tokens y modelo");

    const file = join(dir, "sub", "ritmo.jsonl");
    const write = paceLog(file);
    const now = Date.now();
    const row = (think: number, actions: number | undefined, at = now): PaceRow => ({ at, task: "t", provider: "p", model: "m", effort: "low", think, act: 500, actions });
    for (const r of [row(1000, 1), row(3000, 3), row(9000, undefined), row(50_000, 1, now - 9 * 86_400_000)]) write(r);
    let read: PaceRow[] = [];
    for (let i = 0; i < 100 && read.length < 4; i++) { await new Promise((r) => setTimeout(r, 20)); read = await readPace(file); }
    assert.equal(read.length, 4);
    const sum = summarize(read, now - 7 * 86_400_000)!;
    assert.ok(sum.think >= 1000 && sum.think <= 3000 && sum.act === 500 && sum.actions === 2, JSON.stringify(sum));
    assert.equal(summarize(read, now + 1), undefined);
    assert.deepEqual(await readPace(join(dir, "no-existe")), []);

    // Al pasarse de tamaño se queda con lo más reciente; una línea rota no estorba.
    await writeFile(file, "{roto\n" + (JSON.stringify(row(1, 1)) + "\n").repeat(6000));
    const big = (await stat(file)).size;
    write(row(777, 1));
    for (let i = 0; i < 100 && !(await readFile(file, "utf8")).includes('"think":777'); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok((await stat(file)).size < big * 0.6);
    assert.equal((await readPace(file)).at(-1)?.think, 777);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("ok: cronómetro por paso, solo con tiempos y con tope de tamaño");
}

export async function checkBatch() {
  await checkStops();
  await checkControls();
  await checkRoutine();
  await checkUnsure();
  await checkPace();
}
