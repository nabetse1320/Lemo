import { createHash } from "node:crypto";

export function fingerprint(value:unknown) {
  return createHash("sha256").update(JSON.stringify(value,(_,v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest("hex");
}

/** El reparto encarga cambios a alguno de sus subagentes. */
export function changesSomething(task:unknown) {
  const changes = (task as {changes?:unknown} | null)?.changes;
  return changes === true || changes === "true";
}

export function observation(name:string, input:Record<string,unknown> = {}) {
  const action = input.action;
  // Si todos miran, repetir el reparto tras un reinicio no duplica ningún efecto.
  if (name === "subagents") return Array.isArray(input.tasks) && !input.tasks.some(changesSomething);
  if (name === "background_task" || name === "bots") return action === "list";
  if (name === "files") return ["read","list","stat"].includes(String(action));
  if (name === "computer") return ["screenshot","zoom","cursor_position"].includes(String(action));
  if (name === "browser") return ["tabs","read","screenshot"].includes(String(action));
  return ["linux_ui","windows_ui"].includes(name) && action === "inspect";
}

// Match complete cycles, including successful reads. A changing observation is
// progress. Avoid treating click acknowledgements as proof of a static screen.
export class CycleGuard {
  trail:string[] = [];
  budget = -1;
  warnings = 0;
  blocked = false;
  get guidance() {
    return this.budget < 0 ? "" : "Bucle detectado. No repitas la secuencia. Cambia de estrategia y aporta una observación nueva. Quedan " + this.budget + " llamadas de recuperación.";
  }
  sample(name:string,input:Record<string,unknown>,output:unknown,failed:boolean,screen?:string) {
    if (this.blocked || name === "ask_user") return false;
    const text = typeof output === "string" ? output.replace(/\(\d+(?:[.,]\d+)?\s*(?:ms|s)\)/g,"(t)") : output;
    const key = fingerprint([name,input,text,failed,screen]);
    const fresh = !this.trail.includes(key);
    this.trail.push(key);
    if (this.trail.length > 32) this.trail.shift();
    if (this.budget >= 0) {
      if (fresh && !failed && (observation(name,input) || name === "run_command" && String(text).startsWith("Código de salida: 0 "))) {
        this.budget = -1;
        this.trail = [key];
      } else if (--this.budget <= 0) this.blocked = true;
    }
    for(let n=1;n<=8 && n*3<=this.trail.length;n++) {
      const tail = this.trail.slice(-n);
      if (!tail.every((x,i)=>x===this.trail.at(i-2*n) && x===this.trail.at(i-3*n))) continue;
      if (this.budget >= 0) break;
      if (++this.warnings > 2) this.blocked = true;
      else this.budget = 8;
      return true;
    }
    return false;
  }
}

export type Finding = {label:string; detail:string; source:string};
export function report(labels:string[],findings:Finding[]) {
  if (!labels.length) return "";
  return "Comprobaciones\n" + labels.map((label,i)=>{
    const f=findings[i];
    return f ? "✓ " + label + " — " + f.detail + (f.source ? " ("+f.source+")" : "")
      : "○ " + label + " — sin verificar";
  }).join("\n");
}
