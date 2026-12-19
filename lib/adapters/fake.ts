import type { AgentAdapter, AdapterRunParams, AgentEvent } from "@/lib/adapters/types";

export type FakeAgentEvent =
  | { type: "text_delta"; delta: string }
  | { type: "message_done" };

const chunks = [
  "收到，我会先按当前单聊上下文处理。\n\n",
  "这是 Phase 3 的 fake adapter 流式回复：它已经走过 agent_run、SSE 和消息落库链路。\n\n",
  "下一阶段可以把这里替换成 Claude Code / Codex 的真实适配器，而不需要改前端消息流。"
];

export async function* runFakeAdapter({
  shouldFail,
  signal
}: {
  shouldFail?: boolean;
  signal: AbortSignal;
}): AsyncIterable<FakeAgentEvent> {
  for (const delta of chunks) {
    await delay(420, signal);
    yield { type: "text_delta", delta };
  }

  if (shouldFail) {
    await delay(260, signal);
    throw new Error("Fake adapter error for Phase 3 validation.");
  }

  yield { type: "message_done" };
}

export const fakeAdapter: AgentAdapter = {
  platform: "claude_code",
  capabilities: {
    supportsApproval: "native",
    supportsChoice: "native"
  },
  async healthcheck() {
    return { ok: true, message: "Fake adapter 可用。" };
  },
  run(params) {
    return runFakeAdapterForParams(params);
  }
};

async function* runFakeAdapterForParams(params: AdapterRunParams): AsyncIterable<AgentEvent> {
  const latestUserMessage = [...params.messages].reverse().find((message) => message.role === "user")?.content ?? "";

  if (latestUserMessage.startsWith("OrbitDesk 分工验收。")) {
    await delay(180,params.signal);
    const prompt=latestUserMessage;
    const phase=prompt.match(/阶段 (\w+)/)?.[1];
    let delta="缺少回执\nPAUSE";
    if(phase==="plan") delta=prompt.includes("越权分工")?"DELEGATE @outsider 检查":prompt.includes("多项分工")?"DELEGATE @deepseek 计算 6×7\nDELEGATE @codex-2 用分配律计算":"DELEGATE @deepseek 计算 6×7 并提供证据";
    if(phase==="work"){
      const helper=prompt.match(/仅从 @([a-z0-9_-]+)/)?.[1];
      delta=prompt.includes('用户目标："再委派"') && helper ? "DELEGATE @"+helper+" 拆解乘法" :
        prompt.includes('用户目标："再委派"') && prompt.includes("当前成员 @deepseek") && !prompt.includes("独立重算") ? "PAUSE" :
        prompt.includes("补证") && !prompt.includes("写出过程") ? "答案 42\nRESULT" : "6×7=42，6×(5+2)=30+12\nRESULT";
    }
    if(phase==="review") delta=prompt.includes("拒绝验收")?"PASS":
      prompt.includes("一直驳回") || !prompt.includes("30+12")?"写出过程\nREVISE":"独立重算 7×6=42，与结果一致\nPASS";
    if(phase==="report" && prompt.includes("独立重算") && prompt.includes("30+12")) delta="结论为 42，已用乘法分配律核对。请确认。\nFINAL";
    yield {type:"text_delta",delta};
    yield {type:"message_done"};
    return;
  }

  if (latestUserMessage.startsWith("OrbitDesk 自主协作。")) {
    await delay(300,params.signal);
    const first=latestUserMessage.includes("第 1/");
    const passBack=latestUserMessage.includes("用户目标：三轮返工");
    const output=passBack && latestUserMessage.includes("第 2/") ? "需要补充证据。\nHANDOFF @codex 补充测试证据" :
      passBack && latestUserMessage.includes("第 3/") && latestUserMessage.includes("需要补充证据") ? "证据已补齐。\nDONE" :
      first ? "已拆分需求。\nHANDOFF @deepseek 复核接口" :
      latestUserMessage.includes("复核接口") && latestUserMessage.includes("已拆分需求") ? "已核对交接内容。\nDONE" : "PAUSE";
    yield {type:"text_delta",delta:output};
    yield {type:"message_done"};
    return;
  }
  if (shouldTriggerApproval(latestUserMessage)) {
    yield { type: "text_delta", delta: "我需要先确认这次写入操作。\n\n" };
    const decision = await params.requestInteraction({
      kind: "approval",
      messageId: "",
      payload: {
        action: "write_file",
        summary: "写入演示文件以验证 V1.5 Approval pause/resume。",
        path: `${params.workspacePath}\\agenthub-v15-approval.txt`,
        risk: "会在当前工作区创建或覆盖一个演示文本文件。"
      }
    });

    if (decision.kind !== "approval" || !decision.approved) {
      yield { type: "message_error", error: "用户拒绝了 Approval，run 已结束。" };
      return;
    }

    yield { type: "text_delta", delta: "已收到批准，继续同一个 run 完成后续输出。\n\n" };
    yield { type: "message_done" };
    return;
  }

  if (shouldTriggerChoice(latestUserMessage)) {
    yield { type: "text_delta", delta: "我需要你选择下一步处理方向。\n\n" };
    const decision = await params.requestInteraction({
      kind: "choice",
      messageId: "",
      payload: {
        prompt: "下一步优先处理哪一类任务？",
        options: [
          { id: "api", label: "补 API 契约", description: "先收口后端接口和 SSE。" },
          { id: "ui", label: "打磨单聊 UI", description: "先完善 inline 交互体验。" },
          { id: "qa", label: "做回归验证", description: "先跑主链路和边界检查。" }
        ],
        allowCustom: true
      }
    });
    const selected = decision.kind === "choice" ? decision.customText || decision.selectedOptionIds[0] || "未选择" : "未选择";

    yield { type: "text_delta", delta: `收到选择：${selected}。我会继续同一个 run 输出结果。\n\n` };
    yield { type: "message_done" };
    return;
  }

  yield* runFakeAdapter({
    shouldFail: params.messages.some((message) => shouldTriggerFakeError(message.content)),
    signal: params.signal
  });
}

function shouldTriggerFakeError(content: string) {
  return /(^|\s)\/fake-error(\s|$)|模拟错误|触发错误/i.test(content);
}

function shouldTriggerApproval(content: string) {
  return /(^|\s)\/fake-approval(\s|$)|审批|批准/i.test(content);
}

function shouldTriggerChoice(content: string) {
  return /(^|\s)\/fake-choice(\s|$)|选项|选择/i.test(content);
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Run cancelled.", "AbortError"));
      return;
    }

    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Run cancelled.", "AbortError"));
      },
      { once: true }
    );
  });
}
