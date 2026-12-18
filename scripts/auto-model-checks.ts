import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../src/shared/types";
import { modelCatalog, TaskRoute, taskKind } from "../src/main/providers/auto-model";
import type { EngineDeps } from "../src/main/providers/types";

import { providerChecks } from "./provider-checks";

export async function checkAutoModel() {
  await providerChecks();
  const s = structuredClone(DEFAULT_SETTINGS);
  s.provider = "chatgpt";
  s.providers.chatgpt = { ...s.providers.chatgpt, model:"gpt-6.1-terra", vision:true, reasoningEffort:"high" };
  let count = 0;
  const deps = {
    emit() {},
    modelCatalog: modelCatalog(async () => {
      count++;
      return ["other/gpt-9-mini","gpt-8-mini-cloud","gpt-7-mini","gpt-6-luna","gpt-6-codex"].map(id =>
        ({ id, label:id, vision:id !== "gpt-7-mini", reasoningEfforts:["low","medium","high"] }));
    }),
  } as unknown as EngineDeps;
  const signal = new AbortController().signal;
  const route = (text:string, protect=false) => new TaskRoute(s, deps, text, protect);
  const ask = async (r:TaskRoute) => (await r.run(signal, async cfg => cfg.providers.chatgpt.model)).value;
  const base = "gpt-6.1-terra";
  assert.equal(taskKind("Mira la pantalla", false),"visual");
  assert.equal(await ask(route("Analiza mi repositorio")),base);
  assert.equal(await ask(route("Hola",true)),base);
  s.autoModel = false;
  assert.equal(await ask(route("Hola")),base);
  assert.equal(count,0);
  s.autoModel = true;
  const first = route("Hola");
  assert.equal(await ask(first),"gpt-6-luna");
  assert.equal(first.compact,true);
  assert.equal(await ask(first),base);
  assert.equal(first.compact,false);
  assert.equal(await ask(route("Programa una función en Python")),"gpt-6-codex");
  assert.equal(count,1);
  const tried:string[] = [];
  await route("Gracias").run(signal,async cfg => {
    tried.push(cfg.providers.chatgpt.model);
    if (cfg!==s) throw Object.assign(new Error("model not found"), {status:404});
    return "ok";
  });
  assert.deepEqual(tried,["gpt-6-luna",base]);
  assert.equal(await ask(route("Hola")),base);
  assert.equal(s.providers.chatgpt.reasoningEffort,"high");
  assert.equal(s.providers.chatgpt.model,base);
  const abort = AbortSignal.abort();
  await assert.rejects(route("Hola").run(abort,async () => assert.fail()),{name:"AbortError"});
  console.log("ok: selección, visión, adjuntos, caché, rechazo del modelo, cancelación y modo manual");
}
