import {avatarResponse} from "@/lib/agents/avatars";
import {getSelfBuiltAgentById} from "@/lib/conversations/service";
export async function GET(_:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const a=getSelfBuiltAgentById((await params).id);
    if(a.avatarKind==="uploaded") return avatarResponse(a.avatarValue??"");
  }catch{}
  return new Response(null,{status:404});
}
