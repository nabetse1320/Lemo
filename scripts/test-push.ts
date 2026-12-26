// Avisos al móvil por FCM en Lemo Host: firma y reintentos del envío, cifrado y recorte del contenido,
// a qué móvil se avisa de cada cosa, y las rutas HTTPS con el servidor de verdad. Google es simulado.
// Las ejecuta scripts/test-push.mjs.
import assert from "node:assert/strict";
import { createDecipheriv, createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { AgentEvents } from "../src/host/brain/events";
import { createDevice, DeviceStore } from "../src/host/pairing";
import { FcmSender, readFcmKey, type FcmMessage, type FcmResult } from "../src/host/push/fcm";
import { PushHub } from "../src/host/push/hub";
import { initHost } from "../src/host/setup";
import { startServer } from "../src/host/server";
import { HostStorage } from "../src/host/storage";

const home = process.env.LEMO_HOST_HOME!;
assert.ok(home?.includes("lemo-test-push-"), "ejecútalo con scripts/test-push.mjs");
mkdirSync(home, { recursive: true });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- Envío (fcm.ts) ----------

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyPath = join(home, "clave.json");
const account = {
  type: "service_account",
  project_id: "lemo-prueba",
  client_email: "avisos@lemo-prueba.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
};

type Answer = { status: number; body?: unknown } | "sin red";
function google(answers: Answer[]) {
  const calls: Array<{ url: string; body: string; auth: string }> = [];
  let tokens = 0;
  const fake = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ url: String(url), body: String(init.body), auth: headers.authorization ?? "" });
    if (String(url).includes("oauth2")) return Response.json({ access_token: `permiso-${++tokens}`, expires_in: 3600 });
    const next = answers.shift() ?? { status: 200, body: { name: "ok" } };
    if (next === "sin red") throw new TypeError("fetch failed");
    return Response.json(next.body ?? {}, { status: next.status });
  }) as typeof fetch;
  return { calls, fake, sends: () => calls.filter((c) => c.url.includes("messages:send")) };
}
const logs: string[] = [];
const log = (m: string) => void logs.push(m);
const message: FcmMessage = { token: "tok", data: { e: "x" }, urgent: true, ttlSeconds: 60 };
const failure = (status: number, errorCode: string) => ({ status, body: { error: { status: "X", details: [{ errorCode }] } } });

assert.equal(readFcmKey(keyPath), null, "sin archivo no hay clave");
assert.equal(await new FcmSender({ keyPath, log }).send(message), "failed");
writeFileSync(keyPath, JSON.stringify({ ...account, type: "authorized_user" }));
assert.equal(readFcmKey(keyPath), null, "solo vale una cuenta de servicio");
writeFileSync(keyPath, JSON.stringify(account));

{
  const g = google([]);
  const sender = new FcmSender({ keyPath, log, fetch: g.fake, retryMs: [1, 1] });
  assert.equal(await sender.send(message), "sent");
  assert.equal(await sender.send({ ...message, urgent: false }), "sent");
  assert.equal(g.calls.filter((c) => c.url.includes("oauth2")).length, 1, "el permiso de Google se reutiliza");
  const jwt = new URLSearchParams(g.calls[0].body).get("assertion")!;
  const [head, body, signature] = jwt.split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(publicKey, signature, "base64url"));
  const claims = JSON.parse(Buffer.from(body, "base64url").toString());
  assert.equal(claims.iss, account.client_email);
  assert.equal(claims.scope, "https://www.googleapis.com/auth/firebase.messaging");
  const [first, second] = g.sends();
  assert.equal(first.url, "https://fcm.googleapis.com/v1/projects/lemo-prueba/messages:send");
  assert.equal(first.auth, "Bearer permiso-1");
  assert.deepEqual(JSON.parse(first.body).message, { token: "tok", data: { e: "x" }, android: { priority: "HIGH", ttl: "60s" } });
  assert.equal(JSON.parse(second.body).message.android.priority, "NORMAL");
}
for (const [name, answers, expected, tries] of [
  ["reintenta si Google falla o no hay red", ["sin red", { status: 503 }], "sent", 3],
  ["renueva el permiso caducado", [{ status: 401 }], "sent", 2],
  ["móvil dado de baja", [failure(404, "UNREGISTERED")], "gone", 1],
  ["petición no válida: no insiste", [failure(400, "INVALID_ARGUMENT")], "failed", 1],
  ["se rinde tras los reintentos", [{ status: 500 }, { status: 500 }, { status: 500 }], "failed", 3],
] as Array<[string, Answer[], FcmResult, number]>) {
  const g = google([...answers]);
  const result = await new FcmSender({ keyPath, log, fetch: g.fake, retryMs: [1, 1] }).send(message);
  assert.equal(result, expected, name);
  assert.equal(g.sends().length, tries, name);
}
console.log("ok: envío firmado, con reintentos solo cuando sirven");

// ---------- A quién y qué (hub.ts) ----------

const hostKey = randomBytes(32);
const file = join(home, "push-prueba.json");
const phoneKey = randomBytes(32);
const TOKEN = "t".repeat(40);
let sent: FcmMessage[] = [];
let available = true;
let result: FcmResult = "sent";
let paired = ["movil", "otro", "pc"];
const sender = { available: () => available, send: async (m: FcmMessage) => (sent.push(m), result) };
const newHub = () =>
  new PushHub({ file, key: hostKey, sender, paired: () => paired, titleOf: (id) => (id ? "Mi conversación" : ""), log, ackTimeoutMs: 60 });
let hub = newHub();
let events = new AgentEvents();
events.subscribe(undefined, undefined, (env) => hub.observe(env));
const taken = async () => {
  await wait(5);
  const out = sent;
  sent = [];
  return out;
};
function open(m: FcmMessage, key = phoneKey, deviceId = "movil") {
  const raw = Buffer.from(m.data.e, "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(deviceId));
  d.setAuthTag(raw.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, -16)), d.final()]).toString("utf8"));
}
const register = (deviceId = "movil", token = TOKEN) => hub.register(deviceId, { token, key: phoneKey.toString("base64") });
const notice = (text = "Hola") => events.publish("s1", { type: "notification", id: "n1", title: "Tarea", text, taskId: "t1" });

notice();
assert.equal((await taken()).length, 0, "sin móviles registrados no se envía nada");
await assert.rejects(hub.register("movil", { token: "corto", key: phoneKey.toString("base64") }), (e: any) => e.status === 400);
await assert.rejects(hub.register("movil", { token: TOKEN, key: "AAAA" }), (e: any) => e.status === 400);
available = false;
assert.deepEqual(await register(), { available: false });
available = true;
assert.deepEqual(hub.targets(), [], "sin clave de Firebase no se guarda el registro");
assert.deepEqual(await register(), { available: true });

notice();
let [m] = await taken();
assert.deepEqual([m.token, m.urgent, Object.keys(m.data)], [TOKEN, true, ["e"]]);
const content = open(m);
assert.deepEqual([content.sessionId, content.title], ["s1", "Mi conversación"]);
assert.deepEqual(content.event, { type: "notification", id: "n1", title: "Tarea", text: "Hola", taskId: "t1" });
assert.throws(() => open(m, phoneKey, "otro"), "en otro dispositivo no se abre");
assert.ok(!JSON.stringify(m).includes("Hola"));
const saved = readFileSync(file, "utf8");
assert.ok(!saved.includes(TOKEN) && !saved.includes(phoneKey.toString("base64")), "el registro se guarda cifrado");

notice("ñ🙂\n\"".repeat(3000));
[m] = await taken();
assert.ok(Buffer.byteLength(m.data.e) + 1 <= 4096, `no cabe en un mensaje de FCM: ${Buffer.byteLength(m.data.e)}`);
assert.match(open(m).event.text, /^ñ🙂\n".*…$/s);
assert.ok(open(m).event.text.length > 800, "recorta lo justo");
console.log("ok: contenido cifrado para un solo móvil y recortado a lo que admite FCM");

// Respuestas: solo al móvil que preguntó, y cuando Lemo termina también con lo que dejó en cola.
await register("otro", "o".repeat(40));
events.publish("s1", { type: "message_done", text: "Nadie espera" });
assert.equal((await taken()).length, 0);
hub.expectReply("s1", "movil", {});
hub.expectReply("s1", "movil", { queued: true, clientId: "c1" });
events.publish("s1", { type: "message_done", text: "Primera" });
assert.equal((await taken()).length, 0, "con un mensaje en cola, Lemo sigue");
events.publish("s1", { type: "interjection_read", ids: ["c1"], text: "x" });
events.publish("s2", { type: "message_done", text: "Otra conversación" });
events.publish("s1", { type: "message_done", text: "Reviso. Todo listo.", rest: "Todo listo." });
events.publish("s1", { type: "message_done", text: "Repetida" });
let got = await taken();
assert.deepEqual(got.map((x) => [x.token, open(x).event.text]), [[TOKEN, "Todo listo."]]);
hub.expectReply("s1", "movil", {});
hub.forget("s1", "movil");
events.publish("s1", { type: "message_done", text: "(detenido)" });
hub.expectReply("s1", "movil", { voiceCall: true });
events.publish("s1", { type: "message_done", text: "En la llamada" });
assert.equal((await taken()).length, 0, "ni al detener ni en una llamada");
hub.expectReply("s1", "movil", {});
await hub.flushed();
hub.dispose();
hub = newHub();
events.publish("s1", { type: "error", message: "Sin saldo" });
got = await taken();
assert.deepEqual(got.map((x) => open(x).event), [{ type: "error", message: "Sin saldo" }], "tras reiniciar el host se sigue avisando");
console.log("ok: la respuesta llega solo al móvil que la espera, aunque el host se reinicie");

// Permisos: a todos los móviles, y al resolverse se retira la notificación.
await hub.unregister("otro");
events.publish("s1", { type: "approval_request", id: "a1", summary: "¿Borro el archivo?", choices: ["Sí", "No"] });
[m] = await taken();
assert.deepEqual([m.ttlSeconds, open(m).event], [900, { type: "approval_request", id: "a1", summary: "¿Borro el archivo?", choices: [""] }]);
events.publish("s1", { type: "approval_resolved", id: "a1", allow: true });
events.publish("s1", { type: "approval_resolved", id: "desconocido", allow: true });
got = await taken();
assert.deepEqual(got.map((x) => [x.urgent, open(x).event]), [[false, { type: "approval_resolved", id: "a1" }]]);
events.publish("s1", { type: "secure_form_request", id: "f1", deadline: Date.now() + 600_000, title: "Tu clave", fields: [{ name: "p", label: "Clave", kind: "password", secret: true }] });
[m] = await taken();
assert.ok(m.ttlSeconds > 590 && m.ttlSeconds <= 600);
assert.deepEqual([open(m).event.title, open(m).event.fields], ["Tu clave", []]);
events.publish("s1", { type: "text_delta", text: "x" });
assert.equal((await taken()).length, 0);
console.log("ok: permisos y formularios, y su retirada sin prioridad");

// Con el móvil conectado: si confirma no se usa FCM; si no confirma, sí.
const closed = hub.opened("movil");
let seq = 0;
events.subscribe(undefined, undefined, (env) => (seq = env.seq));
notice();
assert.equal((await taken()).length, 0);
hub.ack("movil", { epoch: events.epoch, seq });
await wait(100);
assert.equal((await taken()).length, 0, "confirmado: no se repite por FCM");
notice();
await wait(100);
assert.equal((await taken()).length, 1, "conexión muerta: llega por FCM");
events.publish("s1", { type: "approval_request", id: "a2", summary: "x" });
events.publish("s1", { type: "approval_resolved", id: "a2", allow: true });
await wait(100);
assert.equal((await taken()).length, 0, "resuelto antes de avisar: nada que enviar ni que retirar");
closed();
notice();
assert.equal((await taken()).length, 1, "desconectado: sale al momento");
assert.throws(() => hub.ack("movil", {}), (e: any) => e.status === 400);

paired = ["pc"];
notice();
assert.equal((await taken()).length, 0, "un móvil revocado ya no recibe nada");
paired = ["movil"];
result = "gone";
notice();
await taken();
assert.deepEqual(hub.targets(), [], "dado de baja en FCM: se olvida");
result = "sent";
writeFileSync(file, "basura");
assert.deepEqual(newHub().targets(), [], "un registro dañado no impide arrancar");
hub.dispose();
console.log("ok: confirmación del móvil conectado, revocados y bajas");

// ---------- Rutas, con el servidor real ----------

rmSync(file, { force: true });
const ctx = { ...(await initHost(home)), port: 0 };
const storage = await HostStorage.open(ctx.paths, ctx.key);
const devices = new DeviceStore(ctx.paths);
const { device, token } = createDevice("Móvil de prueba");
await devices.add(device);
hub = new PushHub({ file: ctx.paths.push, key: ctx.key, sender, paired: () => devices.list().map((d) => d.id), titleOf: () => "", log, ackTimeoutMs: 60 });
events = new AgentEvents();
events.subscribe(undefined, undefined, (env) => hub.observe(env));
const stopped: string[] = [];
const brain = { events, send: async () => ({ sessionId: "s9" }), stop: (id: string) => void stopped.push(id) };
const server = await startServer({ ctx, storage, devices, screen: {} as never, streams: {} as never, browser: {} as never, brain: brain as never, push: hub, internalToken: "interno" });
const port = (server.address() as AddressInfo).port;
const call = (method: string, path: string, body?: unknown, bearer = token) =>
  new Promise<{ status: number; json: any }>((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port, method, path, rejectUnauthorized: false, agent: false, headers: { authorization: `Bearer ${bearer}` } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
const registration = { token: TOKEN, key: phoneKey.toString("base64") };
assert.equal((await call("PUT", "/v1/agent/push", registration, "falso")).status, 401);
assert.deepEqual(await call("PUT", "/v1/agent/push", registration), { status: 200, json: { available: true } });
assert.equal((await call("GET", "/v1/agent/push")).status, 405);
assert.equal((await call("POST", "/v1/agent/send", { text: "hola" })).status, 202);
events.publish("s9", { type: "message_done", text: "Hecho" });
got = await taken();
assert.equal(open(got[0], phoneKey, device.id).event.text, "Hecho");

// Con el flujo de eventos abierto de verdad.
const received: any[] = [];
const stream = https.request({ host: "127.0.0.1", port, path: "/v1/agent/events", rejectUnauthorized: false, agent: false, headers: { authorization: `Bearer ${token}` } }, (res) => {
  res.setEncoding("utf8");
  res.on("data", (c: string) => { for (const line of c.split("\n")) if (line.startsWith("data: ")) received.push(JSON.parse(line.slice(6))); });
});
stream.on("error", () => undefined);
stream.end();
for (let i = 0; i < 100 && !(hub as any).open.has(device.id); i++) await wait(10);
notice();
for (let i = 0; i < 100 && received.length === 0; i++) await wait(5);
assert.equal((await call("POST", "/v1/agent/push/ack", { epoch: received[0].epoch, seq: received[0].seq })).status, 200);
await wait(100);
assert.equal((await taken()).length, 0);
stream.destroy();
for (let i = 0; i < 100 && (hub as any).open.has(device.id); i++) await wait(10);
notice();
assert.equal((await taken()).length, 1, "al cerrarse el flujo, los avisos salen por FCM");

await call("POST", "/v1/agent/send", { text: "hola" });
assert.equal((await call("POST", "/v1/agent/stop", { sessionId: "s9" })).status, 200);
events.publish("s9", { type: "message_done", text: "(detenido)" });
assert.deepEqual([(await taken()).length, stopped], [0, ["s9"]]);
assert.equal((await call("DELETE", "/v1/agent/push")).status, 200);
assert.deepEqual(hub.targets(), []);
await call("PUT", "/v1/agent/push", registration);
assert.equal((await call("POST", "/v1/unpair")).status, 200);
assert.deepEqual(Object.keys((hub as any).state.devices), [], "al desemparejar se olvida el registro");
assert.ok(!logs.join("\n").includes(TOKEN) && !logs.join("\n").includes("Hola"), "los registros no llevan tokens ni textos");
console.log("ok: rutas, confirmación y desemparejado con el servidor real");

server.closeAllConnections();
server.close();
console.log("\nTodo correcto.");
process.exit(0);
