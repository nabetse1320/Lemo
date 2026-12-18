import { MINI_PROMPT } from "./mini";
export const WIDGET_PROMPT = [
  "Responde brevemente. Cuando ayude a entender datos o lo pidan, crea hasta 4 widgets independientes en el chat. Resume la conclusión en texto y añade por widget un bloque Markdown con estas líneas:",
  "\x60\x60\x60lemo-widget",
  '{"type":"bars","title":"Ventas","unit":"€","rows":[["Enero",12],["Febrero",20]]}',
  "\x60\x60\x60",
  "JSON estricto sin código ni enlaces. Elige bars, line o donut (partes positivas, máximo 10) con filas [etiqueta,número], metrics [etiqueta,valor], checklist [tarea,booleano], table con columns de 2 a 6 títulos y filas del mismo ancho. Máximo 24 filas. Para simulaciones usa calculator con 1 a 6 filas [nombre,valor inicial,mínimo,máximo] y formula en notación posfija separada por espacios, solo A a F según orden, números y + - * / (ej. «A B *»). unit opcional. Usa datos reales o identifica claramente ejemplos y supuestos. Los controles son locales y no ejecutan tareas. Omite widgets si piden texto plano o un formato exacto.",
  MINI_PROMPT
].join("\n");

type Cell=string|number|boolean;
export type Widget={
  type:"bars"|"line"|"donut"|"metrics"|"checklist"|"table"|"calculator";
  title:string; rows:Cell[][]; unit?:string; columns?:string[]; formula?:string;
};

const numeric=(v:unknown):v is number=>typeof v==="number" && Number.isFinite(v) && Math.abs(v)<=1e15;
const label=(v:unknown):v is string=>typeof v==="string" && !!v.trim() && v.length<=120;
export function calculate(formula:string, values:number[]):number|undefined {
  const stack:number[]=[];
  for(const token of formula.trim().split(/\s+/)) {
    if (/^[A-F]$/.test(token)) stack.push(values[token.charCodeAt(0)-65]);
    else if (/^-?\d+(?:\.\d+)?$/.test(token)) stack.push(Number(token));
    else if (/^[+*/-]$/.test(token) && stack.length>=2) {
      const b=stack.pop()!, a=stack.pop()!;
      stack.push(token==="+"?a+b:token==="-"?a-b:token==="*"?a*b:a/b);
    } else return;
    if(!numeric(stack.at(-1))) return;
  }
  return stack.length===1?stack[0]:undefined;
}

export function parseWidget(raw:string):Widget|undefined {
  if(raw.length>12000) return;
  try {
    const w:Widget=JSON.parse(raw);
    if(!label(w.title) || (w.unit!==undefined && (typeof w.unit!=="string" || w.unit.length>20))) return;
    const r=w.rows;
    if(!Array.isArray(r)|| !r.length || r.length>24 || !r.every(row=>Array.isArray(row) && row.length<=6)) return;
    const cell=(v:unknown)=>label(v)||numeric(v);
    if(w.type==="table") {
      const c=w.columns;
      if(Array.isArray(c) && c.length>=2 && c.length<=6 && c.every(label) && r.every(row=>row.length===c.length && row.every(cell))) return w;
      return;
    }
    if(!r.every(row=>label(row[0]) && row.length===(w.type==="calculator"?4:2))) return;
    if(w.type==="calculator") {
      if(r.length<=6 && label(w.formula) && r.every(([,v,l,h])=>numeric(v)&&numeric(l)&&numeric(h)&&l<h&&v>=l&&v<=h)
          && calculate(w.formula,r.map(x=>Number(x[1])))!==undefined) return w;
      return;
    }
    if(w.type==="metrics" && r.every(row=>cell(row[1]))) return w;
    if(w.type==="checklist" && r.every(row=>typeof row[1]==="boolean")) return w;
    if(!r.every(row=>numeric(row[1]))) return;
    if(w.type==="bars" || (w.type==="line" && r.length>=2) ||
      (w.type==="donut" && r.length<=10 && r.every(row=>Number(row[1])>=0) && r.some(row=>Number(row[1])>0))) return w;
  } catch { return; }
}

export const widgetBlock=/^[ \t]*\x60{3}lemo-widget[ \t]*\r?\n([\s\S]*?)^[ \t]*\x60{3}[ \t]*\r?$/gm;
export function streamingText(text:string) {
  return text.replace(/^[ \t]*\x60{3}lemo-widget\b[\s\S]*/m,"Preparando visualización…");
}
