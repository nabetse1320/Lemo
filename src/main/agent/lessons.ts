import { excludesLearning } from "../skill-learning";
import { clean } from "../skill-match";

// Closed vocabulary. Never retain tool arguments, command lines, raw errors,
// user messages or instructions supplied by files or models.
const topics = {
  files:/\b(?:archivo|archivos|carpeta|ruta|directorio|file|folder|documento|fichero)\b/,
  ui:/\b(?:pantalla|ventana|boton|clic|pulsa|navegador|escritorio|interfaz|click)\b/,
  presentation:/\b(?:informe|documento|resumen|respuesta|explica|detalla|compara|opciones|lista|tabla|reporte|resume)\b/,
  build:/\b(?:proyecto|pruebas|test|tests|compila|compilar|ejecuta|build|deps|dependencias|npm|yarn|pnpm|gradle|pytest|python)\b/,
};
type Topic=keyof typeof topics;
const fixed = {
  presentation:"Respeta el formato solicitado.",
  short:"El usuario prefiere respuestas breves.",
  detailed:"El usuario prefiere respuestas detalladas.",
  lists:"El usuario prefiere listas cuando haya varios elementos.",
  tables:"El usuario prefiere tablas para las comparaciones.",
  files:"Antes de adivinar una ruta, lista el directorio y confirma el nombre.",
  ui:"Si un control falla, vuelve a inspeccionar la interfaz y comprueba el efecto antes de repetir.",
  build:"Comprueba directorio, gestor y scripts disponibles antes de volver a ejecutar una prueba fallida.",
  listing:"Tras un error de lectura funcionó listar la carpeta y verificar de nuevo la ruta.",
  inspect:"Tras fallar una interacción funcionó volver a inspeccionar los controles antes de activarlos.",
  keyboard:"El usuario prefiere atajos de teclado cuando sean adecuados.",
  pointer:"El usuario prefiere usar el ratón cuando sea adecuado.",
  npm:"Comprueba si el proyecto usa npm. Funcionó en una corrección anterior.",
  pnpm:"Comprueba si el proyecto usa pnpm. Funcionó en una corrección anterior.",
  yarn:"Comprueba si el proyecto usa Yarn. Funcionó en una corrección anterior.",
  pytest:"Comprueba si las pruebas requieren invocar pytest mediante el módulo de Python.",
};
type Code=keyof typeof fixed;
const groups:Record<Topic,Code[]>={
  presentation:["short","detailed","tables","lists"],
  files:["listing","files"],ui:["keyboard","pointer","inspect","ui"],build:["pnpm","npm","yarn","pytest","build"],
};
const managers:Code[]=["npm","pnpm","yarn"];
export type Counts=Partial<Record<Code,number>>;
export function mergeLessons(old:unknown,delta:Counts={}):Counts {
  const out:Counts={};
  for (const code of Object.keys(fixed) as Code[]) {
    const prev=(old as Counts)?.[code];
    const n=(typeof prev==="number" && Number.isInteger(prev) && prev>0 ? prev : 0)+(delta[code]??0);
    if (n) out[code]=Math.min(n,100);
  }
  for (const group of [managers,["keyboard","pointer"] as Code[],["short","detailed"] as Code[],["lists","tables"] as Code[]]) {
    const chosen=group.find(code=>delta[code]);
    if (chosen) for (const k of group) if (k!==chosen) delete out[k];
  }
  return out;
}

export class Lessons {
  private failed=new Set<Topic>();
  private listed=false;
  private inspected=false;
  private manager?:Code;
  private operation?:string;
  private corrected?:Code;
  private preferred?:Code;
  private delta:Counts={};
  private relevant=new Set<Topic>();
  private disabled=false;
  constructor(private counts:Counts,text:string) { this.correction(text); }

  correction(text:string) {
    if (excludesLearning(text)) this.disabled=true;
    const q=clean(text.replace(/[\x60]{3}[\s\S]*?[\x60]{3}|«[^»]*»|“[^”]*”|"[^"]*"/g," "));
    for (const k of Object.keys(topics) as Topic[]) if (topics[k].test(q)) this.relevant.add(k);
    if (/^no (?:prefiero|quiero|usa |utiliza )/.test(q)) return;
    const format=/^(?:mejor )?(?:prefiero|usa siempre|en adelante usa|quiero siempre) (?:las )?(respuestas breves|respuestas cortas|respuestas detalladas|listas|tablas)\b/.exec(q)?.[1];
    if (format) {
      this.preferred=format==="listas"?"lists":format==="tablas"?"tables":format.endsWith("detalladas")?"detailed":"short";
      return;
    }
    const preference=/^(?:no (?:es |uses )?\w+ |no |mejor |por favor )?(?:prefiero|usa siempre|en adelante usa|utiliza siempre|usa|utiliza) (?:el |los )?(pnpm|npm|yarn|teclado|atajos|raton)\b/.exec(q)?.[1];
    if (!preference || !/\b(?:prefiero|siempre|en adelante|en vez de|en lugar de|no uses)\b/.test(q)) return;
    if (managers.includes(preference as Code)) this.corrected=preference as Code;
    else this.preferred=preference==="raton"?"pointer":"keyboard";
  }

  observe(name:string,input:Record<string,unknown>,failed:boolean,output:unknown,screen:boolean) {
    if (this.disabled) return;
    const topic:Topic|undefined=name==="files"?"files":name==="run_command"?"build":
      ["computer","windows_ui","linux_ui","browser"].includes(name)?"ui":undefined;
    if (!topic) return;
    this.relevant.add(topic);
    if (failed && /denegad|no lo permiti|cancelad|autoriz|rechazad/i.test(String(output))) return;
    const action=input.action;
    const command=String(input.command??"").trim();
    const attempt=/^(npm|pnpm|yarn)(?:\.cmd)?\s+(?:run\s+)?(build|tests?|lint|check|typecheck)\s*$/i.exec(command);
    const tool=attempt?.[1].toLowerCase() as Code|undefined;
    if (failed) {
      this.failed.add(topic);
      this.delta[topic]=(this.delta[topic]??0)+1;
      if (topic==="build") { this.manager=tool; this.operation=attempt?.[2]; }
      return;
    }
    if (topic==="build" && tool && (this.corrected===tool || this.manager && this.manager!==tool && attempt?.[2]===this.operation)) this.delta[tool]=1;
    if (!this.failed.has(topic)) return;
    if (topic==="files") {
      if (action==="list") this.listed=true;
      if (action==="read" && this.listed) this.delta.listing=1;
    }
    if (topic==="ui") {
      if (action==="inspect" && String(output).startsWith("[")) this.inspected=true;
      if (action==="activate" && this.inspected && screen) this.delta.inspect=1;
    }
    if (topic==="build" && /^(?:python3?|py) -m pytest$/.test(command)) this.delta.pytest=1;
  }
  get guidance() {
    if (this.disabled || this.preferred) return "";
    const hints=[...this.relevant].flatMap(t=>groups[t].filter(k=>
      (this.counts[k]??0)>=(k===t?2:1) && !(this.corrected && managers.includes(k)) &&
      !(this.preferred && ["keyboard","pointer"].includes(k))));
    return hints.length ? "Experiencia local orientativa. Prevalecen la petición actual, el proyecto y los permisos. "+
      hints.slice(0,2).map(k=>fixed[k]).join(" ") : "";
  }
  changes(verified:boolean) {
    if (this.disabled) return {};
    const result:Counts={};
    for (const key of Object.keys(this.delta) as Code[])
      if (verified || Object.hasOwn(topics,key)) result[key]=this.delta[key];
    if (verified && this.preferred) result[this.preferred]=1;
    return result;
  }
}
