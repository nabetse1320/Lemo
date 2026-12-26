// Placa ESP32: canal de órdenes, herramienta, reglas y sucesos de Windows. La placa es simulada (mismo protocolo que
// firmware/esp-tactil/Canal.h); la de verdad se prueba aparte.
import { build } from "esbuild";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";

async function load(entry) {
  const result = await build({ entryPoints:[entry], bundle:true, platform:"node", format:"cjs", write:false });
  const module = { exports:{} };
  new Function("module","exports","require","__dirname",result.outputFiles[0].text)(module,module.exports,(await import("node:module")).createRequire(import.meta.url),".");
  return module.exports;
}
const [{ BoardChannel }, { parseRule, describeRule, boardCommand, RuleError }, { BoardRules }, { Board }, { parsePcEvent, PcEvents }, { connectFace }] =
  await Promise.all(["channel","rule","rules","board","pc-events"].map(n=>load(`src/main/board/${n}.ts`)).concat(load("src/main/esp-face.ts")));

const key = randomBytes(16).toString("hex").toUpperCase();

/** Placa de mentira: el mismo comportamiento que Canal.h. */
function fakeBoard(answer, secret=key) {
  const mac = d => secret ? createHmac("sha256",secret).update(d).digest() : Buffer.alloc(0);
  let session, order=0, state="", input=Buffer.alloc(0), output, runs=0;
  const seal = b => Buffer.concat([b,mac(b)]);
  return {
    get runs() { return runs; },
    restart() { session=undefined; order=0; state=""; },
    frame(raw, room=1300) {
      const size = raw.length-(secret?32:0);
      const p = raw.subarray(0,size);
      if (secret && !mac(p).equals(raw.subarray(size))) return;
      if (p[0]===65) { session=randomBytes(16); order=0; state=""; return seal(Buffer.concat([Buffer.from("B"),p.subarray(1,17),session])); }
      if (p[0]!==79) return;
      const n=p.readUInt16BE(17), kind=String.fromCharCode(p[19]), total=p.readUInt16BE(20), from=p.readUInt16BE(22), data=p.subarray(24);
      const reply=(s,t=0,f=0,d=Buffer.alloc(0))=>{const h=Buffer.from(p.subarray(0,24));h.write("P",0);h.write(s,19);h.writeUInt16BE(t,20);h.writeUInt16BE(f,22);return seal(Buffer.concat([h,d]));};
      if (!session || !session.equals(p.subarray(1,17))) return reply("N");
      if (kind==="L") {
        if (n!==order || !state || state==="R") return reply("N");
        if (state!=="L") return reply("T");
        return reply("L",output.length,from,output.subarray(from,from+room-24-32));
      }
      if (n===order && state && state!=="R") return reply(state==="L"?"L":"T");
      if (n!==order) { if (n<order) return; order=n; state="R"; input=Buffer.alloc(0); }
      if (from===input.length) input=Buffer.concat([input,data]);
      if (input.length===total) {
        state="T"; runs++;
        const result=answer(JSON.parse(input.toString()));
        setTimeout(()=>{ output=Buffer.from(JSON.stringify(result)); if (state==="T") state="L"; },5);
      }
      return reply(state==="R"?"R":"T",input.length);
    },
  };
}
const direct = (board, chunk=1000, room) => ({ chunk, exchange: async f => { await wait(1); return board.frame(Buffer.from(f),room); } });

test("órdenes largas a trozos, con pérdidas, repeticiones y la placa reiniciada", async () => {
  const code = "línea «ñ» \\ \"x\"\n".repeat(1200);
  const board = fakeBoard(c => ({ ok:true, c:c.c, n:c.n }));
  const lossy = { chunk:420, count:0, async exchange(f) {
    const reply = board.frame(Buffer.from(f),500);
    if (++this.count%4===0) return undefined;            // Se perdió la respuesta: la trama se repite.
    if (this.count%7===0) board.frame(Buffer.from(f),500); // Llegó dos veces.
    return reply;
  } };
  const channel = new BoardChannel(lossy, key);
  assert.equal((await channel.send({ o:"guardar", c:code })).c, code);
  assert.equal(board.runs, 1);
  // Tres a la vez van en fila, cada una una sola vez.
  assert.deepEqual((await Promise.all([1,2,3].map(n=>channel.send({o:"x",n})))).map(r=>r.n), [1,2,3]);
  assert.equal(board.runs, 4);
  board.restart();
  assert.equal((await channel.send({ o:"x", n:9 })).n, 9);
  assert.equal(board.runs, 5);
});

test("sin firma válida, sin respuesta o con un rechazo", async () => {
  await assert.rejects(new BoardChannel(direct(fakeBoard(()=>({ok:true}),key)),"0".repeat(32)).send({o:"x"}), /no contesta/);
  const forged = { chunk:100, async exchange(f) { const r=fakeBoard(()=>({ok:true})).frame(Buffer.from(f)); r[r.length-1]^=1; return r; } };
  await assert.rejects(new BoardChannel(forged,key).send({o:"x"}), /no contesta/);
  await assert.rejects(new BoardChannel({chunk:100,exchange:async()=>undefined},key).send({o:"x"}), /con pantalla|tiene pantalla/);
  assert.deepEqual(await new BoardChannel(direct(fakeBoard(()=>({ok:false,error:"Ese pin no"})))
    ,key).send({o:"x"}), {ok:false,error:"Ese pin no"});
  assert.equal((await new BoardChannel(direct(fakeBoard(()=>({ok:true,v:1}),"")) ).send({o:"x"})).v, 1); // USB, sin clave.
  await assert.rejects(new BoardChannel(direct(fakeBoard(()=>({ok:true}))),key).send({c:"x".repeat(41000)}), /demasiado larga/);
});

test("por UDP convive con el enlace de siempre y se entera de los avisos", async () => {
  const board = fakeBoard(c => ({ ok:true, eco:c.o }));
  const esp = createSocket("udp4");
  esp.bind(42727,"127.0.0.1");
  await once(esp,"listening");
  let questions=0;
  esp.on("message",(m,from)=>{
    if (m[0]!==81) { const r=board.frame(m); if (r) esp.send(r,from.port,from.address); return; }
    questions++;
    const body=Buffer.concat([Buffer.from("R"),m.subarray(1,17),randomBytes(16),Buffer.of(2,0,0,0,0)]);
    esp.send(Buffer.concat([body,createHmac("sha256",key).update(body).digest()]),from.port,from.address);
  });
  let news=0; const gestures=[];
  const link=connectFace("127.0.0.1",key,()=>0,g=>gestures.push(g),()=>gestures.push("voz"),()=>news++);
  try {
    await wait(420);
    assert.ok(link.connected());
    assert.equal((await link.channel.send({o:"estado"})).eco,"estado");
    await wait(200);
    assert.ok(news>=2 && questions>=3);
    assert.deepEqual(gestures,[]); // El bit de los avisos no se confunde con mantener pulsado.
  } finally { link.close(); esp.close(); }
});

test("reglas: validar, contar y convertir en órdenes", () => {
  const rule = parseRule({ name:"vibra", when:{type:"notification",app:"WhatsApp"}, do:[{type:"pulse",pin:5,ms:300,times:2}] });
  assert.equal(describeRule(rule), "Cuando llegue una notificación de «WhatsApp»: encender el pin 5 durante 300 ms, 2 veces.");
  assert.deepEqual(boardCommand(rule.do[0],{}), { o:"poner", p:5, v:1, ms:300, veces:2, hueco:150 });
  assert.equal(rule.cooldown, 2);
  assert.deepEqual(boardCommand({type:"run",program:"a"},{app:"X"}), { o:"correr", n:"a", dato:{app:"X"} });
  for (const [bad,why] of [
    [{name:"Mal nombre"},/nombre/], [{when:{type:"luna"}},/when\.type/], [{do:[]},/do/], [{do:[{type:"pulse",pin:4,ms:10}]},/pin/],
    [{do:[{type:"pulse",pin:48,ms:10}]},/pin/], [{do:[{type:"pulse",pin:5,ms:9e9}]},/ms/], [{do:[{type:"open",target:"calc.exe"}]},/target/],
    [{do:[{type:"open",target:"file:///c:/x"}]},/target/], [{when:{type:"time",at:"25:00"}},/hora/], [{when:{type:"file",path:"x.txt",change:"any"}},/ruta/],
    [{when:{type:"lemo",state:"done"},do:[{type:"lemo",text:"sigue"}]},/no puede encargarle/], [{do:Array(9).fill({type:"lock"})},/8 acciones/],
  ]) assert.throws(()=>parseRule({name:"a",when:{type:"notification"},do:[{type:"lock"}],...bad}), e=>e instanceof RuleError&&why.test(e.message), JSON.stringify(bad));
  assert.ok(parseRule({name:"a",when:{type:"notification"},do:[{type:"lemo",text:"x"}],cooldown:1}).cooldown>=60);
});

function engine(dir, extra={}) {
  const done=[], watched=[]; const clock={ at:new Date(2026,11,21,8,29,0).getTime() }; // Lunes.
  const rules=new BoardRules({ file:path.join(dir,"r.json"), appId:"co.lemo.app", now:()=>clock.at,
    board:async c=>{done.push(c);}, pc:a=>{done.push(a);}, events:{watch:w=>watched.push(w),media:k=>{done.push(k);return true;},close(){}}, ...extra });
  return { rules, done, watched, clock };
}
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(),"lemo-placa-"));
const rule = (name,when,d=[{type:"pulse",pin:5,ms:100}],more={}) => parseRule({name,when,do:d,...more});

test("reglas: cada suceso con la suya, descanso y nada de sobra", async () => {
  const dir=temp(); const {rules,done,watched,clock}=engine(dir);
  try {
    assert.deepEqual(watched.at(-1),{notify:false,programs:false,power:false}); // Sin reglas no se vigila nada.
    rules.save(rule("wa",{type:"notification",app:"whatsapp"}));
    assert.deepEqual(watched.at(-1),{notify:true,programs:false,power:false});
    rules.windows({type:"notification",app:"Correo",id:"x"});
    assert.equal(done.length,0);
    rules.windows({type:"notification",app:"WhatsApp Desktop",id:"y"});
    rules.windows({type:"notification",app:"WhatsApp Desktop",id:"y"}); // Dentro del descanso.
    await wait(5); assert.equal(done.length,1);
    clock.at+=2100; rules.windows({type:"notification",app:"WhatsApp",id:"y"}); await wait(5); assert.equal(done.length,2);
    rules.toggle("wa",false); clock.at+=9000; rules.windows({type:"notification",app:"WhatsApp",id:"y"}); await wait(5); assert.equal(done.length,2);
    // Los avisos del propio Lemo no cuentan: una regla que avisa se llamaría a sí misma.
    rules.save(rule("eco",{type:"notification"},[{type:"notify",text:"hola"}])); rules.windows({type:"notification",app:"Lemo",id:"co.lemo.app"}); await wait(5); assert.equal(done.length,2);
    rules.remove("eco"); done.length=0;
    rules.save(rule("fin",{type:"lemo",state:"done"})); rules.save(rule("abre",{type:"program",name:"C:\\x\\Spotify.EXE",change:"opened"},[{type:"media",key:"play_pause"}]));
    rules.save(rule("bloq",{type:"pc",event:"lock"},[{type:"write",pin:6,on:false}])); rules.save(rule("boton",{type:"board",event:"boton",program:"p"},[{type:"lock"}]));
    rules.save(rule("pila",{type:"pc",event:"battery_low",below:30},[{type:"tone",pin:7,hz:440,ms:50}]));
    assert.ok(rules.needsBoard); assert.deepEqual(watched.at(-1),{notify:false,programs:true,power:true});
    rules.happened({type:"lemo",state:"thinking"}); rules.happened({type:"lemo",state:"done"});
    rules.windows({type:"program",name:"spotify",change:"closed"}); rules.windows({type:"program",name:"spotify",change:"opened"});
    rules.happened({type:"pc",event:"lock"}); rules.happened({type:"board",event:"boton",program:"otro"}); rules.happened({type:"board",event:"boton",program:"p",value:1});
    for (const percent of [80,29,28]) { clock.at+=5000; rules.windows({type:"power",percent,plugged:false}); }
    await wait(5);
    assert.deepEqual(done,[{o:"poner",p:5,v:1,ms:100},"play_pause",{o:"poner",p:6,v:0},{type:"lock"},{o:"tono",p:7,hz:440,ms:50}]);
    // Se guardan, y una mano en el archivo no cuela una regla rota.
    rules.close(); const saved=JSON.parse(fs.readFileSync(path.join(dir,"r.json"))); saved.rules.push({name:"rota",when:{type:"notification"},do:[{type:"pulse",pin:4,ms:1}]});
    fs.writeFileSync(path.join(dir,"r.json"),JSON.stringify(saved)); const again=engine(dir); assert.equal(again.rules.list().length,6); assert.equal(again.rules.get("wa").enabled,false); again.rules.close();
  } finally { rules.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});

test("reglas: horas, cada rato, archivos y fallos a la vista", async () => {
  const dir=temp(), watchedDir=path.join(dir,"v"); fs.mkdirSync(watchedDir); fs.writeFileSync(path.join(watchedDir,"viejo.txt"),"1");
  const {rules,done,clock}=engine(dir,{board:async c=>{ if(c.p===9) throw new Error("La placa no está conectada ahora."); done.push(c.p); }});
  try {
    const pulse=pin=>[{type:"pulse",pin,ms:50}];
    rules.save(rule("hora",{type:"time",at:"08:30",days:[1]},pulse(1))); rules.save(rule("domingo",{type:"time",at:"08:30",days:[7]},pulse(2)));
    rules.save(rule("rato",{type:"every",minutes:10},pulse(5)));
    rules.tick(); assert.deepEqual(done,[]);
    clock.at+=60_000; rules.tick(); clock.at+=5000; rules.tick(); await wait(5); assert.deepEqual(done,[1]);
    clock.at+=9*60_000; rules.tick(); await wait(5); rules.tick(); await wait(5); assert.deepEqual(done,[1,5]);
    done.length=0;
    for (const [n,change,pin] of [["nuevo","created",6],["cambio","changed",7],["borrado","deleted",8]]) rules.save(rule(n,{type:"file",path:watchedDir,change},pulse(pin)));
    await wait(100);
    fs.writeFileSync(path.join(watchedDir,"nuevo.txt"),"a"); fs.appendFileSync(path.join(watchedDir,"nuevo.txt"),"b"); await wait(1000); assert.deepEqual(done,[6]);
    fs.writeFileSync(path.join(watchedDir,"viejo.txt"),"22"); await wait(1000); assert.deepEqual(done,[6,7]);
    fs.rmSync(path.join(watchedDir,"viejo.txt")); await wait(1000); assert.deepEqual(done,[6,7,8]);
    rules.save(rule("nada",{type:"file",path:path.join(dir,"no","existe"),change:"any"})); assert.match(rules.view().find(r=>r.name==="nada").error,/No encuentro/);
    rules.save(rule("mal",{type:"pc",event:"unlock"},[...pulse(9),...pulse(10)])); assert.match(await rules.perform(rules.get("mal")),/no está conectada/);
    assert.equal(done.at(-1),10); assert.match(rules.view().find(r=>r.name==="mal").error,/no está conectada/); // La segunda acción se hizo igual.
    rules.save(rule("noti",{type:"notification"})); rules.windows({type:"access",status:"Denied"}); assert.match(rules.view().find(r=>r.name==="noti").error,/Windows no deja/);
    rules.windows({type:"access",status:"Allowed"}); assert.equal(rules.view().find(r=>r.name==="noti").error,undefined);
  } finally { rules.close(); await wait(50); fs.rmSync(dir,{recursive:true,force:true}); }
});

test("herramienta: permisos, límites y mensajes", async () => {
  const dir=temp(); const {rules}=engine(dir); const sent=[], asked=[]; let yes=true, connected=true, talk="1";
  const list=[{n:"vibra",d:"Vibra",auto:false,seg:0,pines:[5],estado:"terminado"}];
  const fake=fakeBoard(c=>{ sent.push(c); if(c.o==="programas") return {ok:true,programas:list,seguro:false}; if(c.o==="salida") return {ok:true,salida:"hola\n"}; if(c.o==="leer") return {ok:true,v:1,mv:900};
    if(c.o==="estado") return {ok:true,placa:"ESP32-S3",segundos:5,pines:[{p:5,modo:"pwm",valor:30}]}; if(c.o==="guardar"&&/= =/.test(c.c)) return {ok:false,error:"mal:1: unexpected symbol"}; return {ok:true}; });
  const board=new Board({ link:()=>({channel:new BoardChannel(direct(fake),key),connected:()=>connected}), requestApproval:async t=>{asked.push(t);return yes;}, conversation:()=>talk, rules });
  const run=i=>board.run(i,new AbortController().signal);
  try {
    assert.ok((await run({action:"pin_read",pin:7,analog:true})).text.includes("900 mV")); assert.equal(asked.length,0);
    yes=false; const no=await run({action:"pin_write",pin:5,on:true,ms:400}); assert.ok(no.isError&&/no dio permiso/.test(no.text)); assert.ok(!sent.some(c=>c.o==="poner"));
    yes=true; assert.equal((await run({action:"pin_write",pin:5,on:true,ms:400,times:2})).isError,false); assert.deepEqual(sent.at(-1),{o:"poner",p:5,v:true,ms:400,veces:2});
    const n=asked.length; await run({action:"pin_write",pin:5,on:false}); assert.equal(asked.length,n); // Mismo pin y conversación.
    await run({action:"pin_pwm",pin:6,percent:30}); assert.equal(asked.length,n+1); talk="2"; await run({action:"pin_pwm",pin:6,percent:30}); assert.equal(asked.length,n+2);
    const count=sent.length; for (const pin of [4,48,19,35,0,"5",undefined]) assert.ok((await run({action:"pin_write",pin,on:true})).isError); assert.equal(sent.length,count);
    await run({action:"program_save",name:"luz",description:"Parpadea",code:"while true do end",pins:[7,7,6],autostart:true}); assert.match(asked.at(-1),/pines 6, 7 y ninguno más[\s\S]*Arrancará solo[\s\S]*while true do end/);
    assert.deepEqual(sent.at(-1),{o:"guardar",n:"luz",d:"Parpadea",auto:true,pines:[6,7],seg:0,c:"while true do end"});
    assert.match((await run({action:"program_save",name:"mal",code:"x = = 1"})).text,/unexpected/); assert.ok((await run({action:"program_save",name:"x",code:"x",pins:[4]})).isError);
    const p=await run({action:"program_run",name:"vibra",data:{a:1}}); assert.match(asked.at(-1),/Ejecutar/); assert.match(p.text,/terminó bien[\s\S]*hola/); assert.ok(sent.some(c=>c.o==="correr"&&c.dato.a===1));
    assert.ok((await run({action:"program_run",name:"no-esta"})).isError);
    const saved=await run({action:"rule_save",name:"wa",when:{type:"notification",app:"WhatsApp"},do:[{type:"run",program:"falta"}]}); assert.match(asked.at(-1),/Cuando llegue una notificación de «WhatsApp»/); assert.match(saved.text,/no tiene estos programas: falta/);
    assert.equal(rules.list().length,1); yes=false; await run({action:"rule_save",name:"otra",when:{type:"pc",event:"lock"},do:[{type:"lock"}]}); assert.equal(rules.list().length,1); yes=true;
    const s=await run({action:"status"}); assert.match(s.text,/5 \(pwm, 30\)[\s\S]*vibra[\s\S]*- wa:/); assert.match((await run({action:"guide"})).text,/notification/);
    const panel=await board.panel({action:"rule_toggle",name:"wa",on:false}); assert.equal(panel.rules[0].enabled,false); assert.equal(panel.programs[0].name,"vibra");
    connected=false; const off=await run({action:"program_save",name:"y",code:"x=1"}); assert.match(off.text,/no está conectada/); assert.match((await run({action:"status"})).text,/no está conectada[\s\S]*- wa/); assert.deepEqual((await board.panel()).programs,[]);
    for (const a of ["status","pin_write","program_save","rule_save","nada"]) assert.ok(board.describe({action:a,pin:5,name:"n"}).length>3); assert.ok((await run({action:"nada"})).isError);
  } finally { rules.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});

test("ayudante de Windows: líneas, arranque solo si hace falta y reintento", async () => {
  const b=t=>Buffer.from(t).toString("base64");
  assert.deepEqual(parsePcEvent(`NOTIFY ${b("Señal")} -`),{type:"notification",app:"Señal",id:""}); assert.deepEqual(parsePcEvent(`OPENED ${b("a b")}\r`),{type:"program",name:"a b",change:"opened"});
  assert.deepEqual(parsePcEvent("POWER 45 0"),{type:"power",percent:45,plugged:false}); assert.equal(parsePcEvent("RUIDO"),undefined);
  const seen=[]; const helper=new PcEvents(e=>seen.push(e),process.execPath,["-e",`process.stdin.on("data",d=>{if(/NOTIFY 1/.test(d))console.log("ACCESS Allowed\\nNOTIFY ${b("X")} -")});process.stdin.on("end",()=>process.exit())`]);
  helper.watch({notify:false,programs:false,power:false}); await wait(100); assert.equal(seen.length,0);
  helper.watch({notify:true,programs:false,power:false}); for (let i=0;i<60&&seen.length<2;i++) await wait(50); assert.deepEqual(seen,[{type:"access",status:"Allowed"},{type:"notification",app:"X",id:""}]);
  helper.close();
});

test("los tres motores ofrecen la placa solo si hay una y ejecutan su llamada", async () => {
  const [{ Assistant }, { ChatAssistant }, { ResponsesAssistant }, { DEFAULT_SETTINGS }] =
    await Promise.all(["src/main/agent/assistant.ts","src/main/providers/openai-chat.ts","src/main/providers/openai-responses.ts","src/shared/types.ts"].map(load));
  const args = { action:"pin_write", pin:5, on:true, ms:300 };
  for (const provider of ["custom","openai","anthropic"]) for (const available of [true,false]) {
    const settings=structuredClone(DEFAULT_SETTINGS), events=[], runs=[], bodies=[];
    settings.provider=provider; settings.memory=settings.webSearch=false;
    Object.assign(settings.providers[provider],{model:"prueba",baseUrl:"http://127.0.0.1:1/v1",vision:false});
    const deps={ getSettings:()=>settings, getCredentials:async()=>({apiKey:"prueba"}), emit:e=>events.push(e), memory:{list:()=>[]},
      computer:{reset:async()=>{},promptSection:()=>"",isLocal:()=>false,targetLabel:()=>"",describe:()=>""}, hands:{isEnabled:()=>false,promptSection:async()=>""},
      board:{isAvailable:()=>available,describe:i=>`Placa: ${i.action}`,run:async i=>{runs.push(i);return {text:"RESULTADO-PLACA",isError:false};}} };
    const engine=provider==="custom"?new ChatAssistant(deps,provider):provider==="openai"?new ResponsesAssistant(deps,provider):new Assistant(deps);
    const next=body=>{ bodies.push(body); return available&&bodies.length===1; };
    const client={
      chat:{completions:{create:async b=>{const call=next(b);return [{choices:[{delta:call?{tool_calls:[{index:0,id:"c1",function:{name:"esp32_board",arguments:JSON.stringify(args)}}]}:{content:"fin"},finish_reason:call?"tool_calls":"stop"}]}];}}},
      responses:{create:async b=>{const call=next(b);return [call?{type:"response.output_item.done",item:{type:"function_call",call_id:"c1",name:"esp32_board",arguments:JSON.stringify(args)}}:{type:"response.output_text.delta",delta:"fin"},{type:"response.completed",response:{usage:{input_tokens:9,output_tokens:1}}}];}},
      beta:{messages:{stream:b=>({on(){},finalMessage:async()=>{const call=next(b);return {content:[call?{type:"tool_use",name:"esp32_board",id:"c1",input:args}:{type:"text",text:"fin"}],stop_reason:call?"tool_use":"end_turn",usage:{input_tokens:9,output_tokens:1}};}})}},
    };
    Object.assign(engine,{getClient:()=>client,clientFor:()=>client});
    await engine.send("Enciende el pin 5 un momento");
    const names=bodies[0].tools?.map(t=>t.function?.name??t.name)??[];
    assert.equal(names.includes("esp32_board"),available,provider);
    assert.deepEqual(runs,available?[args]:[],provider);
    if (available) { assert.match(JSON.stringify(bodies[1]),/RESULTADO-PLACA/,provider); assert.ok(events.some(e=>e.type==="action"&&e.label==="Placa: pin_write"),provider); }
    assert.deepEqual(events.filter(e=>e.type==="error"),[],provider);
  }
});
