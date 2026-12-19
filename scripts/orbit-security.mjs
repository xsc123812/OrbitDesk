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

const dir=mkdtempSync(join(tmpdir(),"orbit-security-"));
const workspacePath=join(dir,"project");
mkdirSync(workspacePath);
const dbPath=join(dir,"test.sqlite");
const token=randomBytes(32).toString("hex");
const headers={Authorization:"Bearer "+token};
const env={...process.env,NEXT_TELEMETRY_DISABLED:"1",AGENTHUB_DB_PATH:dbPath,AGENTHUB_ADAPTER_MODE:"fake",
  AGENTHUB_ENABLE_TERMINAL:"0",ORBIT_SESSION:token,ORBIT_MASTER_KEY:randomBytes(32).toString("hex")};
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
