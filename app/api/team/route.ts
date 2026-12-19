import {bodyOf,badBody,teamBody} from "@/lib/security/body";
import { currentTeam,changeTeam } from "@/lib/orbit/team";
import { ApiError } from "@/lib/conversations/service";

export function GET(req:Request){
  return Response.json(currentTeam(new URL(req.url).searchParams.get("group")??""));
}
export async function POST(req:Request){
  try{
    const input=await bodyOf(req,teamBody);
    if(!input) return badBody();
    if(typeof input?.group!=="string") throw new ApiError("缺少群聊");
    return Response.json(changeTeam(input.group,input));
  }catch(e){
    return Response.json({error:e instanceof ApiError?e.message:"协作请求失败。"}, {status:e instanceof ApiError?400:500});
  }
}
