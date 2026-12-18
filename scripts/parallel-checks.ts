import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Work } from "../src/main/agent/work";
import { parallelDrafts } from "../src/main/agent/parallel";
import { DEFAULT_SETTINGS } from "../src/shared/types";
import { SkillLibrary } from "../src/main/skills";
import { TaskRoute } from "../src/main/providers/auto-model";
import type { EngineDeps } from "../src/main/providers/types";

export async function checkParallel() {
  const signal=new AbortController().signal;
  const dir=mkdtempSync(join(tmpdir(),"lemo-lesson-"));
  try {
    const library=new SkillLibrary(dir);
    const learn=(await library.lessons("Ejecuta las pruebas"))!;
    learn.observe("run_command",{command:"npm test"},true,"error secreto",false);
    learn.correction("Usa pnpm en vez de npm");
    learn.observe("run_command",{command:"pnpm test"},false,"Código de salida: 0 (1 s)",false);
    assert.equal(learn.changes(false).pnpm,undefined);
    await library.saveLessons(learn.changes(true),signal);
    const reopened=new SkillLibrary(dir);
    assert.match((await reopened.lessons("Compila el proyecto"))!.guidance,/pnpm/);
    assert.equal((await reopened.lessons("Hola"))!.guidance,"");
    const negative=(await reopened.lessons("No prefiero respuestas breves"))!;
    assert.deepEqual(negative.changes(true),{});
    const decision=(await reopened.lessons("Prefiero el teclado"))!;
    await reopened.saveLessons(decision.changes(true),signal);
    assert.match((await reopened.lessons("Pulsa el botón"))!.guidance,/teclado/);
    const files=(await reopened.lessons("Archivo"))!;
    files.observe("files",{action:"read",path:"privado"},true,"secreto",false);
    files.observe("files",{action:"list"},false,"privado",false);
    files.observe("files",{action:"read"},false,"secreto",false);
    await Promise.all([library.saveLessons(files.changes(true),signal),library.saveLessons(files.changes(false),signal)]);
    const stored=readFileSync(join(dir,".lessons.json"),"utf8");
    assert.equal(JSON.parse(stored).files,2);
    assert.doesNotMatch(stored,/secreto|privado|npm test|teclado/);
    assert.match((await reopened.lessons("Lee el archivo"))!.guidance,/listar/);
    assert.equal((await reopened.lessons("Lee el archivo sin aprender"))!.guidance,"");
    await library.setLearning(false);
    assert.equal(await library.lessons("Compila el proyecto"),undefined);
    await library.saveLessons({files:1},signal);
    assert.equal(readFileSync(join(dir,".lessons.json"),"utf8"),stored);
  } finally {rmSync(dir,{recursive:true,force:true});}

  const s=structuredClone(DEFAULT_SETTINGS);
  s.provider="chatgpt";
  s.autoModel=true;
  s.providerRouting="local";
  s.stepAccess="all";
  s.providers.ollama.baseUrl="http://127.0.0.1:11434/v1";
  s.providers.basalt.baseUrl="";
  const deps={getSettings:()=>s,emit:()=>{},configuredProvider:()=>false,getCredentials:async()=>({}),
    modelCatalog:async()=>[{id:"tiny",label:"tiny",vision:true}]} as unknown as EngineDeps;
  const old=globalThis.fetch;
  let active=0,peak=0;
  const payloads:string[]=[];
  globalThis.fetch=async(url,init)=>{
    if (String(url).endsWith("/api/tags")) return Response.json({models:[{name:"tiny",size:1}]});
    assert.equal(String(url),"http://127.0.0.1:11434/v1/chat/completions");
    const body=String(init?.body);
    payloads.push(body);
    active++;
    peak=Math.max(peak,active);
    const first=body.includes("alfa");
    await new Promise(r=>setTimeout(r,first?50:5));
    active--;
    return Response.json({choices:[{finish_reason:"stop",message:{content:first?"Total: uno":"Total: dos"}}]});
  };
  try {
    const launch=async(text:string)=>{
      const work=new Work(deps);
      const draft=await work.begin(new TaskRoute(s,deps,text,false),signal);
      return {draft,work};
    };
    const {draft,work}=await launch("Resume cada fragmento por separado «alfa» y «beta»");
    assert.equal(peak,2);
    assert.equal(payloads.length,2);
    assert.ok(payloads.every(p=>p.includes("alfa")!==p.includes("beta")));
    assert.ok(draft && draft.indexOf("Total: uno")<draft.indexOf("Total: dos"));
    assert.equal(work.router?.conflictCount,1);
    const checks=["Total: uno","Total: dos"];
    assert.ok((await work.run("update_plan",{checks,evidence:"bien"},signal,{approved:false})).isError);
    assert.ok(!(await work.run("update_plan",{checks,evidence:"Uno en alfa y dos en beta"},signal,{approved:false})).isError);
    assert.match(work.summary,/Contraste/);
    peak=0;payloads.length=0;
    await launch("Resume y traduce al inglés «alfa»");
    assert.equal(peak,1);
    assert.equal(payloads.length,2);
    assert.match(payloads[1],/Total: uno/);
    const data=["alfa","beta","gamma"].map(x=>({kind:"text" as const,name:x+".txt",mime:"text/plain",data:Buffer.from(x),size:x.length}));
    const files=async()=>new Work(deps).begin(new TaskRoute(s,deps,"Compara los adjuntos",true,data),signal);
    peak=0;payloads.length=0;
    await files();
    assert.equal(peak,2);
    assert.equal(payloads.length,3);
    const repeated=await launch("Resume cada fragmento por separado «alfa» y «alfa»");
    assert.equal(payloads.length,4);
    assert.match(repeated.draft!,/Paso 2/);
    s.stepAccess="off";
    await files();
    assert.equal(payloads.length,4);
    const batch=await parallelDrafts([{index:1,run:async()=>"dos"},{index:0,run:async()=>{throw Error("fallo")}}],signal,()=>false);
    assert.deepEqual(batch,["Paso 2 — dos"]);
    await assert.rejects(parallelDrafts([{index:0,run:async()=>"no"}],AbortSignal.abort(),()=>false));
    console.log("ok: dos subagentes, separación, orden, conflictos, límites, cancelación y aprendizaje local");
  } finally {globalThis.fetch=old;}
}
