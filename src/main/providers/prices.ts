import type { ModelInfo, ProviderId } from "../../shared/types";

// USD per million text tokens, standard uncached tier. Snapshot 2026-12-16.
// https://developers.openai.com/api/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
// https://aistudio.google.com/docs/pricing
// https://api-docs.deepseek.com/quick_start/pricing/
const rates: Partial<Record<ProviderId, Record<string, [number, number]>>> = {
  openai: {
    "gpt-6.3-astra": [8,40], "gpt-6.2-sol": [2,10], "gpt-6.1-terra": [1,5], "gpt-6-luna": [.1,.5],
  },
  anthropic: {
    "claude-opus-5-5": [4,20], "claude-sonnet-5-5": [2,10], "claude-opus-5": [5,25],
  },
  gemini: { "gemini-3.1-flash-lite": [.25,1.5] },
};

export type Rate = { input: number; output: number; request: number };
export function catalogPrice(value: unknown): Rate | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  const amount = (v: unknown) => (typeof v === "string" && v.trim() || typeof v === "number") ? Number(v) : NaN;
  const input = amount(row.prompt) * 1e6;
  const output = amount(row.completion) * 1e6;
  const request = amount(row.request ?? 0);
  if ([input,output,request].every(n => Number.isFinite(n) && n >= 0)) return { input, output, request };
}

export function price(id: ProviderId, model: ModelInfo, now = new Date()): Rate | undefined {
  if (id === "openrouter") return model.price;
  if (id === "deepseek" && ["deepseek-flash","deepseek-v4-flash","deepseek-v4-pro"].includes(model.id)) {
    const day = now.getUTCDay(), hour = now.getUTCHours();
    // Conservative on Chinese public holidays: the actual price can be lower.
    const peak = day > 0 && day < 6 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
    const mult = peak ? 2 : 1;
    const pro = model.id === "deepseek-v4-pro";
    return {input: (pro ? .66 : .15)*mult, output: (pro ? 1.98 : .6)*mult, request:0};
  }
  const pair = rates[id]?.[model.id];
  if (Array.isArray(pair)) return {input:pair[0],output:pair[1],request:0};
}

export function estimate(rate: Rate, text: string, kind: string) {
  const input = 85 + Math.ceil(text.length / 3);
  const output = kind === "breve" ? 80 : kind === "codigo" ? 650 : Math.max(120, Math.ceil(text.length / 2));
  return rate.request + (rate.input * input + rate.output * output) / 1e6;
}
