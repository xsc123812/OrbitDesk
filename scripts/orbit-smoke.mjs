import {randomBytes} from "node:crypto";
const token=randomBytes(32).toString("hex");
const headers={"Content-Type":"application/json",Authorization:"Bearer "+token};
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {once} from "node:events";

import {advanceDelegation,WorkflowError} from "../lib/orbit/delegation.ts";
import {commandActivity,activityLabel} from "../lib/conversations/activity.ts";
const read = {commandActions:[{type:"read"}]};
assert.equal(commandActivity(read,false),"reading");
assert.equal(commandActivity({...read,exitCode:0},true),"readComplete");
assert.equal(commandActivity({...read,exitCode:1},true),"commandFailed");
assert.equal(commandActivity({commandActions:[{type:"search"}]},false),"searching");
assert.equal(commandActivity({commandActions:[{type:"read"},{type:"unknown"}]},false),"executing");
assert.equal(activityLabel({body:"",activity:"reading",interactions:[{kind:"approval",status:"pending"}]}),"等待你批准");
for(const [phase,marker,max] of [["plan","DELEGATE",120],["work","RESULT",3000],["review","PASS",1200]]){
  for(const char of ["a","😀","𠀀"]){
    for(const n of [max,max+1]){
      const body=char.repeat(n);
      const output=phase==="plan"?"DELEGATE @b "+body:body+"\r\n"+marker;
      const flow={phase,lead:"a",index:0,jobs:phase==="plan"?[]:[{owner:"b",task:"test",result:"ok",reviewer:"a"}]};
      const run=()=>advanceDelegation(flow,["a","b"],output,5);
      if(phase==="plan" && n>max) assert.throws(run,WorkflowError);
      else assert.equal("stop" in run(),n>max);
    }
  }
}

const dir=mkdtempSync(join(tmpdir(),"orbit-smoke-"));
const port=33217;
const base="http://127.0.0.1:"+port+"/api/";
function launch(){return spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{
  stdio:["ignore","pipe","inherit"],
  env:{...process.env,ORBIT_SESSION:token,NEXT_TELEMETRY_DISABLED:"1",AGENTHUB_ADAPTER_MODE:"fake",AGENTHUB_DB_PATH:join(dir,"test.sqlite")}
})}
let child=launch();
async function request(path,body,status=200){
  const res=await fetch(base+path,body?{method:"POST",headers,body:JSON.stringify(body)}:{headers});
  const data=await res.json();
  assert.equal(res.status,status,JSON.stringify(data).slice(0,240));
  return data;
}
async function room(mode){
  return (await request("conversations",{mode,workspacePath:dir},201)).conversation.id;
}
async function ready(){
  await Promise.race([new Promise(resolve=>child.stdout.on("data",b=>{if(b.toString().includes("Ready in")) resolve()})),
    once(child,"exit").then(()=>{throw Error("Test server failed")}),wait(25000,null,{ref:false}).then(()=>{throw Error("Timeout")})]);
}
try{
  await ready();
  assert.equal((await fetch(base+"board",{headers:{Origin:"https://other.invalid"}})).status,403);
  assert.equal((await fetch(base+"conversations")).status,401);
  const session=await fetch(base+"session",{method:"POST",headers});
  assert.equal(session.status,200);
  const cookie=session.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(base+"conversations",{headers:{cookie}})).status,200);
  const single=await room("single");
  const direct=await request("messages",{conversationId:single,content:"@codex smoke"},201);
  assert.ok(direct.run.assistantMessageId);
  const pending = direct.messages.find(m => m.id === direct.run.assistantMessageId);
  assert.equal(pending.activity, "working");
  assert.ok(pending.startedAt > 0);
  assert.equal(pending.body, "");
  assert.ok(direct.conversation.preview.includes(activityLabel(pending)));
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
  const [prereq]=await board("add",{owner:"codex",title:"前置任务"});
  await board("assign",{owner:"codex-2",title:"被阻塞的任务",dependencies:[prereq.id]},400);
  assert.equal((await request("board?group="+group)).length,1,"failed assignment must roll back");
  await board("remove",{id:prereq.id});
  const [assignedCard]=await board("assign",{owner:"codex-2",title:"直接派发"});
  assert.ok(assignedCard.receipt);
  assert.equal((await done(0))[0].owner,"codex-2");
  console.log("PASS: direct assignment, receipt and rollback");
  const teamRoom=await room("group");
  const start={action:"start",group:teamRoom,goal:"核对接口",owner:"codex",limit:4};
  await request("messages",{conversationId:teamRoom,content:"/room @codex @dsh"},201);
  const aliasRoom=await room("group");
  await request("messages",{conversationId:aliasRoom,content:"/room @codex @deepseek"},201);
  const named=await request("messages",{conversationId:aliasRoom,content:"＠dsh @deepseek 请复核 mail@example.com"},201);
  assert.ok(named.run?.assistantMessageId);
  assert.equal(named.messages.find(m=>m.id===named.run.assistantMessageId)?.author,"DeepSeek Harness");
  console.log("PASS: fullwidth group alias, duplicate mention, email ignored");
  await request("team",{...start,limit:9},400);
  await request("team",{...start,owner:"outsider"},400);
  const initial=await request("team",start);
  assert.equal(initial.turn,1);
  await request("team",start,400);
  async function teamFinished(){
    for(let i=0;i<60;i++){
      const data=await request("team?group="+teamRoom);
      if(data.status!=="running") return data;
      await wait(150);
    }
    throw Error("Team timeout");
  }
  const final=await teamFinished();
  assert.equal(final.status,"done",JSON.stringify(final));
  assert.equal(final.owner,"deepseek");
  assert.equal(final.turn,2);
  const chain=await request("board?group="+teamRoom);
  assert.deepEqual(chain[1].dependencies,[chain[0].id]);
  assert.match(chain[1].result,/已核对交接内容/);
  const second=await request("team",start);
  await request("team",{group:teamRoom,id:initial.id,action:"stop"},400);
  await request("team",{group:teamRoom,id:second.id,action:"stop"});
  await wait(750);
  assert.equal((await teamFinished()).status,"stopped");
  assert.equal((await request("board?group="+teamRoom)).length,3);
  await request("team",{...start,limit:2});
  assert.equal((await teamFinished()).status,"limit");
  await request("team",{...start,goal:"三轮返工"});
  const returned=await teamFinished();
  assert.equal(returned.status,"done");
  assert.equal(returned.turn,3);
  assert.equal(returned.owner,"codex");
  assert.match((await request("board?group="+teamRoom)).at(-1).result,/证据已补齐/);
  const dm=await room("single");
  assert.ok((await request("messages",{conversationId:dm,content:"@deepseek check"},201)).run);
  async function delegation(group,goal,limit=8){
    const initial=await request("team",{...start,group,goal,limit,mode:"delegate"});
    for(let i=0;i<80;i++){
      await wait(120);
      const state=await request("team?group="+group);
      if(state.status==="running") continue;
      const {messages}=await request("conversations/"+group+"/messages");
      const reports=messages.filter(m=>m.id==="orbit-report-"+initial.id);
      assert.equal(reports.length,state.status==="done"?1:0,goal);
      if(reports.length){
        assert.equal(state.owner,"codex");
        assert.match(reports[0].body,/负责人汇报.*@codex[\s\S]*42/);
        assert.ok(state.flow.jobs.every(j=>j.evidence && j.reviewer!==j.owner));
      }
      return state;
    }
    throw Error("delegation timeout");
  }
  await request("team",{...start,mode:"delegate",limit:3},400);
  const verified=await delegation(teamRoom,"基本验收",4);
  assert.equal(verified.status,"done",JSON.stringify(verified));
  assert.equal(verified.turn,4);
  assert.equal(verified.flow.jobs[0].reviewer,"codex");
  const revised=await delegation(teamRoom,"补证");
  assert.equal(revised.status,"done");
  assert.equal(revised.turn,6);
  assert.ok(revised.flow.jobs[0].feedback);
  const steps=(await request("board?group="+teamRoom)).slice(-6);
  assert.equal(steps[1].status,"internal");
  assert.equal(steps.at(-1).receipt,"orbit-report-"+revised.id);
  const follow={group:teamRoom,action:"add",owner:"codex",title:"使用验收成果"};
  await request("board",{...follow,dependencies:[steps[1].id]},400);
  const after=await request("board",{...follow,dependencies:[steps.at(-1).id]});
  assert.deepEqual(after.at(-1).blocked,[]);
  assert.equal((await delegation(teamRoom,"补证",4)).status,"limit");
  assert.equal((await delegation(teamRoom,"拒绝验收")).status,"stopped");
  assert.equal((await delegation(teamRoom,"一直驳回")).status,"stopped");
  assert.equal((await delegation(teamRoom,"越权分工")).status,"error");
  const trio=await room("group");
  await request("messages",{conversationId:trio,content:"/room @codex @dsh @codex"},201);
  const independent=await delegation(trio,"第三人复核");
  assert.equal(independent.status,"done");
  assert.equal(independent.flow.jobs[0].reviewer,"codex-2");
  const nested=await delegation(trio,"再委派");
  assert.equal(nested.status,"done",JSON.stringify(nested));
  assert.equal(nested.flow.jobs[1].parent,0);
  assert.equal(nested.turn,7);
  const multi=await delegation(trio,"多项分工");
  assert.equal(multi.status,"done");
  assert.equal(multi.flow.jobs.length,2);
  assert.equal(multi.turn,6);
  console.log("PASS: lead report, independent review, nested delegation, siblings, rework and rejection gates");
  const interrupted=await request("team",start);
  const exit=once(child,"exit");
  child.kill();
  await exit;
  child=launch();
  await ready();
  const recovered=await request("team?group="+teamRoom);
  assert.equal(recovered.id,interrupted.id);
  assert.equal(recovered.status,"stopped",JSON.stringify(recovered));
  assert.equal((await request("board?group="+teamRoom)).at(-1).status,"cancelled");
  const resumed=await request("team",start);
  assert.equal(resumed.status,"running");
  await request("team",{group:teamRoom,id:resumed.id,action:"stop"});
  console.log("PASS: crash recovery, new run after restart, three-turn handback");
  console.log("PASS: DeepSeek alias, private, automatic handoff, shared receipts, stop, limit, invalid owners");
  console.log("PASS: origin, private chat, room, roster, dependency, dispatch, duplicate, receipt, isolation, cleanup");
} finally {child.kill()}
