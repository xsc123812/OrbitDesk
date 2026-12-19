// Adapted from CrewVela src-tauri/src/bots/tasks.rs. See third_party/CrewVela/LICENSE.
import { getDb } from "@/lib/db/client";
import { ApiError, sendMessage } from "@/lib/conversations/service";

type Card = { id:string; title:string; owner:string; dependencies:string[]; status:string; receipt:string|null; result:string|null };

function requireValue(value: unknown, message: string): asserts value {
  if (!value) throw new ApiError(message, 400);
}

export function boardDB() {
  const db = getDb().$client;
  db.exec(`CREATE TABLE IF NOT EXISTS orbit_tasks (
    group_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    id TEXT NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL,
    dependencies TEXT NOT NULL, receipt TEXT, PRIMARY KEY(group_id,id)
  )`);
  return db;
}

export function readBoard(group:string) {
  const db = boardDB();
  const rows = db.prepare(`SELECT t.*, m.status, substr(m.content,1,500) AS result
    FROM orbit_tasks t LEFT JOIN messages m ON m.id=t.receipt AND m.conversation_id=t.group_id
    WHERE group_id=? ORDER BY t.rowid`).all(group) as (Omit<Card,"dependencies"> & {dependencies:string})[];
  const cards:Card[] = rows.map(r=>({...r, dependencies:JSON.parse(r.dependencies), status:r.status ?? (r.receipt?"error":"open")}));
  // Internal dependencies track execution order, not reusable deliverables.
  for(const card of cards){
    if(card.receipt?.startsWith("orbit-step-") && card.status==="done") card.status="internal";
  }
  const completed = new Set(cards.filter(c=>c.status==="done").map(c=>c.id));
  return cards.map(c=>({...c, blocked:c.receipt?.startsWith("orbit-step-") ? [] : c.dependencies.filter(id=>!completed.has(id))}));
}

function validateDependencies(id:string, deps:string[], cards:Card[]) {
  requireValue(deps.length<=24 && new Set(deps).size===deps.length,"前置任务重复或超过 24 项");
  const byId = new Map(cards.map(card=>[card.id,card]));
  const visited = new Set<string>();
  const pending = [...deps];
  while (pending.length) {
    const key = pending.pop()!;
    requireValue(key!==id,"任务不能循环依赖");
    if (visited.has(key)) continue;
    visited.add(key);
    const card = byId.get(key);
    requireValue(card,"前置任务不在当前群聊");
    requireValue(!card.receipt?.startsWith("orbit-step-"),"过程记录不能作为前置任务，请选择最终报告");
    pending.push(...card.dependencies);
  }
}

export function changeBoard(group:string, input:Record<string,unknown>):ReturnType<typeof readBoard> {
  const db = boardDB();
  return db.transaction(()=>{
    const room=db.prepare("SELECT status FROM conversations WHERE id=? AND mode='group' AND archived_at IS NULL").get(group) as {status:string}|undefined;
    requireValue(room,"请选择未归档的群聊");
    const cards=readBoard(group);
    if (input.action==="add" || input.action==="assign") {
      const {title,owner,dependencies=[]}=input;
      requireValue(typeof title==="string" && title.trim() && Array.from(title).length<=120 && !/(?<![a-z0-9_.+%-])[@＠][a-z0-9]/i.test(title),"任务限 120 字，请在负责人栏选择成员，正文不要再 @ 成员");
      requireValue(typeof owner==="string" && /^[a-z0-9][a-z0-9_-]*$/i.test(owner) &&
        db.prepare("SELECT 1 FROM conversation_agents WHERE conversation_id=? AND alias=?").get(group,owner),"负责人不在本群");
      requireValue(Array.isArray(dependencies) && dependencies.every(d=>typeof d==="string"),"前置任务格式错误");
      const id=crypto.randomUUID();
      validateDependencies(id,dependencies,cards);
      db.prepare("INSERT INTO orbit_tasks(group_id,id,title,owner,dependencies) VALUES (?,?,?,?,?)")
        .run(group,id,title.trim(),owner,JSON.stringify(dependencies));
      // Dispatch inside this transaction so a failed assignment leaves no orphan card.
      if(input.action==="assign") return changeBoard(group,{action:"dispatch",id});
    } else {
      const card=cards.find(c=>c.id===input.id);
      requireValue(card,"找不到任务");
      if(input.action==="remove"){
        requireValue(!["running","pending"].includes(card.status) && !cards.some(c=>c.dependencies.includes(card.id)),"任务仍在运行或被其他任务引用");
        db.prepare("DELETE FROM orbit_tasks WHERE group_id=? AND id=?").run(group,card.id);
      } else {
        requireValue(!card.receipt?.startsWith("orbit-step-"),"请重新发起分工验收");
        requireValue(input.action==="dispatch" && ["open","error","cancelled"].includes(card.status),"任务已派发");
        requireValue(room.status!=="running" && !card.blocked.length,"请等待前置任务和当前群聊执行结束");
        requireValue(db.prepare("SELECT 1 FROM conversation_agents WHERE conversation_id=? AND alias=? AND status!='unavailable'").get(group,card.owner),"负责人已离开或不可用");
        validateDependencies(card.id,card.dependencies,cards);
        const context=cards.filter(c=>card.dependencies.includes(c.id)).map(c=>(c.title+"："+(c.result??"")).replace(/[@＠]/g,"@ "));
        const result=sendMessage(group,["@"+card.owner+" "+card.title, ...context.map(s=>"前置回执摘录："+s)].join("\n"));
        requireValue("run" in result && result.run,"未成功派发到指定成员");
        db.prepare("UPDATE orbit_tasks SET receipt=? WHERE group_id=? AND id=?").run(result.run.assistantMessageId,group,card.id);
      }
    }
    return readBoard(group);
  }).immediate();
}
