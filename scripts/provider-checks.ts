import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { DEFAULT_SETTINGS, type Settings } from "../src/shared/types";
import { pickProvider } from "../src/main/providers/provider-route";
import { catalogPrice, estimate, price } from "../src/main/providers/prices";
import { resourceChecks } from "./resource-checks";
import { Work } from "../src/main/agent/work";
import { TaskRoute } from "../src/main/providers/auto-model";
import type { EngineDeps } from "../src/main/providers/types";

export async function providerChecks() {
  await resourceChecks();
  assert.equal(catalogPrice({prompt:"-1",completion:"0"}),undefined);
  assert.equal(catalogPrice({prompt:null,completion:0}),undefined);
  const rate = catalogPrice({prompt:"0.000001",completion:"0.000002",request:".01"})!;
  assert.deepEqual(rate,{input:1,output:2,request:.01});
  assert.ok(estimate(rate,"hola","breve") > .01);
  assert.equal(price("openai",{id:"unknown",label:""}),undefined);
  const s = structuredClone(DEFAULT_SETTINGS);
  s.provider = "openai";
  s.providers.openai.model = "gpt-6.2-sol";
  s.providers.ollama.baseUrl = "http://192.0.2.1/v1";
  s.providers.basalt.baseUrl = "";
  let plan = false;
  const notices:string[] = [];
  const deps = {
    getSettings:()=>s,
    configuredProvider:(id:string) => id === "deepseek" || (plan && id === "chatgpt"),
    getCredentials:async (id:string) => {assert.equal(id,"ollama"); return {};},
    modelCatalog:async (cfg:Settings) => [{id:cfg.providers[cfg.provider].model,label:""}],
    emit:(e:{type:string}) => notices.push(e.type),
  } as unknown as EngineDeps;
  const signal = new AbortController().signal;
  const pick = () => pickProvider(s,deps,"Hola","breve",()=>undefined,signal);
  assert.equal((await pick())?.provider,"deepseek");
  s.providers.openai.model = "unknown";
  assert.equal(await pick(),undefined);
  plan = true;
  assert.equal((await pick())?.provider,"chatgpt");
  s.providerRouting = "local";
  assert.equal(await pick(),undefined);
  let count = 0, valid = true, body = "", auth:unknown;
  const server = createServer(async (req,res) => {
    count++;
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({models:[{name:"proxy",size:1,remote_host:"cloud"},{name:"embed",size:2},{name:"tiny:latest",size:3}]}));
      return;
    }
    auth = req.headers.authorization;
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({choices:[{finish_reason:valid ? "stop":"length",message:{content:"Hello"}}]}));
  });
  server.listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    s.providers.ollama.baseUrl = "http://127.0.0.1:" + addr.port + "/v1";
    const run = (q:string,protect=false) => new TaskRoute(s,deps,q,protect).delegate(signal);
    const q = 'Traduce al inglés: "Hola"';
    s.providerRouting = "primary";
    assert.equal(await run(q),undefined);
    s.providerRouting = "cost";
    assert.equal(await run(q,true),undefined);
    assert.equal(await run('Resume: "mi contraseña"'),undefined);
    assert.equal(await run("Continúa con lo anterior"),undefined);
    assert.equal(count,0);
    assert.equal(await run(q),"Hello");
    assert.equal(auth,undefined);
    const parsed = JSON.parse(body);
    assert.equal(parsed.model,"tiny:latest");
    assert.equal(parsed.messages.length,2);
    assert.equal(parsed.messages[1].content,q);
    assert.equal(parsed.tools,undefined);
    const work = new Work(deps);
    const steps = ["Resumir", "Traducir al inglés", "Verificar resultado"];
    const create = (text:string,protectedInput=false) => new TaskRoute(s,deps,text,protectedInput).steps;
    const plan = (done:number, extra = {}) => work.run("update_plan",{steps,done,...extra},signal,{approved:false});
    const before = count;
    work.router = create('Resume «no enviar»',true);
    await plan(0);
    work.router = create('Resume «no enviar» con mi contraseña');
    await plan(0);
    work.router = create("Los trenes salen a las ocho");
    await plan(0,{fragment:"datos de archivos"});
    assert.equal(count,before);
    await plan(0,{fragment:"Los trenes"});
    await plan(0,{fragment:"Los trenes"});
    assert.equal(count,before+2);
    assert.equal((await plan(3,{evidence:"Hello"})).isError,true);
    await plan(1,{source:0});
    assert.equal(count,before+4);
    assert.equal((await plan(3,{evidence:"inexistente"})).isError,true);
    assert.equal((await plan(3,{evidence:"Hello"})).isError,false);
    work.observe([{name:"files",input:{action:"write"},failed:false}],false);
    assert.equal((await plan(3,{evidence:"Hello"})).isError,true);
    work.router.stop();
    await plan(0,{fragment:"salen a las ocho"});
    assert.equal(count,before+4);
    const split = create("Texto: Los trenes salen a las ocho");
    for (const fragment of ["Los","trenes","salen","ocho"]) await split.run(steps,0,undefined,fragment,signal);
    assert.equal(count,before+10);
    await assert.rejects(split.run(steps,0,undefined,"trenes",AbortSignal.abort()));
    assert.equal(count,before+10);
    console.log("ok: límites, cancelación, privacidad de fragmentos y verificación del plan");
    valid = false;
    assert.equal(await run("Hola"),undefined);
    assert.equal(notices.at(-1),"notice");
    assert.equal(s.provider,"openai");
    console.log("ok: selección por precio, plan, aislamiento, Ollama simulado y recuperación");
  } finally { server.close(); }
}
