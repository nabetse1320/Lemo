// Ritmo de Lemo en pantalla: resume ritmo.jsonl (tiempos por paso, sin contenido).
//   node scripts/pace.mjs [archivo] [días]
// Sin archivo usa el de Lemo en este PC. En el portátil está en ~/.lemo-host/ritmo.jsonl.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [file = join(process.env.APPDATA ?? "", "lemo", "ritmo.jsonl"), days = "7"] = process.argv.slice(2);
const since = Date.now() - Number(days) * 86_400_000;
const rows = readFileSync(file, "utf8").split("\n").flatMap((l) => {
  try { return l ? [JSON.parse(l)] : []; } catch { return []; }
}).filter((r) => r.at >= since && r.actions > 0);
const at = (v, q) => v.slice().sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] ?? 0;
const groups = Map.groupBy(rows, (r) => `${r.provider} · ${r.model} · ${r.effort}`);
console.table([...groups].map(([modelo, g]) => {
  const read = g.reduce((n, r) => n + (r.input ?? 0) + (r.cache ?? 0), 0);
  return {
    modelo, encargos: new Set(g.map((r) => r.task)).size, pasos: g.length,
    "piensa (s)": +(at(g.map((r) => r.think), 0.5) / 1000).toFixed(1), "piensa p90": +(at(g.map((r) => r.think), 0.9) / 1000).toFixed(1),
    "actúa (s)": +(at(g.map((r) => r.act ?? 0), 0.5) / 1000).toFixed(1),
    "acciones/paso": +(g.reduce((n, r) => n + r.actions, 0) / g.length).toFixed(1),
    "caché %": read ? Math.round((g.reduce((n, r) => n + (r.cache ?? 0), 0) / read) * 100) : 0,
    "paradas %": Math.round((g.filter((r) => r.attention).length / g.length) * 100),
  };
}));
