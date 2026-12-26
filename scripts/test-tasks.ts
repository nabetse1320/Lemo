// Pruebas de las tareas programadas (horarios, validación, almacén, planificador y textos de la
// herramienta). No forman parte del paquete: las ejecuta scripts/test-tasks.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_RUN_SHOTS,
  MAX_TASK_RUNS,
  type ScheduledTask,
  type TaskSchedule,
  type TasksResponse,
} from "../src/shared/host-protocol";
import { MAX_SHOT_BYTES, TaskRunLog, decodeShot, normalizeSummary } from "../src/host/tasks/runs";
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
  await expectBad(() => parseTaskCreate({ ...base, schedule: { kind: "weekly" } }, NOW), /«once», «daily», «interval» o «watch»/);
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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
    rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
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

// ---------- Historial de ejecuciones ----------

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const shotUrl = (bytes: Buffer = JPEG): string => `data:image/jpeg;base64,${bytes.toString("base64")}`;
const screen = (dataUrl: string = shotUrl()): { type: string; [k: string]: unknown } => ({
  type: "remote_screen",
  dataUrl,
  hostName: "host",
  width: 800,
  height: 600,
});

function runLog(dir: string, clock: { now: () => number }): TaskRunLog {
  let runSeq = 0;
  return new TaskRunLog(join(dir, "task-runs"), () => undefined, { now: clock.now, newId: () => `run${++runSeq}` });
}

async function expectNotFound(p: Promise<unknown>): Promise<void> {
  let caught: unknown = null;
  try {
    await p;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof BrainError, `se esperaba BrainError, llegó ${String(caught)}`);
  assert.equal(caught.status, 404);
}

await test("historial: inicio y fin, resumen compacto, lista más reciente primero y persistencia", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const first = log.begin("task1", "scheduled", "s1");
    assert.equal(log.list("task1")[0].status, "running");
    clock.set(NOW + 5_000);
    log.finish("task1", first, { status: "ok", summary: "  Hola\n\n   mundo  ", notified: true });
    const second = log.begin("task1", "manual", "s2");
    log.finish("task1", second, { status: "error", summary: "Falló", notified: true });
    await log.flush();

    const runs = log.list("task1");
    assert.equal(runs.length, 2);
    assert.equal(runs[0].id, second, "más reciente primero");
    assert.equal(runs[1].summary, "Hola mundo");
    assert.equal(runs[1].notified, true);
    assert.equal(runs[1].endedAt, NOW + 5_000);
    assert.equal(runs[1].trigger, "scheduled");

    const file = join(dir, "task-runs", "task1.json");
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    const again = runLog(dir, clock);
    again.load();
    assert.equal(again.list("task1").length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: resumen de 400 caracteres como máximo", () => {
  assert.equal(normalizeSummary("a".repeat(900)).length, 400);
  assert.equal(normalizeSummary("   "), "He terminado la tarea.");
});

await test("historial: al pasar de MAX_TASK_RUNS descarta las más antiguas y sus capturas", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const ids: string[] = [];
    for (let i = 0; i < MAX_TASK_RUNS + 2; i++) {
      const id = log.begin("task1", "scheduled", "s1");
      ids.push(id);
      log.observe("s1", screen());
      clock.set(clock.now() + 2_000);
      log.finish("task1", id, { status: "ok", summary: `Ejecución ${i}`, notified: false });
    }
    await log.flush();
    const runs = log.list("task1");
    assert.equal(runs.length, MAX_TASK_RUNS);
    assert.equal(runs[0].id, ids[ids.length - 1]);
    const shotDir = join(dir, "task-runs", "task1");
    assert.equal(readdirSync(shotDir).length, MAX_TASK_RUNS, "solo quedan las capturas de las ejecuciones conservadas");
    assert.equal(existsSync(join(shotDir, `${ids[0]}-0.jpg`)), false);
    assert.equal(existsSync(join(shotDir, `${ids[ids.length - 1]}-0.jpg`)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: como mucho MAX_RUN_SHOTS capturas, se conservan la primera y las últimas", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const id = log.begin("task1", "manual", "s1");
    for (let k = 0; k < 12; k++) {
      clock.set(NOW + k * 2_000);
      log.observe("s1", screen());
    }
    log.finish("task1", id, { status: "ok", summary: "listo", notified: false });
    await log.flush();
    const run = log.list("task1")[0];
    assert.equal(run.shots.length, MAX_RUN_SHOTS);
    assert.deepEqual(run.shots.map((s) => s.n), [0, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(readdirSync(join(dir, "task-runs", "task1")).length, MAX_RUN_SHOTS);
    const bytes = await log.readShot("task1", id, 11);
    assert.deepEqual(bytes, JPEG);
    await expectNotFound(log.readShot("task1", id, 1));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: capturas con poco intervalo se retrasan y la última se guarda al terminar; etiquetas de acción", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const id = log.begin("task1", "scheduled", "s1");
    log.observe("s1", { type: "action", label: "Abriendo A" });
    log.observe("s1", screen());
    clock.set(NOW + 500);
    log.observe("s1", { type: "action", label: "Escribiendo" });
    log.observe("s1", screen());
    clock.set(NOW + 600);
    log.finish("task1", id, { status: "ok", summary: "ok", notified: false });
    await log.flush();
    const run = log.list("task1")[0];
    assert.deepEqual(run.shots.map((s) => s.label), ["Abriendo A", "Escribiendo"]);
    assert.deepEqual(run.actions, ["Abriendo A", "Escribiendo"]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: ids no válidos no tocan el disco y las capturas no se leen fuera de la carpeta", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    assert.equal(log.begin("../evil", "scheduled", "s1"), "");
    assert.equal(log.list("../evil").length, 0);
    log.finish("../evil", "run1", { status: "ok", summary: "x", notified: false });
    log.forget("../evil");
    await expectNotFound(log.readShot("../evil", "run1", 0));
    await expectNotFound(log.readShot("task1", "../../x", 0));
    await log.flush();
    assert.equal(existsSync(join(dir, "task-runs")), false, "nada escrito");
    assert.equal(decodeShot("data:image/png;base64," + JPEG.toString("base64")), null);
    assert.equal(decodeShot(shotUrl(Buffer.from([1, 2, 3]))), null, "no empieza como JPEG");
    assert.equal(decodeShot(shotUrl(Buffer.alloc(MAX_SHOT_BYTES + 1, 0xff))), null, "más de 2 MB");
    assert.deepEqual(decodeShot(shotUrl()), JPEG);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: una ejecución que seguía en curso al reiniciar queda como fallida", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const id = log.begin("task1", "scheduled", "s1");
    await log.flush();
    const reloaded = runLog(dir, clock);
    reloaded.load();
    const run = reloaded.list("task1")[0];
    assert.equal(run.id, id);
    assert.equal(run.status, "error");
    assert.equal(run.summary, "Se interrumpió (el portátil o Lemo Host se reinició).");
    assert.ok(run.endedAt !== null);
    await reloaded.flush();
    const onDisk = JSON.parse(readFileSync(join(dir, "task-runs", "task1.json"), "utf8"));
    assert.equal(onDisk.runs[0].status, "error", "se guarda el cambio");
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("historial: borrar la tarea borra su historial y sus capturas", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const log = runLog(dir, clock);
    const id = log.begin("task1", "scheduled", "s1");
    log.observe("s1", screen());
    log.finish("task1", id, { status: "ok", summary: "ok", notified: false });
    await log.flush();
    assert.equal(existsSync(join(dir, "task-runs", "task1.json")), true);
    log.forget("task1");
    await log.flush();
    assert.equal(existsSync(join(dir, "task-runs", "task1.json")), false);
    assert.equal(existsSync(join(dir, "task-runs", "task1")), false);
    assert.equal(log.list("task1").length, 0);
    // Una ejecución que terminaba después del borrado no recrea nada.
    log.finish("task1", id, { status: "ok", summary: "tarde", notified: false });
    await log.flush();
    assert.equal(existsSync(join(dir, "task-runs", "task1.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

await test("planificador: registra ejecuciones programadas y omisiones con notified", async () => {
  const dir = tempDir();
  try {
    const clock = fakeClock(NOW);
    const store = new TaskStore(join(dir, "tasks.json"), () => undefined, { now: clock.now, newId });
    const runner = new FakeRunner();
    const runs = runLog(dir, clock);
    const scheduler = new TaskScheduler({ store, runner, log: () => undefined, now: clock.now, runs });
    const task = await store.create({
      title: "Resumen",
      prompt: "Haz algo",
      schedule: { kind: "daily", time: "07:00" },
      notify: "always",
    });

    clock.set(at(2026, 12, 11, 7, 0, 5));
    scheduler.tick();
    await flush();
    const started = runs.list(task.id)[0];
    assert.equal(started.status, "running");
    assert.equal(started.trigger, "scheduled");
    assert.ok(started.sessionId !== null);

    runner.starts[0].resolve({ ok: true, reply: "Listo\n  hoy", notified: false });
    await flush();
    const done = runs.list(task.id)[0];
    assert.equal(done.status, "ok");
    assert.equal(done.summary, "Listo hoy");
    assert.equal(done.notified, true, "con «siempre» se avisa aunque la IA no avisara");

    runner.configured = false;
    clock.set(at(2026, 12, 12, 7, 0, 5));
    scheduler.tick();
    await flush();
    const skipped = runs.list(task.id)[0];
    assert.equal(skipped.status, "error");
    assert.equal(skipped.notified, true);
    assert.equal(skipped.startedAt, skipped.endedAt);
    assert.match(skipped.summary, /no tiene una IA conectada/);
    assert.equal(runs.list(task.id).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

// ---------- Resultado ----------

if (failures.length > 0) {
  console.error(`Fallan ${failures.length} de ${passed + failures.length} pruebas:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`Todas las pruebas de tareas pasan (${passed}).`);
}
