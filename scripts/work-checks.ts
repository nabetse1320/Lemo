import assert from "node:assert/strict";
import { Work } from "../src/main/agent/work";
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
  assert.ok((await call("activate",1)).results[0].isError);
  assert.equal((await call("activate",2)).images.length,1);
  assert.ok((await call("activate",2)).results[0].isError);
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
  assert.ok((await linuxCall("activate",1)).results[0].isError);
  assert.ok((await runComputerCalls([{id:"win", name:"windows_ui", argumentsJson:"{}"}],host)).results[0].isError);
  console.log("ok: AT-SPI, selección del equipo y comprobación visual en Linux");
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
  console.log("ok: permisos, referencias de Windows, captura alternativa, verificación y revisión limitada");
}
