import {randomBytes} from "node:crypto";
const token=randomBytes(32).toString("hex");
const headers={"Content-Type":"application/json",Authorization:"Bearer "+token};
// Explicit opt-in only. This consumes real Codex and DeepSeek quotas.
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {once} from "node:events";
import assert from "node:assert/strict";

if(process.argv[2]!=="--live" || !existsSync(process.env.ORBIT_CODEX??"") || !existsSync(process.env.ORBIT_DSH_EXE??""))
  throw Error("Requires --live, ORBIT_CODEX and ORBIT_DSH_EXE");
const root=mkdtempSync(join(tmpdir(),"orbit-live-"));
const workspacePath=join(root,"empty");
mkdirSync(workspacePath);
const port=33427;
const env={...process.env,ORBIT_SESSION:token,NEXT_TELEMETRY_DISABLED:"1",ORBIT_WRITE:"0",AGENTHUB_ADAPTER_MODE:"live",AGENTHUB_DB_PATH:join(root,"live.sqlite")};
const child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{env,windowsHide:true,stdio:["ignore","pipe","inherit"]});
async function api(path,body){
  const res=await fetch("http://127.0.0.1:"+port+"/api/"+path,{signal:AbortSignal.timeout(30000),...(body?{method:"POST",headers,body:JSON.stringify(body)}:{headers})});
  const data=await res.json();
  if(!res.ok)throw Error(data.error??String(res.status));
  return data;
}
let group,team;
try{
  await Promise.race([new Promise(resolve=>child.stdout.on("data",b=>{if(b.toString().includes("Ready in"))resolve()})),once(child,"exit").then(()=>{throw Error("Server failed")}),wait(20000,null,{ref:false}).then(()=>{throw Error("Startup timeout")})]);
  group=(await api("conversations",{mode:"group",workspacePath})).conversation.id;
  await api("messages",{conversationId:group,content:"/room @codex @deepseek"});
  const goal="只做心算，不用工具，不读写文件。首位自行选一个三位数并分配同伴计算它乘7加13；同伴写出结果并自选一个两位数作为校验码，交回首位复核；首位复述校验码与算式并总结。每轮正文少于80字。";
  team=await api("team",{action:"start",group,owner:"codex",limit:4,goal});
  console.log(root,group);
  let last="";
  for(let i=0;i<240 && team.status==="running";i++){
    await wait(1500);
    team=await api("team?group="+group);
    const key=team.turn+team.status;
    if(key!==last){console.log(team.turn,team.owner,team.status,team.note);last=key}
  }
  const cards=await api("board?group="+group);
  for(const c of cards) console.log(c.owner,c.status,c.title,c.result);
  assert.equal(team.status,"done");
  assert.deepEqual(cards.map(c=>c.owner),["codex","deepseek","codex"]);
  for(let i=1;i<3;i++){
    assert.deepEqual(cards[i].dependencies,[cards[i-1].id]);
    assert.match(cards[i-1].result,new RegExp("HANDOFF @"+cards[i].owner+" "));
  }
  console.log("PASS: live round trip");
}finally{
  if(team?.status==="running") await api("team",{action:"stop",group,id:team.id}).catch(()=>{});
  child.kill();
}
