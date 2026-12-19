import {spawnSync} from "node:child_process";
import {join} from "node:path";
import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import type Database from "better-sqlite3";
import {childEnv} from "@/lib/security/env";

function dpapi(value:string,op:"Protect"|"Unprotect"){
  const exe=join(process.env.SystemRoot??"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
  const script="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+
    "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); "+
    "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+op+
    "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
  const r=spawnSync(exe,["-NoProfile","-NonInteractive","-Command",script],{
    input:value,encoding:"utf8",env:childEnv(),timeout:15000,windowsHide:true
  });
  if(r.status!==0 || !r.stdout?.trim()) throw Error("无法访问当前 Windows 用户的密钥保护服务。");
  return r.stdout.trim();
}
function key(){
  const raw=process.env.ORBIT_MASTER_KEY;
  if(!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw Error("需配置 32 字节十六进制 ORBIT_MASTER_KEY。");
  return Buffer.from(raw,"hex");
}
export function encodeSecret(value:string){
  if(process.platform==="win32")return "dpapi:"+dpapi(Buffer.from(value).toString("base64"),"Protect");
  const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",key(),iv);
  const bytes=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
  return "gcm:"+Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString("base64");
}
export function decodeSecret(value:string){
  if(value.startsWith("dpapi:"))return Buffer.from(dpapi(value.slice(6),"Unprotect"),"base64").toString();
  if(!value.startsWith("gcm:"))throw Error("密钥格式无效。");
  const bytes=Buffer.from(value.slice(4),"base64");
  const cipher=createDecipheriv("aes-256-gcm",key(),bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString();
}
export function migrateKeys(db:Database.Database){
  db.pragma("secure_delete = ON");
  const count=db.transaction(()=>{
    const rows=db.prepare("SELECT id,api_key_encrypted AS secret FROM providers WHERE api_key_encrypted NOT LIKE 'dpapi:%' AND api_key_encrypted NOT LIKE 'gcm:%'").all() as {id:string;secret:string}[];
    for(const row of rows){
      const bytes=Buffer.from(row.secret,"base64");
      if(!bytes.length || bytes.toString("base64")!==row.secret) throw Error("旧密钥格式异常，未迁移。");
      db.prepare("UPDATE providers SET api_key_encrypted=?,last_check_message=NULL WHERE id=?").run(encodeSecret(bytes.toString()),row.id);
    }
    return rows.length;
  }).immediate();
  if(count)db.pragma("wal_checkpoint(TRUNCATE)");
}
