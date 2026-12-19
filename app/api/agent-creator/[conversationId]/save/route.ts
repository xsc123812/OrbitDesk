import {getSession} from "@/lib/skills/agent-creator/state";
import {checkExecutor} from "@/lib/security/confirm";
import { NextResponse } from "next/server";
import { confirmAgentCreatorSave } from "@/lib/skills/agent-creator/runner";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ conversationId: string }>;
};

export async function POST(_request: Request, context: RouteContext) {
  try {
    const { conversationId } = await context.params;
    const session=getSession(conversationId);
    if(session && (session.requireDangerConfirm || session.draft.tool_profile==="executor")){
      const challenge=checkExecutor("create:"+conversationId,[session.updatedAt,session.draft],_request);
      if(challenge) return challenge;
    }
    const result = await confirmAgentCreatorSave(conversationId,session??undefined);
    if (result.kind === "ignored" || result.kind === "error") {
      const status = result.kind === "error" ? 400 : 404;
      return NextResponse.json(
        { error: result.kind === "error" ? result.error : result.reason },
        { status }
      );
    }
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "保存失败。" },
      { status: 500 }
    );
  }
}
