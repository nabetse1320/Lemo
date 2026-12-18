import { build } from "esbuild";
import { mkdtempSync,rmSync,writeFileSync,readFileSync,copyFileSync,mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { spawnSync } from "node:child_process";
import electron from "electron";

function demo(){
  const app={type:"app",title:"Plan de lectura",state:{A:18,B:12,C:1,D:0},rows:[
    ["heading","Ritmo semanal"],["slider","Páginas por día","A",5,60,1],
    ["number","Días disponibles","B",1,90,1],["select","Objetivo","C","150 páginas","300 páginas","450 páginas"],
    ["toggle","Añadir un día extra","D"],["value","Lectura prevista","A B D + *","páginas"],
    ["bar","Progreso","A B D + * C 1 + 150 * / 100 *",100],["if","Objetivo alcanzado","A B D + * C 1 + 150 * >="],
    ["button","Añadir una semana","B","B 7 +"]]};
  const fence="\x60\x60\x60";
  if(Test.parseMini(JSON.stringify({...app,rows:[["button","x","A","alert()"]]}))) throw Error("code");
  if(Test.parseMini(JSON.stringify({...app,rows:[["text","x"]],state:{constructor:1}}))) throw Error("state");
  for(const title of ["Plan de lectura","Segundo escenario"]) {
    const box=document.createElement("div");
    box.className="msg msg-lemo";
    const body=document.createElement("div");body.className="msg-body";
    body.append(Test.renderMarkdown(fence+"lemo-widget\n"+JSON.stringify({...app,title})+"\n"+fence));
    box.append(body);document.body.append(box);
    body.querySelector("button").click();
  }
}
async function test(){
  const {app,BrowserWindow,nativeTheme}=require("electron");
  const assert=require("node:assert/strict");
  app.disableHardwareAcceleration();
  await app.whenReady();
  nativeTheme.themeSource="light";
  const w=new BrowserWindow({show:false,width:772,height:670,useContentSize:true,webPreferences:{preload:process.env.LEMO_PRELOAD,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const c=w.webContents;
  c.on("console-message",e=>console.log(e.message));
  await w.loadFile(__dirname+"/demo.html");
  await c.insertCSS("body{background:#eeeaf9;display:grid;grid-template-columns:1fr 1fr;padding:16px;gap:14px;align-items:start}.mini-panel.expanded iframe{height:535px}");
  await c.executeJavaScript(process.env.LEMO_DEMO);
  await new Promise(r=>setTimeout(r,900));
  const [first,second]=c.mainFrame.frames;
  assert.ok(first&&second);
  const read=f=>f.executeJavaScript('document.querySelector(".value output")?.textContent');
  assert.equal(await read(first),"216 páginas");
  assert.equal(await first.executeJavaScript('typeof window.lemo+" "+typeof require+" "+self.origin'),"undefined undefined null");
  assert.equal(await first.executeJavaScript('(()=>{try{return parent.document.title}catch{return "isolated"}})()'),"isolated");
  assert.equal(await first.executeJavaScript('fetch("https://example.invalid").then(()=>false,()=>true)'),true);
  await first.executeJavaScript('document.querySelector("main button").click()');
  assert.equal(await read(first),"342 páginas");
  assert.equal(await read(second),"216 páginas");
  await first.executeJavaScript('document.querySelector("footer button").click()');
  assert.equal(await read(first),"216 páginas");
  await second.executeJavaScript('document.querySelector("input[type=checkbox]").click();document.querySelector("main button").click()');
  assert.equal(await read(second),"360 páginas");
  await new Promise(r=>setTimeout(r,300));
  require("node:fs").writeFileSync(process.env.LEMO_OUT,(await c.capturePage()).toPNG());
  console.log("OK: independent instances, formula, reset, sandbox, CSP");
  app.exit(0);
}
const dir=mkdtempSync(join(tmpdir(),"lemo-mini-"));
try {
  mkdirSync("out",{recursive:true});
  for(const file of ["mini.html","styles.css"]) copyFileSync("dist/"+file,join(dir,file));
  const head=readFileSync("dist/index.html","utf8").split("<title>")[0];
  writeFileSync(join(dir,"demo.html"),head+'<link rel="stylesheet" href="styles.css"></head><body><script src="demo.js"></script></body>');
  await build({stdin:{resolveDir:process.cwd(),contents:'export * from "./src/renderer/markdown";export * from "./src/shared/mini";'},globalName:"Test",bundle:true,platform:"browser",outfile:join(dir,"demo.js")});
  writeFileSync(join(dir,"run.cjs"),"("+test.toString()+")().catch(e=>{console.error(e);require('electron').app.exit(1)})");
  const r=spawnSync(electron,["--user-data-dir="+dir,join(dir,"run.cjs")],{stdio:"inherit",timeout:50000,windowsHide:true,env:{...process.env,LEMO_DEMO:"("+demo.toString()+")()",LEMO_PRELOAD:resolve("dist/preload.js"),LEMO_OUT:resolve("out/mini.png")}});
  if(r.status!==0) throw r.error??Error("Falló miniapp");
} finally {rmSync(dir,{recursive:true,force:true,maxRetries:4});}
