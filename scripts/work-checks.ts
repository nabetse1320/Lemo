import assert from "node:assert/strict";
import { Work, controlTool, type FieldWrite } from "../src/main/agent/work";
import { ComputerTurn, runComputerCalls } from "../src/main/providers/shared";
import type { EngineDeps } from "../src/main/providers/types";
import { DEFAULT_SETTINGS } from "../src/shared/types";

export async function checkWork() {
  const signal = new AbortController().signal;
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers[settings.provider].vision = true;
  settings.requireApproval = true;
  let local = true, allow = false, actions = 0, shots = 0, prompts = 0, empty = false;
  const deps = {
    getSettings: () => settings, emit: () => {},
    requestApproval: async () => { prompts++; return allow; },
    windowsUI: async (key?: string) => {
      if (!key) return { items: empty ? [] : [{name:"Botón",kind:"Button",key:"private-ref"}] };
      assert.equal(key, "private-ref");
      actions++;
      return {activated:true};
    },
    computer: { isLocal: () => local, afterInput: async () => {
      shots++;
      return { width:10,height:10,data:"test",mediaType:"image/jpeg" };
    } },
  } as unknown as EngineDeps;
  const ctx = () => new ComputerTurn("Prueba", signal, deps, settings);
  let turn = ctx();
  const call = (action:string, id?:number) => runComputerCalls([{id:"ui",name:"windows_ui",argumentsJson:JSON.stringify({ action,id })}], turn);
  local = false;
  assert.ok((await call("inspect")).results[0].isError);
  local = true;
  const snapshot = (await call("inspect")).results[0].text;
  assert.doesNotMatch(snapshot, /private-ref/);
  assert.ok((await call("activate",1)).results[0].isError);
  assert.equal(actions,0);
  assert.equal(shots,0);
  turn = ctx();
  allow = true;
  await call("inspect");
  await call("inspect");
  // Un control que sigue igual conserva su número; tras actuar llega la lista nueva sin pedirla.
  assert.ok((await call("activate",2)).results[0].isError);
  const pressed = await call("activate",1);
  assert.equal(pressed.images.length,1);
  assert.match(pressed.results[0].text,/Controles ahora: .*"id":1/);
  assert.doesNotMatch(pressed.results[0].text,/private-ref/);
  assert.equal(actions,1);
  assert.equal(prompts,2);
  empty = true;
  assert.equal((await call("inspect")).images.length,1);
  assert.equal(shots,2);
  const linux = { ...deps, windowsUI: undefined, linuxUI: deps.windowsUI };
  const host = new ComputerTurn("Prueba antiX", signal, linux, settings);
  const linuxCall = (action: string, id?: number) => runComputerCalls([
    {id:"linux", name:"linux_ui", argumentsJson:JSON.stringify({action,id})},
  ],host);
  assert.ok((await linuxCall("inspect")).results[0].isError);
  local = false;
  empty = false;
  assert.equal(JSON.parse((await linuxCall("inspect")).results[0].text)[0].name, "Botón");
  assert.equal((await linuxCall("activate",1)).images.length,1);
  assert.equal(actions,2);
  assert.equal(shots,3);
  assert.ok((await linuxCall("activate",7)).results[0].isError);
  assert.ok((await runComputerCalls([{id:"win", name:"windows_ui", argumentsJson:"{}"}],host)).results[0].isError);
  console.log("ok: AT-SPI, selección del equipo y comprobación visual en Linux");
  await checkFields();
  const work = new Work(deps);
  const close = () => work.run("update_plan",{steps:["Editar","Verificar"],done:2,evidence:"test"},signal,turn);
  assert.ok((await close()).isError);
  work.observe([{name:"run_command",input:{},failed:false,output:"Código de salida: 1 (1s)"}],false);
  work.observe([{name:"files",input:{action:"read"},failed:false}],false);
  assert.ok((await close()).isError);
  assert.equal(work.review("fin"),true);
  assert.equal(work.review("fin"),false);
  work.observe([{name:"run_command",input:{},failed:false,output:"Código de salida: 0 (1s)"}],false);
  assert.equal((await close()).isError,false);
  // Compartir en el chat no deja nada por confirmar, pero tampoco da por comprobado un cambio anterior.
  const sharing = new Work(deps);
  sharing.observe([{name:"files",input:{action:"share"},failed:false,output:"Compartí a.jpg"}],false);
  assert.equal(sharing.review("ahí lo tienes"),false);
  sharing.observe([{name:"files",input:{action:"mkdir"},failed:false,output:"ok"},{name:"files",input:{action:"share"},failed:false,output:"Compartí a.jpg"}],false);
  assert.equal(sharing.review("fin"),true);
  console.log("ok: permisos, referencias de Windows, captura alternativa, verificación y revisión limitada");
}

/** Casillas y campos de texto de windows_ui: estado, permiso, sustitución y marcadores secretos. */
async function checkFields() {
  const signal = new AbortController().signal;
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers[settings.provider].vision = true;
  settings.requireApproval = true;
  let allow = true, shots = 0;
  const prompts: string[] = [], writes: (FieldWrite & {key:string})[] = [], presses: string[] = [];
  const deps = {
    getSettings: () => settings, emit: () => {},
    requestApproval: async (text:string) => { prompts.push(text); return allow; },
    windowsUI: async (key: string | undefined, _signal: AbortSignal, write?: FieldWrite) => {
      if (!key) return { items: [
        {name:"Avisos",kind:"CheckBox",state:"off",key:"ref-casilla"},
        {name:"Notas",kind:"Edit",state:"filled",key:"ref-campo"},
      ] };
      if (!write) { presses.push(key); return {activated:true,state:"on"}; }
      if (!write.replace) return {written:false,reason:"filled"};
      writes.push({key,...write});
      return {written:true,matches:write.text !== "cortado"};
    },
    computer: { isLocal: () => true, afterInput: async () => {
      shots++;
      return { width:10,height:10,data:"test",mediaType:"image/jpeg" };
    } },
  } as unknown as EngineDeps;
  const turn = () => new ComputerTurn("Prueba", signal, deps, settings);
  const call = async (t:ComputerTurn, input:Record<string,unknown>) => {
    const out = await runComputerCalls([{id:"ui",name:"windows_ui",argumentsJson:JSON.stringify(input)}], t);
    return {...out.results[0],images:out.images.length};
  };

  let t = turn();
  const listed = JSON.parse((await call(t,{action:"inspect"})).text);
  assert.deepEqual(listed,[{id:1,name:"Avisos",kind:"CheckBox",state:"off"},{id:2,name:"Notas",kind:"Edit",state:"filled"}]);

  // Llamadas mal formadas: ni permiso ni efecto, y el id sigue valiendo.
  for (const bad of [{action:"write",id:1,text:"x"},{action:"write",id:2},{action:"activate",id:2},
    {action:"write",id:2,text:"x".repeat(10_001)},{action:"write",id:2,text:"{{secret:abcdef.usuario}}",replace:true}])
    assert.ok((await call(t,bad)).isError);
  assert.deepEqual([prompts.length,writes.length,presses.length],[0,0,0]);

  // Un campo con texto no se toca sin replace, y se puede repetir con el mismo id.
  const filled = await call(t,{action:"write",id:2,text:"nuevo"});
  assert.ok(filled.isError);
  assert.match(filled.text,/replace=true/);
  assert.match(prompts[0],/escribir en «Notas»/);
  const done = await call(t,{action:"write",id:2,text:"nuevo",replace:true});
  assert.deepEqual([done.isError,done.images],[false,1]);
  assert.match(done.text,/contiene el texto pedido/);
  assert.deepEqual(writes,[{key:"ref-campo",text:"nuevo",replace:true}]);
  assert.match((await call(t,{action:"write",id:2,text:"cortado",replace:true})).text,/distinto del pedido/);
  assert.match((await call(t,{action:"activate",id:1})).text,/Estado: on/);
  assert.deepEqual([presses.length,shots,prompts.length],[1,3,1]);

  // Sin permiso no se escribe.
  allow = false;
  t = turn();
  await call(t,{action:"inspect"});
  assert.ok((await call(t,{action:"write",id:2,text:"no",replace:true})).isError);
  assert.equal(writes.length,2);

  // En el portátil (AT-SPI) no existe write.
  const linux = {...deps,linuxUI:deps.windowsUI,computer:{isLocal:()=>false}} as unknown as EngineDeps;
  assert.deepEqual(controlTool(linux).parameters.properties.action.enum,["inspect","activate","batch"]);
  assert.ok(controlTool(deps).parameters.properties.action.enum.includes("write"));
  allow = true;
  const host = new Work(linux);
  await host.run("linux_ui",{action:"inspect"},signal,{approved:true});
  assert.ok((await host.run("linux_ui",{action:"write",id:2,text:"no",replace:true},signal,{approved:true})).isError);
  assert.equal(writes.length,2);
  console.log("ok: casillas y campos de windows_ui, sustitución explícita, marcadores secretos y permisos");
}
