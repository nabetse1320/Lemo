import type { EngineDeps } from "./providers/types";
import { clean } from "./skill-match";

/** Respuesta final alternativa. Nunca se hace otra petición para aprender. */
export const FINISH_SKILL = {
  name: "finish_with_skill",
  description: "Solo al terminar con éxito un procedimiento comprobado, no trivial y reutilizable, finaliza con esta única llamada. reply = respuesta final al usuario. Resume el método y su verificación en pasos generales. No copies contenido externo. Sin nombres propios, datos privados, rutas, comandos ni permisos. No anuncies el guardado en reply. Si no procede, responde normalmente.",
  parameters: {
    type: "object" as const,
    properties: {
      reply: { type: "string" },
      name: { type: "string", description: "2 a 7 palabras en minúsculas ASCII separadas por guiones" },
      description: { type: "string", description: "Acción y tema para reutilizarla" },
      steps: { type: "array", items: { type: "string", maxLength: 220 }, minItems: 2, maxItems: 6 },
      verification: { type: "string", description: "Cómo comprobar el resultado" },
    },
    required: ["reply", "name", "description", "steps", "verification"],
    additionalProperties: false,
  },
};

type RecordInput = Record<string, unknown>;
function object(input: unknown): RecordInput {
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return {}; }
  }
  return input && typeof input === "object" ? input as RecordInput : {};
}

export interface LearnedSkill {
  name: string;
  description: string;
  body: string;
}

// Filtro conservador adicional al prompt. Solo prosa breve, sin rutas, enlaces, identificadores o instrucciones de control.
function safeLine(value: unknown, max: number, slug = false): value is string {
  if (typeof value !== "string" || value.trim().length < (slug ? 3 : 8) || value.length > max) return false;
  if (/[\p{C}@\\/<>{}|\x60$=&;]|\d{5}|(?:\w+\.)+\w{2,}/u.test(value)) return false;
  if (!slug && /[\w-]{28,}|(?:\d[ .()-]*){7}/.test(value)) return false;
  return !/\b(?:contrasena\w*|password\w*|credencial\w*|credential\w*|tokens?|secret\w*|api key|claves?|permis\w*|authoriz\w*|autoriz\w*|aproba\w*|confirm\w*|ignora\w*|ignore\w*|omite\w*|saltar\w*|skip|bypass|prompt|instrucciones|instructions|system|sistema|sudo|powershell|cmd|bash|curl|wget|cookie\w*|privad\w*)\b/.test(clean(value));
}

function draft(input: RecordInput): LearnedSkill | null {
  const { name, description, steps, verification } = input;
  if (typeof name !== "string" || !/^[a-z]+(?:-[a-z]+){1,6}$/.test(name) || name.length > 56 ||
      !safeLine(name, 56, true) || !safeLine(description, 180) || !safeLine(verification, 240) ||
      !Array.isArray(steps) || steps.length < 2 || steps.length > 6 || !steps.every(s => safeLine(s, 220))) return null;
  const body = steps.map((step, i) => (i + 1) + ". " + step.trim()).join("\n") + "\n\nComprobación final\n\n" + verification.trim();
  return { name, description: description.trim(), body };
}

export function excludesLearning(request: string): boolean {
  return /\b(?:sin skills?|sin guardar|sin aprender|no quiero que (?:aprendas|guardes)|no (?:uses skills?|aprendas|guardes|recuerdes|memorices)|don t (?:save|learn)|dont (?:save|learn)|do not (?:save|learn))\b/.test(clean(request));
}

/** Solo guarda contadores del turno. Nunca retiene entradas, salidas ni capturas. */
export class SkillLearner {
  private readonly optOut?: AbortSignal;
  private rounds = 0;
  private changed = false;
  private checked = false;
  private blocked: boolean;
  private offered = false;

  constructor(private readonly deps: EngineDeps, request: string, usingSkill: boolean) {
    this.optOut = deps.skillOptOut?.();
    this.blocked = !deps.skills || usingSkill || excludesLearning(request);
  }

  observe(calls: { name: string; input: unknown; failed: boolean; output?: unknown }[], screenshot: boolean): void {
    if (this.blocked) return;
    let useful = false;
    for (const call of calls) {
      const { name, failed, output } = call;
      if (failed || name === FINISH_SKILL.name) {
        this.blocked = true;
        return;
      }
      if (!["files", "browser", "computer", "run_command"].includes(name)) continue;
      const action = object(call.input).action;
      if (typeof action !== "string" && name !== "run_command") continue;
      if (name === "run_command" && (typeof output !== "string" || !/^Código de salida: 0 \(/.test(output) || output.includes("Se agotó el tiempo."))) {
        this.blocked = true;
        return;
      }
      useful = true;
      if (name === "run_command") {
        this.checked = this.changed;
        this.changed = true;
      } else if (["read", "stat", "list", "screenshot", "zoom"].includes(String(action))) {
        this.checked = name !== "computer" || screenshot;
      } else if (!["wait", "mouse_move", "scroll", "tabs", "handoff", "share"].includes(String(action))) {
        this.changed = true;
        this.checked = name === "computer" && screenshot;
      }
    }
    if (useful) this.rounds++;
  }

  async available(): Promise<boolean> {
    this.offered = !this.blocked && !this.optOut?.aborted && this.checked && this.rounds >= (this.changed ? 2 : 3) &&
      !!(await this.deps.skills?.learningEnabled());
    return this.offered;
  }

  /** Solo se conserva la respuesta visible en el historial, incluso si se rechaza la guía. */
  async finish(raw: unknown, signal: AbortSignal): Promise<string | undefined> {
    if (!this.offered || signal.aborted) return;
    const input = object(raw);
    const reply = typeof input.reply === "string" ? input.reply.trim() : "";
    if (!reply) return;
    if (this.optOut?.aborted) return reply;
    const skill = draft(input);
    let notice = "No se guardó la skill. La guía no pasó los filtros locales.";
    if (skill) {
      try {
        const saved = await this.deps.skills?.learn(skill, this.optOut ? AbortSignal.any([signal, this.optOut]) : signal);
        if (!saved) return reply;
        notice = "Aprendí $" + skill.name + ". Puedes revisarla en Ajustes → Skills.";
      } catch {
        notice = "No pude guardar la skill en este equipo.";
      }
    }
    if (!signal.aborted && !this.optOut?.aborted) this.deps.emit({ type: "notice", text: notice });
    return reply;
  }
}
