import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { app, safeStorage } from "electron";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_SETTINGS, SESSION_PREVIEW_MESSAGES, type AssistantEvent, type SessionTurn } from "../src/shared/types";
import { parseSession } from "../src/host/storage";
import { SessionStore } from "../src/main/sessions/store";
import { RecoveryRun, eligible } from "../src/main/agent/recovery";
import { SessionRecorder } from "../src/main/sessions/recorder";
import { AssistantRouter } from "../src/main/providers/router";
import { rememberWindow } from "../src/main/context/window";
import { searchHistory } from "../src/main/context/history";
import type { EngineDeps } from "../src/main/providers/types";

const profile = process.env.TEST_PROFILE!;
assert.match(basename(profile), /^lemo-checkpoint-/);
app.setPath("userData", profile);
app.disableHardwareAcceleration();

async function test() {
  assert.equal(app.getPath("userData"), profile);
  const write = process.argv.includes("write");
  const archiveId = "sesion-antigua";
  const archiveText = "El proyecto anterior se identificaba como archivo-primero-789.svg";
  const archiveAt = Date.now() - 40_000;
  const folder = join(profile, "sessions");
  const legacyPath = join(folder, archiveId + ".json");
  const dbPath = join(folder, "history.sqlite");
  if (write) {
    const messages = Array.from({ length: 1205 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      text: i === 0 ? archiveText : "Mensaje ficticio " + i,
      at: archiveAt + i,
    }));
    const legacy = {
      id: archiveId, title: "Conversación migrada", provider: "custom", model: "ficticio",
      messages, messageCount: messages.length, createdAt: archiveAt, updatedAt: messages.at(-1)!.at,
    };
    assert.equal(parseSession(legacy).messageCount, 1205);
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(legacy));
    mkdirSync(folder, { recursive: true });
    writeFileSync(legacyPath, JSON.stringify({v: 1, enc: enc.toString("base64")}));
  }
  const store = new SessionStore();
  await store.load();
  let reads = 0;
  const unseal = (store as any).unseal.bind(store);
  (store as any).unseal = (data: Uint8Array, identity: string) => {
    if (/:\d+$/.test(identity)) reads++;
    return unseal(data, identity);
  };
  assert.equal(existsSync(legacyPath), false);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = "custom";
  settings.providers.custom = { model: "ficticio", vision: false, baseUrl: "http://127.0.0.1:1/v1" };
  settings.memory = settings.webSearch = false;
  settings.saveHistory = true;
  const recorder = new SessionRecorder(store, () => settings);
  const events: AssistantEvent[] = [];
  const router = new AssistantRouter({
    getSettings: () => settings,
    getCredentials: async () => ({}),
    computer: { reset: async () => {}, promptSection: () => "" },
    hands: { isEnabled: () => false },
    emit: (e: AssistantEvent) => { events.push(e); recorder.onAssistantEvent(e); },
    getSummary: () => recorder.lastCheckpoint()?.summary,
    saveCheckpoint: (summary: string, previous?: SessionTurn[]) => recorder.saveCheckpoint(summary, previous),
    history: () => recorder.history(),
  } as unknown as EngineDeps, {getTranscript: () => recorder.modelTurns()});
  const open = (id: string) => {
    reads = 0;
    const session = recorder.open(id);
    router.resume();
    assert.equal(reads, Math.min(session.messageCount, SESSION_PREVIEW_MESSAGES));
    assert.equal(session.messages.length, reads);
    return session;
  };
  const send = async (text: string) => {
    recorder.onUserMessage(text);
    await router.send(text);
    await store.flush();
    assert.deepEqual(events.filter(e => e.type === "error"), []);
  };
  const original = "La ilustración va en archivo-oculto-28.svg";
  const expected = "## Objetivo vigente\n- Revisar diseño\n## Pendientes y siguiente paso\n- Medir margen 317";
  let summaries = 0;
  const requests: string[] = [];
  rememberWindow("custom", "ficticio", 8192);
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (!body.stream) {
      summaries++;
      const content = JSON.stringify({"Objetivo vigente": ["Revisar diseño"], "Pendientes y siguiente paso": ["Medir margen 317"]});
      return Response.json({ choices: [{ message: { content } }] });
    }
    requests.push(JSON.stringify(body.messages));
    const search = !write && requests.length === 1;
    const delta = search
      ? {tool_calls: [{ id: "busca", index: 0, type: "function", function: {name: "search_history", arguments: JSON.stringify({query:"ilustracion"})} }]}
      : {content: write ? "Respuesta posterior al resumen" : "Listo"};
    const frame = {choices:[{index:0,delta,finish_reason:search?"tool_calls":"stop"}]};
    return new Response("data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n", {headers: {"Content-Type":"text/event-stream"}});
  };
  if (write) {
    assert.equal(store.get(archiveId)?.messages[0].text, archiveText);
    const database = new DatabaseSync(dbPath, {readOnly:true});
    const firstRow = () => database.prepare("SELECT body FROM messages WHERE session_id = ? AND position = 0").get(archiveId)?.body;
    const first = firstRow();
    assert.ok(first instanceof Uint8Array);
    open(archiveId);
    recorder.onUserMessage("Nueva entrada larga");
    await store.flush();
    assert.equal(store.get(archiveId)?.messageCount, 1206);
    assert.deepEqual(firstRow(), first);
    database.close();
    router.reset();
    recorder.onUserMessage(original);
    recorder.onAssistantEvent({type:"message_done",text:"Ejemplo ficticio ".repeat(1700)});
    await store.flush();
    const id = recorder.currentId!;
    open(id);
    await send("Conservar la proporción");
    assert.equal(summaries, 1);
    assert.equal(store.checkpoint(id)?.summary, expected);
    assert.equal(store.get(id)?.messages.length, 4);
    assert.ok(!("checkpoint" in store.get(id)!));
    const privateText = /Medir margen 317|archivo-oculto-28|Revisar diseño|Conservar la proporción|archivo-primero-789|Conversación migrada/;
    for (const file of [dbPath, dbPath + "-wal"]) {
      if (existsSync(file)) assert.doesNotMatch(readFileSync(file, "utf8"), privateText);
    }
    const task=new RecoveryRun(recorder.recoverySlot()!,settings,"Conservar la proporción");
    task.before("files",{action:"write",path:"ejemplo"});
    assert.doesNotMatch(readFileSync(join(folder,"pending",id+".task"),"utf8"),privateText);
    console.log("ok: migración desde safeStorage, 1206 mensajes y escritura incremental cifrada");
    return;
  }
  const id = store.list()[0].id;
  const saved=store.recovery().list()[0];
  assert.equal(saved.id,id);
  assert.equal(saved.uncertain.length,1);
  assert.ok(eligible(saved,settings,store.preview(id)!.messages));
  assert.ok(!eligible(saved,{...settings,saveHistory:false},store.preview(id)!.messages));
  store.recovery().clear(id);
  console.log("ok: punto de recuperación autenticado en un nuevo proceso de Electron");
  open(id);
  assert.equal(recorder.lastCheckpoint()?.summary, expected);
  await send("Busca la ruta que acordamos");
  assert.equal(summaries, 0);
  assert.equal(requests.length, 2);
  const restored = JSON.parse(requests[0]);
  assert.ok(restored[1].content.includes(expected));
  assert.ok(restored[1].content.includes("Conservar la proporción"));
  assert.equal(restored[2].content, "Respuesta posterior al resumen");
  assert.doesNotMatch(requests[0], /archivo-oculto-28|Ejemplo ficticio/);
  assert.match(requests[1], /archivo-oculto-28/);
  settings.providers.custom.model = "segundo-modelo";
  rememberWindow("custom", "segundo-modelo", 8192);
  await send("Cambio de modelo");
  assert.equal(summaries, 0);
  assert.match(requests[2], /Medir margen 317/);
  assert.doesNotMatch(requests[2], /Ejemplo ficticio/);
  assert.equal(requests[2].split("Cambio de modelo").length, 2);
  const synced = store.get(id)!;
  synced.updatedAt += 1;
  synced.messages.push({role: "user", text: "mensaje desde otro equipo", at: synced.updatedAt});
  await store.applyRemote(synced);
  assert.equal(store.checkpoint(id)?.summary, expected);
  synced.updatedAt += 1;
  synced.messages[0].text = "Otra versión del chat";
  await store.applyRemote(synced);
  assert.equal(store.checkpoint(id), undefined);
  open(id);
  recorder.onUserMessage("Encargo original");
  recorder.onAssistantEvent({type:"interjection_read",ids:["x"], text:"Corrección del usuario"});
  for (let i=0; i<6; i++) recorder.onAssistantEvent({type:"message_part",text:"avance "+i});
  recorder.saveCheckpoint("Progreso en curso");
  await store.flush();
  assert.deepEqual(store.checkpoint(id)?.retained.map(t => t.text), [
    "Encargo original","Corrección del usuario","avance 3","avance 4","avance 5",
  ]);
  router.reset();
  settings.saveHistory = false;
  await send("Sesión privada");
  recorder.onUserMessage("Privado");
  recorder.saveCheckpoint("No guardar");
  await store.flush();
  assert.equal(store.checkpoint(recorder.currentId!), undefined);
  assert.equal(store.list().length, 2);
  assert.doesNotMatch(requests.at(-1)!, /Medir margen 317|archivo-oculto-28|proporción/);
  assert.match(searchHistory(() => recorder.history(), {query:"ilustracion"}).text, /Sin coincidencias/);
  await store.remove(id);
  assert.equal(store.checkpoint(id),undefined);
  const archived = store.get(archiveId)!;
  assert.equal(archived.messageCount, 1206);
  const at = archived.updatedAt + 1;
  await store.applyRemote({
    ...archived, updatedAt: at, messageCount: 1000,
    messages: [...archived.messages.slice(-999), {role:"assistant", text:"Respuesta del host antiguo", at}],
  });
  const preview = open(archiveId);
  assert.equal(recorder.history().length, 1207);
  assert.equal(preview.messages.at(-1)?.text, "Respuesta del host antiguo");
  reads = 0;
  const recentHits = searchHistory(() => recorder.history(), {query:"Mensaje ficticio"});
  assert.match(recentHits.text, /"mensaje":1205/);
  assert.equal(reads, 0);
  const paged = searchHistory(() => recorder.history(), {query:"Mensaje ficticio", before:500});
  assert.match(paged.text, /"mensaje":499/);
  assert.equal(reads, 5);
  const found = searchHistory(() => recorder.history(), {query:"archivo-primero-789.svg"});
  assert.match(found.text, /"mensaje":1/);
  assert.match(found.text, /archivo-primero-789\.svg/);
  console.log("ok: búsqueda del primer mensaje tras reiniciar y recibir una copia recortada");
  settings.saveHistory = true;
  await send("Retomar lo anterior");
  const compacted = store.checkpoint(archiveId)!;
  assert.ok(summaries > 0);
  assert.equal(compacted.through, 1207);
  assert.equal(compacted.retained.length, 6);
  assert.equal(compacted.retained[0].text, "Mensaje ficticio 1200");
  assert.equal(compacted.retained.at(-1)!.text, "Respuesta del host antiguo");
  const count = summaries;
  open(archiveId);
  await send("Continuar después de reabrir");
  assert.equal(summaries, count);
  assert.ok(reads <= SESSION_PREVIEW_MESSAGES + 2, "solo vista previa y verificación de dos escrituras");
  for (const text of ["Mensaje ficticio 1200","Respuesta del host antiguo","Retomar lo anterior","Continuar después de reabrir"]) {
    assert.equal(requests.at(-1)!.split(text).length, 2);
  }
  assert.doesNotMatch(requests.at(-1)!, /archivo-primero-789|Mensaje ficticio 1199/);
  const full = store.get(archiveId)!;
  assert.equal(full.messageCount, 1211);
  assert.equal(full.messages[0].text, archiveText);
  assert.equal(full.messages[1210].text, "Listo");
  for (let i = 0; i < 90; i++) {
    full.messages.push({ role: i % 2 ? "assistant" : "user", text: "remoto-" + i, at: ++full.updatedAt });
  }
  await store.applyRemote(full);
  open(archiveId);
  const seed = recorder.modelTurns();
  assert.equal(reads, 94);
  assert.equal(seed.length, 6 + 94);
  assert.equal(seed.at(-90)!.text, "remoto-0");
  assert.equal(seed.at(-1)!.text, "remoto-89");
  console.log("ok: 60 lecturas al abrir, 94 con el contexto pendiente de 1301 mensajes, tres pares exactos y búsqueda paginada");
  const median = (fn: () => unknown) => {
    const timings = Array.from({length: 11}, () => {
      const start = performance.now();
      fn();
      return performance.now() - start;
    });
    return timings.sort((a,b) => a-b)[5].toFixed(2);
  };
  console.log("Mediana local con 1301 mensajes ficticios (ms)", {
    completa: median(() => store.get(archiveId)),
    vistaConResumen: median(() => open(archiveId)),
  });
  // Un resumen ilegible no impide abrir o recuperar los mensajes autenticados.
  const db = new DatabaseSync(dbPath);
  const savedBlob = db.prepare("SELECT checkpoint FROM sessions WHERE id = ?").get(archiveId)!.checkpoint;
  const replace = db.prepare("UPDATE sessions SET checkpoint = ? WHERE id = ?");
  replace.run(Buffer.alloc(32), archiveId);
  open(archiveId);
  assert.equal(recorder.lastCheckpoint(), undefined);
  assert.equal(recorder.modelTurns()[0].text, archiveText);
  replace.run(savedBlob, archiveId);
  db.close();
  open(archiveId);
  assert.equal(recorder.lastCheckpoint()?.through, 1207);
  // El host sustituye un mensaje fuera de la vista previa y conserva el mismo último mensaje.
  const other = store.get(archiveId)!;
  other.messages[0].text = "Corrección remota del primer mensaje";
  other.updatedAt++;
  await store.applyRemote(other);
  assert.match(searchHistory(() => recorder.history(), {query:"archivo-primero-789.svg"}).text, /"mensaje":1/);
  assert.equal(store.checkpoint(archiveId), undefined);
  recorder.onUserMessage("Escrito mientras el host cambiaba el historial");
  recorder.onAssistantEvent({type:"message_done",text:"Recibido"});
  await store.flush();
  assert.equal(store.checkpoint(archiveId), undefined);
  const merged = store.get(archiveId)!;
  assert.equal(merged.messages[0].text, other.messages[0].text);
  assert.equal(merged.messageCount, 1303);
  assert.equal(merged.messages.filter(t => t.text === "Recibido").length, 1);
  open(archiveId);
  assert.match(searchHistory(() => recorder.history(), {query:"Corrección remota"}).text, /"mensaje":1/);
  await store.applyRemoteDelete(archiveId, merged.updatedAt + 1);
  recorder.onUserMessage("No resucitar la sesión eliminada");
  await store.flush();
  assert.equal(store.get(archiveId), undefined);
  console.log("ok: sustitución remota con la sesión abierta, fusión local y eliminación");
  console.log("ok: reinicio real, consulta selectiva sin regenerar el resumen, aislamiento y borrado");
}

app.whenReady().then(test).then(() => app.quit()).catch(err => { console.error(err); app.exit(1); });
