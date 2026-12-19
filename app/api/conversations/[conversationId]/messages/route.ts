import { NextResponse } from "next/server";
import { ApiError, listMessagesPaginated } from "@/lib/conversations/service";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ conversationId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    const { conversationId } = await context.params;
    const { searchParams } = new URL(request.url);
    const limit = Number(searchParams.get("limit") ?? 50);
    if(!Number.isInteger(limit)||limit<1||limit>100) throw new ApiError("分页大小须为 1 至 100 的整数。",400);
    const beforeId = searchParams.get("beforeId") || undefined;

    const result = listMessagesPaginated(conversationId, { limit, beforeId });
    return NextResponse.json(result);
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
