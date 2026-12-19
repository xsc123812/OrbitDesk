import {lookup} from "node:dns/promises";
import {request} from "node:https";
import {isIP} from "node:net";
import ipaddr from "ipaddr.js";

export function providerUrl(raw:string){
  const url=new URL(raw);
  const allowed=["api.openai.com","api.anthropic.com","api.deepseek.com","openrouter.ai",
    "api.moonshot.cn","api.moonshot.ai","api.x.ai","dashscope.aliyuncs.com","generativelanguage.googleapis.com",
    ...(process.env.ORBIT_PROVIDER_HOSTS??"").split(",").map(h=>h.trim().toLowerCase())];
  if(url.protocol!=="https:" || url.username || url.password || url.port || url.search || url.hash ||
     isIP(url.hostname) || !allowed.includes(url.hostname)) throw Error("Provider 地址不在 HTTPS 域名白名单内。");
  return url;
}

export async function publicDestination(raw:string){
  const url=providerUrl(raw);
  const answers=await lookup(url.hostname,{all:true,family:4});
  if(!answers.length || answers.some(a=>ipaddr.parse(a.address).range()!=="unicast" ||
    /^(?:192\.0\.0\.|198\.(?:18|19)\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a.address)))
    throw Error("Provider 必须解析到公网 IPv4。");
  return {url,address:answers[0].address};
}

// Connect to exactly the approved address. Preserve the TLS name and Host header.
export async function providerFetch(raw:string,init:RequestInit):Promise<Response>{
  const {url,address}=await publicDestination(raw);
  const signal=init.signal??AbortSignal.timeout(60000);
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error("Provider 连接失败。"));
    const req=request({hostname:address,servername:url.hostname,port:443,path:url.pathname,method:"POST",
      agent:false,signal,headers:{...Object.fromEntries(new Headers(init.headers)),host:url.hostname}},res=>{
      const status=res.statusCode??502;
      if(status<200 || status>=300){
        res.resume();
        resolve(new Response(null,{status:status>=300 && status<600?status:502}));
        return;
      }
      const chunks:Buffer[]=[];
      let bytes=0;
      res.on("error",fail);
      res.on("data",(chunk:Buffer)=>{
        bytes+=chunk.length;
        if(bytes>4*1024*1024){res.destroy();fail()}else chunks.push(chunk);
      });
      res.on("end",()=>resolve(new Response(new Uint8Array(Buffer.concat(chunks)))));
    });
    req.on("error",fail);
    req.end(typeof init.body==="string"?init.body:undefined);
  });
}
