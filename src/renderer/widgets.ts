import { calculate, type Widget } from "../shared/widgets";

const colors=["#8458ef","#17a493","#ec9855","#548be8","#df659a","#8caa42","#bc76ce","#da6955","#549fae","#898798"];
const format=new Intl.NumberFormat("es-ES",{maximumSignificantDigits:7});
function el<K extends keyof HTMLElementTagNameMap>(tag:K,text="",cls="") {
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  return node;
}
function svg<K extends keyof SVGElementTagNameMap>(tag:K,props:Record<string,string|number>) {
  const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for(const [k,v] of Object.entries(props)) node.setAttribute(k,String(v));
  return node;
}

function table(columns:string[],rows:Widget["rows"]) {
  const frame=el("div","","lw-scroll"), grid=el("table"), head=grid.createTHead().insertRow(), body=grid.createTBody();
  let sort=-1, dir=1;
  function draw() {
    body.replaceChildren();
    const data=rows.slice();
    if(sort>=0) data.sort((a,b)=>dir*(typeof a[sort]==="number" && typeof b[sort]==="number" ? Number(a[sort])-Number(b[sort]) : String(a[sort]).localeCompare(String(b[sort]),"es",{numeric:true})));
    for(const row of data) {
      const tr=body.insertRow();
      for(const value of row) tr.insertCell().textContent=String(value);
    }
    Array.from(head.cells).forEach((th,i)=>{
      th.setAttribute("aria-sort",i!==sort?"none":dir===1?"ascending":"descending");
      th.firstElementChild!.textContent=columns[i]+(sort===i?dir===1?" ↑":" ↓":" ↕");
    });
  }
  columns.forEach((_,i)=>{
    const th=el("th"), button=el("button");
    button.onclick=()=>{ dir=sort===i?-dir:1; sort=i; draw(); };
    th.append(button); head.append(th);
  });
  draw(); frame.append(grid);
  return frame;
}

export function renderWidget(w:Widget) {
  const card=el("section","","lw"), head=el("div","","lw-head");
  card.setAttribute("aria-label",w.title);
  head.append(el("strong",w.title));
  card.append(head);
  const value=(v:number)=>format.format(v)+(w.unit?" "+w.unit:"");
  const rows=w.rows;
  if(w.type==="table") card.append(table(w.columns!,rows));
  else if(w.type==="metrics") {
    const grid=el("div","","lw-metrics");
    for(const [k,v] of rows) {
      const tile=el("div");
      tile.append(el("small",String(k)),el("b",typeof v==="number"?value(v):String(v)));
      grid.append(tile);
    }
    card.append(grid);
  } else if(w.type==="checklist") {
    const count=el("output"), bar=el("progress");
    bar.max=rows.length; bar.setAttribute("aria-label",w.title);
    head.append(count); card.append(bar);
    const update=()=>{
      bar.value=card.querySelectorAll("input:checked").length;
      count.textContent=bar.value+" / "+rows.length;
    };
    for(const [title,checked] of rows) {
      const label=el("label"), box=el("input");
      box.type="checkbox"; box.checked=Boolean(checked); box.onchange=update;
      label.append(box,el("span",String(title))); card.append(label);
    }
    update();
  } else if(w.type==="calculator") {
    const values=rows.map(r=>Number(r[1])), total=el("output","","lw-total");
    const update=()=>{
      const n=calculate(w.formula!,values);
      total.textContent=n===undefined?"Resultado no definido":value(n);
    };
    card.append(total);
    rows.forEach(([title,,min,max],i)=>{
      const label=el("label","","lw-slider"), input=el("input"), number=el("b",format.format(values[i]));
      input.type="range"; input.min=String(min); input.max=String(max);
      input.step=[min,max,values[i]].every(Number.isInteger)?"1":"any"; input.value=String(values[i]);
      input.oninput=()=>{ values[i]=input.valueAsNumber; number.textContent=format.format(values[i]); update(); };
      label.append(el("span",String(title)),number,input); card.append(label);
    });
    update();
  } else {
    const vals=rows.map(r=>Number(r[1])), graph=el("div"), toggle=el("button","Datos","lw-tab");
    const data=table(["Categoría",w.unit||"Valor"],rows);
    data.hidden=true;
    toggle.onclick=()=>{
      data.hidden=!data.hidden; graph.hidden=!data.hidden;
      toggle.textContent=data.hidden?"Datos":"Gráfico";
    };
    head.append(toggle); card.append(graph,data);
    const out=el("output","","lw-value");
    const drawing=svg("svg",{viewBox:"0 0 300 150",role:"img","aria-label":w.title});
    const keys=el("div","","lw-keys");
    const pie=w.type==="donut";
    const sum=vals.reduce((a,b)=>a+b,0);
    const min=Math.min(0,...vals),max=Math.max(0,...vals), span=max-min||1;
    const y=(n:number)=>126-110*(n-min)/span;
    const dx=278/vals.length;
    const x=(i:number)=>11+(i+.5)*dx;
    const points=vals.map((n,i)=>x(i)+","+y(n)).join(" ");
    if(!pie) {
      for(const h of [16,71,126,y(0)]) drawing.append(svg("line",{x1:7,x2:293,y1:h,y2:h,stroke:"currentColor",opacity:h===y(0)?.33:.11}));
      if(w.type==="line") {
        drawing.append(svg("polygon",{points:x(0)+","+y(0)+" "+points+" "+x(vals.length-1)+","+y(0),fill:colors[0],opacity:".10"}));
        drawing.append(svg("polyline",{points,stroke:colors[0],"stroke-width":3,fill:"none","stroke-linejoin":"round"}));
      }
    }
    let angle=0;
    const marks:SVGElement[]=[];
    const buttons:HTMLButtonElement[]=[];
    function select(index:number) {
      const percent=pie?" · "+(vals[index]/sum*100).toLocaleString("es-ES",{maximumFractionDigits:1})+" %":"";
      out.replaceChildren(el("span",String(rows[index][0])),el("b",value(vals[index])+percent));
      buttons.forEach((b,j)=>{
        b.setAttribute("aria-pressed",String(j===index));
        marks[j].setAttribute("opacity",j===index?"1":".65");
      });
    }
    vals.forEach((n,i)=>{
      const fill=pie?colors[i]:colors[0], width=Math.min(42,dx*.69);
      let mark:SVGElement;
      if(pie) {
        const fraction=n/sum*100;
        mark=svg("circle",{cx:150,cy:75,r:57,pathLength:100,fill:"none",stroke:fill,"stroke-width":23,
          "stroke-dasharray":fraction+" "+(100-fraction),"stroke-dashoffset":-angle,transform:"rotate(-90 150 75)"});
        angle+=fraction;
      } else if(w.type==="line") mark=svg("circle",{cx:x(i),cy:y(n),r:4.6,fill,stroke:"var(--card)","stroke-width":1.5});
      else mark=svg("rect",{x:x(i)-width/2,y:Math.min(y(0),y(n)),width,height:Math.max(1,Math.abs(y(n)-y(0))),rx:Math.min(width/3,4),fill});
      drawing.append(mark); marks.push(mark);
      const button=el("button",String(rows[i][0]));
      button.style.setProperty("--series",fill);
      button.title=String(rows[i][0])+" · "+value(n);
      button.onclick=()=>select(i);
      mark.addEventListener("pointerenter",()=>select(i));
      mark.addEventListener("click",()=>select(i));
      keys.append(button); buttons.push(button);
      if(!pie && (vals.length<=5 || i===0 || i===vals.length-1)) {
        const label=svg("text",{x:x(i),y:143,fill:"currentColor","font-size":10,"text-anchor":"middle"});
        label.textContent=String(rows[i][0]).slice(0,Math.min(8,Math.floor(dx/6)));
        drawing.append(label);
      }
    });
    if(pie) {
      const label=svg("text",{x:150,y:70,"text-anchor":"middle",fill:"var(--muted)","font-size":10});
      label.textContent="Total";
      const total=svg("text",{x:150,y:88,"text-anchor":"middle",fill:"currentColor","font-size":13,"font-weight":600});
      total.textContent=value(sum);
      if(total.textContent.length<=11) drawing.append(label,total);
    }
    select(pie?vals.indexOf(Math.max(...vals)):vals.length-1);
    graph.append(out,drawing,keys);
  }
  return card;
}
