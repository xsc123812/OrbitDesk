import {badBody, bodyOf} from "@/lib/security/body";
import {checkExecutor} from "@/lib/security/confirm";
import { NextRequest, NextResponse } from "next/server";
import { agentUpdateSchema } from "@/lib/agents/edit-schema";
import { publishAgentEvent } from "@/lib/agents/stream-bus";
import {
  deleteSelfBuiltAgent,
  getSelfBuiltAgentById,
  SelfBuiltAgentError,
  updateSelfBuiltAgent
} from "@/lib/conversations/service";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;
    const agent = getSelfBuiltAgentById(id);
    return NextResponse.json({ agent });
  } catch (error) {
    if (error instanceof SelfBuiltAgentError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "加载 Agent 失败" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  const body = await bodyOf(request, agentUpdateSchema);
  if (!body) return badBody();

  try {
    const current=getSelfBuiltAgentById(id);
    if((body.toolProfile??current.toolProfile)==="executor"){
      const challenge=checkExecutor("edit:"+id,[current,body],request);
      if(challenge) return challenge;
    }
    const agent = updateSelfBuiltAgent(id, body);
    publishAgentEvent({ type: "agent_updated", agentId: id, agent });
    return NextResponse.json({ agent });
  } catch (error) {
    if (error instanceof SelfBuiltAgentError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "更新 Agent 失败" },
      { status: 500 }
    );
  }
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  try {
    const { id } = await context.params;
    const result = deleteSelfBuiltAgent(id);
    publishAgentEvent({ type: "agent_deleted", agentId: id });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SelfBuiltAgentError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "删除 Agent 失败" },
      { status: 500 }
    );
  }
}

