import { createHash,randomBytes } from "node:crypto";
type Ticket={digest:string;expires:number};
const store=globalThis as typeof globalThis & {orbitTickets?:Map<string,Ticket>};
const tickets=store.orbitTickets??=new Map<string,Ticket>();

export function checkExecutor(scope:string, value:unknown, request:Request) {
  const digest=createHash("sha256").update(JSON.stringify([scope,value])).digest("hex");
  const token=request.headers.get("x-orbit-confirm")??"";
  const ticket=tickets.get(token);
  tickets.delete(token);
  if(ticket && ticket.expires>Date.now() && ticket.digest===digest) return;
  for(const [id,t] of tickets) if(t.expires<=Date.now()) tickets.delete(id);
  if(tickets.size>=128) return Response.json({error:"确认请求过多，请稍后重试。"},{status:429});
  const challenge=randomBytes(32).toString("hex");
  tickets.set(challenge,{digest,expires:Date.now()+60000});
  return Response.json({challenge,error:"执行档位需要再次确认。"},{status:428,headers:{"Cache-Control":"no-store"}});
}
