import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../src/shared/types";
import { TaskRoute } from "../src/main/providers/auto-model";
import { Work } from "../src/main/agent/work";
import type { EngineDeps } from "../src/main/providers/types";

export async function resourceChecks() {
  const signal = new AbortController().signal;
  const s = structuredClone(DEFAULT_SETTINGS);
  s.provider = "chatgpt";
  s.providers.ollama.baseUrl = "http://127.0.0.1:11434/v1";
  s.providers.basalt.baseUrl = "";
  const payloads:string[] = [];
  let vision = true, activated = 0, allow = false, linux = false, reply = "Aprobación azul";
  const focus = "Seleccionar Azul";
  const desktop = async (id?:string) => {
    if (!id) return {items:[{name:"Azul",kind:"Button",key:"ref-privada"}]};
    activated++;
    return {activated:true};
  };
  const deps = {
    getSettings:()=>s, emit:()=>{}, configuredProvider:()=>false, getCredentials: async()=>({}),
    modelCatalog:async()=>[{id:"tiny",label:"tiny",vision}],
    requestApproval:async()=>allow, windowsUI:desktop, computer:{isLocal:()=>!linux},
  } as unknown as EngineDeps;
  const approval = {approved:false};
  const plan = {steps:["Leer archivo","Verificar"],done:0,focus};
  const create = (attached=false) => {
    const work = new Work(deps);
    const data = Buffer.from("Contenido de la carta");
    work.router = new TaskRoute(s,deps,focus,attached,attached ? [
      {name:"dato.txt",kind:"text",size:data.length,path:"ruta-oculta",mime:"text/plain",data}
    ] : []).steps;
    return work;
  };
  const file = {name:"files",input:{action:"read",path:"ruta-oculta"},output:"ruta-oculta en PC (líneas 1-1 de 1):\nDatos de ventas",failed:false};
  const screen = {name:"computer",input:{action:"screenshot"},failed:false};
  const shot = {data:"dGVzdA==",mediaType:"image/png"};
  const old = globalThis.fetch;
  globalThis.fetch = async (url,init) => {
    if (String(url).endsWith("/api/tags")) return Response.json({models:[{name:"tiny",size:1}]});
    assert.equal(String(url),"http://127.0.0.1:11434/v1/chat/completions");
    payloads.push(String(init?.body));
    return Response.json({choices:[{finish_reason:"stop",message:{content:reply}}]});
  };
  try {
    for (const access of ["off","same","all"] as const) {
      s.stepAccess = access;
      const work = create();
      await work.run("update_plan",plan,signal,approval);
      work.observe([file],false);
      await work.assist([file],signal);
      assert.equal(payloads.length,access === "all" ? 1 : 0);
    }
    assert.match(payloads[0],/Datos de ventas/);
    const work = create();
    await work.run("update_plan",plan,signal,approval);
    await work.assist([{...file,input:{action:"read",path:".env"}}],signal);
    await work.assist([{...file,output:file.output+" password"}],signal);
    await work.assist([file,screen],signal,shot);
    await work.assist([{...file,failed:true}],signal);
    await work.assist([{...screen,name:"camera"}],signal,shot);
    await work.assist([{...screen,input:{action:"left_click"}}],signal,shot);
    assert.equal(payloads.length,1);
    vision = false;
    await work.assist([screen],signal,shot);
    assert.equal(payloads.length,1);
    vision = true;
    const visual = create();
    await visual.run("update_plan",plan,signal,approval);
    const answer = await visual.assist([screen],signal,shot);
    assert.ok(answer?.includes(reply));
    assert.match(payloads[1],/data:image\/png;base64,dGVzdA==/);
    const attachment = create(true);
    const result = await attachment.run("update_plan",{...plan,attachment:1},signal,approval);
    assert.ok(result.text.includes(reply));
    assert.match(payloads[2],/Contenido de la carta/);
    for (const host of [false,true]) {
      linux = host;
      deps.linuxUI = host ? desktop : undefined;
      const w = create();
      await w.run("update_plan",plan,signal,approval);
      const inspect = await w.run(w.toolName,{action:"inspect"},signal,approval);
      const obs = [{name:w.toolName,input:{action:"inspect"},output:inspect.text,failed:false}];
      w.observe(obs,false);
      reply = "1";
      const proposal = await w.assist(obs,signal);
      assert.match(proposal ?? "",/id 1\./);
      assert.equal(activated,0);
      allow = host;
      const act = await w.run(w.toolName,{action:"activate",id:1},signal,approval);
      assert.equal(act.isError,!host);
      assert.equal(activated,host ? 1 : 0);
      assert.ok((await w.run(w.toolName,{action:"activate",id:1},signal,approval)).isError);
    }
    assert.doesNotMatch(payloads.join(""),/ruta-oculta|ref-privada|password/);
    console.log("ok: permisos por equipo, archivos, adjuntos, visión, control delegado y autorización");
  } finally {globalThis.fetch = old;}
}
