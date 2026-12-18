import { createHash } from "node:crypto";

// Only observations made by desktop tools qualify. User attachments and camera
// photos never enter this map. Indices are rebuilt for each actual request.
const screens = new WeakMap<object,string>();
export function markScreen<T extends object>(part:T, data:string, mime:string):T {
  if (data) screens.set(part,createHash("sha256").update(mime).update(data).digest("hex"));
  return part;
}

// Never put private cache metadata in a provider request. A result can only refer
// to a full copy still present in this exact request, even after compaction.
const versions = new WeakMap<object,string>();
export function markResult<T extends object>(item:T, version?:string):T {
  if (version) versions.set(item,version);
  return item;
}
type Row = Record<string,unknown>;
const object = (v:unknown):v is Row => typeof v === "object" && v !== null;
export function compactResults<T>(history:T[]):T[] {
  const shots = new Map<string,number>();
  const screen = (part:Row) => {
    const hash=screens.get(part);
    if (!hash) return part;
    const ref=shots.get(hash);
    if (!ref) { shots.set(hash,shots.size+1); return part; }
    return {type:part.type==="input_image"?"input_text":"text",
      text:"Captura nueva idéntica a la captura de escritorio "+ref+" de esta petición. El estado visual coincide."};
  };
  const seen = new Map<string,{text:string;id:string}>();
  const shorten = (item:Row) => {
    const version = versions.get(item);
    if (!version) return item;
    const field = item.type === "function_call_output" ? "output" : "content";
    const text = item[field];
    const id = item.tool_use_id ?? item.call_id ?? item.tool_call_id;
    if (typeof text !== "string" || text.length < 320 || typeof id !== "string" || !/^[\w.:/-]{1,128}$/.test(id)) return item;
    const prev = seen.get(version);
    if (!prev || prev.text !== text) {
      seen.set(version,{text,id});
      return item;
    }
    return {...item,[field]:"Origen comprobado sin cambios. Usa el resultado íntegro de la llamada " + prev.id + "."};
  };
  let out:T[] | undefined;
  for (let i=0;i<history.length;i++) {
    const item = history[i];
    if (!object(item)) continue;
    let next = shorten(item);
    if (item.role === "user" && Array.isArray(item.content)) {
      let blocks:unknown[] | undefined;
      for (const [k,b] of item.content.entries()) {
        if (!object(b)) continue;
        let result = b.type==="tool_result" ? shorten(b) : screen(b);
        if (b.type==="tool_result" && Array.isArray(b.content)) {
          const parts=b.content.map(p=>object(p)?screen(p):p);
          if (parts.some((p,index)=>p!== (b.content as unknown[])[index])) result={...result,content:parts};
        }
        if (result !== b) (blocks ??= item.content.slice())[k] = result;
      }
      if (blocks) next = {...item,content:blocks};
    }
    if (next !== item) (out ??= history.slice())[i] = next as T;
  }
  return out ?? history;
}
