import { build } from "esbuild";
import { mkdtempSync,rmSync,writeFileSync,mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

function smoke() {
  const {renderMarkdown,stripMarkdown,streamingText,parseWidget,calculate}=Test;
  const ok=(pass,m)=>{if(!pass)throw Error(m)};
  const fence=spec=>"\x60\x60\x60lemo-widget\n"+JSON.stringify(spec)+"\n\x60\x60\x60";
  const chart={type:"line",title:"Ventas semanales",unit:"€",rows:[["Lun",120],["Mar",190],["Mié",155],["Jue",230],["Vie",284]]};
  const calc={type:"calculator",title:"Presupuesto del viaje",unit:"€",rows:[["Noches",4,1,10],["Precio por noche",80,40,140],["Transporte",90,0,200]],formula:"A B * C +"};
  const check={type:"checklist",title:"Antes de salir",rows:[["Reservar el hotel",true],["Descargar los billetes",false],["Preparar la maleta",false]]};
  const metrics={type:"metrics",title:"Resumen del mes",rows:[["Pedidos",248],["Clientes",162],["Crecimiento","+12 %"]]};
  const pie={type:"donut",title:"Distribución del gasto",unit:"€",rows:[["Hotel",320],["Comida",160],["Viaje",90]]};
  const bars={type:"bars",title:"Balance trimestral",unit:"€",rows:[["T1",250],["T2",-90],["T3",310],["T4",170]]};
  const table={type:"table",title:"Datos",columns:["Producto","Coste"],rows:[["<img onerror=bad()>",3],["B",-4]]};
  const x=document.createElement("div");
  x.append(renderMarkdown("Antes\n"+fence(table)+"\nDespués"));
  ok(!x.querySelector("img")&&x.textContent.includes("Después"),"text safety");
  x.querySelectorAll("th button")[1].click();
  ok(x.querySelector("tbody td").textContent==="B","sort");
  ok(!parseWidget(JSON.stringify({...chart,rows:[["a","3"]]})),"not numeric");
  ok(!parseWidget(JSON.stringify({...calc,formula:"alert(1)"})),"unsafe formula");
  ok(calculate("A B /",[3,0])===undefined,"division by zero");
  ok(!stripMarkdown(fence(calc)).includes("formula")&&!streamingText(fence(calc).slice(0,-5)).includes("formula"),"speech or stream");
  ok(renderMarkdown([chart,calc,bars,table,pie].map(fence).join("\n")).querySelectorAll(".lw").length===4,"limit");
  function show(specs) {
    const msg=document.createElement("div"); msg.className="msg msg-lemo";
    const body=document.createElement("div");body.className="msg-body";
    body.append(renderMarkdown(specs.map(fence).join("\n")));
    msg.append(body); document.body.append(msg);
  }
  show([chart,calc,check]);show([pie,bars,metrics]);
  const slider=document.querySelector("input[type=range]");
  slider.value="5";slider.dispatchEvent(new Event("input"));
  ok(document.querySelector(".lw-total").textContent.includes("490"),"calculator");
  const box=document.querySelector("input[type=checkbox]");
  box.click();ok(document.querySelector("progress").value===0,"checklist");box.click();
  const toggle=document.querySelector(".lw-tab");
  toggle.click();ok(!document.querySelector(".lw-scroll").hidden,"table view");toggle.click();
  ok(document.querySelectorAll("svg").length===3,"charts");
  ok([...document.querySelectorAll(".lw")].every(x=>x.scrollWidth<=x.clientWidth+1),"overflow");
}
const dir=mkdtempSync(join(tmpdir(),"lemo-widgets-"));
try {
  mkdirSync("out",{recursive:true});
  writeFileSync(join(dir,"demo.html"),'<!doctype html><meta charset=utf-8><body><script src="demo.js"></script></body>');
  await build({stdin:{resolveDir:process.cwd(),contents:'export * from "./src/renderer/markdown";export * from "./src/shared/widgets";'},globalName:"Test",bundle:true,platform:"browser",outfile:join(dir,"demo.js")});
  writeFileSync(join(dir,"run.cjs"),[
    'const {app,BrowserWindow,nativeTheme}=require("electron");app.disableHardwareAcceleration();app.whenReady().then(async()=>{',
    'const win=new BrowserWindow({show:false,width:760,height:812,useContentSize:true});nativeTheme.themeSource="light";',
    'await win.loadFile(__dirname+"/demo.html");',
    'await win.webContents.insertCSS(require("fs").readFileSync('+JSON.stringify(resolve("src/renderer/styles.css"))+',"utf8")+"\\nbody{background:#eeeaf9;display:grid;grid-template-columns:1fr 1fr;padding:16px;gap:14px;align-items:start}");',
    'await win.webContents.executeJavaScript('+JSON.stringify("("+smoke.toString()+")()")+');',
    'await new Promise(r=>setTimeout(r,300));require("fs").writeFileSync('+JSON.stringify(resolve("out/widgets.png"))+',(await win.webContents.capturePage()).toPNG());app.exit(0)',
    '}).catch(e=>{console.error(e);app.exit(1)})',
  ].join("\n"));
  const r=spawnSync(electron,["--user-data-dir="+dir,join(dir,"run.cjs")],{stdio:"inherit",timeout:40000,windowsHide:true});
  if(r.status!==0) throw r.error??Error("Prueba de widgets fallida");
  console.log("OK: widgets interactivos, límites y captura en Electron");
} finally { rmSync(dir,{recursive:true,force:true,maxRetries:4}); }
