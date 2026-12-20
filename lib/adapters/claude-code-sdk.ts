import { toolActivity } from "@/lib/conversations/activity";
import {publicDestination} from "@/lib/providers/network";
import { childEnv } from "@/lib/security/env";
import { createSdkMcpServer, query, tool, type CanUseTool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { formatAttachmentContext, type AdapterRunParams, type AgentAdapter, type AgentEvent } from "@/lib/adapters/types";
import { getAnthropicRuntimeProvider } from "@/lib/providers/service";
import { getProfileMeta } from "@/lib/skills/agent-creator/profiles";
import type { ToolProfile } from "@/lib/skills/agent-creator/types";

export const claudeCodeSdkAdapter: AgentAdapter = {
  platform: "claude_code",
  capabilities: {
    supportsApproval: "native",
    supportsChoice: "native"
  },
  async healthcheck() {
    const provider = getAnthropicRuntimeProvider();

    return {
      ok: Boolean(provider),
      message: provider
        ? `自建 Agent SDK Provider 可用：${provider.name} / ${provider.defaultModel}`
        : "自建 Agent SDK 需要先配置 enabled anthropic Provider。",
      capabilities: this.capabilities
    };
  },
  async inspectRuntime() {
    const provider = getAnthropicRuntimeProvider();

    if (!provider) {
      return {
        available: false,
        modelName: "unknown",
        source: "unknown",
        message: "未配置 enabled anthropic Provider。"
      };
    }

    return {
      available: true,
      modelName: provider.defaultModel || "unknown",
      source: "env",
      message: `自建 Agent SDK 将使用 ${provider.name}。`
    };
  },
  run(params) {
    return runClaudeCodeSdk(params);
  }
};

async function* runClaudeCodeSdk(params: AdapterRunParams): AsyncIterable<AgentEvent> {
  yield { type: "run_status", status: "running" };

  const provider = getAnthropicRuntimeProvider();

  if (!provider) {
    yield {
      type: "message_error",
      error: "自建 Agent SDK 需要 enabled anthropic Provider。请先在设置页配置 Anthropic Provider。"
    };
    return;
  }

  const abortController = new AbortController();
  const abort = () => abortController.abort(params.signal.reason);

  if (params.signal.aborted) {
    abort();
  } else {
    params.signal.addEventListener("abort", abort, { once: true });
  }

  try {
    const destination=await publicDestination(provider.baseUrl);
    if(destination.url.hostname!=="api.anthropic.com") throw Error("Claude SDK 仅接受 Anthropic 官方服务。");
    const profile = getProfileMeta(resolveToolProfile(params));
    const messages = query({
      prompt: buildPrompt(params, Boolean(params.externalSessionId)),
      options: {
        abortController,
        allowDangerouslySkipPermissions: profile.allowDangerouslySkipPermissions,
        allowedTools: profile.allowedTools,
        canUseTool: createCustomAgentPermissionHandler(params),
        cwd: params.workspacePath,
        disallowedTools: profile.disallowedTools,
        env: buildSdkEnv(provider),
        includePartialMessages: true,
        maxTurns: 50,
        mcpServers: {
          agenthub_interactions: createCustomAgentChoiceServer(params)
        },
        model: provider.defaultModel,
        permissionMode: profile.permissionMode,
        resume: params.externalSessionId,
        settingSources: [],
        systemPrompt: buildSystemPrompt(params),
        tools: { type: "preset", preset: "claude_code" }
      }
    });
    let savedSessionId = params.externalSessionId ?? "";
    let streamedText = false;
    let producedText = false;
    let sawError = false;

    for await (const message of messages) {
      const sessionId = sessionIdFromSdkMessage(message);

      if (sessionId && sessionId !== savedSessionId) {
        savedSessionId = sessionId;
        params.saveExternalSessionId(sessionId, {
          source: "claude_agent_sdk_custom",
          providerId: provider.id,
          model: provider.defaultModel
        });
      }

      if (message.type === "user" && Array.isArray(message.message.content) &&
          message.message.content.some(block => block.type === "tool_result")) {
        yield { type: "activity", activity: "reviewing" };
      }
      const event = eventFromSdkMessage(message, { streamedText });

      if (event?.type === "text_delta") {
        streamedText = true;
        producedText = true;
      }

      if (event?.type === "message_error") {
        sawError = true;
      }

      if (event) yield event;
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") yield { type: "activity", activity: toolActivity(block.name) };
        }
      }
    }

    if (!sawError && !producedText) {
      yield {
        type: "message_error",
        error: "自建 Agent SDK 未返回 assistant 文本。请检查 Anthropic Provider 与模型兼容性。"
      };
      return;
    }

    if (!sawError) {
      yield { type: "message_done" };
    }
  } catch (error) {
    if (params.signal.aborted || abortController.signal.aborted) {
      yield { type: "message_cancelled" };
      return;
    }

    yield {
      type: "message_error",
      error: error instanceof Error ? error.message : "自建 Agent SDK 运行失败。"
    };
  } finally {
    params.signal.removeEventListener("abort", abort);
  }
}

function resolveToolProfile(params: AdapterRunParams): ToolProfile {
  if (params.agent.toolProfile === "readonly" || params.agent.toolProfile === "code-author" || params.agent.toolProfile === "executor") {
    return params.agent.toolProfile;
  }

  return params.agent.permissionMode === "editable" ? "code-author" : "readonly";
}

function buildSdkEnv(provider: ReturnType<typeof getAnthropicRuntimeProvider> & {}) {
  return {
    ...childEnv(),
    ANTHROPIC_API_KEY: provider.apiKey,
    ANTHROPIC_BASE_URL: provider.baseUrl,
    CLAUDE_AGENT_SDK_CLIENT_APP: "agenthub/0.1.0"
  };
}

function eventFromSdkMessage(
  message: SDKMessage,
  options: { streamedText: boolean }
): AgentEvent | null {
  if (message.type === "stream_event") {
    const delta = extractStreamDelta(message.event);

    return delta ? { type: "text_delta", delta } : null;
  }

  if (message.type === "assistant") {
    if (message.error) {
      return { type: "message_error", error: `自建 Agent SDK 运行失败：${message.error}` };
    }

    if (options.streamedText) {
      return null;
    }

    const text = extractText(message.message.content);
    return text ? { type: "text_delta", delta: text } : null;
  }

  if (message.type === "result" && message.is_error) {
    return { type: "message_error", error: resultErrorText(message) };
  }

  return null;
}

function buildPrompt(params: AdapterRunParams, resumed: boolean) {
  const recentMessages = resumed
    ? params.messages.filter((message) => message.role === "user").slice(-1)
    : params.messages.slice(-12);
  const attachmentContext = formatAttachmentContext(params.attachments);

  return [
    recentMessages
      .map((message) => {
        const role = message.role === "assistant" ? "Assistant" : message.role === "user" ? "User" : "System";
        return `${role}: ${message.content}`;
      })
      .join("\n\n"),
    attachmentContext ? `\n\nUser attachments:\n${attachmentContext}` : ""
  ].join("");
}

function buildSystemPrompt(params: AdapterRunParams) {
  return [
    params.agent.systemPrompt.trim() || "You are a custom AgentHub agent. Follow the user's request within your configured permissions.",
    "",
    "You are running inside AgentHub as a user-created agent.",
    "Use the current working directory as the only project workspace unless the user explicitly provides another path.",
    "V3.7: Tool permission requests are bridged to the AgentHub inline Approval card.",
    "When you need the user to choose between options, call the MCP tool `request_choice` from the `agenthub_interactions` server instead of asking in plain text."
  ].join("\n");
}

/** @internal Exposed for V3.7 C1 smoke only; not part of the public adapter surface. */
export function createCustomAgentPermissionHandler(params: AdapterRunParams): CanUseTool {
  return async (toolName, input, options) => {
    const decision = await params.requestInteraction({
      kind: "approval",
      messageId: "",
      payload: {
        action: actionForTool(toolName),
        summary: options.title ?? options.displayName ?? `自建 Agent ${params.agent.name} 请求使用 ${toolName}`,
        command: commandFromInput(input),
        path: pathFromInput(input, options.blockedPath),
        risk: options.description ?? options.decisionReason ?? "该操作需要用户确认后才能继续。"
      }
    });

    if (decision.kind === "approval" && decision.approved) {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID
      };
    }

    return {
      behavior: "deny",
      message: "用户在 AgentHub 中拒绝了该操作。",
      toolUseID: options.toolUseID
    };
  };
}

export function createCustomAgentChoiceServer(params: AdapterRunParams) {
  return createSdkMcpServer({
    name: "agenthub_interactions",
    version: "0.1.0",
    instructions: "Use request_choice whenever the run needs the user to choose before continuing.",
    alwaysLoad: true,
    tools: [
      tool(
        "request_choice",
        "Ask the AgentHub user to choose one option before continuing the same run.",
        {
          prompt: z.string().min(1),
          options: z
            .array(
              z.object({
                id: z.string().min(1).optional(),
                label: z.string().min(1),
                description: z.string().optional()
              })
            )
            .min(2)
            .max(4),
          allowCustom: z.boolean().optional()
        },
        async (args) => handleCustomAgentChoice(params, args),
        { alwaysLoad: true }
      )
    ]
  });
}

type CustomAgentChoiceArgs = {
  prompt: string;
  options: Array<{ id?: string; label: string; description?: string }>;
  allowCustom?: boolean;
};

/** @internal Exposed for V3.7 C2 smoke only; not part of the public adapter surface. */
export async function handleCustomAgentChoice(
  params: AdapterRunParams,
  args: CustomAgentChoiceArgs
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const decision = await params.requestInteraction({
    kind: "choice",
    messageId: "",
    payload: {
      prompt: args.prompt,
      options: args.options.map((option, index) => ({
        id: option.id ?? `option_${index + 1}`,
        label: option.label,
        description: option.description
      })),
      allowCustom: args.allowCustom ?? true
    }
  });

  if (decision.kind !== "choice") {
    return { content: [{ type: "text", text: "No choice was provided." }] };
  }

  const answer = decision.customText || decision.selectedOptionIds.join(", ");

  return { content: [{ type: "text", text: answer || "No choice was selected." }] };
}

function sessionIdFromSdkMessage(message: SDKMessage) {
  const record = message as unknown as Record<string, unknown>;
  const sessionId = record.session_id ?? record.sessionId;

  return typeof sessionId === "string" ? sessionId : "";
}

function extractStreamDelta(value: unknown): string {
  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as Record<string, unknown>;

  if (record.type === "content_block_delta") {
    return extractText(record.delta);
  }

  if (record.type === "text_delta") {
    return extractText(record);
  }

  return "";
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (!value || typeof value !== "object") {
    return "";
  }

  if (Array.isArray(value)) {
    return value.map(extractText).join("");
  }

  const record = value as Record<string, unknown>;

  if (typeof record.text === "string") {
    return record.text;
  }

  if (record.content) {
    return extractText(record.content);
  }

  return "";
}

function resultErrorText(message: Extract<SDKMessage, { type: "result" }>) {
  if (message.subtype === "success" && typeof message.result === "string") {
    return message.result;
  }

  if ("errors" in message && Array.isArray(message.errors)) {
    return message.errors.join("; ");
  }

  return "自建 Agent SDK 运行失败。";
}

function actionForTool(toolName: string) {
  const normalized = toolName.toLowerCase();

  if (normalized.includes("bash") || normalized.includes("shell")) {
    return "run_command";
  }

  if (normalized.includes("write") || normalized.includes("edit") || normalized.includes("patch")) {
    return "write_file";
  }

  if (normalized.includes("web") || normalized.includes("fetch")) {
    return "network";
  }

  return "tool_use";
}

function commandFromInput(input: Record<string, unknown>) {
  const command = input.command ?? input.cmd ?? input.script;
  return typeof command === "string" ? command : undefined;
}

function pathFromInput(input: Record<string, unknown>, blockedPath?: string) {
  const filePath = input.file_path ?? input.path ?? input.notebook_path ?? blockedPath;
  return typeof filePath === "string" ? filePath : undefined;
}
