import {getDb} from "@/lib/db/client";
import {publishConversationEvent} from "./stream-bus";

// Last-resort rejection handler. It must not throw if storage itself has failed.
export function backgroundFailure(conversationId:string, userMessageId?:string){
  try{
    const db=getDb().$client;
    const id=crypto.randomUUID(), now=Date.now(), content="后台任务未能完成，请检查配置后重试。";
    db.transaction(()=>{
      if(userMessageId){
        db.prepare("UPDATE orchestrator_runs SET status='error',finished_at=? WHERE user_message_id=? AND status IN ('planning','running')").run(now,userMessageId);
        db.prepare("UPDATE orchestrator_tasks SET status='error',finished_at=? WHERE orchestrator_run_id IN (SELECT id FROM orchestrator_runs WHERE user_message_id=?) AND status='pending'").run(now,userMessageId);
      }
      db.prepare("UPDATE conversations SET status='done',updated_at=? WHERE id=?").run(now,conversationId);
      db.prepare("INSERT INTO messages(id,conversation_id,role,author_name,content,status,created_at) VALUES(?,?,'assistant','OrbitDesk',?,'error',?)").run(id,conversationId,content,now);
    })();
    publishConversationEvent(conversationId,{type:"message_replace",messageId:id,status:"error",content});
    publishConversationEvent(conversationId,{type:"run_status",runId:id,status:"error",error:content});
  }catch{console.error("OrbitDesk: 后台任务失败，无法保存错误状态。")}
}
