// La misma conversación seguida en el PC y en el portátil antes de sincronizar: no se pierde ningún
// mensaje de ninguno. Con los dos almacenes reales, la sincronización real y un proveedor falso.
// Las ejecuta scripts/test-sync-merge.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Brain } from "../src/host/brain/brain";
import { initHost } from "../src/host/setup";
import { HostStorage } from "../src/host/storage";
import { syncCollection, type LocalCollection, type RemoteCollection } from "../src/main/host/sync";
import { SessionRecorder } from "../src/main/sessions/recorder";
import { SessionStore } from "../src/main/sessions/store";
import { mergeSessions, mergeTurns } from "../src/shared/merge-sessions";
import { DEFAULT_SETTINGS, type Session, type SessionTurn } from "../src/shared/types";

assert.ok(process.env.LEMO_HOST_HOME?.includes("lemo-test-sync-merge-"), "ejecútalo con scripts/test-sync-merge.mjs");

const T = Date.now() - 1_000_000;
const u = (text: string, at: number): SessionTurn => ({ role: "user", text, at: T + at });
const a = (text: string, at: number): SessionTurn => ({ role: "assistant", text, at: T + at });
const texts = (s: { messages: SessionTurn[] } | undefined) => s?.messages.map((m) => m.text).join(" ");
const make = (id: string, messages: SessionTurn[], more: Partial<Session> = {}): Session => ({
  id, title: "Charla", createdAt: T, updatedAt: messages.at(-1)!.at, messageCount: messages.length,
  provider: "custom", model: "fake", messages, ...more,
});
const base = [u("q0", 0), a("r0", 1)];

// ---------- La unión, sola ----------
{
  const join = (x: SessionTurn[], y: SessionTurn[]) => mergeTurns(x, y).map((t) => t.text).join(" ");
  const pc = [...base, u("pc1", 100), a("Rpc1", 200)];
  const movil = [...base, u("mv1", 150), a("Rmv1", 160)];
  assert.equal(join(pc, movil), "q0 r0 pc1 Rpc1 mv1 Rmv1", "cada respuesta sigue a su pregunta");
  assert.equal(join(movil, pc), join(pc, movil), "da igual quién junte");
  assert.equal(join(mergeTurns(pc, movil), pc), join(pc, movil), "repetirlo no duplica");
  assert.equal(join(base, pc), "q0 r0 pc1 Rpc1");
  assert.equal(join(pc, base), "q0 r0 pc1 Rpc1");
  // La respuesta a la última pregunta común no se separa de ella, aunque llegue más tarde.
  assert.equal(join([u("q0", 0), a("r0", 500)], [u("q0", 0), u("mv1", 100), a("Rmv1", 110)]), "q0 r0 mv1 Rmv1");
  // Con los relojes desajustados las fechas no van en orden: lo ya guardado no se recoloca.
  const torcido = [u("q0", 900), a("r0", 901), u("q1", 100), a("r1", 101)];
  assert.equal(join([...torcido, u("pc1", 950)], [...torcido, u("mv1", 120)]), "q0 r0 q1 r1 mv1 pc1");
  // Dos mensajes iguales escritos a la vez en el mismo equipo son dos.
  assert.equal(join([...base, u("ok", 5), u("ok", 5)], [...base, u("mv1", 9)]), "q0 r0 ok ok mv1");
  assert.equal(join([...base, u("pc1", 9)], [...base, u("mv1", 9)]), "q0 r0 pc1 mv1", "a la misma hora siguen siendo dos");
  assert.equal(join([u("corregido", 0), a("r0", 1), u("pc1", 9)], [...base, u("mv1", 5)]), "corregido r0 mv1 pc1", "una corrección no duplica");
  const usage = (input: number) => [{ provider: "custom" as const, model: "fake", cache: 0, input, output: 1 }];
  const both = mergeSessions(make("x", pc, { tokenUsage: usage(900) }), make("x", movil, { tokenUsage: usage(100), updatedAt: T + 999 }));
  assert.equal(both.tokenUsage![0].input, 900, "el gasto apuntado no baja");
  assert.equal(both.messageCount, 6);
  assert.ok(both.updatedAt > T + 999, "la unión gana a las dos versiones");
  const same = make("x", pc);
  assert.equal(mergeSessions(same, make("x", base)).updatedAt, same.updatedAt, "sin nada nuevo no cambia la fecha");
  console.log("ok: la unión conserva todo, en orden y sin repetir");
}

// ---------- Los dos almacenes ----------
const ctx = await initHost(process.env.LEMO_HOST_HOME!);
const storage = await HostStorage.open(ctx.paths, ctx.key);
const col = storage.sessions;
const pc = new SessionStore();
await pc.load();
const local: LocalCollection<Session> = {
  index: () => pc.index(),
  get: (id) => pc.get(id),
  applyRemote: (r) => pc.applyRemote(r),
  applyRemoteDelete: (id, at) => pc.applyRemoteDelete(id, at),
};
let calls = 0;
const remote: RemoteCollection<Session> = {
  index: () => col.index(Date.now()),
  get: (id) => { calls++; return structuredClone(col.get(id)); },
  put: async (r) => { calls++; return col.put(structuredClone(r), r.id); },
  del: async (id, at) => (await col.remove(id, at)).applied,
};
const sync = () => syncCollection(local, remote);
/** Sincroniza hasta que no haya nada que mover; debe bastar con dos pasadas. */
async function settle(id: string) {
  await sync();
  await sync();
  calls = 0;
  await sync();
  assert.equal(calls, 0, "ya no queda nada por sincronizar");
  assert.equal(texts(pc.get(id)), texts(col.get(id)), "los dos equipos tienen lo mismo");
  return texts(pc.get(id));
}

for (const [name, pcAt, hostAt] of [["el PC", 200, 100], ["el portátil", 100, 200]] as const) {
  const id = "choque-" + pcAt;
  await pc.save(make(id, base));
  await sync();
  await pc.save(make(id, [...base, u("PC", pcAt), a("Rpc", pcAt + 1)]));
  await col.put(make(id, [...base, u("MOVIL", hostAt), a("Rmovil", hostAt + 1)]), id);
  assert.equal(await settle(id), pcAt < hostAt ? "q0 r0 PC Rpc MOVIL Rmovil" : "q0 r0 MOVIL Rmovil PC Rpc");
  console.log(`ok: escriben los dos y el último es ${name}: se conserva todo`);
}

// Varias rondas, con el reloj del portátil atrasado una hora.
{
  const id = "rondas";
  await pc.save(make(id, base));
  await sync();
  for (let i = 0; i < 4; i++) {
    const mine = pc.get(id)!;
    await pc.save({ ...mine, messages: [...mine.messages, u("pc" + i, 1000 * (i + 1))], messageCount: mine.messageCount + 1, updatedAt: Math.max(mine.updatedAt + 1, T + 1000 * (i + 1)) });
    const theirs = structuredClone(col.get(id)!);
    await col.put({ ...theirs, messages: [...theirs.messages, u("mv" + i, i - 3_600_000)], messageCount: theirs.messages.length + 1, updatedAt: theirs.updatedAt + 1 }, id);
    await settle(id);
  }
  const all = texts(pc.get(id))!.split(" ");
  assert.equal(all.length, 10);
  assert.equal(new Set(all).size, 10, "ninguno perdido ni repetido");
  console.log("ok: cuatro choques seguidos con los relojes desajustados");
}

// Los dos con la misma fecha exacta: la sincronización no ve diferencia, pero nadie pierde lo suyo y el
// siguiente mensaje los junta.
{
  const id = "empate";
  await pc.save(make(id, base));
  await sync();
  await pc.save(make(id, [...base, u("PC", 100)]));
  await col.put(make(id, [...base, u("MOVIL", 100)]), id);
  await sync();
  const mine = pc.get(id)!;
  assert.equal(texts(mine), "q0 r0 PC");
  assert.equal(texts(col.get(id)), "q0 r0 MOVIL");
  await pc.save({ ...mine, messages: [...mine.messages, a("Rpc", 101)], messageCount: 4, updatedAt: T + 101 });
  assert.deepEqual((await settle(id))!.split(" ").sort(), ["MOVIL", "PC", "Rpc", "q0", "r0"]);
  console.log("ok: con la misma fecha exacta, se juntan con el siguiente mensaje");
}

// Un borrado sigue borrando: juntar no resucita conversaciones.
{
  await pc.save(make("borrada", base));
  await sync();
  await pc.remove("borrada");
  await sync();
  assert.equal(col.get("borrada"), undefined);
  assert.equal(pc.get("borrada"), undefined);
  console.log("ok: lo borrado sigue borrado");
}

// ---------- Conversación abierta en el PC mientras llega lo del móvil ----------
{
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = "custom";
  settings.saveHistory = true;
  const id = "abierta";
  await pc.save(make(id, base));
  await sync();
  const rec = new SessionRecorder(pc, () => settings);
  rec.open(id);
  rec.onUserMessage("PC1");
  rec.onAssistantEvent({ type: "message_done", text: "Rpc1" });
  await pc.flush();
  await col.put(make(id, [...base, u("MOVIL", 500), a("Rmovil", 501)]), id);
  await sync();
  rec.onUserMessage("PC2");
  rec.onAssistantEvent({ type: "message_done", text: "Rpc2" });
  await pc.flush();
  assert.equal(await settle(id), "q0 r0 MOVIL Rmovil PC1 Rpc1 PC2 Rpc2");
  console.log("ok: con la conversación abierta en el PC tampoco se pierde nada");

  // El resumen del PC sigue valiendo si lo resumido no cambió.
  const long = [...base, u("q1", 10), a("r1", 11)];
  await pc.save(make("resumida", long), { v: 1, summary: "Resumen", through: 2, retained: [u("q0", 0)] });
  await sync();
  await pc.save(make("resumida", [...long, u("PC", 600)]), { v: 1, summary: "Resumen", through: 2, retained: [u("q0", 0)] });
  await col.put(make("resumida", [...long, u("MOVIL", 700)]), "resumida");
  await settle("resumida");
  assert.equal(pc.checkpoint("resumida")?.summary, "Resumen");
  console.log("ok: el resumen se conserva si lo resumido no cambió");
}

// ---------- El portátil contestando ----------
const bodies: string[] = [];
const provider = createServer((req, res) => {
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    bodies.push(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: "Listo." }, null], [{}, "stop"]])
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const brain = new Brain({
  paths: ctx.paths, storage, hostName: "prueba", port: 1, certPem: ctx.tls.cert,
  fingerprint256: ctx.fingerprint, internalToken: "interno", key: ctx.key, log: () => undefined,
});
await (brain as any).config.update((d: any) => {
  d.selection = { provider: "custom", model: "fake", vision: false, levels: [], effort: "auto" };
  d.profiles.custom = d.selection;
  d.connections.custom = { provider: "custom", apiKey: "k", baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1` };
  d.settings = { memory: false, webSearch: false, requireApproval: false };
});
const ask = async (text: string, sessionId?: string) => {
  const r = await brain.send({ text, sessionId });
  const end = Date.now() + 15_000;
  while ((brain as any).running.size) {
    assert.ok(Date.now() < end, "el portátil no terminó");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return r.sessionId;
};
{
  // El PC lleva el reloj una hora adelantado: el portátil también tiene que poder guardar lo suyo.
  const id = "adelantado";
  await pc.save(make(id, [...base, { role: "user", text: "FUTURO", at: Date.now() + 3_600_000 }], { model: "el-del-pc" }));
  await sync();
  await ask("DESDE-MOVIL", id);
  assert.equal(await settle(id), "q0 r0 FUTURO DESDE-MOVIL Listo.");
  assert.equal(pc.get(id)!.model, "fake", "y consta el modelo que contestó el último");
  console.log("ok: con el reloj del PC adelantado, el portátil guarda lo suyo");

  // El móvil sigue un chat que el portátil tiene abierto y en el que mientras tanto se escribió desde el PC.
  const chat = await ask("MOVIL-UNO");
  await sync();
  const mine = pc.get(chat)!;
  await pc.save({ ...mine, messages: [...mine.messages, { role: "user", text: "DATO-DEL-PC", at: Date.now() }], messageCount: mine.messageCount + 1, updatedAt: Date.now() + 1 });
  await sync();
  await ask("MOVIL-DOS", chat);
  assert.match(bodies.at(-1)!, /DATO-DEL-PC/, "Lemo ve en el móvil lo que se escribió desde el PC");
  assert.match(bodies.at(-1)!, /MOVIL-UNO/);
  assert.equal(await settle(chat), "MOVIL-UNO Listo. DATO-DEL-PC MOVIL-DOS Listo.");
  console.log("ok: al seguir en el móvil, Lemo ve lo escrito en el PC");
}

brain.dispose();
provider.closeAllConnections();
provider.close();
console.log("\nTodo correcto.");
process.exit(0);
