import {randomBytes} from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {createServer} from "node:net";
import {join} from "node:path";
import {once} from "node:events";

const token=randomBytes(32).toString("hex");
const dev=process.argv.includes("--dev");
const port=dev?3000:3217;
const host="127.0.0.1";
const url="http://"+host+":"+port;
const probe=createServer();
probe.listen(port,host);
try {await once(probe,"listening")} catch {console.error("端口 "+port+" 已被占用。请检查是否已启动 OrbitDesk。");process.exit(1)}
if(process.platform==="win32" && !process.env.AGENTHUB_DB_PATH){
  const exe=join(process.env.SystemRoot??"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
  const acl=spawnSync(exe,["-NoProfile","-NonInteractive","-File","scripts/orbit-data.ps1"],{stdio:"inherit",windowsHide:true,timeout:15000});
  if(acl.status!==0){console.error("无法保护 data 目录，请检查目录所有者和 Windows 权限。");process.exit(1)}
}
probe.close();
const server=spawn(process.execPath,["node_modules/next/dist/bin/next",dev?"dev":"start","-H",host,"-p",String(port)],{stdio:"inherit",env:{...process.env,ORBIT_SESSION:token}});
server.once("exit",code=>process.exit(code??0));
process.on("SIGINT",()=>server.kill());
for(let i=0;i<60;i++){
  await sleep(500);
  try{
    const res=await fetch(url,{signal:AbortSignal.timeout(2500)});
    if(res.ok && (await res.text()).includes("OrbitDesk")){
      const entry=url+"/orbit-login.html#"+token;
      if(process.platform==="win32" && !process.env.ORBIT_NO_BROWSER)
        spawn("rundll32.exe",["url.dll,FileProtocolHandler",entry],{windowsHide:true,stdio:"ignore"}).unref();
      else console.log("本次本机登录链接，请勿分享",entry);
      break;
    }
  }catch{}
}
