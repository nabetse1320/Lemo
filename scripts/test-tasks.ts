// Pruebas de las tareas programadas (horarios, validación, almacén, planificador y textos de la
// herramienta). No forman parte del paquete: las ejecuta scripts/test-tasks.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScheduledTask, TaskSchedule, TasksResponse } from "../src/shared/host-protocol";
import { BrainError } from "../src/host/brain/types";
import { computeNextRunAt, localStamp, parseLocalStamp } from "../src/host/tasks/schedule";
import { parseTaskCreate, parseTaskPatch } from "../src/host/tasks/validate";
import { TaskStore } from "../src/host/tasks/store";
import { TaskScheduler, TASK_BUSY_GIVE_UP_MS, TASK_LATE_MS, type TaskRunner, type TaskRunOutcome } from "../src/host/tasks/scheduler";
import { HostTasks, scheduleWords, type TasksBackend } from "../src/main/tasks/tasks";
import { runTasksTool } from "../src/main/tasks/tool";

let passed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Fecha local (mes en base 1) a epoch ms. */
function at(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0): number {
  return new Date(y, mo - 1, d, h, mi, s, ms).getTime();
}

async function expectBad(fn: () => unknown | Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BrainError, `se esperaba BrainError, llegó ${String(caught)}`);
  assert.equal(caught.status, 400);
  assert.match(caught.message, pattern);
}

// ---------- Horarios ----------

const NOW = at(2026, 12, 10, 12, 0); // jueves 10/12/2026 12:00 (hora local)

await test("calendario de referencia: 13/12/2026 es domingo y 14/12 lunes", () => {
  assert.equal(new Date(2026, 11, 13).getDay(), 0);
  assert.equal(new Date(2026, 11, 14).getDay(), 1);
  assert.equal(new Date(2026, 11, 17).getDay(), 4);
});

await test("once: futuro devuelve el instante; pasado o igual devuelve null", () => {
  const s: TaskSchedule = { kind: "once", at: "2026-12-11T15:00" };
  assert.equal(computeNextRunAt(s, NOW), at(2026, 12, 11, 15, 0));
  assert.equal(computeNextRunAt(s, at(2026, 12, 11, 15, 0)), null, "en el mismo minuto ya no");
  assert.equal(computeNextRunAt(s, at(2026, 12, 11, 15, 1)), null);
});

await test("daily sin días: borde exacto del minuto y medianoche", () => {
  const s: TaskSchedule = { kind: "daily", time: "07:00" };
  assert.equal(computeNextRunAt(s, at(2026, 12, 10, 6, 59, 59, 999)), at(2026, 12, 10, 7, 0));
  assert.equal(computeNextRunAt(s, at(2026, 12, 10, 7, 0, 0, 0)), at(2026, 12, 11, 7, 0), "exacto: la siguiente");
  assert.equal(computeNextRunAt(s, at(2026, 12, 10, 7, 0, 1)), at(2026, 12, 11, 7, 0));
  assert.equal(computeNextRunAt(s, at(2026, 12, 10, 23, 59)), at(2026, 12, 11, 7, 0), "cruza medianoche");
});

await test("daily cruza fin de año", () => {
  const s: TaskSchedule = { kind: "daily", time: "00:30" };
  assert.equal(computeNextRunAt(s, at(2026, 12, 31, 23, 0)), at(2027, 1, 1, 0, 30));
});

await test("daily con días: lunes y jueves a las 09:30", () => {
  const s: TaskSchedule = { kind: "daily", time: "09:30", days: [1, 4] };
  // Domingo 13/12 10:00 → lunes 14/12 09:30.
  assert.equal(computeNextRunAt(s, at(2026, 12, 13, 10, 0)), at(2026, 12, 14, 9, 30));
  // Lunes 14/12 09:30 exacto → jueves 17/12 09:30 (estrictamente después).
  assert.equal(computeNextRunAt(s, at(2026, 12, 14, 9, 30)), at(2026, 12, 17, 9, 30));
  // Jueves 17/12 09:31 → lunes 21/12 09:30 (cruza el fin de semana).
  assert.equal(computeNextRunAt(s, at(2026, 12, 17, 9, 31)), at(2026, 12, 21, 9, 30));
});

await test("daily con un solo día: el siguiente domingo cruzando la semana", () => {
  const s: TaskSchedule = { kind: "daily", time: "00:10", days: [0] };
  // Sábado 12/12 23:59 → domingo 13/12 00:10.
  assert.equal(computeNextRunAt(s, at(2026, 12, 12, 23, 59)), at(2026, 12, 13, 0, 10));
  // Domingo 13/12 00:10 exacto → el siguiente domingo.
  assert.equal(computeNextRunAt(s, at(2026, 12, 13, 0, 10)), at(2026, 12, 20, 0, 10));
});

await test("interval: referencia + minutos", () => {
  const s: TaskSchedule = { kind: "interval", minutes: 120 };
  assert.equal(computeNextRunAt(s, NOW), NOW + 120 * 60_000);
});

await test("parseLocalStamp rechaza fechas inexistentes y formatos raros", () => {
  assert.equal(parseLocalStamp("2026-02-30T10:00"), null);
  assert.equal(parseLocalStamp("2026-12-10T24:00"), null);
  assert.equal(parseLocalStamp("2026-12-10 10:00"), null);
  assert.equal(parseLocalStamp("2026-12-10T10:00") !== null, true);
  assert.equal(localStamp(at(2026, 12, 10, 7, 5)), "2026-12-10T07:05");
});

// ---------- Validación ----------

await test("create: valores por defecto (notify auto, enabled true)", () => {
  const req = parseTaskCreate(
    { title: "  Precio  ", prompt: "Mira el precio", schedule: { kind: "daily", time: "07:00" } },
    NOW,
  );
  assert.equal(req.title, "Precio");
  assert.equal(req.notify, "auto");
  assert.equal(req.enabled, true);
});

await test("create: días ordenados y sin repetir; intervalos en el rango", () => {
  const req = parseTaskCreate(
    { title: "t", prompt: "p", schedule: { kind: "daily", time: "09:30", days: [4, 1] } },
    NOW,
  );
  assert.deepEqual(req.schedule, { kind: "daily", time: "09:30", days: [1, 4] });
  parseTaskCreate({ title: "t", prompt: "p", schedule: { kind: "interval", minutes: 15 } }, NOW);
  parseTaskCreate({ title: "t", prompt: "p", schedule: { kind: "interval", minutes: 10080 } }, NOW);
});

await test("create: errores de validación en español", async () => {
  const ok = { title: "t", prompt: "p", schedule: { kind: "interval", minutes: 60 } };
  await expectBad(() => parseTaskCreate({ ...ok, title: "   " }, NOW), /título debe tener entre 1 y 80/);
  await expectBad(() => parseTaskCreate({ ...ok, title: "x".repeat(81) }, NOW), /entre 1 y 80/);
  await expectBad(() => parseTaskCreate({ ...ok, prompt: "" }, NOW), /entre 1 y 4000/);
  await expectBad(() => parseTaskCreate({ ...ok, prompt: "x".repeat(4001) }, NOW), /entre 1 y 4000/);
  await expectBad(() => parseTaskCreate({ title: "t", prompt: "p" }, NOW), /Falta el horario/);
  await expectBad(() => parseTaskCreate({ ...ok, notify: "siempre" }, NOW), /«auto» o «always»/);
  await expectBad(() => parseTaskCreate({ ...ok, enabled: "sí" }, NOW), /«enabled»/);
  await expectBad(() => parseTaskCreate(["no"], NOW), /objeto JSON/);
});

await test("create: horarios no válidos", async () => {
  const base = { title: "t", prompt: "p" };
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "once", at: "2026-12-09T10:00" } }, NOW), /ya pasaron/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "once", at: "2026-02-30T10:00" } }, NOW), /no existe|AAAA/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "once", at: "mañana" } }, NOW), /AAAA-MM-DDTHH:MM/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "daily", time: "7:00" } }, NOW), /HH:MM/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "daily", time: "07:00", days: [] } }, NOW), /al menos un día/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "daily", time: "07:00", days: [7] } }, NOW), /del 0 .* al 6/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "daily", time: "07:00", days: [1, 1] } }, NOW), /sin repetir/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "interval", minutes: 14 } }, NOW), /entre 15 minutos y 7 días/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "interval", minutes: 10081 } }, NOW), /7 días/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "interval", minutes: 1.5 } }, NOW), /entero/);
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "weekly" } }, NOW), /«once», «daily» o «interval»/);
});

await test("patch: vacío se rechaza y las claves desconocidas se ignoran", async () => {
  await expectBad(() => parseTaskPatch({}, NOW), /No hay nada que cambiar/);
  await expectBad(() => parseTaskPatch({ foo: 1 }, NOW), /No hay nada que cambiar/);
  assert.deepEqual(parseTaskPatch({ enabled: false, foo: 1 }, NOW), { enabled: false });
});

// ---------- Almacén (con reloj falso y carpeta temporal) ----------

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "lemo-tests-tasks-"));
}

function fakeClock(start: number): { now: () => number; set: (ms: number) => void } {
  let t = start;
  return { now: () => t, set: (ms: number) => void (t = ms) };
}

let seq = 0;
const newId = (): string => `task${++seq}`;

await test("store: crea, persiste, recarga, edita (recalcula) y borra", async () => {
  const dir = tempDir();
  try {
    const file = join(dir, "tasks.json");
    const clock = fakeClock(NOW);
    const logs: string[] = [];
    const store = new TaskStore(file, (m) => logs.push(m), { now: clock.now, newId });
    const created = await store.create({ title: "Precio", prompt: "Mira X", schedule: { kind: "daily", time: "07:00" } });
    assert.equal(created.nextRunAt, at(2026, 12, 11, 7, 0));
    assert.equal(created.running, false);
    let events = 0;
    store.subscribe(() => events++);

    await store.update(created.id, { enabled: false });
    assert.equal((await store.update(created.id, { enabled: false })).nextRunAt, null);
    const reenabled = await store.update(created.id, { enabled: true });
    assert.equal(reenabled.nextRunAt, at(2026, 12, 11, 7, 0));
    assert.ok(events >= 2, "publica cada cambio");

    // Persistencia: un almacén nuevo sobre el mismo archivo ve la tarea.
    await new Promise((r) => setTimeout(r, 30));
    const again = new TaskStore(file, (m) => logs.push(m), { now: clock.now, newId });
    again.load();
    assert.equal(again.list().length, 1);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).tasks[0].title, "Precio");

    await store.remove(created.id);
    assert.equal(store.list().length, 0);
    await assert.rejects(store.remove(created.id), (e: unknown) => e instanceof BrainError && e.status === 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("store: límite de tareas y reactivar una «una vez» consumida", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const store = new TaskStore(join(dir, "tasks.json"), () => undefined, { now: clock.now, newId });
    for (let i = 0; i < 49; i++) {
      await store.create({ title: `t${i}`, prompt: "p", schedule: { kind: "interval", minutes: 60 } });
    }
    const once = await store.create({ title: "una", prompt: "p", schedule: { kind: "once", at: "2026-12-11T15:00" }, enabled: false });
    assert.equal(once.nextRunAt, null);
    assert.equal(store.list().length, 50);
    await expectBad(() => store.create({ title: "x", prompt: "p", schedule: { kind: "interval", minutes: 60 } }), /Ya tienes 50 tareas/);
    // Ya pasó el instante: reactivarla sin cambiar la fecha no tiene sentido.
    clock.set(at(2026, 12, 12));
    await expectBad(() => store.update(once.id, { enabled: true }), /ya no tiene próxima ejecución/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- Planificador ----------

interface FakeRun {
  task: ScheduledTask;
  resolve: (o: TaskRunOutcome) => void;
}

/** Runner de mentira: cuenta las llamadas y deja resolver cada ejecución a mano. */
class FakeRunner implements TaskRunner {
  configured = true;
  busy = false;
  starts: FakeRun[] = [];
  notes: Array<{ sessionId: string; title: string; text: string; taskId?: string }> = [];
  private sessions = 0;

  isConfigured(): boolean {
    return this.configured;
  }

  async startTask(task: ScheduledTask): Promise<{ sessionId: string; done: Promise<TaskRunOutcome> }> {
    if (this.busy) throw new BrainError("busy", 409, "ocupado");
    const sessionId = task.sessionId ?? `s${++this.sessions}`;
    let resolve!: (o: TaskRunOutcome) => void;
    const done = new Promise<TaskRunOutcome>((r) => (resolve = r));
    this.starts.push({ task, resolve });
    return { sessionId, done };
  }

  notify(sessionId: string, title: string, text: string, taskId?: string): void {
    this.notes.push({ sessionId, title, text, taskId });
  }
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

async function setupScheduler(schedule: TaskSchedule, extra: { notify?: "auto" | "always"; enabled?: boolean } = {}) {
  const dir = tempDir();
  const clock = fakeClock(NOW);
  const store = new TaskStore(join(dir, "tasks.json"), () => undefined, { now: clock.now, newId });
  const runner = new FakeRunner();
  const scheduler = new TaskScheduler({ store, runner, log: () => undefined, now: clock.now });
  const task = await store.create({
    title: "Tarea",
    prompt: "Haz algo",
    schedule,
    notify: extra.notify ?? "auto",
    enabled: extra.enabled ?? true,
  });
  return { dir, clock, store, runner, scheduler, task };
}

await test("planificador: ejecución ok con aviso auto (sin aviso) y reprogramación diaria", async () => {
  const s = await setupScheduler({ kind: "daily", time: "07:00" });
  try {
    s.clock.set(at(2026, 12, 11, 7, 0, 5));
    s.scheduler.tick();
    await flush();
    assert.equal(s.runner.starts.length, 1);
    assert.equal(s.runner.starts[0].task.id, s.task.id);
    const running = s.store.find(s.task.id);
    assert.equal(running.running, true);
    s.runner.starts[0].resolve({ ok: true, reply: "Listo", notified: false });
    await flush();
    const after = s.store.find(s.task.id);
    assert.equal(after.running, false);
    assert.equal(after.lastStatus, "ok");
    assert.equal(after.nextRunAt, at(2026, 12, 12, 7, 0));
    assert.equal(s.runner.notes.length, 0, "auto sin llamada a notify_user no avisa");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: «always» avisa con la respuesta si la IA no avisó; no si ya avisó", async () => {
  const s = await setupScheduler({ kind: "interval", minutes: 60 }, { notify: "always" });
  try {
    s.clock.set(NOW + 60 * 60_000);
    s.scheduler.tick();
    await flush();
    s.runner.starts[0].resolve({ ok: true, reply: "  Precio   bajó a 10.  ", notified: false });
    await flush();
    assert.equal(s.runner.notes.length, 1);
    assert.equal(s.runner.notes[0].text, "Precio bajó a 10.");
    assert.equal(s.runner.notes[0].taskId, s.task.id);

    s.clock.set(NOW + 120 * 60_000);
    s.scheduler.tick();
    await flush();
    s.runner.starts[1].resolve({ ok: true, reply: "Otra cosa", notified: true });
    await flush();
    assert.equal(s.runner.notes.length, 1, "ya avisó con notify_user: no se repite");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: error → lastStatus error y aviso siempre; una vez queda desactivada", async () => {
  const s = await setupScheduler({ kind: "once", at: "2026-12-11T15:00" });
  try {
    s.clock.set(at(2026, 12, 11, 15, 0, 1));
    s.scheduler.tick();
    await flush();
    s.runner.starts[0].resolve({ ok: false, reply: "", notified: false });
    await flush();
    const t = s.store.find(s.task.id);
    assert.equal(t.lastStatus, "error");
    assert.equal(t.enabled, false);
    assert.equal(t.nextRunAt, null);
    assert.match(t.lastError ?? "", /Falló la ejecución/);
    assert.equal(s.runner.notes.length, 1);
    assert.match(s.runner.notes[0].text, /^No pude hacer la tarea «Tarea»: falló la ejecución/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: ocupado reintenta cada minuto y, a los 10 min, omite con aviso", async () => {
  const s = await setupScheduler({ kind: "daily", time: "07:00" });
  try {
    s.runner.busy = true;
    const due = at(2026, 12, 11, 7, 0);
    s.clock.set(due);
    s.scheduler.tick();
    await flush();
    assert.equal(s.runner.starts.length, 0);
    s.clock.set(due + 30_000);
    s.scheduler.tick();
    await flush(); // todavía dentro del minuto de espera
    s.clock.set(due + 60_000);
    s.runner.busy = false;
    s.scheduler.tick();
    await flush();
    assert.equal(s.runner.starts.length, 1, "al minuto ya reintenta y arranca");
    s.runner.starts[0].resolve({ ok: true, reply: "", notified: false });
    await flush();

    // Otra vez, pero siempre ocupado hasta pasar de 10 minutos.
    s.runner.busy = true;
    const next = at(2026, 12, 12, 7, 0);
    s.clock.set(next);
    s.scheduler.tick();
    await flush();
    s.clock.set(next + 60_000);
    s.scheduler.tick();
    await flush();
    s.clock.set(next + TASK_BUSY_GIVE_UP_MS);
    s.scheduler.tick();
    await flush();
    const t = s.store.find(s.task.id);
    assert.equal(t.lastStatus, "skipped");
    assert.match(t.lastError ?? "", /ocupado demasiado tiempo/);
    assert.equal(t.nextRunAt, at(2026, 12, 13, 7, 0), "reprogramada");
    assert.match(s.runner.notes.at(-1)?.text ?? "", /No pude hacer la tarea/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: una ejecución muy tardía (portátil apagado) se omite sin ejecutar", async () => {
  const s = await setupScheduler({ kind: "daily", time: "07:00" });
  try {
    s.clock.set(at(2026, 12, 11, 7, 0) + TASK_LATE_MS + 1);
    s.scheduler.tick();
    await flush();
    assert.equal(s.runner.starts.length, 0);
    const t = s.store.find(s.task.id);
    assert.equal(t.lastStatus, "skipped");
    assert.equal(t.lastError, "El portátil estaba apagado o dormido a esa hora.");
    assert.equal(t.nextRunAt, at(2026, 12, 12, 7, 0));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: sin IA conectada → error y aviso, sin ejecutar", async () => {
  const s = await setupScheduler({ kind: "interval", minutes: 60 });
  try {
    s.runner.configured = false;
    s.clock.set(NOW + 60 * 60_000);
    s.scheduler.tick();
    await flush();
    assert.equal(s.runner.starts.length, 0);
    assert.equal(s.store.find(s.task.id).lastStatus, "error");
    assert.equal(s.runner.notes.length, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

await test("planificador: «ejecutar ahora» no cambia el horario ni desactiva una «una vez»", async () => {
  const s = await setupScheduler({ kind: "once", at: "2026-12-11T15:00" });
  try {
    const before = s.store.find(s.task.id);
    const { sessionId } = await s.scheduler.runNow(s.task.id);
    assert.ok(sessionId.length > 0);
    s.runner.starts[0].resolve({ ok: true, reply: "ok", notified: false });
    await flush();
    const after = s.store.find(s.task.id);
    assert.equal(after.nextRunAt, before.nextRunAt);
    assert.equal(after.enabled, true);
    assert.equal(after.lastStatus, "ok");
    assert.equal(after.sessionId, sessionId);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

// ---------- Textos de la herramienta ----------

await test("textos: horarios en palabras", () => {
  assert.equal(scheduleWords({ kind: "daily", time: "07:00" }, 2026), "cada día a las 07:00");
  assert.equal(scheduleWords({ kind: "daily", time: "09:30", days: [4, 1] }, 2026), "lunes y jueves a las 09:30");
  assert.equal(scheduleWords({ kind: "daily", time: "09:30", days: [1, 3, 5] }, 2026), "lunes, miércoles y viernes a las 09:30");
  assert.equal(scheduleWords({ kind: "daily", time: "09:30", days: [0, 1, 2, 3, 4, 5, 6] }, 2026), "cada día a las 09:30");
  assert.equal(scheduleWords({ kind: "interval", minutes: 120 }, 2026), "cada 2 h");
  assert.equal(scheduleWords({ kind: "interval", minutes: 90 }, 2026), "cada 1 h 30 min");
  assert.equal(scheduleWords({ kind: "interval", minutes: 30 }, 2026), "cada 30 min");
  assert.equal(scheduleWords({ kind: "interval", minutes: 2880 }, 2026), "cada 2 días");
  assert.equal(scheduleWords({ kind: "once", at: "2026-12-11T15:00" }, 2026), "una vez el 11/12 a las 15:00");
  assert.equal(scheduleWords({ kind: "once", at: "2027-01-02T08:00" }, 2026), "una vez el 02/01/2027 a las 08:00");
});

await test("herramienta: cabecera con la hora del host y lista; errores sin backend", async () => {
  const task: ScheduledTask = {
    id: "abc",
    title: "Precio",
    prompt: "p",
    schedule: { kind: "daily", time: "07:00" },
    notify: "auto",
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    nextRunAt: Date.UTC(2026, 11, 11, 12, 0),
    lastRunAt: null,
    lastStatus: null,
    sessionId: null,
    running: false,
  };
  const res: TasksResponse = { items: [task], timeZone: "America/Bogota", now: "2026-12-10T07:35", weekday: 4 };
  const calls: string[] = [];
  const backend: TasksBackend = {
    isAvailable: () => true,
    list: async () => {
      calls.push("list");
      return res;
    },
    create: async () => task,
    update: async () => task,
    remove: async () => undefined,
    run: async () => ({ sessionId: "s1" }),
  };
  const tasks = new HostTasks(backend);
  const list = await tasks.run({ action: "list" });
  assert.equal(list.isError, false);
  assert.ok(list.text.startsWith("Hora del host: jueves 10/12/2026 07:35 (America/Bogota)."), list.text);
  assert.match(list.text, /abc «Precio» · cada día a las 07:00 · activa · próxima viernes 11\/12 07:00 · sin ejecuciones/);

  const created = await tasks.run({ action: "create", title: "Precio", prompt: "p", schedule: { kind: "daily", time: "07:00" } });
  assert.ok(created.text.startsWith("Hora del host:"), "toda respuesta empieza por la hora");

  const failing = new HostTasks({ ...backend, create: async () => { throw new BrainError("bad_request", 400, "El título debe tener entre 1 y 80 caracteres."); } });
  const bad = await failing.run({ action: "create", title: "", prompt: "p", schedule: { kind: "daily", time: "07:00" } });
  assert.equal(bad.isError, true);
  assert.ok(bad.text.startsWith("Hora del host: jueves 10/12/2026 07:35"), bad.text);
  assert.match(bad.text, /Error: El título debe tener entre 1 y 80/);
  const offline = new HostTasks({ ...backend, list: async () => { throw new Error("sin conexión"); } });
  const off = await offline.run({ action: "list" });
  assert.equal(off.text, "Error: sin conexión");

  const none = await runTasksTool("scheduled_tasks", { action: "list" }, {});
  assert.equal(none.isError, true);
  assert.match(none.text, /Lemo Host emparejado/);

  const notifyNone = await runTasksTool("notify_user", { text: "hola" }, {});
  assert.equal(notifyNone.isError, true);

  const sent: Array<[string, string]> = [];
  const ok = await runTasksTool("notify_user", { title: "T", text: "hola" }, { notify: (t, x) => sent.push([t, x]) });
  assert.equal(ok.text, "Aviso enviado al móvil.");
  assert.deepEqual(sent, [["T", "hola"]]);
});

// ---------- Resultado ----------

if (failures.length > 0) {
  console.error(`Fallan ${failures.length} de ${passed + failures.length} pruebas:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`Todas las pruebas de tareas pasan (${passed}).`);
}
