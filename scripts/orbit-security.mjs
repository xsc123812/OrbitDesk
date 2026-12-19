import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import Database from "better-sqlite3";
import sharp from "sharp";
import {extractText} from "../lib/adapters/opencode-text.ts";
assert.equal(extractText({delta:{content:[{text:"a"},{answer:"b"}]}}),"ab");
assert.equal(extractText({type:"image",data:"binary"}),"");
assert.equal(extractText({content:[],response:{text:"hello"}}),"hello");

const dir=mkdtempSync(join(tmpdir(),"orbit-security-"));
const workspacePath=join(dir,"project");
mkdirSync(workspacePath);
const dbPath=join(dir,"test.sqlite");
const token=randomBytes(32).toString("hex");
const headers={Authorization:"Bearer "+token};
const env={...process.env,NEXT_TELEMETRY_DISABLED:"1",AGENTHUB_DB_PATH:dbPath,AGENTHUB_ADAPTER_MODE:"fake",
  ORCHESTRATOR_API_KEY:"",AGENTHUB_ENABLE_TERMINAL:"0",ORBIT_SESSION:token,ORBIT_MASTER_KEY:randomBytes(32).toString("hex")};
const base="http://127.0.0.1:33571/api/";
let child;
async function start(){
  child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p","33571"],{env,stdio:["ignore","pipe","inherit"]});
  await Promise.race([new Promise(resolve=>child.stdout.on("data",b=>{if(b.toString().includes("Ready in"))resolve()})),
    once(child,"exit").then(()=>{throw Error("startup failed")}),wait(20000,null,{ref:false}).then(()=>{throw Error("timeout")})]);
}
async function api(path,body,status=200,method=body?"POST":"GET",extra={}){
  const r=await fetch(base+path,{headers:{...headers,...extra,"Content-Type":"application/json"},method,body:JSON.stringify(body)});
  assert.equal(r.status,status,path+" "+r.status);
  return r.json();
}
try{
  await start();
  await api("conversations",{},400);
  await api("team",{group:"g",action:"start",limit:99},400);
  await api("messages",{conversationId:"x",content:123},400);
  const {conversation}=await api("conversations",{workspacePath,mode:"single"},201);
  await api("terminal/session",{conversationId:123},400);
  await api("orchestrator/settings",{plannerProviderId:42},400,"PATCH");
  await api("conversations/"+conversation.id+"/stop",{conversationAgentId:123},400);
  await api("messages",{conversationId:conversation.id,content:"a".repeat(262145)},400);
  const attachment={path:join(dir,"outside.txt"),fileName:"example.txt",size:1,mimeType:"text/plain"};
  writeFileSync(attachment.path,"fixture");
  for(const data of [attachment,{...attachment,allowExternal:true}]){
    await api("messages",{conversationId:conversation.id,content:"@codex fixture",attachments:[data]},400);
  }
  const db=new Database(dbPath);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM messages").get().n,0);
  db.prepare("INSERT INTO agents(id,slug,name,description,platform,is_system,created_at,updated_at) VALUES('fixture','fixture','Fixture','Test','claude_code',0,1,1)").run();
  const history="conversations/"+conversation.id+"/messages";
  for(const id of ["m1","m2","m3"]){
    db.prepare("INSERT INTO messages(id,conversation_id,role,author_name,content,status,created_at) VALUES(?,?,'user','test','fixture','done',1)").run(id,conversation.id);
  }
  const page=await api(history+"?limit=2");
  assert.deepEqual(page.messages.map(m=>m.id),["m2","m3"]);
  assert.deepEqual((await api(history+"?limit=2&beforeId=m2")).messages.map(m=>m.id),["m1"]);
  await api(history+"?limit=1.5",undefined,400);
  await api(history+"?beforeId=unknown",undefined,400);
  const room=(await api("conversations",{workspacePath,mode:"group"},201)).conversation.id;
  await api("messages",{conversationId:room,content:"/room @codex @deepseek"},201);
  const members=db.prepare("SELECT id,agent_id FROM conversation_agents WHERE conversation_id=?").all(room);
  assert.equal(members.length,2);
  for(const [i,m] of members.entries()){
    db.prepare("INSERT INTO messages(id,conversation_id,role,author_name,agent_id,author_conversation_agent_id,content,status,created_at) VALUES(?,?,'assistant','test',?,?,'fixture','running',?)").run("reply"+i,room,m.agent_id,m.id,i+10);
    db.prepare("INSERT INTO agent_runs(id,conversation_id,agent_id,conversation_agent_id,assistant_message_id,status,created_at,updated_at) VALUES(?,?,?,?,?,'running',1,1)").run("run"+i,room,m.agent_id,m.id,"reply"+i);
  }
  db.prepare("UPDATE conversations SET status='running' WHERE id=?").run(room);
  const route="conversations/"+room;
  await api(route,{workspacePath},409,"PATCH");
  await api(route,undefined,409,"DELETE");
  await api(route+"/stop",{conversationAgentId:members[0].id});
  assert.deepEqual(db.prepare("SELECT status FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY id").all(room).map(m=>m.status),["cancelled","running"]);
  const status=()=>db.prepare("SELECT status FROM conversations WHERE id=?").get(room).status;
  assert.equal(status(),"running");
  await api(route+"/stop",{conversationAgentId:members[1].id});
  assert.equal(status(),"done");
  const text="😀".repeat(120);
  await api("board",{group:room,action:"add",owner:"codex",title:text});
  await api("board",{group:room,action:"add",owner:"codex",title:text+"a"},400);
  const team=await api("team",{action:"start",group:room,goal:text,limit:4,owner:"codex"});
  assert.equal(db.prepare("SELECT assistant_message_id AS id FROM agent_runs WHERE id=?").get(team.run).id,team.receipt);
  await api("team",{action:"stop",id:team.id,group:room});
  console.log("PASS: stable pagination, per-run cancellation, concurrent state, Unicode boundaries");
  const pending=id=>db.prepare("SELECT id,run_id FROM agent_interactions WHERE conversation_id=? AND status='pending'").get(id);
  async function waitForPrompt(id){
    for(let i=0;i<50;i++){
      const row=pending(id);
      if(row) return row;
      await wait(50);
    }
    throw Error("No interaction for "+id);
  }
  for(const skillSlug of ["agent-creator","skill-creator"]){
    const id=(await api("conversations",{workspacePath,mode:"single"},201)).conversation.id;
    await api("messages",{conversationId:id,skillSlug,content:"测试取消"},201);
    const question=await waitForPrompt(id);
    await api(skillSlug+"/"+id+"/cancel",{});
    assert.ok(!pending(id));
    assert.equal(db.prepare("SELECT status FROM agent_runs WHERE id=?").get(question.run_id).status,"cancelled");
    assert.equal(db.prepare("SELECT status FROM conversations WHERE id=?").get(id).status,"done");
  }
  const review=(await api("conversations",{workspacePath,mode:"single"},201)).conversation.id;
  await api("messages",{conversationId:review,content:"@codex /fake-approval"},201);
  const approval=await waitForPrompt(review);
  const respond="interactions/"+approval.id+"/respond";
  const approve={kind:"approval",approved:true};
  await api(respond,approve);
  await api(respond,approve,409);
  assert.equal(db.prepare("SELECT status FROM agent_interactions WHERE id=?").get(approval.id).status,"approved");
  console.log("PASS: creator cancellation, no orphan prompts, single-use approval");
  const patch={toolProfile:"executor"};
  const first=await api("agents/fixture",patch,428,"PATCH");
  await api("agents/fixture",{...patch,name:"Changed"},428,"PATCH",{"x-orbit-confirm":first.challenge});
  const {challenge}=await api("agents/fixture",patch,428,"PATCH");
  assert.ok(challenge);
  await api("agents/fixture",patch,200,"PATCH",{"x-orbit-confirm":challenge});
  await api("agents/fixture",patch,428,"PATCH",{"x-orbit-confirm":challenge});
  await api("agents/fixture",{avatarKind:"uploaded",avatarValue:attachment.path},400,"PATCH");
  assert.equal((await fetch(base+"avatars",{method:"POST",headers,body:"<svg/>"})).status,400);
  const png=await sharp({create:{width:8,height:8,channels:3,background:"blue"}}).png().toBuffer();
  const upload=await fetch(base+"avatars",{method:"POST",headers,body:png});
  assert.equal(upload.status,200);
  const avatar=await fetch(base+"avatars?id="+(await upload.json()).id,{headers});
  assert.equal(avatar.headers.get("x-content-type-options"),"nosniff");
  assert.equal(avatar.headers.get("content-type"),"image/png");
  const fixture={name:"Test",protocol:"openai_compatible",defaultModel:"fixture",apiKey:"fictional-key-12345",baseUrl:"https://api.openai.com/v1"};
  await api("providers",{...fixture,baseUrl:"http://localhost"},400);
  await api("providers",{...fixture,baseUrl:"https://example.invalid"},400);
  const {provider}=await api("providers",fixture,201);
  assert.equal(provider.maskedKey,"已配置");
  const read=()=>db.prepare("SELECT api_key_encrypted secret FROM providers").get().secret;
  assert.match(read(),/^(dpapi|gcm):/);
  const exit=once(child,"exit");
  child.kill();
  await exit;
  db.prepare("UPDATE providers SET api_key_encrypted=?").run(Buffer.from(fixture.apiKey).toString("base64"));
  await start();
  await api("providers");
  assert.match(read(),/^(dpapi|gcm):/);
  db.close();
  console.log("PASS: schemas, workspace boundary, one-use executor challenge, PNG upload, provider allowlist, protected storage and migration");
}finally{child?.kill()}
