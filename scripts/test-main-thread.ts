// Conversación principal: el mismo hilo en el PC y en el portátil (y, a través de este, en el móvil). Con los
// dos almacenes, los motores y la sincronización reales y un proveedor falso.
// Las ejecuta scripts/test-main-thread.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Brain } from "../src/host/brain/brain";
import { searchSessions } from "../src/host/search";
import { initHost } from "../src/host/setup";
import { HostStorage, MAX_SESSIONS as HOST_MAX } from "../src/host/storage";
import { syncCollection, type LocalCollection, type RemoteCollection } from "../src/main/host/sync";
import { AssistantRouter } from "../src/main/providers/router";
import type { EngineDeps } from "../src/main/providers/types";
import { SessionRecorder } from "../src/main/sessions/recorder";
import { MAX_SESSIONS as PC_MAX, SessionStore } from "../src/main/sessions/store";
import { searchHistory } from "../src/main/context/history";
import { dayLabel, dayOf, fullDay, isSegment, longDay, MAIN_ID, segmentId } from "../src/shared/main-thread";
import { DEFAULT_SETTINGS, runsAtHome, type AssistantEvent, type Session, type SessionTurn } from "../src/shared/types";

assert.ok(process.env.LEMO_HOST_HOME?.includes("lemo-test-main-thread-"), "ejecútalo con scripts/test-main-thread.mjs");

// ---------- Reloj ----------
const realNow = Date.now;
const noon = new Date(realNow());
noon.setHours(12, 0, 0, 0);
let shift = noon.getTime() - realNow();
Date.now = () => realNow() + shift;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const today = () => dayOf(Date.now());

// ---------- Proveedor falso ----------
type Msg = { role: string; content: unknown };
const requests: Msg[][] = [];
const plain = (m: Msg) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
let reply = (_: Msg[]) => "Hecho.";
const provider = createServer((req, res) => {
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages: Msg[]; stream?: boolean };
    requests.push(body.messages);
    const text = reply(body.messages);
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: "fake", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: text }, null], [{}, "stop"]] as const)
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
/** Lo que se le mandó al modelo en la última petición, sin las instrucciones. */
const clean = (messages: Msg[]) => messages.filter((m) => m.role !== "system").map((m) => plain(m).replace(/\n\n<estado_[\s\S]*$/, ""));
const sent = () => clean(requests.at(-1)!);
const all = () => sent().join("\n");

// ---------- Portátil ----------
const ctx = await initHost(process.env.LEMO_HOST_HOME!);
let storage = await HostStorage.open(ctx.paths, ctx.key);
const startBrain = () => new Brain({
  paths: ctx.paths, storage, hostName: "prueba", port: 1, certPem: ctx.tls.cert,
  fingerprint256: ctx.fingerprint, internalToken: "interno", key: ctx.key, log: () => undefined,
});
let brain = startBrain();
const configure = (patch: (d: any) => void) => (brain as any).config.update(patch);
await configure((d) => {
  d.selection = { provider: "custom", model: "fake", vision: false, levels: [], effort: "auto" };
  d.profiles.custom = d.selection;
  d.connections.custom = { provider: "custom", apiKey: "k", baseUrl };
  d.settings = { memory: false, webSearch: false, requireApproval: false };
});
async function until(what: string, ok: () => boolean) {
  const end = realNow() + 15_000;
  while (!ok()) {
    if (realNow() > end) assert.fail(`no llegó a tiempo: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const idle = () => until("termina el portátil", () => (brain as any).running.size === 0);
async function phone(text: string) {
  assert.equal((await brain.send({ sessionId: MAIN_ID, text })).sessionId, MAIN_ID);
  await idle();
}

// ---------- PC ----------
const store = new SessionStore();
await store.load();
const settings = structuredClone(DEFAULT_SETTINGS);
settings.provider = "custom";
settings.providers.custom = { model: "fake", vision: false, baseUrl };
settings.memory = settings.webSearch = false;
settings.saveHistory = true;
const recorder = new SessionRecorder(store, () => settings);
const events: AssistantEvent[] = [];
const router = new AssistantRouter({
  getSettings: () => settings,
  getCredentials: async () => ({ apiKey: "k" }),
  computer: { reset: async () => {}, promptSection: () => "" },
  hands: { isEnabled: () => false },
  memory: { list: () => [] },
  emit: (e: AssistantEvent) => { events.push(e); recorder.onAssistantEvent(e); },
  getSummary: () => recorder.summary(),
  saveCheckpoint: (s: string, p?: SessionTurn[]) => recorder.saveCheckpoint(s, p),
  history: () => recorder.history(),
} as unknown as EngineDeps, {
  getTranscript: () => recorder.modelTurns(), sessionId: () => recorder.currentId, turnCount: () => recorder.turnCount(),
  seeded: () => recorder.seeded(), news: () => recorder.news(), longThread: () => recorder.currentId === MAIN_ID,
});
store.onSegment((id, removed) => {
  if (!removed) return;
  recorder.forgetSegment(id);
  router.resume();
  router.forgetParked(MAIN_ID);
});
async function openMain() {
  await store.flush();
  const s = recorder.openThread();
  router.resume();
  return s;
}
async function desk(text: string) {
  recorder.onUserMessage(text);
  await router.send(recorder.outgoing(text));
  await store.flush();
}

// ---------- Sincronización ----------
const local: LocalCollection<Session> = {
  index: () => store.index(), get: (id) => store.get(id),
  applyRemote: (r) => store.applyRemote(r), applyRemoteDelete: (id, at) => store.applyRemoteDelete(id, at),
};
let moved = 0;
const remote: RemoteCollection<Session> = {
  index: () => storage.sessions.index(Date.now()),
  get: (id) => structuredClone(storage.sessions.get(id)),
  put: async (r) => { moved += JSON.stringify(r).length; return storage.sessions.put(structuredClone(r), r.id); },
  del: async (id, at) => (await storage.sessions.remove(id, at)).applied,
};
const sync = async () => { await store.flush(); await syncCollection(local, remote); };
const said = (s: { messages: SessionTurn[] } | undefined) => (s?.messages ?? []).filter((m) => m.role === "user").map((m) => m.text);

// ---------- Fechas ----------
{
  const at = (h: number, m = 0) => new Date(2026, 11, 24, h, m).getTime();
  assert.equal(dayOf(at(3, 59)), "20261223", "antes de las 4:00 aún es el día anterior");
  assert.equal(dayOf(at(4)), "20261224");
  assert.equal(dayLabel("20261223", at(9)), "Ayer");
  assert.equal(dayLabel("20261224", at(9)), "Hoy");
  assert.match(longDay("20251224", at(9)), /2025/, "de otro año, con el año");
  assert.ok(isSegment(segmentId("20261224", store.writer())) && isSegment(segmentId("20261224", "host")));
  assert.ok(!isSegment(MAIN_ID) && !isSegment("principal-20261224-pc-2") && !isSegment("mgx1-abc123"));
  assert.equal(store.writer(), store.writer(), "el nombre de este PC no cambia");
  console.log("ok: días, etiquetas y nombres de los tramos");
}

// ---------- El mismo hilo en los dos equipos ----------
await openMain();
await desk("La placa va en el salón");
assert.equal(recorder.currentId, MAIN_ID);
assert.deepEqual(store.segments().map((s) => ({ ...s })), [{ id: segmentId(today(), store.writer()), count: 2 }]);
assert.ok(sent()[0].startsWith(`[${fullDay(today())}]\n`), "el primer mensaje del día lleva la fecha");
await sync();

await phone("¿Dónde va la placa?");
assert.match(all(), /desde el PC\]\\?n?\s*La placa va en el salón/, "el portátil sabe lo que se dijo en el PC, y que fue allí");
assert.equal(sent().at(-1), "¿Dónde va la placa?", "solo el primero del día lleva fecha");
const before = requests.length;
await sync();
await desk("Perfecto, gracias");
assert.equal(requests.length, before + 1);
{
  const old = clean(requests[0]);
  assert.deepEqual(sent().slice(0, old.length), old, "lo anterior no cambia: la caché del proveedor sigue valiendo");
  assert.match(all(), /desde el móvil\]\n¿Dónde va la placa\?/, "el PC se entera de lo del móvil sin reabrir el chat");
  assert.equal(all().split("¿Dónde va la placa?").length, 2, "una sola vez");
  const roles = requests.at(-1)!.filter((m) => m.role !== "system").map((m) => m.role);
  assert.ok(roles.every((r, i) => r === (i % 2 ? "assistant" : "user")), "se alternan");
}
await desk("Otra cosa");
assert.equal(all().split("¿Dónde va la placa?").length, 2, "tampoco se repite después");
assert.deepEqual(said(recorder.threadView()), ["La placa va en el salón", "¿Dónde va la placa?", "Perfecto, gracias", "Otra cosa"]);
await sync();
assert.deepEqual(said(brain.threadSession()), said(recorder.threadView()), "los dos equipos muestran lo mismo");
console.log("ok: el PC y el móvil siguen el mismo hilo");

// Los dos a la vez, sin sincronizar.
await Promise.all([desk("Desde el PC a la vez"), phone("Desde el móvil a la vez")]);
await sync();
await sync();
assert.equal(said(recorder.threadView()).length, 6);
assert.deepEqual(said(brain.threadSession()), said(recorder.threadView()));
await phone("Sigue");
assert.match(all(), /Desde el PC a la vez/);
console.log("ok: si se escribe en los dos a la vez no se pierde nada");

// ---------- Lo que ven las apps ----------
{
  await store.save({ id: "aparte-1", title: "Un tema", createdAt: Date.now(), updatedAt: Date.now(), messageCount: 1, provider: "custom", model: "fake", messages: [{ role: "user", text: "tema aparte", at: Date.now() }] });
  await sync();
  const { items } = brain.sessions();
  assert.deepEqual(items.map((s) => s.id).sort(), ["aparte-1", MAIN_ID], "un solo elemento, sin tramos");
  const main = items.find((s) => s.id === MAIN_ID)!;
  assert.equal(main.title, "Lemo");
  assert.equal(main.messageCount, brain.threadSession()!.messages.length);
  assert.ok(brain.sessions({ limit: 1 }).next, "también por páginas");
  const found = searchSessions(brain.searchable(), "salon");
  assert.deepEqual(found.map((r) => [r.id, r.title]), [[MAIN_ID, "Lemo"]]);
  assert.equal(searchSessions(brain.searchable(), "tema").length, 1);
  await assert.rejects(storage.sessions.put({ ...main, preview: undefined }, MAIN_ID), /no permitidos|por días/);
  // Una app anterior con un tramo guardado escribe en el hilo, no en el tramo.
  assert.equal((await brain.send({ sessionId: segmentId(today(), store.writer()), text: "desde una app antigua" })).sessionId, MAIN_ID);
  await idle();
  console.log("ok: en la lista, la búsqueda y las apps anteriores es una sola conversación");
}

// ---------- Cambio de día y conversaciones aparte ----------
{
  const day = today();
  shift += DAY;
  assert.notEqual(today(), day);
  await sync();
  await desk("Buenos días");
  assert.ok(sent().at(-1)!.startsWith(`[${fullDay(today())}]\n`), "con el motor en marcha, el día nuevo también lleva fecha");
  assert.ok(all().includes("La placa va en el salón"), "sigue el contexto de ayer");
  assert.equal(store.segments().filter((s) => s.id.endsWith(store.writer())).length, 2);
  const requestsBefore = requests.length;
  router.reset("Nueva conversación.");
  assert.equal(recorder.currentId, null);
  await desk("Un tema distinto");
  assert.ok(!all().includes("La placa"), "una aparte no ve el hilo");
  assert.ok(!isSegment(recorder.currentId!));
  const view = await openMain();
  assert.equal(view.messages.at(-2)!.text, "Buenos días");
  await desk("Ya he vuelto");
  assert.equal(requests.length, requestsBefore + 2);
  const old = clean(requests[requestsBefore - 1]);
  assert.deepEqual(sent().slice(0, old.length), old, "al volver pronto se retoma el motor, sin releer");
  console.log("ok: cambio de día, e ir y volver de una conversación aparte");
}

// ---------- Resumen guardado ----------
{
  await sync();
  const conv = () => (brain as any).conversations.get(MAIN_ID);
  await phone("Antes de resumir");
  // El motor resume lo anterior a la petición en curso y sigue: lo mismo que hace al llegar al tope.
  reply = (messages) => {
    if (plain(messages.at(-1)!).includes("Pregunta larga")) (brain as any).main.thread.saveCheckpoint("RESUMEN-GUARDADO", [{ role: "user", text: "Conservado", at: Date.now() }]);
    return "Hecho.";
  };
  await phone("Pregunta larga");
  reply = () => "Hecho.";
  await until("se guarda", () => { try { return readFileSync(join(ctx.paths.home, "principal.json")).length > 0; } catch { return false; } });
  assert.ok(!readFileSync(join(ctx.paths.home, "principal.json"), "utf8").includes("RESUMEN"), "cifrado");
  await new Promise((r) => setTimeout(r, 50));
  brain.dispose();
  storage = await HostStorage.open(ctx.paths, ctx.key);
  brain = startBrain();
  assert.equal(conv(), undefined);
  await phone("Tras reiniciar");
  assert.match(requests.at(-1)!.map(plain).join("\n"), /RESUMEN-GUARDADO/);
  assert.ok(!all().includes("La placa va en el salón"), "lo resumido no se relee");
  assert.ok(all().includes("Conservado") && all().includes("Pregunta larga"), "lo posterior, literal");
  assert.equal(all().split("Pregunta larga").length, 2);
  assert.match(JSON.stringify(searchHistory(() => (brain as any).main.thread.history(), { query: "salón" })), /salón/, "y se puede buscar");
  // El PC tiene su propio resumen y no le afecta.
  await desk("En el PC sigue entero");
  assert.ok(all().includes("La placa va en el salón"));
  console.log("ok: tras reiniciar el portátil sigue desde el resumen, sin releerlo todo");
}

// ---------- Tope propio y resumen al volver ----------
{
  const { rememberWindow } = await import("../src/main/context/window");
  rememberWindow("custom", "fake", 1_000_000);
  reply = (messages) => (plain(messages[0]).length < 3000 ? "RESUMEN-DEL-PC" : "Hecho.");
  const big = "relleno ".repeat(1000);
  let n = 0;
  while (recorder.summary() === undefined && n < 80) await desk(`Mensaje ${n++} ${big}`);
  const size = requests.at(-2)!.map(plain).join("").length;
  assert.ok(recorder.summary(), "se resume aunque la ventana sea de un millón");
  assert.ok(size < 128_000 * 5, `tope propio (${size} letras)`);
  const context = () => requests.at(-1)!.map(plain).join("");
  assert.ok(!context().includes("La placa va en el salón") && context().includes(recorder.summary()!.slice(0, 14)));
  // Hasta algo más de la mitad del tope: seguido no se resume; tras una hora, sí.
  const saved = recorder.summary();
  let m = 0;
  while (context().length < 128_000 * 0.62 * 3 && m < 80) await desk(`Más ${m++} ${big}`);
  const calls = requests.length;
  await desk("Seguido");
  assert.equal(requests.length, calls + 1, "seguido no se resume");
  shift += 61 * 60_000;
  await desk("Al volver");
  assert.equal(requests.length, calls + 3, `tras más de una hora se resume antes (${context().length} letras)`);
  assert.ok(saved);
  reply = () => "Hecho.";
  // Y se conserva al reiniciar el PC.
  await store.flush();
  const again = new SessionRecorder(store, () => settings);
  again.openThread();
  assert.equal(again.summary(), recorder.summary());
  console.log("ok: tope de 128.000 y resumen al volver tras una hora");
}

// ---------- Días anteriores ----------
{
  const seen: SessionTurn[] = [];
  let page = recorder.threadPage();
  seen.unshift(...page.messages);
  while (page.older) {
    page = recorder.threadPage(page.older);
    seen.unshift(...page.messages);
  }
  const total = store.segments().reduce((n, s) => n + s.count, 0);
  assert.equal(seen.length, total, "al subir sale todo, una vez");
  assert.equal(seen[0].text, "La placa va en el salón");
  assert.equal(recorder.history().length, total);
  const back = [...recorder.history().backwards(total)];
  assert.deepEqual(back.reverse(), seen, "buscar recorre lo mismo");
  assert.deepEqual([...recorder.history().backwards(5)].reverse(), seen.slice(0, 5));
}

// ---------- Borrar un día ----------
{
  await sync();
  const first = dayOf(noon.getTime());
  await brain.threadDelete(undefined, first);
  assert.ok(!said(brain.threadSession()).includes("La placa va en el salón"));
  await phone("¿Qué recuerdas?");
  assert.ok(!requests.at(-1)!.map(plain).join("\n").match(/La placa va|RESUMEN-GUARDADO/), "ni los mensajes ni el resumen que los contaba");
  await sync();
  assert.ok(store.segments().every((s) => !s.id.includes(first)), "se borra también en el PC");
  assert.equal(recorder.summary(), undefined, "y su resumen se rehace");
  await desk("¿Y tú?");
  assert.ok(!all().includes("La placa va en el salón"));
  await sync();
  assert.ok(!said(brain.threadSession()).includes("La placa va en el salón"), "no vuelve");
  console.log("ok: borrar un día lo quita de los dos equipos, del resumen y de lo que recuerda el motor");
}

// ---------- Del modelo de casa a la nube ----------
{
  assert.ok(runsAtHome("custom", baseUrl) && runsAtHome("ollama", "") && runsAtHome("custom", "http://192.168.1.20:8080"));
  assert.ok(!runsAtHome("custom", "https://api.example.com/v1") && !runsAtHome("openai", "http://localhost/v1") && !runsAtHome("custom", "http://172.40.0.1/v1"));
  const asked: any[] = [];
  const feed = (brain as any).events.subscribe(undefined, undefined, (e: any) => { if (["approval_request", "notice"].includes(e.event.type)) asked.push(e); });
  const cloud = brain as any;
  cloud.leavesHome = () => true;
  const n = requests.length;
  await brain.send({ sessionId: MAIN_ID, text: "a la nube" });
  await until("pregunta", () => asked.length === 1);
  assert.equal(asked[0].sessionId, MAIN_ID);
  assert.equal(requests.length, n, "no manda nada antes de la respuesta");
  brain.approve(asked[0].event.id, false);
  await idle();
  assert.equal(requests.length, n);
  assert.ok(!said(brain.threadSession()).includes("a la nube"), "sin permiso no se manda ni se apunta");
  await brain.send({ sessionId: MAIN_ID, text: "ahora sí" });
  await until("pregunta otra vez", () => asked.filter((e) => e.event.type === "approval_request").length === 2);
  brain.approve(asked.at(-1).event.id, true);
  await until("contesta", () => requests.length === n + 1);
  await idle();
  delete cloud.leavesHome;
  feed.close?.();
  assert.ok(said(brain.threadSession()).includes("ahora sí"));
  console.log("ok: pregunta antes de llevar el hilo a la nube");
}

// ---------- Sin historial ----------
{
  const count = store.segments().reduce((n, s) => n + s.count, 0);
  settings.saveHistory = false;
  await desk("Esto no se guarda");
  router.reset("Nueva conversación.");
  const view = await openMain();
  assert.ok(said(view).includes("Esto no se guarda"), "dura lo que Lemo esté abierto");
  assert.equal(store.segments().reduce((n, s) => n + s.count, 0), count);
  recorder.forgetAll();
  assert.ok(!said(await openMain()).includes("Esto no se guarda"));
  settings.saveHistory = true;
  console.log("ok: con el historial apagado no queda nada");
}

// ---------- Un año, y el límite de 200 ----------
{
  await sync();
  const start = Date.now() - 365 * DAY;
  for (let d = 0; d < 364; d++) {
    const at = start + d * DAY;
    for (const writer of [store.writer(), "host"]) {
      const messages: SessionTurn[] = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `${writer} ${d}.${i} ` + "x".repeat(300), at: at + i * 60_000 }));
      const s: Session = { id: segmentId(dayOf(at), writer), title: "Principal", createdAt: at, updatedAt: at + HOUR, messageCount: 20, provider: "custom", model: "fake", messages };
      await store.applyRemote(s);
      await storage.sessions.put(structuredClone(s), s.id);
    }
  }
  for (let i = 0; i < 230; i++) {
    const at = Date.now() - i * 1000;
    const s: Session = { id: `normal-${i}`, title: "n", createdAt: at, updatedAt: at, messageCount: 1, provider: "custom", model: "fake", messages: [{ role: "user", text: "n", at }] };
    await store.save(s);
    await storage.sessions.put(structuredClone(s), s.id);
  }
  const normal = (ids: string[]) => ids.filter((id) => !isSegment(id)).length;
  assert.equal(normal(store.ids()), PC_MAX);
  assert.equal(normal(storage.sessions.index(Date.now()).flatMap((e) => ("updatedAt" in e ? [e.id] : []))), HOST_MAX);
  assert.ok(store.segments().length >= 728, "los tramos no cuentan para el límite ni se borran");
  assert.equal((await HostStorage.open(ctx.paths, ctx.key)).sessions.count(), storage.sessions.count(), "tampoco al reiniciar");
  const time = async (what: string, f: () => unknown, max: number) => {
    const t = performance.now();
    await f();
    const ms = performance.now() - t;
    assert.ok(ms < max, `${what}: ${ms.toFixed(0)} ms`);
    return `${what} ${ms.toFixed(0)} ms`;
  };
  await sync();
  moved = 0;
  const times = [
    await time("abrir en el PC", () => openMain(), 500),
    await time("lista del PC", () => store.list(), 500),
    await time("abrir en el portátil", () => brain.threadSession(), 500),
  ];
  shift += DAY; // un día sin el texto de relleno de antes
  await desk("Un mensaje tras un año");
  const chars = all().length;
  assert.ok(chars < 300_000, `sin resumen, solo los últimos días (${chars} letras)`);
  await sync();
  assert.ok(moved < 100_000, `solo viaja el tramo de hoy (${moved} letras)`);
  console.log(`ok: un año a 40 mensajes al día (${times.join(", ")}; se sincronizan ${(moved / 1000).toFixed(1)} KB por mensaje)`);
}

brain.dispose();
provider.closeAllConnections();
provider.close();
console.log("\nTodo correcto.");
process.exit(0);
