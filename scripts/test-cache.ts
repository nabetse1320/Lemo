import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, utimes, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hands } from "../src/main/hands/hands";
import { compactResults, markResult, markScreen } from "../src/main/context/repeated-results";
import { checkedFs } from "../src/hands-core/fs";

const workspace = await mkdtemp(join(tmpdir(),"lemo-cache-"));
try {
  let allow = true;
  const hands = new Hands({
    getSettings: () => ({handsApprovalPc:"all"}),
    host: {getClient:()=>null,hostName:()=>undefined},
    requestApproval:async()=>allow,
  } as unknown as ConstructorParameters<typeof Hands>[0]);
  // Absolute paths in a disposable directory. Avoid creating the user's default workspace.
  Object.assign(hands,{pcReady:Promise.resolve()});
  const path = join(workspace,"sample.txt");
  const run = (action="read",extra={}) => hands.run("files",
    {machine:"pc",action,path:action==="list"?workspace:path,...extra},new AbortController().signal);
  const date = new Date(1700000000000);
  await writeFile(path,"alpha\nbravo");
  await utimes(path,date,date);
  const first = await run();
  assert.match(first.text,/alpha/);
  assert.ok(first.version);
  assert.equal((await run()).reused,true);
  allow=false;
  assert.equal((await run()).isError,true);
  allow=true;
  assert.ok(!(await run("read",{start_line:2})).reused);
  assert.equal((await run("read",{start_line:2})).reused,true);
  await writeFile(path,"delta\nbravo");
  await utimes(path,date,date);
  assert.equal((await stat(path)).mtimeMs,date.getTime());
  const changed = await run();
  assert.match(changed.text,/delta/);
  assert.notEqual(first.version,changed.version);
  assert.ok(!(await run("read",{start_line:2})).reused);
  for(const action of ["list","stat"]) {
    assert.ok((await run(action)).version);
    assert.equal((await run(action)).reused,true);
  }
  await writeFile(path,"hello\n"+"x\n".repeat(600000));
  for(const action of ["list","stat"]) assert.ok(!(await run(action)).reused);
  const range = {start_line:1,end_line:1};
  assert.match((await run("read",range)).text,/hello/);
  assert.equal((await run("read",range)).reused,true);
  await writeFile(path,"world\n"+"x\n".repeat(600000));
  assert.match((await run("read",range)).text,/world/);
  hands.clearResults();
  assert.ok(!(await run("read",range)).reused);
  await writeFile(path,Buffer.from([0,1,2]));
  assert.equal((await run()).isError,true);
  const ctx = {workspace,home:workspace,flavor:process.platform==="win32"?"win32" as const:"posix" as const,trash:async()=>{}};
  assert.ok(!("version" in await checkedFs({op:"read",encoding:"base64",path},ctx)));
  for(const content of ["one","two"]) {
    const result=await checkedFs({op:"write",path,content,overwrite:true},ctx,first.version);
    assert.equal(result.op,"write");
    assert.ok(!("version" in result));
    assert.match((await run()).text,new RegExp(content));
  }
  await rm(path);
  assert.equal((await run()).isError,true);
  assert.ok(!(await run("list")).reused);
  const text="abc".repeat(3000);
  for(const format of ["chat","responses","anthropic"]) {
    const shot=(bytes:string,desktop=true)=>{
      const image=format==="chat"?{type:"image_url",image_url:{url:bytes}}:
        format==="responses"?{type:"input_image",image_url:bytes}:{type:"image",source:{data:bytes}};
      if (desktop) markScreen(image,bytes,"image/png");
      return {role:"user",content:format==="anthropic"?[{type:"tool_result",content:[image]}]:[image]};
    };
    const screens=[shot(text),shot(text),shot("other"),shot(text,false)];
    const reduced=JSON.stringify(compactResults(screens));
    assert.equal(reduced.split(text).length,3);
    assert.match(reduced,/idéntica/);
    assert.match(reduced,/other/);
    assert.equal(JSON.stringify(screens).split(text).length,4);
    assert.deepEqual(compactResults(screens.slice(1)),screens.slice(1));
    const row=(id:string,version?:string,content=text) => format==="chat"
      ? markResult({role:"tool",tool_call_id:id,content},version)
      : format==="responses" ? markResult({type:"function_call_output",call_id:id,output:content},version)
      : {role:"user",content:[markResult({type:"tool_result",tool_use_id:id,content},version)]};
    const pair=[row("old",first.version),row("new",first.version)];
    const compact=JSON.stringify(compactResults(pair));
    assert.equal(compact.split(text).length,2);
    assert.match(compact,/llamada old/);
    assert.deepEqual(compactResults(pair.slice(1)),pair.slice(1));
    assert.equal(JSON.stringify(pair).split(text).length,3);
    for(const other of [row("a"),row("b",changed.version),row("c",first.version,text+"Z")]) {
      const different=[pair[0],other];
      assert.equal(compactResults(different),different);
    }
  }
  console.log("OK",process.platform,"files, permissions, ranges, source changes, writes, reset, three prompt formats");
} finally {
  await rm(workspace,{recursive:true,force:true});
}
