import { listModels } from "../../main/auth/models";
import { PROVIDERS, modelEffortLevels, providerEffortStyle, type ModelInfo, type ProviderId, type Settings, type ModelEffort } from "../../shared/types";
import type { BrainStatus } from "../../shared/host-protocol";
import { knownWindow } from "../../main/context/window";
import { isRecord } from "../util";
import { BrainConfigStore, canAuthenticate, modelIdOf, providerIdOf } from "./config";
import { BrainError } from "./types";

function bad(message: string): never {
  throw new BrainError("bad_request", 400, message);
}

function levels(settings: Settings, id: ProviderId, model: string, info?: ModelInfo): ModelEffort[] {
  const current = settings.providers[id];
  const config = { ...current, model, reasoningEfforts: info?.reasoningEfforts ?? (current.model === model ? current.reasoningEfforts : undefined) };
  const advertised = modelEffortLevels(id, config);
  if (advertised) return [...advertised];
  switch (providerEffortStyle(id, config)) {
    case "anthropic": return ["low", "medium", "high", "xhigh", "max"];
    case "deepseek": return ["low", "high", "max"];
    case "basalt": return ["low", "high", "xhigh"];
    case "openai":
    case "openrouter": return ["low", "medium", "high"];
    default: return [];
  }
}

export class BrainModels {
  private readonly catalog = new Map<ProviderId, { url: string; models: ModelInfo[] }>();

  constructor(private readonly config: BrainConfigStore, private readonly fetchModels = listModels) {}

  private available(id: ProviderId, s: Settings): boolean {
    return canAuthenticate(this.config, id) && (id !== "custom" || !!s.providers[id].baseUrl.trim());
  }

  status(s: Settings): NonNullable<BrainStatus["ai"]> {
    const providers = PROVIDERS.filter(p => this.available(p.id, s)).map(({ id, label }) => {
      const { model, reasoningEffort } = s.providers[id];
      const efforts = levels(s, id, model);
      return { id, label, model, efforts, effort: reasoningEffort ?? (efforts.includes(s.effort) ? s.effort : "auto") };
    });
    const current = s.providers[s.provider];
    const options = levels(s, s.provider, current.model);
    let effort = current.reasoningEffort ?? s.effort;
    if (effort !== "auto" && !options.includes(effort)) {
      effort = options.length === 0 ? "auto" : effort === "medium" ? "high" : options.at(-1)!;
    }
    const contextMax = knownWindow(s.provider, current.model).tokens;
    return { providers, effort, override: !!this.config.snapshot().selection, contextLimit: s.contextLimit, contextMax };
  }

  async models(raw: unknown) {
    if (!isRecord(raw)) bad("Falta el proveedor.");
    const id = providerIdOf(raw.provider);
    const s = this.config.effectiveSettings();
    if (!this.available(id, s)) bad("Conecta ese proveedor desde el PC.");
    try {
      const models = (await this.fetchModels(id, this.config.secrets(id), s))
        .filter(m => m.id.length <= 200 && !!m.id && !/\s/.test(m.id));
      this.catalog.set(id, { url: s.providers[id].baseUrl, models });
      return { models: models.map(m => ({ id: m.id, label: m.label, efforts: levels(s, id, m.id, m) })) };
    } catch {
      throw new BrainError("bad_request", 502, "No se pudo consultar el catálogo desde el portátil. Comprueba la conexión o escribe el modelo.");
    }
  }

  async select(raw: unknown): Promise<void> {
    if (!isRecord(raw)) bad("Selección no válida.");
    await this.config.update(draft => {
      if (raw.reset === true) {
        if (draft.selection) delete draft.profiles[draft.selection.provider];
        delete draft.selection;
        return;
      }
      const provider = providerIdOf(raw.provider);
      const model = modelIdOf(raw.model);
      const s = this.config.effectiveSettings();
      if (!this.available(provider, s)) bad("Conecta ese proveedor desde el PC.");
      const base = s.providers[provider];
      const cached = this.catalog.get(provider);
      const info = cached?.url === base.baseUrl ? cached.models.find(m => m.id === model) : undefined;
      const supported = levels(s, provider, model, info);
      const effort = raw.effort === "auto" ? "auto" : supported.find(e => e === raw.effort);
      if (!effort) bad("Ese nivel de razonamiento no está disponible. Actualiza la lista de modelos.");
      draft.selection = { provider, model, effort, levels: supported, vision: info?.vision ?? base.vision };
      draft.profiles[provider] = draft.selection;
    });
  }
}
