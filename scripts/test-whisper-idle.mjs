import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: {
    contents: `export * from "./src/renderer/stt/whisper";
      export { CallController } from "./src/renderer/call";
      export { SttHolder } from "./src/renderer/dictation";`,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, globalName: "api",
});
const timers = new Map();
let worker, request, sequence = 0;
class FakeWorker {
  constructor() { worker = this; }
  postMessage(message) { request = message; }
  terminate() { this.closed = true; }
  complete() {
    this.onmessage({ data: { type: "result", id: request.id, op: "load" } });
  }
}
const context = {
  window: {
    setTimeout(fn, ms) { timers.set(++sequence, { fn, ms }); return sequence; },
    clearTimeout(id) { timers.delete(id); },
  },
  Worker: FakeWorker,
};
runInNewContext(bundle.outputFiles[0].text, context);
const { prepareWhisper, CallController, SttHolder } = context.api;
function expire() {
  assert.equal(timers.size, 1);
  const [{ fn, ms }] = timers.values();
  assert.equal(ms, 180000);
  timers.clear();
  fn();
  assert.ok(worker.closed);
}
const settings = () => ({ sttEngine: "whisper", whisperModel: "small" });
const holder = new SttHolder();
async function prepare() {
  const ready = holder.ready(settings(), () => {});
  // Antes de abrir el Worker, Whisper pregunta si hay motor nativo (varios turnos de promesas).
  await new Promise((done) => setImmediate(done));
  assert.equal(timers.size, 0);
  worker.complete();
  await ready;
}
await prepare();
const first = worker;
const originalTimer = sequence;
await prepare();
assert.equal(worker, first);
assert.ok(!timers.has(originalTimer));
// El permiso puede tardar más que el plazo. Al denegarlo se debe rearmar la espera.
let deny;
context.DOMException = DOMException;
context.navigator = { mediaDevices: {
  getUserMedia: () => new Promise((_, reject) => { deny = reject; }),
} };
const listening = holder.get(settings()).listenOnce({});
assert.equal(timers.size, 0);
deny(new DOMException("denied", "NotAllowedError"));
await assert.rejects(listening, { code: "microphone" });
expire();
await prepare();
assert.notEqual(worker, first);
const call = new CallController({
  settings, setCharacter() {},
  ui: new Proxy({}, { get: () => () => {} }),
  holder: { ready: async () => ({ listenOnce: async () => "hola", abort() {} }) },
});
await call.start();
assert.equal(timers.size, 0);
assert.ok(!worker.closed);
call.hangUp();
expire();
const pending = prepareWhisper("small");
await new Promise((done) => setImmediate(done));
holder.dispose();
assert.ok(!worker.closed);
worker.complete();
await pending;
expire();
console.log("Whisper: espera, reutilización, micrófono, recarga, llamada y carga pendiente OK");
