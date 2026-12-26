// Pruebas de la pantalla en directo del host (GET /v1/screen/stream) con un ffmpeg simulado sobre el
// servidor HTTPS real, y con ffmpeg de verdad leyendo una fuente sintética en lugar de la pantalla.
// Las ejecuta scripts/test-screen-stream.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ClientRequest, IncomingMessage } from "node:http";
import { writeFile } from "node:fs/promises";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { createDevice, DeviceStore } from "../src/host/pairing";
import { ScreenController, shotGeometry, type ExecFn } from "../src/host/screen";
import {
  JpegSplitter,
  screenStreamArgs,
  ScreenStreamer,
  type ScreenStreamerOptions,
  type StreamEnd,
  type StreamProcess,
  type StreamSink,
} from "../src/host/screen-stream";
import { startServer } from "../src/host/server";
import { initHost, readScreenSettings, setScreenEnabled } from "../src/host/setup";
import { HostStorage } from "../src/host/storage";
import type { ScreenWatch } from "../src/host/x11-watch";
import { RemoteComputer } from "../src/main/screen/remote";

assert.ok(process.env.LEMO_HOST_HOME?.includes("lemo-test-screen-stream-"), "ejecútalo con scripts/test-screen-stream.mjs");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, ok: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`no llegó a tiempo: ${what}`);
    await sleep(10);
  }
}

/** Un «JPEG»: marcadores de principio y fin con relleno sin 0xFF. */
const jpeg = (fill: number, size = 64) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(size, fill), Buffer.from([0xff, 0xd9])]);

// ---------- Separar fotogramas ----------
{
  const frames = [jpeg(1), jpeg(2, 3), jpeg(3, 200)];
  const all = Buffer.concat([Buffer.from([9, 0xff]), ...frames]);
  for (let cut = 0; cut <= all.length; cut++) {
    const s = new JpegSplitter();
    const out = [...s.push(all.subarray(0, cut)), ...s.push(all.subarray(cut))];
    assert.deepEqual(out, frames, `corte en ${cut}`);
    assert.equal(s.buffered, 0);
  }
  const one = new JpegSplitter();
  const got: Buffer[] = [];
  for (const byte of all) got.push(...one.push(Buffer.from([byte])));
  assert.deepEqual(got, frames);
  const small = new JpegSplitter(100);
  assert.deepEqual(small.push(jpeg(1, 500)), [], "un fotograma mayor que el máximo se descarta");
  assert.deepEqual(small.push(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(500, 4)])), []);
  assert.ok(small.buffered <= 100, "sin final, no crece la memoria");
  assert.deepEqual(small.push(jpeg(5)), [jpeg(5)], "y sigue con el siguiente");
  assert.deepEqual(new JpegSplitter().push(jpeg(7).subarray(0, 10)), [], "a medias no sale");
  console.log("ok: fotogramas cortados en cualquier byte, tamaño máximo y final a medias");
}

// ---------- Argumentos ----------
{
  const same = screenStreamArgs(shotGeometry(1366, 768), ":0", 5, "fps_mode");
  assert.deepEqual(same.slice(same.indexOf("-f"), same.indexOf("-i") + 2), ["-f", "x11grab", "-framerate", "5", "-video_size", "1366x768", "-i", ":0"]);
  assert.equal(same[same.indexOf("-vf") + 1], "format=yuvj420p,mpdecimate=max=10:hi=128:lo=64:frac=0.001");
  assert.equal(same[same.indexOf("-threads") + 1], "1");
  assert.equal(same[same.indexOf("-fps_mode") + 1], "passthrough");
  const big = screenStreamArgs(shotGeometry(1920, 1080), ":1", 3, "vsync");
  assert.match(big[big.indexOf("-vf") + 1], /^scale=1366:768,/);
  assert.equal(big[big.indexOf("-vsync") + 1], "0");
  console.log("ok: mismo tamaño que las capturas, sin repetidos y un hilo");
}

// ---------- Servidor ----------
const ctx = await initHost(process.env.LEMO_HOST_HOME!);
ctx.port = 0;
await setScreenEnabled(ctx.paths, true);
const storage = await HostStorage.open(ctx.paths, ctx.key);
const devices = new DeviceStore(ctx.paths);
const phone = createDevice("Móvil");
const tablet = createDevice("Tableta");
await devices.add(phone.device);
await devices.add(tablet.device);

const commands: string[] = [];
let size = "1366 768";
const exec: ExecFn = async (file, args) => {
  commands.push(`${file} ${args.join(" ")}`);
  if (file === "scrot") await writeFile(args[args.length - 1], jpeg(8));
  return args[0] === "getdisplaygeometry" ? size : "";
};
const asked: Array<Record<string, unknown>> = [];
let watching = true;
const watch: ScreenWatch = {
  ask: async (_env, req) => {
    asked.push(req);
    if (!watching) throw new Error("sin python3");
    if (req.cmd === "mark") return { front: "7", under: ((req.points ?? []) as unknown[]).map(() => "7") };
    if (req.cmd === "probe") return { front: "7", screen: 0.02, ...("x" in req ? { under: "9", target: 0.1 } : {}) };
    return { still: false, unchanged: true };
  },
  stop: () => undefined,
};
const screen = new ScreenController({ tmpDir: join(ctx.paths.home, "tmp"), readSettings: () => readScreenSettings(ctx.paths), exec, settleMs: 0, watch });

class FakeFfmpeg extends EventEmitter implements StreamProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed: NodeJS.Signals | undefined;
  exited = false;
  constructor(readonly args: string[]) {
    super();
    this.on("close", () => (this.exited = true));
  }
  kill(signal: NodeJS.Signals): boolean {
    this.killed = signal;
    setImmediate(() => this.emit("close", null));
    return true;
  }
}
const procs: FakeFfmpeg[] = [];
/** Lo que hace cada ffmpeg simulado al arrancar. */
let onSpawn = (p: FakeFfmpeg) => void setImmediate(() => p.stdout.write(jpeg(1)));
const options: ScreenStreamerOptions = {
  spawn: (args) => {
    const p = new FakeFfmpeg(args);
    procs.push(p);
    onSpawn(p);
    return p;
  },
  timings: { checkMs: 30, pingMs: 80, startMs: 500, sourceStallMs: 60_000, viewerStallMs: 300, wakeMs: 100, resizeMs: 150 },
};
const running = () => procs.filter((p) => !p.killed && !p.exited).length;

const realLog = console.log;
const logs: string[] = [];
const quiet = () => (console.log = (...a: unknown[]) => void logs.push(a.join(" ")));
const loud = () => (console.log = realLog);
const ok = (what: string) => realLog(`ok: ${what}`);
quiet();

async function serve(streams: ScreenStreamer) {
  const server = await startServer({ ctx, storage, devices, screen, streams, browser: {} as never, brain: {} as never, internalToken: "interno" });
  return { server, port: (server.address() as AddressInfo).port };
}
let streams = new ScreenStreamer(screen, options);
let http = await serve(streams);

interface Client {
  status: number;
  headers: IncomingMessage["headers"];
  records: Array<{ type: number; data: Buffer }>;
  body: () => Buffer;
  ended: boolean;
  close: () => void;
}
function open(path: string, token: string | null = phone.token, port = http.port): Promise<Client> {
  return new Promise((resolve, reject) => {
    const req: ClientRequest = request(
      { host: "127.0.0.1", port, path, rejectUnauthorized: false, agent: false, headers: token ? { Authorization: `Bearer ${token}` } : {} },
      (res) => {
        let pending = Buffer.alloc(0);
        const chunks: Buffer[] = [];
        const client: Client = {
          status: res.statusCode!, headers: res.headers, records: [], body: () => Buffer.concat(chunks), ended: false,
          close: () => req.destroy(),
        };
        res.on("data", (c: Buffer) => {
          if (res.statusCode !== 200) return void chunks.push(c);
          pending = Buffer.concat([pending, c]);
          while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32BE(1)) {
            const length = pending.readUInt32BE(1);
            client.records.push({ type: pending[0], data: Buffer.from(pending.subarray(5, 5 + length)) });
            pending = pending.subarray(5 + length);
          }
        });
        res.on("error", () => (client.ended = true));
        res.on("close", () => (client.ended = true));
        res.on("end", () => (client.ended = true));
        if (res.statusCode === 200) resolve(client);
        else res.on("end", () => resolve(client));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
const frames = (c: Client) => c.records.filter((r) => r.type === 1).map((r) => r.data);
const endOf = (c: Client) => {
  const r = c.records.find((x) => x.type === 3);
  return r ? (JSON.parse(r.data.toString("utf8")) as StreamEnd) : undefined;
};
const error = (c: Client) => JSON.parse(c.body().toString("utf8")) as StreamEnd;
const post = (body: unknown, path = "/v1/screen/action", token = phone.token) =>
  new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port: http.port, path, method: "POST", rejectUnauthorized: false, agent: false, headers: { Authorization: `Bearer ${token}` } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });

// Varias acciones seguidas: vigilar la pantalla entre una y otra.
{
  const batch = (body: unknown, token?: string) => post(body, "/v1/screen/batch", token);
  assert.equal((await batch({ step: "settle" }, "falso")).status, 401);
  await setScreenEnabled(ctx.paths, false);
  assert.deepEqual([(await batch({ step: "settle" })).status, asked.length], [403, 0]);
  await setScreenEnabled(ctx.paths, true);
  for (const bad of [{}, { step: "otro" }, { step: "begin" }, { step: "begin", points: [[1, "2"]] }, { step: "begin", points: Array(25).fill([1, 1]) },
    { step: "probe", min: 1, quiet: 1, max: 99_999 }, { step: "probe", point: [-1, 2], min: 1, quiet: 1, max: 1 }]) {
    assert.equal((await batch(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(asked.length, 0, "lo no válido no llega a la pantalla");

  // Los puntos van en píxeles de la captura; el portátil los pasa a los reales.
  size = "2732 1536";
  assert.equal((await post({ name: "left_click", input: { coordinate: [100, 50] } })).status, 200);
  assert.deepEqual((await batch({ step: "begin", points: [[100, 50], [683, 384]] })).body, { front: "7", windows: ["7", "7"] });
  assert.deepEqual(asked.at(-1), { cmd: "mark", points: [[200, 100], [1366, 768]] });
  assert.deepEqual((await batch({ step: "probe", point: [100, 50], min: 120, quiet: 60, max: 800 })).body, { front: "7", screen: 0.02, under: "9", target: 0.1 });
  assert.deepEqual(asked.at(-1), { cmd: "probe", min: 120, quiet: 60, max: 800, x: 200, y: 100, rx: 120, ry: 28 });
  assert.deepEqual((await batch({ step: "probe", min: 40, quiet: 0, max: 40 })).body, { front: "7", screen: 0.02 });
  size = "1366 768";
  const settled = (await batch({ step: "settle" })).body;
  assert.deepEqual([settled.image.width, settled.unchanged, settled.still], [1366, true, undefined]);
  assert.deepEqual(asked.at(-1), { cmd: "settle", min: 250, quiet: 150, max: 2500, react: 600 });

  // Rápida y suelta: guarda antes cómo estaba. Dentro de un lote o sin «fast», no.
  const marks = () => asked.filter((r) => r.cmd === "mark").length;
  const before = marks();
  await post({ name: "key", input: { text: "Tab" } });
  await post({ name: "key", input: { text: "Tab" }, fast: true });
  assert.equal(marks(), before);
  await post({ name: "key", input: { text: "Tab" }, fast: true, mark: true });
  assert.equal(marks(), before + 1);

  // Sin python3 se puede seguir, pero sin vigilancia.
  watching = false;
  assert.deepEqual((await batch({ step: "begin", points: [] })).body, {});
  assert.equal((await batch({ step: "settle" })).body.image.width, 1366);
  watching = true;

  // El PC con este portátil y con uno anterior.
  const sent: any[] = [];
  const remote = (batches: boolean) => new RemoteComputer({
    hostName: "portátil", describeLocal: (n) => n,
    client: {
      screenInfo: async () => (await screen.info().then((i) => (batches ? i : { ...i, batch: undefined }))),
      screenBatch: async (req: any) => (sent.push(req), screen.batch(req)),
      screenAction: async (req: any) => (sent.push(req), screen.action(req.name, req.input, req)),
    } as never,
  });
  const signal = new AbortController().signal;
  const now = remote(true);
  assert.deepEqual(await now.beginBatch([[10, 10]], signal), { front: "7", under: ["7"] });
  assert.deepEqual(await now.probe([10, 10], { min: 1, quiet: 1, max: 1 }, signal), { front: "7", screen: 0.02, under: "9", target: 0.1 });
  assert.equal((await now.afterInput(signal)).unchanged, true);
  await now.execute("key", { text: "Tab" }, { noPause: true, batched: true });
  assert.deepEqual([sent.at(-1).fast, sent.at(-1).mark], [true, false]);
  watching = false;
  await assert.rejects(now.probe(undefined, { min: 1, quiet: 1, max: 1 }, signal), /no pudo comprobar/);
  watching = true;
  sent.length = 0;
  const old = remote(false);
  assert.equal(await old.beginBatch([[10, 10]], signal), undefined);
  await old.execute("key", { text: "Tab" }, { noPause: true });
  assert.equal((await old.afterInput(signal)).width, 1366);
  assert.deepEqual(sent.map((r) => [r.name, r.fast]), [["key", undefined], ["screenshot", undefined]], "a uno anterior no se le pide nada nuevo");
  commands.length = 0;
  ok("varias acciones seguidas en el portátil: permisos, puntos, vigilancia y compatibilidad");
}

// Comprobaciones antes de la cabecera.
assert.equal((await open("/v1/screen/stream", null)).status, 401);
assert.equal((await open("/v1/screen/stream", "falso")).status, 401);
assert.equal((await open("/v1/screen/stream?fps=0")).status, 400);
await setScreenEnabled(ctx.paths, false);
const off = await open("/v1/screen/stream");
assert.deepEqual([off.status, error(off).error], [403, "screen_disabled"]);
assert.equal(procs.length, 0);
await setScreenEnabled(ctx.paths, true);
ok("sin token, mal pedido o pantalla desactivada: no arranca ffmpeg");

// Un espectador.
const a = await open("/v1/screen/stream");
assert.equal(a.status, 200);
assert.equal(a.headers["content-type"], "application/x-lemo-mjpeg");
assert.deepEqual([a.headers["x-lemo-width"], a.headers["x-lemo-height"], a.headers["x-lemo-fps"]], ["1366", "768", "5"]);
assert.ok(commands.includes("xset dpms force on"), "despierta la pantalla");
await until("primer fotograma", () => frames(a).length === 1);
procs[0].stdout.write(jpeg(1));
await until("latido", () => a.records.some((r) => r.type === 2));
assert.equal(frames(a).length, 1, "un fotograma idéntico no se reenvía");
procs[0].stdout.write(jpeg(2).subarray(0, 7));
procs[0].stdout.write(jpeg(2).subarray(7));
await until("segundo fotograma", () => frames(a).length === 2);
assert.deepEqual(frames(a)[1], jpeg(2));
ok("cabeceras, fotogramas sin repetidos y latidos");

// Las acciones van en paralelo y con la misma geometría.
commands.length = 0;
const click = await post({ name: "left_click", input: { coordinate: [100, 50] } });
assert.deepEqual([click.status, click.body], [200, { text: "OK" }]);
assert.ok(commands.includes("xdotool mousemove 100 50"), commands.join("|"));
assert.ok(!commands.some((c) => c.startsWith("scrot") || c.startsWith("ffmpeg")), "sin capturas");
ok("un toque durante el stream responde sin capturar");

// Segundo equipo: comparte; el mismo equipo otra vez: sustituye.
const b = await open("/v1/screen/stream?fps=9", tablet.token);
assert.equal(b.headers["x-lemo-fps"], "5", "comparte el ffmpeg que ya había");
await until("fotograma al entrar", () => frames(b).length === 1);
assert.deepEqual(frames(b)[0], jpeg(2), "el último, al momento");
const again = await open("/v1/screen/stream");
await until("la anterior se cierra", () => a.ended);
assert.equal(endOf(a)?.error, "replaced");
assert.equal(procs.length, 1);
b.close();
await sleep(80);
assert.equal(procs[0].killed, undefined, "queda uno mirando");
again.close();
await until("ffmpeg muerto al irse todos", () => procs[0].killed === "SIGKILL");
assert.equal(running(), 0);
ok("un solo ffmpeg compartido, muerto al cerrar la última conexión");

// Pedidas a la vez: un solo ffmpeg.
const both = await Promise.all([open("/v1/screen/stream"), open("/v1/screen/stream", tablet.token)]);
assert.equal(procs.length, 2);
assert.equal(running(), 1);
both.forEach((c) => c.close());
await until("muerto", () => running() === 0);
// Se va antes del primer fotograma.
onSpawn = (p) => void setTimeout(() => p.stdout.write(jpeg(1)), 150);
const early = request({ host: "127.0.0.1", port: http.port, path: "/v1/screen/stream", rejectUnauthorized: false, agent: false, headers: { Authorization: `Bearer ${phone.token}` } });
early.on("error", () => undefined);
early.end();
await until("arranca", () => running() === 1);
early.destroy();
await until("se suelta", () => running() === 0);
onSpawn = (p) => void setImmediate(() => p.stdout.write(jpeg(1)));
ok("dos a la vez comparten y quien se va antes de empezar no deja nada");

// Desactivar a mitad.
let c = await open("/v1/screen/stream");
await setScreenEnabled(ctx.paths, false);
await until("corte por desactivación", () => c.ended);
assert.equal(endOf(c)?.error, "screen_disabled");
await until("muerto", () => running() === 0);
await setScreenEnabled(ctx.paths, true);
ok("desactivar la pantalla corta el stream y mata ffmpeg");

// Revocar el equipo a mitad (como «lemo-host revoke», desde otro almacén).
const revoked = createDevice("Robado");
await devices.add(revoked.device);
c = await open("/v1/screen/stream", revoked.token);
const stays = await open("/v1/screen/stream", tablet.token);
await new DeviceStore(ctx.paths).remove(revoked.device.id);
await until("corte por revocación", () => c.ended);
assert.equal(endOf(c)?.error, "no_autorizado");
procs.at(-1)!.stdout.write(jpeg(8));
await until("el otro sigue", () => frames(stays).some((f) => f.equals(jpeg(8))));
assert.equal(frames(c).some((f) => f.equals(jpeg(8))), false);
assert.equal((await open("/v1/screen/stream", revoked.token)).status, 401);
stays.close();
await until("muerto", () => running() === 0);
ok("revocar un equipo lo corta solo a él");

// ffmpeg muere a mitad y cambio de tamaño de la pantalla.
c = await open("/v1/screen/stream");
procs.at(-1)!.emit("close", 1);
await until("aviso de corte", () => c.ended);
assert.equal(endOf(c)?.error, "screen_unavailable");
c = await open("/v1/screen/stream");
commands.length = 0;
size = "1920 1080";
await until("cambio de tamaño", () => c.ended);
assert.equal(endOf(c)?.error, "screen_resized");
c = await open("/v1/screen/stream");
assert.deepEqual([c.headers["x-lemo-width"], c.headers["x-lemo-height"]], ["1366", "768"]);
assert.match(procs.at(-1)!.args.join(" "), /-video_size 1920x1080 .*scale=1366:768/);
c.close();
size = "1366 768";
await until("muerto", () => running() === 0);
ok("si ffmpeg cae o cambia el tamaño, avisa y cierra");

// Sin primer fotograma a tiempo.
onSpawn = () => undefined;
c = await open("/v1/screen/stream");
assert.deepEqual([c.status, error(c).error], [409, "screen_unavailable"]);
assert.equal(running(), 0);
ok("si ffmpeg no produce nada, error claro y se mata");

// ffmpeg sin «-fps_mode» (anterior a 5.1).
const before = procs.length;
onSpawn = (p) =>
  void setImmediate(() => {
    if (!p.args.includes("-fps_mode")) return void p.stdout.write(jpeg(1));
    p.stderr.write("Unrecognized option 'fps_mode'.\n");
    setImmediate(() => p.emit("close", 1));
  });
c = await open("/v1/screen/stream");
assert.equal(c.status, 200);
assert.equal(procs.length, before + 2);
assert.ok(procs.at(-1)!.args.includes("-vsync"));
c.close();
await until("cerrado", () => procs.at(-1)!.killed !== undefined);
onSpawn = (p) => void setImmediate(() => p.stdout.write(jpeg(1)));
ok("con un ffmpeg viejo usa -vsync");

// El host se apaga.
c = await open("/v1/screen/stream");
streams.dispose();
await until("corte al apagar", () => c.ended);
assert.equal(procs.at(-1)!.killed, "SIGKILL");
assert.equal((await open("/v1/screen/stream")).status, 409);
await new Promise<void>((resolve) => http.server.close(() => resolve()));
ok("al apagar el host se cierra todo y no vuelve a arrancar");

// Sin ffmpeg instalado.
streams = new ScreenStreamer(screen, { spawn: (args, env) => spawn("lemo-ffmpeg-que-no-existe", args, { env, stdio: ["ignore", "pipe", "pipe"] }) });
http = await serve(streams);
c = await open("/v1/screen/stream");
assert.equal(c.status, 409);
assert.match(error(c).message, /ffmpeg/);
http.server.close();
ok("host sin ffmpeg: 409 con el motivo");

// ---------- Contrapresión ----------
class SlowSink implements StreamSink {
  writes: Buffer[] = [];
  blocked = true;
  destroyed = false;
  private drain: (() => void) | undefined;
  write(chunk: Buffer): boolean {
    this.writes.push(chunk);
    return !this.blocked;
  }
  once(_event: "drain", listener: () => void): void {
    this.drain = listener;
  }
  release(): void {
    const d = this.drain;
    this.drain = undefined;
    d?.();
  }
  end(): void {}
  destroy(): void {
    this.destroyed = true;
  }
}
{
  const slow = new ScreenStreamer(screen, { ...options, timings: { ...options.timings, viewerStallMs: 200 } });
  const lease = await slow.open(5);
  const sink = new SlowSink();
  const close = lease.start("lento", sink, () => null);
  const p = procs.at(-1)!;
  for (let i = 2; i < 200; i++) p.stdout.write(jpeg(i % 200, 20_000));
  await sleep(50);
  assert.equal(sink.writes.length, 2, "una cabecera y un fotograma en vuelo: el resto no se acumula");
  sink.release();
  assert.equal(sink.writes.length, 4);
  assert.deepEqual(sink.writes[3], jpeg(199 % 200, 20_000), "y el siguiente es el último");
  await until("un equipo que no lee se corta", () => sink.destroyed);
  close();
  await until("muerto", () => running() === 0);
  slow.dispose();
}
ok("contrapresión: se pierden fotogramas, no crece la memoria");

// ---------- ffmpeg de verdad ----------
if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
  ok("(sin ffmpeg en este equipo: se salta la prueba real)");
} else {
  const count = async (source: string, seconds: number) => {
    let child: ReturnType<typeof spawn> | undefined;
    const real = new ScreenStreamer(screen, {
      // Todo igual que en el host salvo la entrada: una fuente sintética en lugar de la pantalla.
      spawn: (args) => {
        const from = args.indexOf("x11grab") - 1;
        const to = args.indexOf("-i") + 2;
        const made = [...args.slice(0, from), "-re", "-f", "lavfi", "-i", source, ...args.slice(to)];
        const c = spawn("ffmpeg", made, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        child = c;
        return c;
      },
    });
    const lease = await real.open(5);
    let got = 0;
    let bytes = 0;
    let header: Buffer | undefined;
    const close = lease.start("real", {
      write: (chunk) => {
        if (chunk.length === 5) header = chunk;
        else {
          assert.equal(header?.[0], 1);
          assert.deepEqual([chunk[0], chunk[1], chunk.at(-2), chunk.at(-1)], [0xff, 0xd8, 0xff, 0xd9]);
          got++;
          bytes += chunk.length;
        }
        return true;
      },
      once: () => undefined,
      end: () => undefined,
      destroy: () => undefined,
    }, () => null);
    await sleep(seconds * 1000);
    close();
    await until("ffmpeg real muerto", () => child!.exitCode !== null || child!.signalCode !== null);
    return { got, bytes: got ? Math.round(bytes / got) : 0 };
  };
  const moving = await count("testsrc2=size=1366x768:rate=5", 4);
  const still = await count("color=c=gray:size=1366x768:rate=5", 6);
  // Margen amplio: el equipo de pruebas puede estar cargado.
  assert.ok(moving.got >= 5, `con movimiento llegan seguidos (${moving.got} en 4 s)`);
  // La fuente fija solo deja pasar uno cada 2 s, y por ser idéntico no se reenvía.
  assert.equal(still.got, 1, `pantalla quieta: ${still.got} fotogramas en 6 s`);
  ok(`ffmpeg real: ${moving.got} fotogramas en 4 s con movimiento (~${moving.bytes} bytes), ${still.got} en 6 s quieta`);
}

loud();
assert.ok(!logs.some((l) => l.includes("coordinate") || l.includes(phone.token)), "sin datos sensibles en el registro");
console.log("\nTodo correcto.");
process.exit(0);
