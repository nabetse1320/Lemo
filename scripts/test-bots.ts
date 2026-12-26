// Bots: su ficha, su conversación sin fin, su diario, su memoria y su modelo, en el PC y en el portátil. Con los almacenes,
// los motores, el servidor y la sincronización reales y un proveedor falso. Las ejecuta scripts/test-bots.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Brain } from "../src/host/brain/brain";
import { DeviceStore } from "../src/host/pairing";
import { startServer } from "../src/host/server";
import { initHost } from "../src/host/setup";
import { HostStorage } from "../src/host/storage";
import { TaskScheduler } from "../src/host/tasks/scheduler";
import { Bots, saveBot, type BotStore } from "../src/main/bots";
import { historyTool, searchHistory } from "../src/main/context/history";
import { HostClient } from "../src/main/host/client";
import { HostManager } from "../src/main/host/manager";
import { autoMemories } from "../src/main/memory/auto";
import { MemoryStore } from "../src/main/memory/store";
import { memoryPromptSection } from "../src/main/memory/tool";
import { forgetOwn, memoryFor } from "../src/main/memory/view";
import { AssistantRouter } from "../src/main/providers/router";
import type { EngineDeps } from "../src/main/providers/types";
import { SessionRecorder } from "../src/main/sessions/recorder";
import { SessionStore } from "../src/main/sessions/store";
import { remoteTasks } from "../src/main/tasks/remote";
import { HostTasks } from "../src/main/tasks/tasks";
import { BOT_COLORS, botPrompt, freeFace, MAX_BOTS, readBot, readBotDraft, settingsFor, withFaces, type Bot } from "../src/shared/bots";
import { diaryOf, readDiaryEntry } from "../src/shared/diary";
import { dayOf, MAIN_ID, segmentOf, threadOf } from "../src/shared/main-thread";
import { writeNotice } from "../src/shared/notices";
import { DEFAULT_SETTINGS, type AssistantEvent, type SessionTurn } from "../src/shared/types";

assert.ok(process.env.LEMO_HOST_HOME?.includes("lemo-test-bots-"), "ejecútalo con scripts/test-bots.mjs");

const realNow = Date.now;
const noon = new Date(realNow());
noon.setHours(12, 0, 0, 0);
let shift = noon.getTime() - realNow();
Date.now = () => realNow() + shift;
const DAY = 24 * 3_600_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, ok: () => boolean) {
  const end = realNow() + 8_000;
  while (!ok()) {
    if (realNow() > end) assert.fail(`no llegó a tiempo: ${what}`);
    await wait(5);
  }
}

// ---------- Ficha ----------
{
  const draft = readBotDraft({ name: "  Mis [facturas]\n ", instructions: " Lleva mis facturas. ", color: "#ABCDEF", provider: "custom", model: " m ", vision: false, effort: "high", otra: 1 });
  assert.deepEqual(draft, { name: "Mis facturas", instructions: "Lleva mis facturas.", color: "#abcdef", provider: "custom", model: "m", vision: false, effort: "high" });
  assert.throws(() => readBotDraft({ name: " ", instructions: "x" }), /nombre/);
  assert.throws(() => readBotDraft({ name: "x", instructions: "" }), /trabajo/);
  assert.throws(() => readBotDraft({ name: "x", instructions: "y".repeat(6001) }), /largas/);
  assert.throws(() => readBotDraft({ name: "x", instructions: "y", provider: "nadie" }), /proveedor/);
  const bot: Bot = { id: "bot-abc123", ...draft, createdAt: 1, updatedAt: 2 };
  assert.deepEqual(readBot({ ...bot, campoNuevo: true }), bot, "lo de una versión posterior no la invalida");
  assert.equal(readBot({ ...bot, id: "bot-ABC" }), undefined);
  assert.equal(readBot(bot, "bot-zzz999"), undefined);

  const s = structuredClone(DEFAULT_SETTINGS);
  s.providers.custom = { model: "guardado", vision: true, baseUrl: "http://x/v1", reasoningEfforts: ["low"], reasoningEffort: "low" };
  s.autoModel = true;
  const own = settingsFor(s, bot);
  assert.equal(own.provider, "custom");
  assert.deepEqual(own.providers.custom, { model: "m", vision: false, baseUrl: "http://x/v1", reasoningEffort: "high" });
  assert.equal(own.autoModel, false, "con un modelo propio no se reparte el trabajo entre otros");
  assert.equal(s.providers.custom.model, "guardado", "sin tocar los de Lemo");
  const same = settingsFor(s, { ...bot, provider: undefined, model: undefined, effort: undefined });
  assert.deepEqual(same, s, "sin modelo propio trabaja igual que Lemo");
  assert.equal(settingsFor(s, undefined), s);

  assert.deepEqual(segmentOf("bot-abc123-20261225-host"), { thread: "bot-abc123", day: "20261225", writer: "host" });
  assert.equal(threadOf("bot-abc123-20261225-pc12ab"), "bot-abc123");
  assert.equal(threadOf("principal-20261225-host"), MAIN_ID);
  assert.equal(threadOf("encargo-abc"), undefined);
  assert.deepEqual(diaryOf("bot-abc123-20261225"), { thread: "bot-abc123", day: "20261225" });
  assert.deepEqual(diaryOf("20261225"), { thread: MAIN_ID, day: "20261225" });
  assert.equal(diaryOf("bot-abc123-2026"), undefined);
  console.log("ok: ficha, ajustes propios e ids");
}

// ---------- Proveedor falso ----------
type Msg = { role: string; content: unknown };
interface Asked { model: string; messages: Msg[]; system: string; user: string; tools: Array<{ name: string; parameters: any }> }
type Answer = string | { name: string; args: object };
const requests: Asked[] = [];
const plain = (m: Msg | undefined) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content) ?? "");
let answer: (r: Asked) => Answer | Promise<Answer> = () => "Hecho.";
let diary = () => '{"diario":["Se apuntó algo."]}';
const provider = createServer((req, res) => {
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", async () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const messages = body.messages as Msg[];
    const asked: Asked = {
      model: body.model, messages, system: plain(messages[0]), user: plain(messages.filter((m) => m.role === "user").at(-1)),
      tools: (body.tools ?? []).map((t: any) => t.function),
    };
    requests.push(asked);
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: asked.system.startsWith("Escribes el diario") ? diary() : "{}" }, finish_reason: "stop" }] }));
    }
    const out = await answer(asked);
    const delta = typeof out === "string" ? { role: "assistant", content: out }
      : { role: "assistant", tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name: out.name, arguments: JSON.stringify(out.args) } }] };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [d, finish_reason] of [[delta, null], [{}, typeof out === "string" ? "stop" : "tool_calls"]] as const)
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta: d, finish_reason }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
const chats = () => requests.filter((r) => r.tools.length > 0);
const last = () => chats().at(-1)!;
const diaries = () => requests.filter((r) => r.system.startsWith("Escribes el diario"));
const seen = (r: Asked) => r.messages.map(plain).join("\n");
const afterTool = (r: Asked) => r.messages.at(-1)!.role === "tool";

// ---------- Portátil ----------
const ctx = await initHost(process.env.LEMO_HOST_HOME!);
let storage = await HostStorage.open(ctx.paths, ctx.key);
const events: Array<{ sessionId: string; event: any }> = [];
const startBrain = () => {
  const b = new Brain({
    paths: ctx.paths, storage, hostName: "prueba", port: 1, certPem: ctx.tls.cert,
    fingerprint256: ctx.fingerprint, internalToken: "interno", key: ctx.key, log: () => undefined,
  });
  b.events.subscribe(undefined, undefined, (env) => events.push(env as any));
  return b;
};
let brain = startBrain();
await (brain as any).config.update((d: any) => {
  d.selection = { provider: "custom", model: "fake", vision: false, levels: [], effort: "auto" };
  d.profiles.custom = d.selection;
  d.connections.custom = { provider: "custom", apiKey: "k", baseUrl };
  d.settings = { memory: true, webSearch: false, requireApproval: false };
});
async function phone(sessionId: string | undefined, text: string): Promise<string> {
  const out = await brain.send({ sessionId, text });
  await until("termina el portátil", () => (brain as any).running.size === 0);
  return out.sessionId;
}
async function restart() {
  brain.dispose();
  storage = await HostStorage.open(ctx.paths, ctx.key);
  brain = startBrain();
}
const memories = () => storage.memories.index(Date.now()).flatMap((e) => (storage.memories.get(e.id) as any)?.text ?? []);

// ---------- Crear y hablar ----------
let fin: Bot;
let eng: Bot;
{
  fin = await brain.saveBot({ name: "Finanzas", instructions: "Llevas mis FACTURAS.", color: BOT_COLORS[1] });
  eng = await brain.saveBot({ name: "Inglés", instructions: "Me enseñas INGLÉS.", model: "se ignora sin proveedor" });
  assert.equal(eng.model, undefined);
  await assert.rejects(brain.saveBot({ name: "finanzas", instructions: "x" }), /Ya tienes un bot/);
  await assert.rejects(brain.saveBot({ id: "bot-nadie1", name: "x", instructions: "x" }), /ya no existe/);
  assert.equal(events.filter((e) => e.event.type === "bots_changed").length, 2);
  assert.deepEqual(brain.bots().items.map((i) => [i.bot.name, i.session.messageCount]).sort(), [["Finanzas", 0], ["Inglés", 0]]);

  await phone(MAIN_ID, "Hola, Lemo");
  assert.doesNotMatch(last().system, /Tu trabajo aquí/);
  assert.equal(await phone(fin.id, "La factura 7 es de 300 €"), fin.id);
  const sys = last().system;
  assert.match(sys, /## Tu trabajo aquí: Finanzas[\s\S]*Llevas mis FACTURAS\./);
  assert.ok(sys.indexOf("Tu trabajo aquí") < sys.indexOf("Lo que guardes sin project es solo tuyo"), "su trabajo, antes que los recuerdos");
  assert.doesNotMatch(seen(last()), /Hola, Lemo/, "no ve la principal");
  assert.deepEqual(Object.keys(last().tools.find((t) => t.name === "search_history")!.parameters.properties).sort(), ["before", "from", "query", "to"], "ni busca fuera de su hilo");
  assert.ok(last().tools.some((t) => t.name === "bots") && last().tools.some((t) => t.name === "background_task"));
  await phone(eng.id, "Hello");
  assert.doesNotMatch(seen(last()), /factura 7/, "ni los demás bots");
  assert.match(last().system, /## Los demás[\s\S]*- Lemo: [\s\S]*- Finanzas: Llevas mis FACTURAS\./, "de los demás solo sabe para qué están");
  await phone(MAIN_ID, "¿Qué tal?");
  assert.doesNotMatch(seen(last()), /factura 7/, "ni la principal lo suyo");
  assert.ok(last().tools.some((t) => t.name === "background_task"));
  assert.ok("other_conversations" in last().tools.find((t) => t.name === "search_history")!.parameters.properties);

  // Se guarda por días y sale como una sola, en su propia lista.
  const ids = storage.sessions.index(Date.now()).map((e) => e.id);
  assert.ok(ids.includes(`${fin.id}-${dayOf(Date.now())}-host`));
  assert.equal(storage.sessions.get(`${fin.id}-${dayOf(Date.now())}-host`)!.title.split(" · ")[0], "Finanzas");
  assert.deepEqual(brain.sessions().items.map((i) => i.id), [MAIN_ID], "en la de conversaciones no");
  const [first, second] = brain.bots().items;
  assert.deepEqual([first.bot.id, second.bot.id], [eng.id, fin.id], "el último con el que se habló, primero");
  assert.equal(second.session.messageCount, 2);
  assert.equal((second.session as any).preview, "Hecho.");
  assert.equal(brain.threadSession(fin.id)!.messages.length, 2);
  const updated = events.filter((e) => e.sessionId === fin.id && e.event.type === "session_updated").at(-1)!;
  assert.deepEqual([updated.event.session.id, updated.event.session.title], [fin.id, "Finanzas"]);
  assert.deepEqual([...brain.searchable()].map((s) => s.title).sort(), ["Finanzas", "Inglés", "Lemo"]);
  assert.deepEqual([...(brain as any).otherSessions()], []);

  // Un aviso de otra versión puede traer el id de un día.
  assert.equal(await phone(`${fin.id}-${dayOf(Date.now())}-host`, "Y la 8, de 50 €"), fin.id);
  assert.match(seen(last()), /factura 7[\s\S]*la 8/);

  // Al reiniciar sigue donde estaba.
  await restart();
  await phone(fin.id, "¿Por dónde íbamos?");
  assert.match(seen(last()), /factura 7[\s\S]*la 8[\s\S]*¿Por dónde íbamos\?/);
  await assert.rejects(brain.send({ sessionId: "bot-nadie1", text: "hola" }), /ya no existe/);
  console.log("ok: cada bot con su trabajo y su hilo, sin mezclarse con la principal ni con los demás");
}

// ---------- Editar ----------
{
  const before = fin.updatedAt;
  fin = await brain.saveBot({ id: fin.id, name: "Cuentas", instructions: "Llevas mis CUENTAS.", color: fin.color });
  assert.ok(fin.updatedAt > before);
  await phone(fin.id, "Sigue");
  assert.match(last().system, /Tu trabajo aquí: Cuentas[\s\S]*Llevas mis CUENTAS\./, "el cambio vale desde el siguiente mensaje");
  assert.doesNotMatch(last().system, /FACTURAS/);
  assert.match(seen(last()), /factura 7/, "y recuerda lo hablado");
  assert.equal(brain.threadSession(fin.id)!.title, "Cuentas");

  // Modelo propio. Si el portátil no lo tiene conectado, lo dice en vez de contestar con otro.
  fin = await brain.saveBot({ ...fin, provider: "custom", model: "otro-modelo" });
  await phone(fin.id, "Con otro modelo");
  assert.equal(last().model, "otro-modelo");
  await phone(MAIN_ID, "¿Y tú?");
  assert.equal(last().model, "fake", "el de Lemo no cambia");
  const n = requests.length;
  fin = await brain.saveBot({ ...fin, provider: "anthropic", model: "claude-opus-5-6" });
  await assert.rejects(brain.send({ sessionId: fin.id, text: "secreto" }), /Conecta el portátil a/);
  assert.equal(requests.length, n);
  fin = await brain.saveBot({ ...fin, provider: undefined, model: undefined });
  await phone(fin.id, "De vuelta");
  assert.equal(last().model, "fake");
  console.log("ok: los cambios valen desde el siguiente mensaje, y un modelo propio nunca se cambia por otro");
}

// ---------- Memoria ----------
{
  answer = (r) => (afterTool(r) ? "Apuntado." : { name: "memory", args: { action: "save", text: "Las facturas van a la carpeta FAC" } });
  await phone(fin.id, "Recuerda dónde van");
  answer = (r) => (afterTool(r) ? "Apuntado." : { name: "memory", args: { action: "save", text: "Se llama Pedro", project: "General" } });
  await phone(fin.id, "Recuerda mi nombre");
  answer = (r) => (afterTool(r) ? "Apuntado." : { name: "memory", args: { action: "save", text: "Paga con la tarjeta azul", project: "Cuentas" } });
  await phone(fin.id, "Recuerda cómo pago");
  answer = () => "Hecho.";
  assert.deepEqual(memories(), [`[${fin.id}] Las facturas van a la carpeta FAC`, "Se llama Pedro", `[${fin.id}] Paga con la tarjeta azul`]);

  await phone(undefined, "Un chat normal");
  assert.match(last().system, /Se llama Pedro/);
  assert.doesNotMatch(last().system, /carpeta FAC|tarjeta azul|bot-/);
  await restart();
  await phone(fin.id, "¿Qué sabes?");
  assert.match(last().system, /Solo tuyos, de tu trabajo aquí:\n- \[m\w+\] Las facturas van a la carpeta FAC\n- \[m\w+\] Paga con la tarjeta azul/);
  assert.match(last().system, /Se llama Pedro/);
  assert.ok(!last().system.includes(fin.id), "su id no le dice nada");
  await phone(eng.id, "And you?");
  assert.doesNotMatch(last().system, /carpeta FAC/);
  answer = (r) => (afterTool(r) ? plain(r.messages.at(-1)) : { name: "memory", args: { action: "search", query: "facturas carpeta" } });
  await phone(eng.id, "Search it");
  assert.doesNotMatch(plain(last().messages.at(-1)), /carpeta FAC/, "ni buscando");
  answer = () => "Hecho.";
  console.log("ok: lo que aprende un bot es suyo salvo que sea general, y nadie más lo ve");
}

// ---------- Proponer un bot desde el chat ----------
{
  const ask = (r: Asked): Answer => (afterTool(r) ? "Listo." : { name: "bots", args: { action: "create", name: "Viajes", instructions: "Buscas vuelos." } });
  answer = ask;
  const reply = async (allow: boolean) => {
    const sent = brain.send({ sessionId: MAIN_ID, text: "Hazme un bot de viajes" });
    await until("pide permiso", () => (brain as any).pending.size === 1);
    const [p] = [...(brain as any).pending.values()] as any[];
    assert.match(p.summary, /^Crear el bot «Viajes», con este trabajo:\nBuscas vuelos\.$/);
    brain.approve(p.id, allow);
    await sent;
    await until("termina", () => (brain as any).running.size === 0);
  };
  await reply(false);
  assert.equal(brain.bots().items.length, 2, "sin permiso no existe");
  assert.match(plain(last().messages.at(-1)), /no aceptó/);
  await reply(true);
  const made = brain.bots().items.find((i) => i.bot.name === "Viajes")!.bot;
  assert.ok(![fin.color, eng.color].includes(made.color), "con un color libre");
  assert.ok(events.some((e) => e.event.type === "notice" && /Bot «Viajes» creado/.test(e.event.text)));
  answer = (r) => (afterTool(r) ? "Listo." : { name: "bots", args: { action: "list" } });
  await phone(MAIN_ID, "¿Qué bots hay?");
  assert.match(plain(last().messages.at(-1)), /- Viajes \(cara [a-z]+\): Buscas vuelos\./);
  answer = () => "Hecho.";

  // Una tarea programada no puede crearlos.
  const { done } = await brain.startTask({ id: "t1", title: "Clima", prompt: "Mira el tiempo", enabled: true, schedule: { kind: "daily", time: "07:00" }, createdAt: 1, updatedAt: 1 } as any);
  await done;
  assert.ok(!last().tools.some((t) => t.name === "bots"));

  await brain.deleteBot(made.id);
  const store: BotStore = { list: () => Array.from({ length: MAX_BOTS }, (_, i) => ({ ...eng, id: `bot-aaaa${String(i).padStart(2, "0")}`, name: `B${i}` })), write: async () => undefined };
  await assert.rejects(saveBot(store, { name: "Uno más", instructions: "x" }), /máximo/);
  assert.equal((await new Bots(store, async () => true, () => undefined).run({ action: "create", name: "Uno más", instructions: "x" })).isError, true);
  console.log("ok: Lemo propone bots con una tarjeta, y nadie más que el usuario los crea");
}

// ---------- Su cara ----------
{
  const bot = (n: number, face?: string): Bot => ({ id: `bot-aaaa0${n}`, name: `B${n}`, color: BOT_COLORS[0], instructions: "x", createdAt: n, updatedAt: n, ...(face ? { face } : {}) });
  assert.equal(readBotDraft({ name: "A", instructions: "x", face: "gato" }).face, "gato");
  assert.equal(readBotDraft({ name: "A", instructions: "x", face: "marciano" }).face, undefined, "una cara que no existe se pasa por alto");
  const old = [1, 2, 3, 4, 5, 6].map((n) => bot(n));
  const faces = withFaces(old).map((b) => b.face);
  assert.equal(new Set(faces).size, old.length, "los de antes no repiten cara");
  assert.ok(!faces.includes("lemo"), "la de Lemo se queda para Lemo");
  assert.deepEqual(withFaces([...old].reverse()).reverse().map((b) => b.face), faces, "da igual el orden de la lista");
  const other = faces[0] === "gato" ? "oso" : "gato";
  assert.deepEqual(withFaces([bot(1, other), ...old.slice(1)]).map((b) => b.face), [other, ...faces.slice(1)], "elegir la de uno no cambia la de los demás");
  assert.ok(!faces.includes(freeFace(old)), "el nuevo, con una libre");

  const made = await brain.saveBot({ name: "Caras", instructions: "x", face: "chef" });
  assert.equal(brain.bots().items.find((i) => i.bot.id === made.id)?.bot.face, "chef");
  const { face: _face, ...draft } = made;
  assert.equal((await brain.saveBot({ ...draft, instructions: "y" }, made.id)).face, "chef", "una app que no conoce las caras no se la quita");
  await brain.deleteBot(made.id);
  console.log("ok: cada bot tiene su cara, y no cambia por la de otro");
}

// ---------- Tareas suyas ----------
const chatOf = (id: string) => brain.taskStore.find(id).sessionId!;
const makeScheduler = () => {
  const s = new TaskScheduler({ store: brain.taskStore, runner: brain, runs: brain.taskRuns, log: () => undefined });
  brain.attachScheduler(s);
  return s;
};
{
  makeScheduler();
  const schedule = { kind: "daily", time: "07:00" };
  const use = async (chat: string, args: object) => {
    answer = (r) => (afterTool(r) ? "Listo." : { name: "scheduled_tasks", args });
    await phone(chat, "Una tarea");
    answer = () => "Hecho.";
    return plain(last().messages.at(-1));
  };
  const task = (title: string) => brain.tasksList().items.find((t) => t.title === title);
  const run = async (id: string, reply: typeof answer) => {
    answer = reply;
    await brain.tasksRun(id);
    await until("termina la tarea", () => (brain as any).running.size === 0 && !brain.taskStore.find(id).running);
    answer = () => "Hecho.";
  };

  assert.match(await use(fin.id, { action: "create", title: "Repasar facturas", prompt: "Repasa las de ayer", schedule }), /La harás tú, y lo que avises quedará en tu conversación/);
  assert.equal(task("Repasar facturas")!.bot, fin.id, "la que crea un bot es suya");
  assert.match(await use(MAIN_ID, { action: "create", title: "Palabra del día", prompt: "Una palabra", schedule, bot: "ingles" }), /Palabra del día» · la hace Inglés ·/);
  assert.equal(task("Palabra del día")!.bot, eng.id, "Lemo se la encarga a uno por su nombre");
  assert.match(await use(MAIN_ID, { action: "create", title: "X", prompt: "x", schedule, bot: "Nadie" }), /No hay ningún bot que se llame así\. Hay: /);
  await use(MAIN_ID, { action: "create", title: "Clima", prompt: "Mira el tiempo", schedule });
  assert.equal(task("Clima")!.bot, undefined);

  const mine = await use(eng.id, { action: "list" });
  assert.match(mine, /Palabra del día/);
  assert.doesNotMatch(mine, /facturas|Clima/, "un bot solo ve las suyas");
  assert.match(mine, /Hay otras 2 que no son tuyas/);
  for (const args of [{ action: "delete" }, { action: "run_now" }, { action: "update", title: "Mía" }])
    assert.match(await use(eng.id, { ...args, id: task("Repasar facturas")!.id }), /No tienes ninguna tarea con ese id/);
  assert.match(await use(eng.id, { action: "create", title: "X", prompt: "x", schedule, bot: "Cuentas" }), /Aquí solo puedes programar tareas tuyas/);
  assert.match(await use(MAIN_ID, { action: "list" }), /facturas» · la hace Cuentas[\s\S]*Palabra del día» · la hace Inglés[\s\S]*Clima» · cada día/);

  // La hace él: su trabajo, su memoria y su modelo.
  const id = task("Repasar facturas")!.id;
  fin = await brain.saveBot({ ...fin, provider: "custom", model: "modelo-cuentas" });
  events.length = 0;
  await run(id, (r) => (afterTool(r) ? "Falta la 7." : { name: "notify_user", args: { title: "Facturas", text: "Falta la **7**" } }));
  const chat = chatOf(id);
  assert.match(chat, new RegExp(`^${fin.id}-tarea-[a-z0-9]{10}$`), "en una conversación aparte, que lleva su id");
  assert.equal(last().model, "modelo-cuentas");
  assert.match(last().system, /Tu trabajo aquí: Cuentas[\s\S]*Esta conversación es la de una tarea programada tuya[\s\S]*Las facturas van a la carpeta FAC/);
  assert.doesNotMatch(last().system, /Los demás|no se acaba/);
  assert.ok(!last().tools.some((t) => t.name === "bots"));
  const [note] = events.filter((e) => e.event.type === "notification");
  assert.deepEqual([note.sessionId, note.event.title, note.event.taskId], [chat, "Cuentas · Facturas", undefined]);
  await until("queda en su hilo", () => brain.threadSession(fin.id)!.messages.some((t) => t.text === `⏰ [Facturas](lemo://chat/${chat})\n\nFalta la **7**`));
  assert.ok(!brain.threadSession(MAIN_ID)!.messages.some((t) => /Falta la/.test(t.text)), "y no en la principal");
  await phone(fin.id, "¿Y bien?");
  assert.match(seen(last()), /Tarea programada «Facturas»[\s\S]*Falta la \*\*7\*\*/, "así que él lo sabe");

  // Se puede seguir ahí, y contesta él.
  assert.ok(brain.sessions().items.some((s) => s.id === chat && s.title === "⏰ Repasar facturas"));
  await phone(chat, "¿Y la 8?");
  assert.equal(last().model, "modelo-cuentas");
  assert.match(last().system, /Tu trabajo aquí: Cuentas/);
  fin = await brain.saveBot({ ...fin, instructions: "Llevas mis CUENTAS y mis RECIBOS." });
  await phone(chat, "¿Y ahora?");
  assert.match(last().system, /RECIBOS/, "con lo que se cambió en su ficha");
  assert.match(seen(last()), /¿Y la 8\?/);
  assert.ok([...brain.searchable()].some((s) => s.id === chat) && ![...(brain as any).otherSessions()].some((s: any) => s.id === chat), "el usuario la encuentra; la principal no la lee");

  // Las que solo avisan también quedan en su hilo.
  brain.notify("", "Web", "Se ha caído", task("Palabra del día")!.id);
  await until("queda en el de Inglés", () => brain.threadSession(eng.id)!.messages.some((t) => t.text === "⏰ **Web**\n\nSe ha caído"));

  // Sin su IA conectada no la hace otro.
  fin = await brain.saveBot({ ...fin, provider: "anthropic", model: "claude-opus-5-6" });
  assert.equal(brain.isConfigured(brain.taskStore.find(id)), false);
  assert.equal(brain.isConfigured(task("Clima")!), true);
  await assert.rejects(brain.tasksRun(id), /Conecta el portátil a/);
  fin = await brain.saveBot({ ...fin, provider: undefined, model: undefined });

  // Pasársela a otro empieza una conversación suya.
  assert.match(await use(MAIN_ID, { action: "update", id, bot: "Lemo" }), /Repasar facturas» · cada día/);
  assert.deepEqual([task("Repasar facturas")!.bot, task("Repasar facturas")!.sessionId], [undefined, null]);
  await run(id, () => "Nada.");
  assert.doesNotMatch(last().system, /Tu trabajo aquí/);
  assert.ok(!chatOf(id).startsWith("bot-"));
  await brain.tasksUpdate(id, { bot: fin.id });
  await assert.rejects(brain.tasksUpdate(id, { bot: "bot-nadie1" }), /no está en el portátil/);
  await assert.rejects(brain.tasksCreate({ title: "x", prompt: "x", schedule, bot: "bot-nadie1" }), /no está en el portátil/);
  await assert.rejects(brain.tasksUpdate(id, { bot: "otro" }), /no es válido/);
  await run(id, () => "Nada nuevo.");

  // Con el bot se van sus tareas y sus conversaciones, aunque esté con una.
  const temp = await brain.saveBot({ name: "Temporal", instructions: "Pruebas." });
  const t = await brain.tasksCreate({ title: "Pasajera", prompt: "x", schedule, bot: temp.id });
  await run(t.id, () => "Uno.");
  const left = chatOf(t.id);
  const n = requests.length;
  answer = async () => { await wait(150); return "TARDE"; };
  await brain.tasksRun(t.id);
  await until("está con ella", () => requests.length > n);
  await brain.deleteBot(temp.id);
  await until("se detiene", () => (brain as any).running.size === 0);
  await wait(200);
  answer = () => "Hecho.";
  assert.equal(task("Pasajera"), undefined);
  assert.equal(storage.sessions.get(left), undefined);
  assert.ok(!storage.sessions.index(Date.now()).some((e) => e.id.startsWith(temp.id) && "updatedAt" in e));
  assert.ok(!brain.threadSession(MAIN_ID)!.messages.some((m) => /Pasajera/.test(m.text)), "sin avisar de que no la hizo");
  await restart();
  makeScheduler();
  assert.equal(task("Repasar facturas")!.bot, fin.id);
  console.log("ok: cada bot tiene sus tareas, las hace con lo suyo y lo cuenta en su hilo");
}

// ---------- Rutas ----------
let server: Awaited<ReturnType<typeof startServer>>;
// El registro del servidor se guarda aparte, para comprobar que no lleva nombres ni textos.
const logs: string[] = [];
const print = console.log;
console.log = (...args: unknown[]) => void (String(args[0]).startsWith("ok:") ? print(...args) : logs.push(args.join(" ")));
async function openServer() {
  server = await startServer({ ctx, storage, devices: new DeviceStore(ctx.paths), screen: {} as never, browser: {} as never, brain, internalToken: "interno" } as any);
  return (server.address() as AddressInfo).port;
}
let port = await openServer();
const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, ca: ctx.tls.cert, rejectUnauthorized: false, headers: { Authorization: "Bearer interno" } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
{
  const list = await call("GET", "/v1/agent/bots");
  assert.deepEqual(list.json.items.map((i: any) => i.bot.name).sort(), ["Cuentas", "Inglés"]);
  const made = await call("POST", "/v1/agent/bots", { name: "Ruta", instructions: "Pruebas." });
  assert.equal(made.status, 200);
  assert.equal((await call("POST", "/v1/agent/bots", { name: "", instructions: "x" })).status, 400);
  const edited = await call("POST", "/v1/agent/bots", { ...made.json, name: "Rutas" });
  assert.deepEqual([edited.json.id, edited.json.name], [made.json.id, "Rutas"]);
  const page = await call("GET", `/v1/agent/main?thread=${fin.id}`);
  assert.ok(page.json.messages.length > 6 && page.json.updatedAt > 0);
  assert.equal((await call("GET", "/v1/agent/main")).json.messages[0].text, "Hola, Lemo", "sin decir cuál, la principal");
  assert.equal((await call("GET", "/v1/agent/main?thread=encargo-1")).status, 400);
  assert.equal((await call("GET", "/v1/agent/main?thread=bot-nadie1")).status, 404);
  assert.equal((await call("GET", `/v1/c/sessions/${fin.id}`)).json.title, "Cuentas", "la app anterior la abre como una más");
  assert.equal((await call("GET", `/v1/agent/sessions/${fin.id}/files`)).status, 200);
  assert.equal((await call("PUT", `/v1/c/sessions/${fin.id}`, { ...brain.threadSession(fin.id), id: fin.id })).status, 400, "un hilo no se guarda como una conversación");
  assert.equal((await call("PUT", "/v1/c/bots/bot-abc123", { id: "bot-abc123" })).status, 400);
  assert.equal((await call("DELETE", `/v1/agent/bots?id=${made.json.id}`)).status, 200);
  assert.equal((await call("DELETE", `/v1/agent/bots?id=${made.json.id}`)).status, 404);
  assert.ok(!logs.join("\n").includes("Rutas"), "el nombre no va al registro");
  console.log("ok: rutas para la app");
}

// ---------- PC ----------
const store = new SessionStore();
await store.load();
const memory = new MemoryStore();
await memory.load();
const settings = structuredClone(DEFAULT_SETTINGS);
settings.provider = "custom";
settings.providers.custom = { model: "fake", vision: false, baseUrl };
settings.webSearch = false;
settings.storageTarget = "host";
/** Como createDesk en main.ts. */
function desk(bot?: Bot) {
  const getSettings = () => settingsFor(settings, bot);
  const recorder = new SessionRecorder(store, getSettings, bot?.id, () => bot?.name ?? "Lemo");
  (recorder.diary as any).delay = 1;
  const seenEvents: AssistantEvent[] = [];
  const router = new AssistantRouter({
    getSettings, getCredentials: async () => ({ apiKey: "k" }),
    computer: { reset: async () => {}, promptSection: () => "" }, hands: { isEnabled: () => false },
    memory: memoryFor(memory, bot && (() => bot)),
    emit: (e: AssistantEvent) => { seenEvents.push(e); recorder.onAssistantEvent(e); },
    getSummary: () => recorder.summary(),
    saveCheckpoint: (s: string, p?: SessionTurn[]) => recorder.saveCheckpoint(s, p),
    history: () => recorder.history(),
    diary: (a?: string, b?: string) => recorder.onThread ? recorder.diary.read(a, b) : "",
    ...(bot ? { persona: () => botPrompt(bot) } : { otherSessions: () => recorder.otherSessions() }),
  } as unknown as EngineDeps, {
    getTranscript: () => recorder.modelTurns(), sessionId: () => recorder.currentId, turnCount: () => recorder.turnCount(),
    seeded: () => recorder.seeded(), news: () => recorder.news(), longThread: () => recorder.onThread,
    diary: { start: (a) => recorder.diary.start(a), cancel: () => recorder.diary.cancel() },
  });
  return {
    recorder, router, events: seenEvents,
    async open() { await store.flush(); const view = recorder.openThread(); router.resume(); return view; },
    async say(text: string) { recorder.onUserMessage(text); await router.send(recorder.outgoing(text)); await store.flush(); },
  };
}
const newManager = () => new HostManager({
  secrets: { get: () => ({ host: { address: "127.0.0.1", port, hostId: "h", hostName: "prueba", deviceId: "d", token: "interno", certPem: ctx.tls.cert, fingerprint256: ctx.fingerprint } }) } as any,
  settings: { get: () => settings } as any, sessions: store, memory, onStatus: () => undefined,
});
const manager = newManager();
async function sync(m = manager) {
  await store.flush();
  await (m as any).run();
  assert.equal(m.getStatus().state, "online", m.getStatus().message);
  await store.flush();
}
// ---------- Sus tareas, desde el PC ----------
{
  await sync();
  const client = () => new HostClient((manager as any).deps.secrets.get().host);
  const backend = remoteTasks({ isAvailable: () => true, client, sync: () => sync() });
  const schedule = { kind: "daily", time: "08:00" };
  const { id: task, sessionId: chat } = brain.tasksList().items.find((t) => t.title === "Repasar facturas")!;
  assert.ok(store.has(chat!), "su conversación llega al PC");

  // Un bot recién creado aquí llega al portátil antes que su tarea.
  const fresh = await saveBot({ list: () => store.bots.list(), write: (b) => store.bots.write(b) }, { name: "Nuevo", instructions: "x" });
  const tool = new HostTasks(backend, { self: () => fresh, bots: () => store.bots.list() });
  const made = await tool.run({ action: "create", title: "Del PC", prompt: "x", schedule });
  assert.match(made.text, /«Del PC» ·[\s\S]*La harás tú/);
  assert.equal(brain.tasksList().items.find((t) => t.title === "Del PC")!.bot, fresh.id);
  assert.equal((await backend.update(task, { bot: fresh.id })).bot, fresh.id);
  await backend.update(task, { bot: fin.id });

  // Un portátil anterior la dejaría en manos de Lemo.
  const calls: string[] = [];
  const plainTask = { id: "t", title: "Vieja", prompt: "x", schedule, notify: "auto", enabled: true } as any;
  const old = remoteTasks({
    isAvailable: () => true, sync: async () => undefined,
    client: () => ({
      listTasks: async () => ({ items: [plainTask] }) as any, createTask: async () => plainTask, runTask: async () => ({ sessionId: "" }),
      updateTask: async (_: string, patch: any) => { calls.push(patch.title); return plainTask; }, deleteTask: async (id: string) => void calls.push(`-${id}`),
    }),
  });
  await assert.rejects(old.create({ title: "Vieja", prompt: "x", schedule, bot: fin.id } as any), /Actualízalo/);
  await assert.rejects(old.update("t", { bot: fin.id }), /Actualízalo/);
  assert.deepEqual(calls, ["-t", "Vieja"], "no se queda a medias");

  // Al borrarlo se va todo, en los dos equipos.
  await brain.tasksRun(brain.tasksList().items.find((t) => t.title === "Del PC")!.id);
  await until("termina", () => (brain as any).running.size === 0);
  await sync();
  assert.ok(store.ids().some((id) => id.startsWith(`${fresh.id}-tarea-`)));
  await store.bots.remove(fresh.id);
  assert.ok(!store.ids().some((id) => id.startsWith(fresh.id)));
  await sync();
  assert.ok(!brain.tasksList().items.some((t) => t.title === "Del PC"));
  assert.ok(!storage.sessions.index(Date.now()).some((e) => e.id.startsWith(fresh.id) && "updatedAt" in e));
  console.log("ok: desde el PC también, y con un portátil anterior lo dice en vez de dejárselas a Lemo");
}

{
  const gone: string[] = [];
  store.onBots((ids) => { for (const id of ids) { gone.push(id); void forgetOwn(memory, id); } });
  await sync();
  assert.deepEqual(store.bots.list().map((b) => b.name).sort(), ["Cuentas", "Inglés"], "llegan al PC");
  assert.deepEqual(store.bots.get(fin.id), fin);
  const pc = desk(store.bots.get(fin.id));
  const view = await pc.open();
  assert.equal(view.id, fin.id);
  assert.equal(view.title, "Cuentas");
  assert.deepEqual(view.messages, brain.threadSession(fin.id)!.messages, "la misma conversación");
  await pc.say("Desde el PC: factura 9");
  assert.match(last().system, /Tu trabajo aquí: Cuentas[\s\S]*carpeta FAC/);
  assert.match(seen(last()), /factura 7/);

  // La principal del PC, a la vez y sin mezclarse.
  const home = desk();
  await home.open();
  await Promise.all([home.say("Principal del PC"), pc.say("Y la 10")]);
  assert.ok(!home.recorder.threadPage().messages.some((t) => /factura|la 10/.test(t.text)));
  assert.ok(!pc.recorder.threadPage().messages.some((t) => /Principal del PC/.test(t.text)));
  await sync();
  assert.match(brain.threadSession(fin.id)!.messages.map((t) => t.text).join("\n"), /factura 9[\s\S]*la 10/);
  await phone(fin.id, "Desde el móvil: resume");
  assert.match(seen(last()), /factura 9[\s\S]*la 10[\s\S]*resume/, "y el portátil ve lo del PC");
  assert.doesNotMatch(seen(last()), /Principal del PC/);
  await sync();
  await pc.say("¿Y lo del móvil?");
  assert.match(seen(last()), /resume[\s\S]*¿Y lo del móvil\?/);

  // En un chat normal, lo que contesta un bot le llega al modelo una vez, siga abierto o se vuelva a abrir.
  const chat = desk();
  await chat.say("Dile a @cuentas que mire la 11");
  chat.recorder.onAssistantEvent({ type: "bot_message", role: "assistant", text: writeNotice({ kind: "message", title: "Cuentas", sessionId: fin.id, end: "done", text: "La 11 está pagada" }) });
  const once = () => {
    const text = seen(last());
    assert.equal(text.split("La 11 está pagada").length - 1, 1);
    assert.match(text, /Respuesta de Cuentas, no lo escribió el usuario/);
    assert.doesNotMatch(text, /lemo:\/\/chat/);
  };
  await chat.say("¿Y bien?");
  once();
  await chat.say("¿Seguro?");
  once();
  const again = desk();
  again.recorder.open(chat.recorder.currentId!);
  again.router.resume();
  await again.say("¿Y ahora?");
  once();

  // Buscar por fechas en el hilo del bot, sin salir de él.
  const deps = { longThread: () => true, diary: (a?: string, b?: string) => pc.recorder.diary.read(a, b) };
  assert.ok(!("other_conversations" in historyTool(deps).parameters.properties));
  assert.match(searchHistory(() => pc.recorder.history(), { query: "factura 7" }, deps).text, /factura 7/);
  assert.match(searchHistory(() => pc.recorder.history(), { query: "Principal del PC" }, deps).text, /Sin coincidencias/);

  // ---------- Diario ----------
  const day = dayOf(Date.now());
  shift += 9 * DAY;
  diary = () => '{"diario":["Se apuntaron las facturas 7 a 10."]}';
  const n = diaries().length;
  await pc.say("He vuelto a los nueve días");
  await until("se escribe el diario del bot", () => store.botDiary.get(`${fin.id}-${day}`) !== undefined);
  assert.equal(diaries().length, n + 1);
  assert.match(diaries().at(-1)!.user, /factura 9/);
  assert.doesNotMatch(diaries().at(-1)!.user, /Principal del PC/);
  assert.equal(store.diary.list().length, 0, "aparte del de la principal");
  assert.ok(readDiaryEntry(store.botDiary.get(`${fin.id}-${day}`)));
  assert.match(pc.recorder.diary.read(), /facturas 7 a 10/, "aunque hayan pasado más de siete días: los que cuentan son los que tienen conversación");
  assert.equal(home.recorder.diary.read(), "");
  await sync();
  assert.equal(storage.botDiary.get(`${fin.id}-${day}`)?.text, "Se apuntaron las facturas 7 a 10.");
  assert.equal(storage.diary.index(Date.now()).length, 0);
  await restart();
  server!.close();
  port = await openServer();
  (manager as any).deps.secrets.get = () => ({ host: { address: "127.0.0.1", port, hostId: "h", hostName: "prueba", deviceId: "d", token: "interno", certPem: ctx.tls.cert, fingerprint256: ctx.fingerprint } });
  await phone(fin.id, "¿Te acuerdas?");
  assert.match(seen(last()), /Diario de los últimos días[\s\S]*facturas 7 a 10/, "el portátil lo lee");
  assert.equal(diaries().length, n + 1, "y no lo repite");
  console.log("ok: la misma conversación y el mismo diario en los dos equipos");

  // ---------- Borrar un día ----------
  await sync();
  await brain.threadDelete(fin.id, day);
  assert.ok(!brain.threadSession(fin.id)!.messages.some((t) => /factura 7/.test(t.text)));
  assert.equal(storage.botDiary.get(`${fin.id}-${day}`), undefined, "con su diario");
  assert.ok(brain.threadSession(MAIN_ID)!.messages.some((t) => /Hola, Lemo/.test(t.text)), "ese mismo día, la principal no se toca");
  await sync();
  assert.ok(!store.segments(fin.id).some((s) => segmentOf(s.id)!.day === day));
  assert.equal(store.botDiary.get(`${fin.id}-${day}`), undefined);
  assert.ok(store.segments().some((s) => segmentOf(s.id)!.day === day));

  // ---------- Borrar el bot ----------
  assert.ok(memory.list().some((m) => m.text.startsWith(`[${fin.id}]`)));
  await store.bots.remove(fin.id);
  await until("se olvida lo suyo", () => !memory.list().some((m) => m.text.includes(fin.id)));
  assert.equal(gone.filter((id) => id === fin.id).length, 1);
  assert.equal(store.segments(fin.id).length, 0);
  assert.equal(store.botDiary.list().length, 0);
  const calls = requests.length;
  answer = async () => { await wait(150); return "TARDE"; };
  const late = brain.send({ sessionId: fin.id, text: "Una última cosa" });
  await until("está contestando", () => requests.length > calls);
  await sync();
  await late;
  await until("termina", () => (brain as any).running.size === 0);
  await wait(200);
  answer = () => "Hecho.";
  assert.equal(storage.bots.get(fin.id), undefined, "el borrado llega al portátil");
  const left = () => [...storage.sessions.index(Date.now()), ...storage.botDiary.index(Date.now())].filter((e) => e.id.startsWith(fin.id) && "updatedAt" in e);
  assert.deepEqual(left(), [], "y una respuesta que llega tarde no lo trae de vuelta");
  assert.deepEqual(memories(), ["Se llama Pedro"], "sin sus recuerdos, con los generales");
  assert.ok(!existsSync(join(ctx.paths.home, "bots", `${fin.id}.json`)));
  await assert.rejects(brain.send({ sessionId: fin.id, text: "hola" }), /ya no existe/);
  await sync();
  await sync();
  assert.deepEqual(store.bots.list().map((b) => b.name), ["Inglés"], "ni vuelve al sincronizar");
  assert.equal(store.segments(fin.id).length, 0);
  assert.equal(manager.getStatus().pending, 0);

  // Y al revés: borrado en el móvil.
  await memory.add(`[${eng.id}] Nivel B1`);
  await sync();
  await call("DELETE", `/v1/agent/bots?id=${eng.id}`);
  await sync();
  assert.deepEqual(store.bots.list(), []);
  assert.equal(store.segments(eng.id).length, 0);
  await until("también sus recuerdos", () => memory.list().length === 1);
  console.log("ok: borrar un día o un bot lo borra en todas partes, y no vuelve");
  pc.recorder.diary.cancel();
  home.recorder.diary.cancel();
}

// ---------- Cifrado ----------
{
  await saveBot({ list: () => store.bots.list(), write: (b) => store.bots.write(b) }, { name: "Secreto", instructions: "PALABRACLAVE del bot" });
  await sync();
  const raw = ["history.sqlite", "history.sqlite-wal"].map((f) => { try { return readFileSync(join(process.env.LEMO_USER_DATA!, "sessions", f)).toString("latin1"); } catch { return ""; } }).join("");
  assert.ok(raw.length > 0 && !raw.includes("PALABRACLAVE"));
  assert.ok(existsSync(ctx.paths.bots) && !readFileSync(ctx.paths.bots, "utf8").includes("PALABRACLAVE"));
  assert.ok(!logs.some((l) => /PALABRACLAVE|Secreto/.test(l)));
  console.log("ok: la ficha se guarda cifrada en los dos equipos");
}

// ---------- Recuerdos automáticos de un bot ----------
{
  const [bot] = store.bots.list();
  const said: SessionTurn[] = [{ role: "user", text: "Mi contable se llama Rosa y yo me llamo Pedro Pérez", at: 1 }];
  const view = memoryFor(memory, () => bot);
  const auto = autoMemories({ memory: view, history: () => said, emit: () => undefined, longThread: () => true, getSettings: () => settings } as unknown as EngineDeps)!;
  assert.match(auto.request("x"), /"proyecto":"general"/);
  await auto.save([JSON.stringify({ Recuerdos: [
    { texto: "Su contable se llama Rosa", cita: "Mi contable se llama Rosa" },
    { texto: "Se llama Pedro Pérez de apellido", cita: "yo me llamo Pedro Pérez", proyecto: "general" },
  ] })]);
  assert.ok(memory.list().some((m) => m.text === `[${bot.id}] Su contable se llama Rosa`));
  assert.ok(memory.list().some((m) => m.text === "Se llama Pedro Pérez de apellido"));
  assert.doesNotMatch(auto.request("Rosa contable"), /bot-/);
  assert.ok(!memoryFor(memory).list().some((m) => /Rosa/.test(m.text)));
  assert.doesNotMatch(memoryPromptSection(memoryFor(memory).list(), ""), /Solo tuyos/);
  console.log("ok: al resumir su hilo, un bot guarda lo suyo aparte y lo general para todos");
}

// ---------- Un portátil anterior, sin bots ----------
{
  const own = HostClient.prototype.index;
  const { HostApiError } = await import("../src/main/host/client");
  HostClient.prototype.index = async function (this: HostClient, c) {
    if (c === "bots" || c === "bot-diary") throw new HostApiError("No existe esa ruta.", 404, "no_encontrado");
    return own.call(this, c);
  };
  await saveBot({ list: () => store.bots.list(), write: (b) => store.bots.write(b) }, { name: "Solo aquí", instructions: "x" });
  const old = newManager();
  await sync(old);
  assert.equal(old.getStatus().pending, 0, "no cuentan como pendientes");
  assert.equal(store.bots.list().length, 2);
  old.stop();
  HostClient.prototype.index = own;
  await sync();
  assert.equal(storage.bots.index(Date.now()).filter((e) => "updatedAt" in e).length, 2, "al actualizarlo, llegan");
  console.log("ok: con un portátil anterior los bots se quedan en el PC sin dar error");
}

manager.stop();
server!.close();
brain.dispose();
provider.close();
setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
