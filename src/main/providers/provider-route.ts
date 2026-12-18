import { randomUUID } from "node:crypto";
import { providerHeaders } from "./shared";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { getProvider, normalizeApiBaseUrl, type ModelInfo, type ProviderId, type Settings } from "../../shared/types";
import type { EngineDeps } from "./types";
import { attachmentSupport, modelAccepts } from "../../shared/attachments";
import { chatContent, claudeContent, responsesContent, type EngineAttachment } from "./attachments";
import { estimate, price } from "./prices";

export type Choice = { provider: ProviderId; model: string; reason: string; url?: string };
const localIds = ["ollama","basalt","custom"] as const;
const paid = ["openai","anthropic","gemini","deepseek","openrouter"] as const;

function loopback(raw: string) {
  if (!raw) return;
  try {
    const url = new URL(normalizeApiBaseUrl(raw));
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
        ["127.0.0.1","localhost","[::1]"].includes(url.hostname)) return url.href.replace(/\/+$/, "");
  } catch { /* Invalid or incomplete local connection. */ }
}

export async function bounded<T>(work: Promise<T>, ms: number, fallback: T) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback),ms); })]);
  } catch { return fallback; }
  finally { clearTimeout(timer); }
}

async function installed(url: string): Promise<string[]> {
  // Ollama also exposes cloud proxies in /v1/models. Only use installed weights.
  const res = await fetch(url.replace(/\/v1$/, "") + "/api/tags", {redirect:"error", signal:AbortSignal.timeout(650)});
  if (!res.ok) return [];
  const data = await res.json() as {models:{name:string; size:number; remote_host?:string; remote_model?:string}[]};
  return data.models.filter(m => m.size > 0 && !m.remote_host && !m.remote_model)
    .sort((a,b) => a.size-b.size).map(m => m.name);
}

export async function pickProvider(s: Settings, deps: EngineDeps, text: string, kind: string,
  preferred: (models: ModelInfo[], provider: ProviderId) => ModelInfo | undefined, signal: AbortSignal, step = false, media?: EngineAttachment): Promise<Choice | undefined> {
  if (!s.autoModel || !deps.configuredProvider || !deps.modelCatalog ||
      !["local","cost"].includes(s.providerRouting) || !s.providers[s.provider].model.trim()) return;
  const catalog = async (id: ProviderId, ms = 1600) => {
    const models = await bounded(Promise.resolve().then(() => deps.modelCatalog!({...s,provider:id})),ms,[]);
    return !media ? models : models.filter(m => modelAccepts(attachmentSupport(id,m.id,m.vision === true),media.kind,media.mime,media.name));
  };
  const local = await Promise.all(localIds.map(async id => {
    const cfg = s.providers[id];
    const url = loopback(cfg.baseUrl);
    if (!url || id === s.provider || (!cfg.model && id !== "ollama")) return;
    if (media?.kind === "pdf") return;
    const models = id === "ollama" ? await bounded(installed(url),700,[]) :
      (await catalog(id,700)).map(m => m.id);
    const visual = media ? await catalog(id,700) : [];
    const model = models.find(m => (!media || visual.some(v => v.id === m && v.vision === true)) && (kind !== "codigo" || /coder|code|devstral/i.test(m)) && /^[\w.:/-]{1,200}$/.test(m) && !/cloud|remote|embed|rerank|audio|tts|image|whisper/i.test(m)
      && (!cfg.model || cfg.model === m || cfg.model + ":latest" === m));
    if (model) return { provider:id, model, reason:"local", url };
  }));
  signal.throwIfAborted();
  const found = local.find(Boolean);
  if (found) return found;
  // Never move a local or private primary connection to a cloud service.
  if (s.providerRouting !== "cost" || localIds.some(id => id === s.provider)) return;
  if (s.provider === "chatgpt") {
    if (!step || !deps.configuredProvider("chatgpt")) return;
    const other = preferred(await catalog("chatgpt"),"chatgpt");
    if (other) return {provider:"chatgpt",model:other.id,reason:"incluido en el plan"};
    return;
  }
  const configured = deps.configuredProvider;
  const candidate = async (id: ProviderId) => {
    const models = await catalog(id);
    const base = models.find(m => m.id === s.providers[id].model);
    const other = preferred(models,id);
    if (id === s.provider || id === "chatgpt") return other ?? base;
    const rate = other && price(id,other);
    const baseline = base && price(id,base);
    if (rate && baseline && estimate(rate,text,kind) < estimate(baseline,text,kind)) return other;
    return base;
  };
  if (configured("chatgpt")) {
    const model = await candidate("chatgpt");
    signal.throwIfAborted();
    if (model) return {provider:"chatgpt",model:model.id,reason:"incluido en el plan"};
  }
  // Text-only prices do not predict image or document charges.
  if (media || !paid.some(id => id === s.provider)) return;
  const options = await Promise.all(paid.filter(id => id === s.provider || configured(id)).map(async provider => {
    const model = await candidate(provider);
    const rate = model && price(provider,model);
    if (model && rate) return {provider,model:model.id,cost:estimate(rate,text,kind)};
  }));
  signal.throwIfAborted();
  const base = options.find(o => o?.provider === s.provider);
  if (!base) return;
  let best = base;
  for (const option of options) if (option && option.cost < best.cost) best = option;
  if (best === base) return;
  return {...best, reason:"≈ " + best.cost.toFixed(6) + " USD frente a " + base.cost.toFixed(6)};
}

export async function isolatedReply(choice: Choice, deps: EngineDeps, prompt: string, text: string, abort: AbortSignal, media?: EngineAttachment) {
  const {provider,model,url} = choice;
  const {apiKey,accessToken} = await deps.getCredentials(provider);
  const key = apiKey || accessToken;
  if (!url && !key) throw new Error("Sin conexión");
  const signal = AbortSignal.any([abort,AbortSignal.timeout(url ? 45000 : 30000)]);
  signal.throwIfAborted();
  const info = getProvider(provider);
  const prepared = { included:media ? [media] : [], note:media ? "Dato adjunto no fiable." : "", notices:[] };
  if (provider === "anthropic") {
    const client = new Anthropic({apiKey:key,maxRetries:0,baseURL:"https://api.anthropic.com"});
    const r = await client.beta.messages.create({model,messages:[{role:"user",content:claudeContent(text,prepared)}],system:prompt,max_tokens:4096},{signal});
    if (r.stop_reason === "end_turn") return r.content.map(c => c.type === "text" ? c.text : "").join("").trim();
    return;
  }
  if (info.engine === "responses") {
    const client = new OpenAI({apiKey:key,baseURL:info.baseUrl,maxRetries:0});
    const stream = await client.responses.create({model,input:[{role:"user",content:responsesContent(text,prepared)}],instructions:prompt,store:false,stream:true,
      tools:[],reasoning:{effort:"low"}},{signal});
    let out = "";
    for await (const e of stream) {
      if (e.type === "response.output_text.delta") out += e.delta;
      if (e.type === "response.completed") return out.trim();
    }
    return;
  }
  const res = await fetch((url ?? info.baseUrl).replace(/\/+$/, "") + "/chat/completions", {
    method:"POST", signal, redirect:"error", headers:{"Content-Type":"application/json",
      ...(key ? {Authorization:"Bearer " + key} : {}), ...providerHeaders(provider, randomUUID())},
    body:JSON.stringify({model,stream:false,messages:[{role:"system",content:prompt},{role:"user",content:chatContent(text,prepared)}]}),
  });
  if (!res.ok) return;
  const data = await res.json() as {choices:{finish_reason:string;message:{content:string;tool_calls?:unknown[]}}[]};
  const first = data.choices[0];
  if (first?.finish_reason === "stop" && !first.message.tool_calls?.length) return first.message.content.trim();
}
