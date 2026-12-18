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
