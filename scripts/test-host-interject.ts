// Escribirle a Lemo Host mientras trabaja: el mensaje se encola en la conversación en curso en lugar
// de responder 409. Con un proveedor falso que no contesta hasta que se le deja.
// Las ejecuta scripts/test-host-interject.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Brain } from "../src/host/brain/brain";
import { initHost } from "../src/host/setup";
import { HostStorage } from "../src/host/storage";
import { AGENT_MAX_CONCURRENT } from "../src/shared/host-protocol";

assert.ok(process.env.LEMO_HOST_HOME?.includes("lemo-test-host-interject-"), "ejecútalo con scripts/test-host-interject.mjs");

const bodies: string[] = [];
const held: ServerResponse[] = [];
let release = false;
/** La próxima respuesta a la conversación reparte trabajo entre subagentes. */
let split = false;
function answer(res: ServerResponse) {
  const send = (delta: unknown, finish: string | null) =>
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  send({ role: "assistant", content: "Listo." }, null);
  send({}, "stop");
  res.end("data: [DONE]\n\n");
}
const provider = createServer((req, res) => {
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    bodies.push(Buffer.concat(chunks).toString("utf8"));
    if (split && !bodies.at(-1)!.includes("Eres un subagente de Lemo")) {
      split = false;
      const tasks = ["Notas", "Fotos"].map((title) => ({ title, instructions: "Mira " + title, changes: title === "Fotos" }));
      const call = { index: 0, id: "s1", type: "function", function: { name: "subagents", arguments: JSON.stringify({ tasks }) } };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [delta, finish_reason] of [[{ tool_calls: [call] }, null], [{}, "tool_calls"]])
        res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      return void res.end("data: [DONE]\n\n");
    }
    if (release) answer(res);
    else held.push(res);
  });
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;

const ctx = await initHost(process.env.LEMO_HOST_HOME!);
const storage = await HostStorage.open(ctx.paths, ctx.key);
const brain = new Brain({
  paths: ctx.paths, storage, hostName: "prueba", port: 1, certPem: ctx.tls.cert,
  fingerprint256: ctx.fingerprint, internalToken: "interno", key: ctx.key, log: () => undefined,
});
await (brain as any).config.update((d: any) => {
  d.selection = { provider: "custom", model: "fake", vision: false, levels: [], effort: "auto" };
  d.profiles.custom = d.selection;
  d.connections.custom = { provider: "custom", apiKey: "k", baseUrl };
  d.settings = { memory: false, webSearch: false, requireApproval: false };
});

async function until(what: string, ok: () => boolean) {
  const end = Date.now() + 15_000;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`no llegó a tiempo: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const started: string[] = [];
for (let i = 0; i < AGENT_MAX_CONCURRENT; i++) started.push((await brain.send({ text: `tarea ${i}` })).sessionId);
const first = started[0];
await until("el proveedor recibe las peticiones", () => held.length === AGENT_MAX_CONCURRENT);

await assert.rejects(brain.send({ text: "otra conversación" }), (e: any) => e.status === 409 && e.code === "busy");
const queued = await brain.send({ sessionId: first, text: "mejor en azul", voiceCall: true, clientId: "c1" });
assert.deepEqual(queued, { sessionId: first, queued: true });
console.log("ok: a la que trabaja se le puede escribir, aun con todos los huecos ocupados");

release = true;
held.splice(0).forEach(answer);
await until("lee lo encolado", () => bodies.some((b) => b.includes("mejor en azul")));
await until("termina", () => (brain as any).running.size === 0);
assert.ok((await brain.send({ sessionId: first, text: "gracias" })).queued === undefined, "ya libre, es un turno normal");
await until("termina", () => (brain as any).running.size === 0);
console.log("ok: lo lee en su siguiente paso y después todo sigue normal");

// Subagentes en el portátil: la tarjeta para quien la pinte y dos notas para el móvil.
const events: any[] = [];
const feed = (brain as any).events.subscribe(undefined, undefined, (e: any) => events.push(e.event));
const before = bodies.length;
split = true;
await brain.send({ sessionId: first, text: "mira mis notas y fotos" });
await until("termina", () => (brain as any).running.size === 0);
assert.equal(bodies.slice(before).filter((b) => b.includes("Eres un subagente de Lemo")).length, 2);
assert.ok(events.filter((e) => e.type === "subagents").length >= 3);
assert.deepEqual(events.filter((e) => e.type === "notice").map((e) => e.text), [
  "Reparto el trabajo entre 2 subagentes: Notas · Fotos", "Subagentes: Notas (terminado) · Fotos (terminado)"]);
assert.equal(events.filter((e) => e.type === "message_done").length, 1);
assert.match(bodies.at(-1)!, /Informes de 2 subagentes/);
feed.close?.();
console.log("ok: subagentes en el portátil, con notas para el móvil");

brain.dispose();
provider.closeAllConnections();
provider.close();
console.log("\nTodo correcto.");
process.exit(0);
