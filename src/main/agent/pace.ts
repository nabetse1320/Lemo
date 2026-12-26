// Cronómetro por paso: cuánto tarda el modelo en contestar y cuánto Lemo en actuar. Solo guarda tiempos,
// tokens y nombres de modelo; nunca textos, capturas ni lo que se hizo.
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { modelEffortChoice, modelEffortLevels, type PaceSummary, type Settings } from "../../shared/types";

export interface PaceRow {
  at: number;
  /** Encargo al que pertenece el paso (aleatorio, no es el id de la conversación). */
  task: string;
  provider: string;
  model: string;
  effort: string;
  /** ms hasta el primer dato del modelo, hasta la respuesta completa y haciendo lo pedido. */
  first?: number;
  think: number;
  act?: number;
  /** Acciones de pantalla hechas en este paso. */
  actions?: number;
  /** true si algo no salió como se esperaba (parada, fallo, pantalla sin cambios). */
  attention?: boolean;
  input?: number;
  cache?: number;
  output?: number;
}

const MAX_BYTES = 512 * 1024;

/** Archivo de líneas JSON con tope: al pasarse se queda con la mitad más reciente. Un fallo de disco no afecta a Lemo. */
export function paceLog(path: string): (row: PaceRow) => void {
  let queue: Promise<unknown> = Promise.resolve();
  return (row) => {
    queue = queue.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const size = await stat(path).then((s) => s.size, () => 0);
      if (size > MAX_BYTES) {
        const lines = (await readFile(path, "utf8")).trimEnd().split("\n");
        await writeFile(path + ".tmp", lines.slice(-Math.ceil(lines.length / 2)).join("\n") + "\n", { mode: 0o600 });
        await rename(path + ".tmp", path);
      }
      await appendFile(path, JSON.stringify(row) + "\n", { mode: 0o600 });
    }).catch(() => undefined);
  };
}

/** Mide un encargo. `write` undefined = no se mide nada. */
export class StepClock {
  private readonly task = Math.random().toString(36).slice(2, 10);
  private row?: PaceRow;
  private began = 0;

  constructor(private readonly write: ((row: PaceRow) => void) | undefined) {}

  /** Justo antes de preguntar al modelo. */
  start(): void {
    this.flush();
    this.began = Date.now();
  }

  /** El modelo contestó. */
  thought(s: Settings, first: number | undefined, usage?: { input: number; cache: number; output: number }): void {
    const config = s.providers[s.provider];
    const levels = modelEffortLevels(s.provider, config);
    const now = Date.now();
    this.row = {
      at: now, task: this.task, provider: s.provider, model: config.model,
      effort: levels ? modelEffortChoice(levels, config.reasoningEffort ?? s.effort) : s.effort,
      ...(first ? { first } : {}), think: now - this.began,
      ...(usage ? { input: usage.input, cache: usage.cache, output: usage.output } : {}),
    };
    this.began = now;
  }

  /** Se hizo lo que pidió. */
  acted(actions: number, attention: boolean): void {
    if (this.row) Object.assign(this.row, { act: Date.now() - this.began, actions, ...(attention ? { attention } : {}) });
    this.flush();
  }

  /** Al terminar el encargo, o antes del paso siguiente. */
  flush(): void {
    if (this.row) this.write?.(this.row);
    this.row = undefined;
  }
}

const median = (values: number[]): number => {
  const v = values.slice().sort((a, b) => a - b);
  return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.ceil((v.length - 1) / 2)]) / 2 : 0;
};

/** Resumen de los pasos que actuaron en pantalla desde `since`. undefined si no hay ninguno. */
export function summarize(rows: PaceRow[], since = 0): PaceSummary | undefined {
  const steps = rows.filter((r) => r.at >= since && (r.actions ?? 0) > 0);
  if (!steps.length) return undefined;
  return {
    tasks: new Set(steps.map((r) => r.task)).size, steps: steps.length,
    think: median(steps.map((r) => r.think)), act: median(steps.map((r) => r.act ?? 0)),
    actions: steps.reduce((n, r) => n + (r.actions ?? 0), 0) / steps.length,
    attention: steps.filter((r) => r.attention).length / steps.length,
  };
}

export async function readPace(path: string): Promise<PaceRow[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  return text.split("\n").flatMap((line) => {
    try { return line ? [JSON.parse(line) as PaceRow] : []; } catch { return []; }
  });
}
