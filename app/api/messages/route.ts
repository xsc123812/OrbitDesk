import {bodyOf,badBody,messageBody} from "@/lib/security/body";
import { NextResponse } from "next/server";
import { ApiError, sendMessage, type IncomingAttachment } from "@/lib/conversations/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body=await bodyOf(request,messageBody);
    if(!body) return badBody();

    if (!body.conversationId) {
      throw new ApiError("缺少 conversationId。", 400);
    }

    return NextResponse.json(
      sendMessage(body.conversationId, body.content ?? "", body.attachments ?? [], { skillSlug: body.skillSlug }),
      { status: 201 }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

function toErrorResponse(error: unknown) {
  if (error instanceof ApiError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }

  return NextResponse.json({ error: "请求处理失败。" }, { status: 500 });
}
