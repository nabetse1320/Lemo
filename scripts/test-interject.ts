// Pruebas de los mensajes escritos mientras Lemo trabaja (providers/interject.ts y router.ts): el router
// con el motor de Chat Completions contra un servidor compatible con OpenAI falso. Las ejecuta
// scripts/test-interject.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { checkWork } from "./work-checks";
await checkWork();
import { checkBatch } from "./batch-checks";
await checkBatch();
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { RecoveryStore, type RecoverySlot } from "../src/main/agent/recovery";
import { SkillLibrary } from "../src/main/skills";
import { checkReliability } from "./reliability-checks";
await checkReliability();
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_SETTINGS, type AssistantEvent, type Settings } from "../src/shared/types";
import { exhaustedQuota, compatibleBackups } from "../src/main/providers/quota";
import { AssistantRouter } from "../src/main/providers/router";
import type { EngineDeps } from "../src/main/providers/types";

type Body = { messages: Array<{ role: string; content: unknown }> };
type Reply = { delayMs: number; quota?:boolean; write?:boolean; text?: string; toolCall?: boolean; decision?: boolean };

/** Servidor falso: responde en orden lo de `replies` (en streaming) y guarda cada petición. */
function fakeServer(replies: Reply[]): Promise<{ url: string; bodies: Body[]; close: () => void }> {
  const bodies: Body[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (!req.url?.endsWith("/chat/completions")) {
        res.writeHead(404).end();
        return;
      }
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body);
      const reply = replies.shift() ?? { delayMs: 0, text: "fin" };
      setTimeout(() => {
        if (reply.quota) {
          res.writeHead(402,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"insufficient_quota",message:"No balance"}}));
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (delta: unknown, finish: string | null): void => {
          res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
        };
        if (reply.text) send({ role: "assistant", content: reply.text }, null);
        if (reply.toolCall || reply.decision || reply.write) {
          send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: reply.decision
            ? { name: "ask_user", arguments: JSON.stringify({ question: "¿Qué formato?", options: ["PDF", "HTML"] }) }
            : reply.write ? {name:"files",arguments:JSON.stringify({action:"write",path:"demo.txt",content:"demo"})} : { name: "noop", arguments: "{}" } }] }, null);
          send({}, "tool_calls");
        } else {
          send({}, "stop");
        }
        res.write("data: [DONE]\n\n");
        res.end();
      }, reply.delayMs);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}/v1`, bodies, close: () => server.close() });
    });
  });
}

function makeRouter(url: string, events: AssistantEvent[], requestApproval: EngineDeps["requestApproval"] = async () => true, override?:(s:Settings,d:EngineDeps)=>void, slot?:RecoverySlot): AssistantRouter {
  const settings: Settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = "custom";
  settings.providers.custom = { ...settings.providers.custom, model: "fake", baseUrl: url, vision: false };
  settings.memory = false;
  settings.webSearch = false;
  const deps = {
    getSettings: () => settings,
    emit: (e: AssistantEvent) => events.push(e),
    requestApproval,
    getCredentials: async () => ({}),
    getSearchKey: () => undefined,
    memory: { list: () => [] },
    hands: { isEnabled: () => false, promptSection: async () => "" },
    computer: {
      reset: async () => {},
      promptSection: () => "",
      isLocal: () => false,
      targetLabel: () => "prueba",
      describe: () => "acción",
    },
  } as unknown as EngineDeps;
  override?.(settings,deps);
  return new AssistantRouter(deps,override ? {recovery:()=>slot,getTranscript:()=>[{role:"user",text:"semilla previa 843",at:1}]} : {});
}

{
  const dir=mkdtempSync(join(tmpdir(),"lemo-learn-"));
  const server=await fakeServer([]);
  const router=()=>makeRouter(server.url,[],async()=>true,(_s,d)=>{d.skills=new SkillLibrary(dir);});
  try {
    await router().send("Prefiero el teclado en vez del ratón.");
    await router().send("Pulsa el botón verde.");
    assert.match(JSON.stringify(server.bodies.at(-1)),/prefiere atajos de teclado/);
    await router().send("Pulsa el botón sin aprender.");
    assert.doesNotMatch(JSON.stringify(server.bodies.at(-1)),/prefiere atajos de teclado/);
    await router().send("Prefiero respuestas breves.");
    await router().send("Explica las opciones de transporte.");
    assert.match(JSON.stringify(server.bodies.at(-1)),/prefiere respuestas breves/);
    console.log("ok: aprendizaje entre sesiones reales del router con proveedor simulado y exclusión por petición");
  } finally {server.close();rmSync(dir,{recursive:true,force:true});}
}
assert.ok(exhaustedQuota({code:"subscription_sharing_usage_limit_exceeded"}));
assert.ok(exhaustedQuota({status:400,error:{error:{message:"Your credit balance is too low"}}}));
assert.ok(exhaustedQuota({status:429,error:{code:"insufficient_quota"}}));
{
  const dir=mkdtempSync(join(tmpdir(),"lemo-restart-"));
  const key=randomBytes(32);
  const slot={id:"restart",store:new RecoveryStore(dir,key),at:Date.now()};
  const server=await fakeServer([{delayMs:0,write:true},{delayMs:650,text:"inacabado"},
    {delayMs:0,write:true},{delayMs:0,text:"No se repitió."}]);
  let writes=0;
  const events:AssistantEvent[]=[];
  const start=()=>makeRouter(server.url,events,async()=>true,(_s,d)=>{
    d.hands={isEnabled:()=>true,promptSection:async()=>"",describe:()=>"prueba",run:async()=>{
      assert.equal(slot.store.list()[0].uncertain.length,1);
      writes++;
      return {text:"Bytes comprobados.",isError:false};
    }} as unknown as EngineDeps["hands"];
  },slot);
  try {
    const first=start();
    const running=first.send("Escribe el informe.");
    for(let i=0;i<200 && server.bodies.length<2;i++) await new Promise(r=>setTimeout(r,10));
    assert.equal(server.bodies.length,2);
    first.stop(true);
    await running;
    slot.store=new RecoveryStore(dir,key);
    const saved=slot.store.list()[0];
    assert.equal(saved.completed.length,1);
    await start().send(saved.request,[],saved);
    assert.equal(writes,1);
    assert.match(JSON.stringify(server.bodies[2]),/Tarea recuperada/);
    assert.match(JSON.stringify(server.bodies[3]),/ya intentada/);
    assert.equal(slot.store.list().length,0);
    console.log("ok: reinicio con otro router y almacén, sin repetir la escritura completada");
  } finally {server.close();rmSync(dir,{recursive:true,force:true});}
}
assert.equal(exhaustedQuota({status:429,message:"Too many requests"}),false);
assert.equal(exhaustedQuota({status:401,code:"quota_exceeded"}),false);
assert.equal(exhaustedQuota(new Error("network timeout")),false);
{
  const primary = await fakeServer([{delayMs:1,write:true,text:"He empezado."},{delayMs:1,quota:true},{delayMs:1,text:"Otra tarea"}]);
  const first = await fakeServer([{delayMs:1,quota:true}]);
  const second = await fakeServer([{delayMs:1,write:true},{delayMs:1,text:"Terminado."}]);
  let writes = 0;
  const events: AssistantEvent[] = [];
  try {
    const router = makeRouter(primary.url,events,async()=>true,(s,d)=>{
      s.quotaBackups = ["custom","openai","ollama","basalt"];
      s.providers.ollama = {baseUrl:first.url,model:"one",vision:false};
      s.providers.basalt = {baseUrl:second.url,model:"two",vision:false};
      d.configuredProvider = () => false;
      assert.deepEqual(compatibleBackups(s,d,new Set(["custom"]),[],true),[]);
      d.hands = {isEnabled:()=>true,promptSection:async()=>"",describe:()=>"prueba",run:async()=>{
        writes++;
        return {text:"Bytes comprobados. Resultado único 891",isError:false};
      }} as unknown as EngineDeps["hands"];
    });
    await router.send("Escribe el informe.");
    assert.equal(writes,1);
    assert.equal(first.bodies.length,1,JSON.stringify(events));
    assert.equal(second.bodies.length,2);
    assert.match(JSON.stringify(second.bodies[1]),/no se repitió/);
    const body=JSON.stringify(second.bodies[0]);
    assert.match(body,/semilla previa 843/);
    assert.match(body,/Escribe el informe/);
    assert.match(body,/Resultado único 891/);
    assert.match(body,/demo.txt/);
    assert.equal(events.filter(e=>e.type==="message_done").length,1);
    assert.equal(events.filter(e=>e.type==="error").length,0);
    const done = events.find(e=>e.type==="message_done");
    assert.equal(done?.text,"He empezado.\n\nTerminado.");
    await router.send("Otra tarea");
    assert.equal(primary.bodies.length,3);
    console.log("ok: cuota tras escritura, dos respaldos, un cierre, contexto y retorno al principal");
  } finally {primary.close();first.close();second.close();}
}

// Exhaust a ChatGPT stream at the verification boundary. A different SDK must
// inherit the plan without launching the workers a second time.
{
  const fetchBefore = globalThis.fetch;
  const events:AssistantEvent[] = [];
  const bodies:any[] = [];
  try {
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const sse = (v:unknown) => "data: "+JSON.stringify(v)+"\n\n";
      let data:string;
      if (bodies.length === 1) {
        assert.ok(String(url).endsWith("/responses"));
        data = "event: response.failed\n"+sse({type:"response.failed",response:{error:{
          code:"subscription_sharing_usage_limit_exceeded",message:"Quota"
        }}});
      } else {
        assert.ok(String(url).startsWith("http://127.0.0.1:12182/"));
        const delta = bodies.length === 2 ? {tool_calls:[{index:0,id:"verify",type:"function",function:{
          name:"update_plan",arguments:JSON.stringify({checks:["lluvia","rain"],evidence:"rain significa lluvia",blocked:false})
        }}]} : {content:"Rain."};
        data = sse({choices:[{index:0,delta,finish_reason:bodies.length === 2 ? "tool_calls" : "stop"}]})+"data: [DONE]\n\n";
      }
      return new Response(data,{headers:{"content-type":"text/event-stream"}});
    };
    const router = makeRouter("http://127.0.0.1:12182/v1",events,async()=>false,(s,d)=>{
      s.provider = "chatgpt";
      s.autoModel = false;
      s.quotaBackups = ["custom"];
      d.getCredentials = async id=>id === "chatgpt" ? {accessToken:"fake-primary-key"} : {};
    });
    await router.send("Resume y traduce al inglés «La lluvia llegó».");
    assert.equal(bodies.length,3,JSON.stringify(events).slice(-800));
    assert.equal(bodies[1].tools.length,1);
    assert.equal(bodies[1].tools[0].function.name,"update_plan");
    assert.match(JSON.stringify(bodies[1]),/La lluvia llegó/);
    assert.equal(events.filter(e=>e.type==="notice" && e.text.startsWith("Plan · 0/3")).length,1);
    assert.ok(events.some(e=>e.type==="notice" && e.text.startsWith("Plan · 3/3")));
    assert.ok(events.some(e=>e.type==="message_done" && e.text==="Rain."));
    console.log("ok: cambio de Responses a Chat Completions en plena verificación sin reiniciar el plan");
  } finally {globalThis.fetch = fetchBefore;}
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p: { text?: string }) => p.text ?? "").join("");
  return "";
}

const item = (id: string, text: string) => ({ id, text, record: text, attachments: [] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 1. A mitad de la tarea: el mensaje va con los resultados de la herramienta, en la siguiente petición.
{
  const srv = await fakeServer([{ delayMs: 300, text: "Reviso…", toolCall: true }, { delayMs: 0, text: "Hecho, en azul." }]);
  const events: AssistantEvent[] = [];
  const router = makeRouter(srv.url, events);
  assert.equal(router.interject(item("a", "x")), false, "sin nada en curso no se encola");
  const run = router.send("pinta la casa");
  await sleep(50);
  assert.equal(router.busy, true);
  assert.equal(router.interject(item("m1", "mejor en azul")), true);
  await run;
  srv.close();
  assert.equal(srv.bodies.length, 2);
  const second = srv.bodies[1].messages;
  const last = second[second.length - 1];
  assert.equal(last.role, "user");
  assert.match(textOf(last.content), /mientras trabajabas[\s\S]*mejor en azul/);
  assert.equal(second[second.length - 2].role, "tool", "va justo después del resultado de la herramienta");
  const read = events.filter((e) => e.type === "interjection_read");
  assert.deepEqual(read, [{ type: "interjection_read", ids: ["m1"], text: "mejor en azul" }]);
  assert.equal(router.busy, false);
  console.log("ok: mensaje leído a mitad de la tarea");
}

// 2. Durante la respuesta final (sin herramientas): va como petición nueva al terminar.
{
  const srv = await fakeServer([{ delayMs: 300, text: "Listo." }, { delayMs: 0, text: "Vale, también eso." }]);
  const events: AssistantEvent[] = [];
  const router = makeRouter(srv.url, events);
  const run = router.send("hola");
  await sleep(50);
  assert.equal(router.interject(item("m2", "y otra cosa")), true);
  await run;
  srv.close();
  assert.equal(srv.bodies.length, 2);
  const msgs = srv.bodies[1].messages;
  assert.equal(textOf(msgs[msgs.length - 1].content), "y otra cosa");
  assert.equal(msgs[msgs.length - 2].role, "assistant");
  const order = events.filter((e) => e.type === "message_done" || e.type === "interjection_read").map((e) => e.type);
  assert.deepEqual(order, ["message_done", "interjection_read", "message_done"]);
  console.log("ok: mensaje tras la respuesta final va como petición nueva");
}

// 3. Detener descarta la cola y avisa.
{
  const srv = await fakeServer([{ delayMs: 300, text: "Reviso…", toolCall: true }]);
  const events: AssistantEvent[] = [];
  const router = makeRouter(srv.url, events);
  const run = router.send("tarea larga");
  await sleep(50);
  router.interject(item("m3", "no importa"));
  router.stop();
  await run;
  srv.close();
  assert.equal(srv.bodies.length, 1);
  assert.deepEqual(events.filter((e) => e.type === "interjection_dropped"), [{ type: "interjection_dropped", ids: ["m3"] }]);
  assert.equal(events.some((e) => e.type === "interjection_read"), false);
  console.log("ok: detener descarta la cola");
}

// 4. Una respuesta detenida al abrir otra sesión no debe acabar en su historial.
{
  const srv = await fakeServer([{delayMs: 300, text: "respuesta antigua"}, {delayMs: 0, text: "fin"}]);
  const events: AssistantEvent[] = [];
  const router = makeRouter(srv.url, events);
  try {
    const run = router.send("primera tarea");
    await sleep(50);
    router.loadHistory([{role:"user", text:"segunda tarea pendiente", at:1}]);
    await run;
    assert.equal(events.some(e => e.type === "message_done"), false);
    await router.send("sigue");
    const messages = srv.bodies.at(-1)!.messages.map(m => textOf(m.content));
    assert.ok(messages.includes("segunda tarea pendiente"));
    assert.ok(!messages.includes("primera tarea"));
    assert.equal(events.filter(e => e.type === "message_done").length, 1);
    console.log("ok: una sesión interrumpida no escribe en la siguiente");
  } finally {
    srv.close();
  }
}

for (const cancel of [false, true]) {
  const srv = await fakeServer([
    {delayMs: 0, text: "¿Quieres que continúe?"},
    {delayMs: 0, decision: true},
    {delayMs: 0, text: "fin"},
  ]);
  try {
    const events: AssistantEvent[] = [];
    let prompts = 0;
    const router = makeRouter(srv.url, events, async (question, opts) => {
      prompts++;
      assert.equal(question, "¿Qué formato?");
      assert.deepEqual(opts?.choices, ["PDF", "HTML"]);
      if (!cancel) opts?.select?.(1);
      return !cancel;
    });
    await router.send("Exporta el informe");
    assert.equal(prompts, 1);
    assert.equal(srv.bodies.length, 3);
    const messages = srv.bodies[2].messages;
    assert.equal(messages.filter(m => m.role === "user").length, 1);
    assert.equal(messages.at(-1)?.role, "tool");
    assert.match(textOf(messages.at(-1)?.content), cancel ? /No autorizado/ : /HTML/);
    assert.equal(events.filter(e => e.type === "message_done").length, 1);
    console.log("ok: pausa de trámite y " + (cancel ? "cancelación" : "elección con reanudación"));
  } finally {
    srv.close();
  }
}

{
  const srv = await fakeServer(Array.from({length: 3}, () => ({delayMs: 0, text: "¿Empiezo?"})));
  try {
    await makeRouter(srv.url, []).send("Haz el informe");
    assert.equal(srv.bodies.length, 2);
    console.log("ok: reintento limitado");
  } finally {
    srv.close();
  }
}

import { ComputerTurn, runComputerCalls } from "../src/main/providers/shared";
import { runFs } from "../src/hands-core/fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

{
  let clicks = 0;
  let shots = 0;
  const deps = {
    emit() {},
    computer: {
      describe: () => "acción simulada",
      isLocal: () => false,
      execute: async () => { clicks++; return "OK"; },
      screenshot: async () => {
        if (++shots === 2) throw new Error("sin pantalla");
        return { data: "imagen", mediaType: "image/png", width: 10, height: 10 };
      },
    },
  } as unknown as EngineDeps;
  const ctx = new ComputerTurn("prueba", new AbortController().signal, deps, { ...DEFAULT_SETTINGS, requireApproval: false });
  const click = { id: "1", name: "computer", argumentsJson: JSON.stringify({ action: "left_click", coordinate: [1, 1] }) };
  const ask = { id: "2", name: "ask_user", argumentsJson: "{}" };
  const mixed = await runComputerCalls([click, ask], ctx);
  assert.ok(mixed.results.every(r => r.isError));
  assert.equal(clicks, 0);
  assert.equal((await runComputerCalls([ask], ctx)).results[0].isError, true);
  assert.equal((await runComputerCalls([click], ctx)).images[0].data, "imagen");
  assert.match((await runComputerCalls([click], ctx)).results[0].text, /Falló la captura/);
  assert.equal(clicks, 2);
  console.log("ok: lote bloqueado, pregunta inválida y captura automática con y sin imagen");
}

{
  const workspace = await mkdtemp(join(tmpdir(), "lemo-verify-"));
  try {
    const ctx = { workspace, home: workspace, flavor: process.platform === "win32" ? "win32" as const : "posix" as const, trash: async () => "" };
    const path = "texto.txt";
    const created = await runFs({ op: "write", path, content: "uno\r\ndos" }, ctx);
    const edited = await runFs({ op: "edit", path, old_text: "uno\ndos", new_text: "uno\ntres" }, ctx);
    assert.ok(created.op === "write" && created.verified);
    assert.ok(edited.op === "edit" && edited.verified);
    assert.equal(await readFile(join(workspace, path), "utf8"), "uno\r\ntres");
    console.log("ok: escritura y edición verificadas, conservando CRLF");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
