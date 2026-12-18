import { allowed,evaluate,parseMini,type Mini } from "../shared/mini";

function mount(app:Mini) {
  const state={...app.state};
  const main=document.querySelector("main")!;
  const refresh:Array<()=>void>=[];
  const draw=()=>refresh.forEach(fn=>fn());
  const fields=new Map(app.rows.filter(r=>["slider","number","toggle","select"].includes(String(r[0]))).map(r=>[r[2],r]));
  const fmt=new Intl.NumberFormat("es-ES",{maximumSignificantDigits:9});
  const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text="")=>{
    const n=document.createElement(tag); n.textContent=text; return n;
  };
  for(const [kind,label,x,a,b,c,...more] of app.rows) {
    const key=String(x);
    const name=String(label);
    if(kind==="heading") main.append(node("h3",name));
    else if(kind==="text"||kind==="if") {
      const note=node("p",name); main.append(note);
      if(kind==="if") refresh.push(()=>{note.hidden=!evaluate(x,state);});
    } else if(kind==="button") {
      const btn=node("button",name);
      const next=()=>{
        const n=evaluate(a,state),row=fields.get(x);
        if(n!==undefined && (!row||allowed(row,n))) return n;
      };
      refresh.push(()=>{btn.disabled=next()===undefined;});
      btn.onclick=()=>{const n=next(); if(n!==undefined){state[key]=n;draw();}};
      main.append(btn);
    } else if(kind==="value"||kind==="bar") {
      const line=node("div"),out=node("output"),meter=node("progress");
      line.className=kind==="value"?"pair value":"pair";
      line.append(node("span",name),out);main.append(line);
      if(kind==="bar"){meter.max=Number(a);meter.setAttribute("aria-label",name);main.append(meter);}
      refresh.push(()=>{
        const n=evaluate(x,state);
        out.textContent=n===undefined?"—":fmt.format(n)+(kind==="bar"?" / "+fmt.format(Number(a)):a?" "+a:"");
        meter.value=n??0;
      });
    } else {
      const line=node("label",name);
      main.append(line);
      if(kind==="select") {
        const menu=node("select");
        for(const item of [a,b,c,...more].slice(0,fields.get(x)!.length-3)) menu.append(node("option",String(item)));
        menu.onchange=()=>{state[key]=menu.selectedIndex;draw();};
        refresh.push(()=>{menu.selectedIndex=state[key];}); line.append(menu);
      } else {
        const input=node("input");
        input.type=kind==="number"?"number":kind==="toggle"?"checkbox":"range";
        const out=node("output");
        if(kind==="slider") line.append(out);
        if(kind!=="toggle"){input.min=String(a);input.max=String(b);input.step=String(c);}
        input.oninput=()=>{
          const n=kind==="toggle"?Number(input.checked):input.valueAsNumber;
          if(allowed(fields.get(x)!,n)){state[key]=n;draw();}
        };
        input.onchange=draw;
        refresh.push(()=>{
          if(kind==="toggle") input.checked=!!state[key];
          else if(input.valueAsNumber!==state[key]) input.value=String(state[key]);
          out.textContent=fmt.format(state[key]);
        });
        line.append(input);
      }
    }
  }
  document.querySelector("footer button")!.addEventListener("click",()=>{Object.assign(state,app.state);draw();});
  draw();
}

function receive(e:MessageEvent) {
  if(e.source!==parent||parent===window||typeof e.data!=="string") return;
  const app=parseMini(e.data);
  if(!app) return;
  window.removeEventListener("message",receive);
  mount(app);
}
window.addEventListener("message",receive);
