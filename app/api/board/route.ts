import {bodyOf,badBody,boardBody} from "@/lib/security/body";
import { changeBoard,readBoard } from "@/lib/orbit/tasks";
import { ApiError } from "@/lib/conversations/service";

export function GET(request:Request){
  return Response.json(readBoard(new URL(request.url).searchParams.get("group")??""));
}

export async function POST(request:Request){
  try {
    const input=await bodyOf(request,boardBody);
    if(!input) return badBody();
    if(typeof input?.group!=="string") throw new ApiError("缺少群聊",400);
    return Response.json(changeBoard(input.group,input));
  } catch(e) {
    return Response.json({error:e instanceof ApiError?e.message:"任务处理失败，请刷新后重试"},{status:e instanceof ApiError?400:500});
  }
}
