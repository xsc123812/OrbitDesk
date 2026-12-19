import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {once} from "node:events";

const dir=mkdtempSync(join(tmpdir(),"orbit-smoke-"));
const port=33217;
const base="http://127.0.0.1:"+port+"/api/";
const child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{
  stdio:["ignore","pipe","inherit"],
  env:{...process.env,NEXT_TELEMETRY_DISABLED:"1",AGENTHUB_ADAPTER_MODE:"fake",AGENTHUB_DB_PATH:join(dir,"test.sqlite")}
});
async function request(path,body,status=200){
  const res=await fetch(base+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
  const data=await res.json();
  assert.equal(res.status,status,JSON.stringify(data).slice(0,240));
  return data;
}
async function room(mode){
  return (await request("conversations",{mode,workspacePath:dir},201)).conversation.id;
}
try{
  await Promise.race([new Promise(resolve=>child.stdout.on("data",b=>{if(b.toString().includes("Ready in")) resolve()})),
    once(child,"exit").then(()=>{throw Error("Test server failed")}),wait(25000,null,{ref:false}).then(()=>{throw Error("Timeout")})]);
  assert.equal((await fetch(base+"board",{headers:{Origin:"https://other.invalid"}})).status,403);
  const single=await room("single");
  const direct=await request("messages",{conversationId:single,content:"@codex smoke"},201);
  assert.ok(direct.run.assistantMessageId);
  const group=await room("group");
  const setup=await request("messages",{conversationId:group,content:"/room @codex @codex"},201);
  assert.equal(setup.run,null);
  assert.equal(setup.conversation.status,"done");
  const board=(action,fields,status)=>request("board",{group,action,...fields},status);
  const [a]=await board("add",{owner:"codex",title:"分析"});
  const [,b]=await board("add",{owner:"codex-2",dependencies:[a.id],title:"复核"});
  await board("add",{owner:"unknown",title:"错误成员"},400);
  await board("add",{owner:"codex",title:"错误引用",dependencies:["bad"]},400);
  await board("dispatch",{id:b.id},400);
  await board("remove",{id:a.id},400);
  await board("dispatch",{id:a.id});
  await board("dispatch",{id:a.id},400);
  async function done(index){
    for(let i=0;i<40;i++){
      const cards=await request("board?group="+group);
      if(cards[index].status==="done") return cards;
      await wait(250);
    }
    throw Error("No receipt");
  }
  assert.equal((await done(0))[1].blocked.length,0);
  await board("dispatch",{id:b.id});
  assert.ok((await done(1))[1].result);
  assert.equal((await request("board?group="+single)).length,0);
  await board("remove",{id:b.id});
  assert.deepEqual(await board("remove",{id:a.id}),[]);
  console.log("PASS: origin, private chat, room, roster, dependency, dispatch, duplicate, receipt, isolation, cleanup");
} finally {child.kill()}
