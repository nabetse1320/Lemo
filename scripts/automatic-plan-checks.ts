import assert from "node:assert/strict";
import { automaticPlan, needsPlan, includesFinding } from "../src/main/agent/automatic-plan";
import { Work } from "../src/main/agent/work";
import { TaskRoute } from "../src/main/providers/auto-model";
import type { EngineDeps } from "../src/main/providers/types";
import { DEFAULT_SETTINGS } from "../src/shared/types";

export async function checkAutomaticPlan() {
  assert.ok(includesFinding("El tren parte a las ocho","Paso 1: «El tren parte» (confirmado)"));
  assert.ok(includesFinding("Azul","Texto del archivo: Azul"));
  assert.ok(!includesFinding("El tren parte a las ocho","Paso 1: «El tren parte a las nueve»"));
  const signal = new AbortController().signal;
  const settings = structuredClone(DEFAULT_SETTINGS);
  const events:string[] = [];
  const deps = {emit:(e:{text?:string})=>events.push(e.text ?? ""),getSettings:()=>settings} as unknown as EngineDeps;
  const setup = async (text:string) => {
    const work = new Work(deps);
    await work.begin(new TaskRoute(settings,deps,text,false),signal);
    assert.equal(work.incomplete,true);
    return work;
  };
  assert.equal(automaticPlan("Hola"),undefined);
  assert.equal(automaticPlan('Resume «Lee el archivo y pulsa el botón»'),undefined);
  assert.equal(automaticPlan("¿Cómo puedo abrir la ventana y pulsar el botón?"),undefined);
  assert.ok(needsPlan("Investiga las opciones y prepara un informe"));
  const close = (w:Work, checks:string[]) => w.run("update_plan",{
    done:checks.length+1,checks,evidence:"Resultado contrastado con los datos"
  },signal,{approved:false});
  const text = Buffer.from("Color solicitado: Azul");
  const files = [
    {kind:"text" as const,name:"a.txt",mime:"text/plain",size:text.length,data:text},
    {kind:"image" as const,name:"b.png",mime:"image/png",size:3,data:Buffer.from("png")},
  ];
  const w = new Work(deps);
  await w.begin(new TaskRoute(settings,deps,"¿Dónde está el botón del color solicitado?",true,files),signal);
  assert.ok(w.review("Azul"));
  assert.ok((await close(w,["Azul"])).isError);
  assert.ok((await close(w,["Amarillo","a la derecha"])).isError);
  assert.ok((await close(w,["Azul","ok"])).isError);
  assert.equal((await close(w,["Azul","Azul a la derecha"])).isError,false);
  assert.equal(w.incomplete,false);
  const desktop = await setup("Pulsa el botón Azul de la ventana");
  const ui = (action:string) => ({name:"computer",input:{action},failed:false});
  desktop.observe([ui("screenshot")],true);
  const result = ["Azul localizado","Pantalla cambiada"];
  assert.ok((await close(desktop,result)).isError);
  desktop.observe([ui("left_click")],false);
  assert.ok((await close(desktop,result)).isError);
  desktop.observe([ui("screenshot")],true);
  assert.equal((await close(desktop,result)).isError,false);
  const file = await setup("Lee el archivo y guarda una copia");
  const io = (action:string,path:string) => ({name:"files",input:{action,path},failed:false,output:"texto"});
  file.observe([io("read","a")],false);
  file.observe([io("write","b")],false);
  file.observe([io("read","a")],false);
  assert.ok((await close(file,["Leído origen","Copia guardada"])).isError);
  file.observe([io("read","b")],false);
  assert.equal((await close(file,["Leído origen","Copia leída"])).isError,false);
  const code = await setup("Modifica el código y ejecuta las pruebas del proyecto");
  const test = {name:"run_command",input:{command:"npm test"},output:"Código de salida: 0 (2s)",failed:false};
  code.observe([test],false);
  code.observe([{...io("edit","src"),output:"Bytes comprobados."}],false);
  assert.ok((await close(code,["Cambio guardado","Pruebas pasadas"])).isError);
  code.observe([test],false);
  assert.equal((await close(code,["Cambio guardado","Pruebas pasadas"])).isError,false);
  const paused = await setup("Organiza y compara los resultados");
  assert.ok(paused.review("¿Quieres que empiece?"));
  paused.redirect();
  assert.equal(paused.incomplete,false);
  assert.ok(events.some(t => t.startsWith("Plan · 3/3")));
  console.log("ok: petición natural, fuentes, objetivo pendiente, lectura de destino, captura y pruebas tras editar");
}
