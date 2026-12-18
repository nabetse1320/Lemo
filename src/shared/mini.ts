export const MINI_PROMPT=[
  'Para una miniapp personalizada, simulador, panel o herramienta interactiva combina componentes en un solo bloque lemo-widget de type app. Ejemplo:',
  '{"type":"app","title":"Ahorro","state":{"A":50,"B":6},"rows":[["slider","Ahorro mensual","A",0,500,5],["number","Meses","B",1,60,1],["value","Total","A B *","€"],["bar","Meta","A B *",1000],["if","¡Meta alcanzada!","A B * 1000 >="],["button","Un mes más","B","B 1 + 60 min"]]}',
  'state contiene 1-16 variables numéricas A-Z. Hasta 32 filas. También ["text","nota"], ["heading","sección"], ["toggle","nombre","X"] (0/1), ["select","nombre","X","opción 0","opción 1",...] (índice desde 0). Una entrada por variable. button asigna una expresión a una variable. value, bar e if calculan expresiones posfijas con espacios, variables, números y + - * / min max < > <= >= == (verdadero=1). bar usa máximo numérico positivo. Incluye un resumen en texto. Sin red, código, contraseñas, acciones externas ni guardado. Reiniciar es automático como control.'
].join("\n");

export type Row=(string|number)[];
export type State=Record<string,number>;
export type Mini={type:"app";title:string;state:State;rows:Row[]};
const num=(x:unknown):x is number=>typeof x==="number" && Number.isFinite(x) && Math.abs(x)<=1e12;
const str=(x:unknown):x is string=>typeof x==="string" && !!x.trim() && x.length<=240;
const ops=new Map<string,(a:number,b:number)=>number>([
  ["+",(a,b)=>a+b],["-",(a,b)=>a-b],["*",(a,b)=>a*b],["/",(a,b)=>a/b],
  ["min",Math.min],["max",Math.max],["<",(a,b)=>+(a<b)],[">",(a,b)=>+(a>b)],
  [">=",(a,b)=>+(a>=b)],["<=",(a,b)=>+(a<=b)],["==",(a,b)=>+(a===b)]
]);
export function evaluate(expr:string|number,state:State,syntax=false) {
  const stack:number[]=[];
  for(const t of String(expr).trim().split(/\s+/)) {
    const fn=ops.get(t);
    if(fn && stack.length>=2) {
      const b=stack.pop()!,a=stack.pop()!;
      stack.push(syntax?1:fn(a,b));
    } else if (/^[A-Z]$/.test(t) && Object.hasOwn(state,t)) stack.push(state[t]);
    else if (/^-?\d+(?:\.\d+)?$/.test(t)) stack.push(Number(t));
    else return;
    if(!num(stack.at(-1))) return;
  }
  if(stack.length===1) return stack[0];
}
export function allowed(row:Row,v:number) {
  if(!num(v)) return false;
  switch(row[0]) {
    case "toggle":return v===0||v===1;
    case "select":return Number.isInteger(v)&&v>=0&&v<row.length-3;
    case "number":case "slider":{
      const min=Number(row[3]),max=Number(row[4]),step=Number(row[5]);
      const n=(v-min)/step;
      return v>=min && v<=max && Math.abs(n-Math.round(n))<1e-6;
    }
    default:return true;
  }
}
export function parseMini(raw:string):Mini|undefined {
  if(raw.length>12000) return;
  try {
    const app:Mini=JSON.parse(raw);
    const {state,rows}=app;
    if(app.type!=="app" || !str(app.title) || !state || typeof state!=="object" || Array.isArray(state) ||
      !Object.keys(state).length || Object.keys(state).length>16 || !Object.entries(state).every(([k,v])=>/^[A-Z]$/.test(k)&&num(v)) ||
      !Array.isArray(rows)||!rows.length||rows.length>32) return;
    const inputs=new Set<string>();
    for(const row of rows) {
      if(!Array.isArray(row)||!row.every(v=>str(v)||num(v))||!str(row[1])) return;
      const [kind,,x,a,b,c]=row;
      const valid=(expr:string|number)=>evaluate(expr,state,true)!==undefined;
      switch(kind) {
        case "text":case "heading": if(row.length!==2) return; break;
        case "value":if(!valid(x)||!(row.length===3||row.length===4&&str(a))) return; break;
        case "if":if(row.length!==3||!valid(x)) return; break;
        case "bar":if(row.length!==4||!num(a)||a<=0||!valid(x)) return; break;
        default:
          if(!str(x)||!Object.hasOwn(state,x)) return;
          if(kind==="button") { if(row.length!==4||!valid(a)) return; break; }
          if(inputs.has(x)) return;
          inputs.add(x);
          if(kind==="select") { if(row.length<5||row.length>15||!row.slice(3).every(str)) return; }
          else if(kind==="toggle") { if(row.length!==3) return; }
          else if(kind==="number"||kind==="slider") {
            if(row.length!==6||!num(a)||!num(b)||!num(c)||a>=b||c<=0||(b-a)/c>1e9) return;
          } else return;
          if(!allowed(row,state[x])) return;
      }
    }
    return app;
  } catch { return; }
}
