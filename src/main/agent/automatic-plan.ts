import type { EngineAttachment } from "../providers/attachments";

// These are obligations, never commands. Only the coordinator can call a tool.
export type Proof = "file" | "change" | "screen" | "action" | "test" | "source" | "text";
export type Objective = { label:string; proof:Proof; attachment?:number; source?:number };
export type Blueprint = { objectives:Objective[]; focus?:string };

const normalize = (s:string) => s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
const labels = {image:"imagen",text:"texto",pdf:"PDF",audio:"audio",video:"vídeo",other:"archivo"};
const literal = /[\x60]{3}[\s\S]*?[\x60]{3}|«[^»]+»|“[^”]+”|"[^"]+"/g;

export function automaticPlan(request:string, files:EngineAttachment[] = []): Blueprint | undefined {
  const raw = request.trim();
  if (!raw || raw.length > 16000) return;
  // Never infer actions from code or quoted source material.
  const q = normalize(raw.replace(literal," … ").split(/\b(?:texto|fragmento|datos|contenido|text|input)\s*:/iu)[0]);
  if (/\b(?:sin plan|no planifiques|solo (?:quiero )?(?:un |el )?plan|no ejecutes|solo explica)\b/.test(q)) return;
  const objectives:Objective[] = [];
  if (files.length >= 2 || files.length === 1 && /\b(?:compara|contrasta|verifica|revisa|analiza|resume|extrae|traduce|comprueba)\b/.test(q)) {
    for (const [i,file] of files.entries()) objectives.push({
      label:"Revisar " + labels[file.kind] + " del adjunto " + (i+1), proof:"source", attachment:i+1,
    });
  }
  const focus = raw.length <= 180 && !/[\\/@]|[A-Z]:/i.test(raw) ? raw : undefined;
  const informational = /^(?:¿?\s*(?:como (?:puedo|se|hago|podria)|que |donde |en que |cual |explica|describe|what |how |which ))/.test(q);
  if (!informational && !/\b(?:sin (?:actuar|modificar|ejecutar)|no (?:hagas|cambies|modifiques|abras|pulses))\b/.test(q)) {
    const hasFile = /\b(?:archivos?|ficheros?|carpetas?|directorios?|documentos?|files?|txt|csv|json|xlsx|pdf)\b/.test(q);
    const hasUI = /\b(?:boton|clic|click|pantalla|ventana|escritorio|interfaz|screen|desktop|button)\b/.test(q);
    const changes = /\b(?:guarda[r]?|escrib[ei]r?|modifica[r]?|edita[r]?|copia[r]?|mueve|crea[r]?|save|edit|write|copy)\b/.test(q);
    const code = /\b(?:codigo|proyecto|repositorio|aplicacion|app|funcion|programa|code|project)\b/.test(q);
    const testing = /\b(?:prueba[s]?|probar|test[s]?|compila[r]?|build)\b/.test(q);
    if (!files.length && hasFile && /\b(?:lee|leer|abre|revisa|analiza|extrae|resume|read|inspect)\b/.test(q))
      objectives.push({label:"Examinar el archivo solicitado",proof:"file"});
    if (hasUI && /\b(?:pulsa[r]?|selecciona[r]?|haz clic|click|activa[r]?|presiona[r]?|abre|abrir|cierra|escribe)\b/.test(q)) {
      objectives.push({label:"Localizar el control en pantalla",proof:"screen"},
        {label:"Realizar la acción solicitada y observar el resultado",proof:"action"});
    }
    if (changes && hasFile || code && testing && /\b(?:corrige|implementa|arregla|modifica|fix|implement)\b.*\b(?:pruebas?|probar|test[s]?|compila[r]?|build)\b/.test(q))
      objectives.push({label:"Aplicar el cambio solicitado",proof:"change"});
    if (code && testing) objectives.push({label:"Comprobar el proyecto con pruebas",proof:"test"});
  }
  const count=raw.match(literal)?.length ?? 0;
  const independent=count>=2 && count<=3 && !/\b(?:luego|despues|anterior|resultado|a partir|usando|then|previous)\b/.test(q);
  if (!files.length && !objectives.length && (independent || count === 1 || /\b(?:texto|fragmento|contenido|text)\s*:/iu.test(raw))) {
    const verbs = q.matchAll(/\b(resum(?:e|ir)|sintetiza|reescribe|corrige la ortografia|clasifica|extrae|summarize|rewrite|traduc(?:e|ir)\w*|translate)\b/g);
    for (const m of verbs) {
      const word = m[0];
      const lang = q.slice(m.index).match(/\b(?:al?|en|to|into) (ingles|espanol|frances|aleman|italiano|portugues|english|spanish|french|german|italian|portuguese)\b/)?.[1];
      if (/^tra/.test(word) && !lang) continue;
      objectives.push({label:/^tra/.test(word) ? "Traducir al " + lang : word[0].toUpperCase()+word.slice(1),proof:"text"});
    }
  }
  if (independent && !files.length && objectives.length && objectives.every(o=>o.proof==="text")) {
    if (objectives.length===1 && /\b(?:cada|por separado|individualmente|each)\b/.test(q))
      while (objectives.length<count) objectives.push({...objectives[0]});
    if (objectives.length!==count) return;
    objectives.forEach((o,i)=>{ o.source=i+1; o.label+=" · fragmento "+(i+1); });
  }
  if (objectives.length > 10 || !objectives.length) return;
  if (objectives.length === 1 && objectives[0].proof !== "source" &&
      !(objectives[0].proof === "file" && /\b(?:analiza|extrae|resume|compara|revisa)\b/.test(q))) return;
  return {objectives,focus};
}

// When the shape is open-ended, let the coordinator supply the decomposition.
// Preserve explicit numbered/bulleted requirements even if the model revises its plan.
// Only expose ordinal references to the system prompt, never user-supplied instructions.
export function listedRequirements(text:string) {
  const q=normalize(text.replace(literal," "));
  if (!/\b(?:crea|haz|prepara|implementa|corrige|ejecuta|genera|modifica|desarrolla|requisitos|necesito|quiero|build|implement|create)\b/.test(q) ||
      /\b(?:sin plan|no planifiques|solo explica|solo un plan|no ejecutes)\b/.test(q)) return [];
  const items=q.split("\n").filter(line=>/^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line));
  return items.length>=2 && items.length<=10 ? items.map((_,i)=>"Requisito "+(i+1)+" de la lista del usuario") : [];
}

/** Habla de subagentes o pide desplegar agentes. No distingue si los pide o pregunta por ellos: eso lo decide el modelo. */
export function mentionsSubagents(text:string) {
  return /\bsub[- ]?agent(?:e|es|s)?\b|\b(?:desplieg\w*|desplegar|lanza\w*|usa\w*|pon|reparte\w*|deploy|spawn|use)\s+(?:\S+\s+){0,3}?(?:agentes|agents)\b/.test(normalize(text));
}

export function needsPlan(text:string) {
  const q = normalize(text.replace(literal," "));
  if (/^(?:¿?como |que es |what is )|sin plan|no planifiques|solo (?:un |el )?plan|solo explica/.test(q)) return false;
  const verbs = q.match(/\b(?:crea|haz|prepara|implementa|revisa|instala|corrige|ejecuta|depura|programa|prueba|genera|comprueba|verifica|investiga|disena|compara|modifica|recopila|busca|analiza|escribe|guarda|publica|organiza|exporta|abre|descarga|extrae|resume|traduce|clasifica|ordena|build|write|check|fix|compare|summarize|translate|test|run|create)\b/g);
  return (verbs?.length ?? 0) >= 2 || /\b(?:implementa|depura|despliega|migra|automatiza|refactoriza|de principio a fin|end to end)\b/.test(q);
}

export function concrete(value:unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 400 &&
    !/^(ok|hecho|si|listo|correcto|verificado|revisado|comprobado|done|success)[.! ]*$/.test(normalize(value));
}

export function includesFinding(text:string, value:string) {
  const clean = (s:string) => normalize(s).replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const haystack = " "+clean(text)+" ";
  const needle = clean(value);
  if (!needle) return false;
  if (haystack.includes(" "+needle+" ")) return true;
  // Model output may include a step label or an explanation around the quotation.
  const full = haystack.trim();
  if (full.length >= 4 && (" "+needle+" ").includes(haystack)) return true;
  const spans = Array.from(value.matchAll(/[«“"\x60]([^»”"\x60]+)[»”"\x60]/gu),m => clean(m[1]));
  if (spans.length) return spans.every(s => s.length >= Math.min(3,full.length) && haystack.includes(" "+s+" "));
  const rest = clean(value.replace(/^(?:paso |adjunto |step )?\d+[.) -]+\s*/iu,"").replace(/^[^:]{1,45}:\s*/,""));
  return rest.length >= Math.min(3,full.length) && haystack.includes(" "+rest+" ");
}
