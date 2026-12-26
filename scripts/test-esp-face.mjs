import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";

async function load(entry) {
  const result = await build({ entryPoints:[entry], bundle:true, platform:"node", format:"esm", write:false });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
}
const { FaceSession, animation, localIP, connectFace, faceAction } = await load("src/main/esp-face.ts");
const key = randomBytes(16).toString("hex").toUpperCase();
const sign = data => createHmac("sha256", key).update(data).digest();
function reply(q, taps, held, singles=0) {
  assert.equal(q.length,66);
  assert.ok(sign(q.subarray(0,34)).equals(q.subarray(34)));
  const body = Buffer.concat([Buffer.from("R"),q.subarray(1,17),randomBytes(16),Buffer.of(+held,singles>>8,singles&255,taps>>8,taps&255)]);
  return Buffer.concat([body,sign(body)]);
}

test("auth, replay, lost release, reconnect held and maximum duration", () => {
  const events=[];
  const s=new FaceSession(key,()=>events.push("wake"),(on,renew)=>{if (!renew) events.push(on);});
  const tick=(t,taps,held)=>s.receive(t,reply(s.query(t,0),taps,held));
  tick(0,3,false);
  const r=reply(s.query(100,1),4,true);
  r[69]^=1;
  s.receive(101,r);
  assert.deepEqual(events,[]);
  r[69]^=1;
  s.receive(102,r);
  s.receive(103,r);
  tick(300,4,true);
  s.query(1700,255);
  tick(1800,5,true);
  tick(2000,5,true);
  assert.deepEqual(events,["wake",true,false]);
  tick(2100,5,false);
  tick(2200,5,true);
  tick(2400,5,false);
  tick(2600,5,true);
  for(let t=2800;t<66000;t+=200) tick(t,5,true);
  assert.deepEqual(events.slice(3),["wake",true,false,"wake",true,false]);
});

test("single toggles chat only while visible, double toggles Lemo, hold wakes",()=>{
  let visible=false;
  const actions=[];
  const s=new FaceSession(key,kind=>{
    const action=faceAction(kind,visible);
    actions.push(action);
    if(action==="hide") visible=false;
    if(action==="wake") visible=true;
  },()=>{});
  let t=0;
  function tick(singles,doubles,held=false) {
    t+=180;
    const msg=reply(s.query(t,0),doubles,held,singles);
    s.receive(t+20,msg);
    s.receive(t+30,msg);
  }
  tick(65534,0);
  tick(65535,0);
  tick(65535,1);
  tick(0,1);
  tick(0,1);
  tick(1,1);
  tick(1,2);
  tick(1,2,true);
  tick(1,2,false);
  t+=2000;
  tick(2,3);
  assert.deepEqual(actions,["ignore","wake","toggle_chat","toggle_chat","hide","wake"]);
});

test("late replies, advisory errors and reordered holds",()=>{
  const events=[];
  const s=new FaceSession(key,()=>events.push("show"),on=>events.push(on));
  const first=s.query(0,255);
  const error=Buffer.concat([Buffer.from("E"),first.subarray(1,17)]);
  s.receive(55,error);
  assert.match(s.status("test",55),/rechazada/);
  assert.ok(!s.connected(55));
  const old=s.query(180,255);
  s.receive(280,reply(first,0,false));
  assert.ok(s.connected(280));
  const latest=s.query(360,0);
  s.receive(410,reply(latest,0,false));
  s.receive(440,reply(old,1,true));
  s.receive(1000,reply(s.query(500,0),1,true));
  assert.deepEqual(events,[]);
});

test("local configuration and expression mapping",()=>{
  assert.ok(localIP("192.168.0.10") && !localIP("8.8.8.8"));
  assert.deepEqual(["idle","working","thinking","talking","listening","error"].map(s=>animation(s,null)),[0,7,7,6,2,11]);
  assert.equal(animation("idle","wink"),5);
  assert.equal(animation("idle","custom"),1);
});

test("UDP loopback exchanges challenge and sleep/awake state",async()=>{
  const esp=createSocket("udp4");
  esp.bind(42727,"127.0.0.1");
  await once(esp,"listening");
  let count=0, wakes=0, challenge;
  esp.on("message",(q,from)=>{
    if (challenge) assert.ok(q.subarray(17,33).equals(challenge));
    assert.equal(q[33],count ? 6 : 255);
    const r=reply(q,count++ ? 1 : 0,false);
    challenge=r.subarray(17,33);
    esp.send(r,from.port,from.address);
  });
  const pc=connectFace("127.0.0.1",key,()=>count ? 6 : 255,()=>wakes++,()=>{});
  try {
    await wait(900);
    assert.ok(count>=2);
    assert.equal(wakes,1);
    assert.match(pc.status(),/Conectado/);
  } finally {pc.close();esp.close();}
});

test("release leaves draft, respects manual dictation and pending initialization",async()=>{
  globalThis.window=globalThis;
  const { Dictation }=await load("src/renderer/dictation.ts");
  let draft="Hola", finish, calls=0;
  const rec={listenOnce(){calls++; return new Promise(r=>finish=r);}, stop(){finish("mundo");},abort(){finish("");}};
  const d=new Dictation({settings:()=>({}),holder:{ready:async()=>rec},setCharacter(){},
    ui:{setPlaceholder(){},setLevel(){},setDictating(){},getInputText:()=>draft,setInputText:t=>draft=t}});
  d.pushToTalkStart();
  d.pushToTalkStop();
  await wait(5);
  assert.equal(calls,0);
  d.pushToTalkStart();
  await wait(5);
  d.pushToTalkStop();
  await wait(5);
  assert.equal(draft,"Hola mundo");
  d.toggle();
  await wait(5);
  d.pushToTalkStart();
  d.pushToTalkStop();
  assert.ok(d.isActive());
  d.abort();
  d.pushToTalkStart();
  await wait(1900);
  assert.ok(!d.isActive());
});
test("existing Wi-Fi migrates; switching closes before opening and keeps the other settings",async()=>{
  const {FaceConnection,loadFaceConfig}=await load("src/main/esp-config.ts");
  const ip="192.168.1.172";
  let saved;
  const events=[];
  const face=new FaceConnection(loadFaceConfig({ip,key}),value=>saved=value,config=>{
    events.push("open "+config.mode);
    return {status:()=>config.mode,close:()=>events.push("close "+config.mode)};
  });
  assert.equal(face.handle().mode,"wifi");
  const state=face.handle({action:"select",mode:"ble"});
  assert.deepEqual(state,{mode:"ble",paired:true,status:"ble",ip});
  assert.deepEqual(loadFaceConfig(saved),{mode:"ble",ip,key});
  assert.throws(()=>face.handle({action:"select",mode:"both"}));
  assert.throws(()=>face.handle({action:"connect",mode:"wifi",ip:"8.8.8.8"}));
  assert.equal(face.handle().mode,"ble");
  face.handle({action:"select",mode:"wifi"});
  assert.equal(saved.key,key);
  assert.equal(saved.ip,ip);
  face.handle({action:"forget"});
  assert.equal(saved.key,"");
  face.handle({action:"select",mode:"ble"});
  assert.equal(face.handle().paired,false);
  face.handle({action:"connect",mode:"ble",key});
  face.close();
  assert.deepEqual(events,["open wifi","close wifi","open ble","close ble","open wifi","close wifi","open ble","close ble"]);
});

test("USB touch board: same gestures, no key, stale lines ignored, stalled hold and unplug stop dictation",async()=>{
  const {connectUsb,parseTouch}=await load("src/main/esp-usb.ts");
  assert.deepEqual(parseTouch("DATA 1 3 65535 1"),{singles:3,doubles:65535,held:true});
  for(const bad of ["DATA 1 3 65536 1","DATA 2 3 4 1","DATA 1 3 4","DATA 1 3 4 2","READY","1 3 4 1"]) assert.equal(parseTouch(bad),null);
  const helper=`
    const say=(t,line)=>setTimeout(()=>console.log(line),t);
    say(0,"READY");
    say(20,"DATA 1 0 0 0"); say(60,"DATA 1 1 0 0");           // Queued while nobody was listening.
    say(700,"DATA 1 1 0 0"); say(800,"DATA 1 2 0 0"); say(850,"DATA 1 2 0 0");
    say(950,"DATA 1 2 1 0");
    say(1100,"DATA 1 2 1 1"); say(1300,"DATA 1 2 1 1"); say(1500,"DATA 1 2 1 0");
    say(1700,"DATA 1 2 1 1");                                   // Hold, then silence.
    say(4000,"DATA 1 2 1 0"); say(4100,"DATA 1 2 1 1"); say(4200,"LOST"); // Unplugged while held.
    say(4300,"READY"); say(4900,"DATA 1 0 0 0"); say(5000,"DATA 1 1 0 0"); // Counters restart at zero.
    process.stdin.resume();`;
  const events=[];
  const link=connectUsb(k=>events.push(k),(on,renew)=>{if(!renew)events.push(on);},process.execPath,["-e",helper]);
  try {
    for(let i=0;i<50 && events.length<8;i++) await wait(100);
    assert.deepEqual(events,["single","double","hold",true,false,"hold",true,false]);
    for(let i=0;i<50 && events.length<12;i++) await wait(100);
    assert.match(link.status(),/Conectado/);
    assert.deepEqual(events.slice(8),["hold",true,false,"single"]);
  } finally { link.close(); }
});

test("USB needs no key and keeps the ESP-Face pairing",async()=>{
  const {FaceConnection,loadFaceConfig}=await load("src/main/esp-config.ts");
  let saved;
  const events=[];
  const open=config=>{events.push("open "+config.mode);return {status:()=>config.mode,close:()=>events.push("close "+config.mode)};};
  const fresh=new FaceConnection(loadFaceConfig(undefined),value=>saved=value,open);
  assert.deepEqual(events,[]);
  assert.deepEqual(fresh.handle({action:"select",mode:"usb"}),{mode:"usb",ip:"",paired:true,status:"usb"});
  assert.equal(loadFaceConfig(saved).mode,"usb");
  fresh.handle({action:"connect",mode:"usb"});
  fresh.close();
  assert.deepEqual(events,["open usb","close usb","open usb","close usb"]);
  const paired=new FaceConnection(loadFaceConfig({mode:"ble",ip:"192.168.1.172",key}),value=>saved=value,open);
  paired.handle({action:"select",mode:"usb"});
  assert.deepEqual(saved,{mode:"usb",ip:"192.168.1.172",key});
  assert.equal(paired.handle({action:"select",mode:"wifi"}).status,"wifi");
  paired.close();
});

test("USB cable hands over the key and Wi-Fi, reports failures and refreshes the IP",async()=>{
  const {connectUsb,parseNet,keyPrint,wifiFailure}=await load("src/main/esp-usb.ts");
  assert.deepEqual(parseNet("NET 1 0a0b0c0d0e0f 0a1b2c3d ff ok 192.168.1.50"),{print:"0a1b2c3d",turn:"ff",state:"ok",ip:"192.168.1.50"});
  assert.deepEqual(parseNet("NET 1 0a0b0c0d0e0f - 0 apagado -"),{print:"",turn:"0",state:"apagado",ip:""});
  for(const bad of ["NET 1 0a0b0c0d0e0f 0a1b2c3d ff listo -","NET 2 0a0b0c0d0e0f - 0 ok -","NET 1 zz - 0 ok -"]) assert.equal(parseNet(bad),null);
  assert.match(wifiFailure("fallo:15"),/contraseña/);
  assert.match(wifiFailure("fallo:201"),/no encuentra/);
  // Placa simulada: guarda lo que llega y solo entra en la red si la contraseña es buena.
  const helper=`
    let print="-",turn="0",state="apagado",ip="-";
    const say=line=>console.log(line);
    const net=()=>say(["NET 1 0a0b0c0d0e0f",print,turn,state,ip].join(" "));
    say("READY"); setInterval(()=>{say("DATA 1 0 0 0");net();},150);
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const [cmd,v,t,key,ssid,pass]=line.split(" ");
      if(cmd!=="LEMO-CONFIG"||v!=="1"||!/^[0-9A-F]{32}$/.test(key)) process.exit(1);
      const text=x=>x==="-"?"":Buffer.from(x,"base64").toString();
      turn=t; print=require("node:crypto").createHmac("sha256",key).update("LEMO-HUELLA").digest("hex").slice(0,8);
      if(!text(ssid)) { state="apagado"; ip="-"; return; }
      state="buscando"; ip="-";
      setTimeout(()=>{ if(text(ssid)==="Casa ñ 5"&&text(pass)==="clave con espacios") {state="ok";ip="192.168.1.50";} else state="fallo:15"; },300);
    });`;
  const link=connectUsb(()=>{},()=>{},process.execPath,["-e",helper]);
  try {
    await assert.rejects(link.prepare(key,"",""),/Conecta antes/);
    for(let i=0;i<50 && !/Conectado/.test(link.status());i++) await wait(100);
    assert.equal(link.net(key),undefined);
    assert.equal(await link.prepare(key,"",""),"");
    assert.equal(link.net(key).state,"apagado");
    assert.equal(link.net(randomBytes(16).toString("hex").toUpperCase()),undefined);
    assert.equal(await link.prepare(key,"Casa ñ 5","clave con espacios"),"192.168.1.50");
    assert.deepEqual([link.net(key).state,link.net(key).ip,link.net(key).print],["ok","192.168.1.50",keyPrint(key)]);
    const wrong=link.prepare(key,"Casa ñ 5","otra clave");
    await assert.rejects(link.prepare(key,"",""),/Ya se está preparando/);
    await assert.rejects(wrong,/contraseña/);
  } finally { link.close(); }
});

test("wireless setup validates input, keeps one key and never stores the Wi-Fi password",async()=>{
  const {FaceConnection,loadFaceConfig}=await load("src/main/esp-config.ts");
  const saved=[], sent=[];
  let net;
  const open=()=>({status:()=>"ok",close(){},stop(){},net:k=>sent.length&&k===sent[0][0]?net:undefined,
    prepare:async(...args)=>{sent.push(args);net=args[1]?{state:"ok",ip:"192.168.1.50"}:{state:"apagado",ip:""};return net.ip;}});
  const face=new FaceConnection(loadFaceConfig(undefined),value=>saved.push(value),open);
  await assert.rejects(face.handle({action:"prepare"}),/Elige USB/);
  face.handle({action:"select",mode:"usb"});
  await assert.rejects(face.handle({action:"prepare",ssid:"Casa",password:"corta"}),/entre 8 y 63/);
  await assert.rejects(face.handle({action:"prepare",ssid:"",password:"clave larga"}),/nombre de la red/);
  await assert.rejects(face.handle({action:"prepare",ssid:"ñ".repeat(17),password:""}),/demasiado largo/);
  assert.equal(sent.length,0);
  const ble=await face.handle({action:"prepare",ssid:"",password:""});
  assert.equal(ble.wireless,"Preparada para Bluetooth.");
  assert.match(sent[0][0],/^[A-F0-9]{32}$/);
  const both=await face.handle({action:"prepare",ssid:"Casa",password:"secreta-1234"});
  assert.equal(sent[1][0],sent[0][0]);
  assert.match(both.wireless,/Wi-Fi \(192\.168\.1\.50\)/);
  net={state:"ok",ip:"192.168.1.77"};
  assert.equal(face.handle().ip,"192.168.1.77");
  assert.deepEqual(loadFaceConfig(saved.at(-1)),{mode:"usb",ip:"192.168.1.77",key:sent[0][0]});
  assert.ok(!JSON.stringify(saved).includes("secreta"));
  // Con una clave ya guardada (la placa con pantalla), se reutiliza.
  const old=new FaceConnection(loadFaceConfig({mode:"usb",ip:"",key}),()=>{},open);
  await old.handle({action:"prepare"});
  assert.equal(sent.at(-1)[0],key);
});

test("BLE bridge uses a separate MAC, authenticates gestures and stops a stalled hold",async()=>{
  const {connectBluetooth}=await load("src/main/esp-ble.ts");
  const events=[];
  const helper=`
    const sign=d=>require("node:crypto").createHmac("sha256","BLE:"+${JSON.stringify(key)}).update(d).digest();
    let n=0;
    require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
      const q=Buffer.from(line,"base64");
      if(!sign(q.subarray(0,34)).equals(q.subarray(34))) process.exit(1);
      if(++n>4)return;
      const body=Buffer.concat([Buffer.from("R"),q.subarray(1,17),Buffer.alloc(16,1),Buffer.of(+(n>=4),0,+(n>=2),0,+(n>=3))]);
      console.log("DATA "+Buffer.concat([body,sign(body)]).toString("base64"));
    });
    console.log("READY");`;
  const link=connectBluetooth(key,()=>0,k=>events.push(k),(on,renew)=>{if(!renew)events.push(on);},process.execPath,["-e",helper]);
  try {
    for(let i=0;i<60 && !events.includes(true);i++) await wait(100);
    assert.match(link.status(),/Conectado/);
    assert.deepEqual(events,["single","double","hold",true]);
    await wait(1700);
    assert.equal(events.at(-1),false);
  } finally { link.close(); }
});
