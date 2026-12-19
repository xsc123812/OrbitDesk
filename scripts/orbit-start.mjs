import {spawn} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {createServer} from "node:net";
import {once} from "node:events";

const port=3217;
const host="127.0.0.1";
const url="http://"+host+":"+port;
const probe=createServer();
probe.listen(port,host);
try {await once(probe,"listening")} catch {console.error("端口 3217 已被占用。请检查是否已启动 OrbitDesk。");process.exit(1)}
probe.close();
const server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H",host,"-p",String(port)],{stdio:"inherit"});
server.once("exit",code=>process.exit(code??0));
process.on("SIGINT",()=>server.kill());
for(let i=0;i<60;i++){
  await sleep(500);
  try{
    const res=await fetch(url,{signal:AbortSignal.timeout(2500)});
    if(res.ok && (await res.text()).includes("OrbitDesk")){
      if(process.platform==="win32" && !process.env.ORBIT_NO_BROWSER)
        spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{windowsHide:true,stdio:"ignore"}).unref();
      break;
    }
  }catch{}
}
