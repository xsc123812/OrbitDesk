import {backgroundFailure} from "@/lib/conversations/failure";
import {mimeTypeForPath} from "@/lib/security/mime";
import {avatarBytes} from "@/lib/agents/avatars";
import { and, asc, desc, eq, inArray, lt, or } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db/client";
import { agents, agentRuns, artifacts, conversationAgents, conversations, messageAttachments, messages, orchestratorTasks } from "@/lib/db/schema";
import {
  parseAgentAliasMentions,
  parseAgentMentions,
  parseAgentMentionsForRoster,
  slugFor
} from "@/lib/agents/mention";
import { parseCapabilitiesJson } from "@/lib/agents/avatar-schema";
import type { AgentAvatarKind, AvailableAgentSummary, SelfBuiltAgentListItem } from "@/lib/agents/types";
import type { AdapterAttachment } from "@/lib/adapters/types";
import type { AgentSummary } from "@/lib/agents/types";
import type { ConversationMode, ConversationSummary, MockMessage } from "@/lib/conversations/types";
import { currentActivity, startAgentRun } from "@/lib/conversations/runs";
import { activityLabel } from "./activity";
import { processGroupMessage } from "@/lib/orchestrator/service";
import { invokeAgentForTask } from "@/lib/orchestrator/invoker";
import type { OrchestratorTaskRecord } from "@/lib/orchestrator/types";
import { getSkillBySlug } from "@/lib/skills/registry";
import { runSkill } from "@/lib/skills/runner";

type ConversationRow = typeof conversations.$inferSelect;
type AgentRow = typeof agents.$inferSelect;
type MessageRow = typeof messages.$inferSelect;
type MessageAttachmentRow = typeof messageAttachments.$inferSelect;
type ArtifactRow = typeof artifacts.$inferSelect;
type UpdateConversationInput = {
  title?: string;
  archived?: boolean;
  workspacePath?: string;
};
type CreateConversationInput = {
  mode?: ConversationMode;
  workspacePath?: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

export function listAgents(options: { conversationMode?: ConversationMode } = {}): AgentSummary[] {
  const conditions = [eq(agents.enabled, true)];

  if (options.conversationMode === "single") {
    conditions.push(eq(agents.isSystem, true));
  }

  return getDb()
    .select()
    .from(agents)
    .where(and(...conditions))
    .orderBy(asc(agents.name))
    .all()
    .map(toAgentSummary);
}

export function listAvailableAgents(options: { conversationMode?: ConversationMode } = {}): AvailableAgentSummary[] {
  const conditions = [eq(agents.enabled, true)];

  if (options.conversationMode === "single") {
    conditions.push(eq(agents.isSystem, true));
  }

  return getDb()
    .select()
    .from(agents)
    .where(and(...conditions))
    .orderBy(asc(agents.name))
    .all()
    .map(toAvailableAgentSummary);
}

const SYSTEM_PROMPT_SUMMARY_LENGTH = 80;
const TERMINAL_RUN_STATUSES = ["done", "error", "cancelled"] as const;

export function listSelfBuiltAgents(): SelfBuiltAgentListItem[] {
  const rows = getDb()
    .select()
    .from(agents)
    .where(eq(agents.isSystem, false))
    .orderBy(desc(agents.updatedAt))
    .all();

  if (rows.length === 0) {
    return [];
  }

  const agentIds = rows.map((row) => row.id);
  const finishedRuns = getDb()
    .select({
      id: agentRuns.id,
      agentId: agentRuns.agentId,
      conversationId: agentRuns.conversationId,
      status: agentRuns.status,
      finishedAt: agentRuns.finishedAt
    })
    .from(agentRuns)
    .where(inArray(agentRuns.agentId, agentIds))
    .all()
    .filter((run): run is typeof run & { finishedAt: number; status: typeof TERMINAL_RUN_STATUSES[number] } =>
      Boolean(run.finishedAt) && (TERMINAL_RUN_STATUSES as readonly string[]).includes(run.status)
    );

  const lastRunByAgent = new Map<string, { runId: string; conversationId: string; finishedAt: number; status: "done" | "error" | "cancelled" }>();
  for (const run of finishedRuns) {
    const existing = lastRunByAgent.get(run.agentId);
    if (!existing || run.finishedAt > existing.finishedAt) {
      lastRunByAgent.set(run.agentId, {
        runId: run.id,
        conversationId: run.conversationId,
        finishedAt: run.finishedAt,
        status: run.status
      });
    }
  }

  return rows.map((row) => {
    const summary = toAvailableAgentSummary(row);
    return {
      ...summary,
      systemPromptSummary: row.systemPrompt.slice(0, SYSTEM_PROMPT_SUMMARY_LENGTH),
      lastRun: lastRunByAgent.get(row.id) ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    };
  });
}

export class SelfBuiltAgentError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}

export function getSelfBuiltAgentById(id: string): AgentSummary {
  const row = getDb()
    .select()
    .from(agents)
    .where(eq(agents.id, id))
    .get();

  if (!row) {
    throw new SelfBuiltAgentError("Agent 不存在", 404);
  }
  if (row.isSystem) {
    throw new SelfBuiltAgentError("内置 Agent 不可编辑", 403);
  }
  return toAgentSummary(row);
}

type SelfBuiltAgentUpdate = {
  name?: string;
  alias?: string;
  description?: string;
  systemPrompt?: string;
  permissionMode?: AgentSummary["permissionMode"];
  toolProfile?: AgentSummary["toolProfile"];
  capabilities?: string[] | null;
  avatarKind?: AgentAvatarKind;
  avatarValue?: string;
};

export function updateSelfBuiltAgent(id: string, patch: SelfBuiltAgentUpdate): AgentSummary {
  const existing = getDb()
    .select()
    .from(agents)
    .where(eq(agents.id, id))
    .get();

  if (!existing) {
    throw new SelfBuiltAgentError("Agent 不存在", 404);
  }
  if (existing.isSystem) {
    throw new SelfBuiltAgentError("内置 Agent 不可编辑", 403);
  }

  if (patch.alias && patch.alias !== existing.slug) {
    const collision = getDb()
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.slug, patch.alias))
      .get();
    if (collision && collision.id !== id) {
      throw new SelfBuiltAgentError(`alias "${patch.alias}" 已被占用`, 409);
    }
  }

  if (patch.avatarKind === "uploaded" && patch.avatarValue) {
    if (!avatarBytes(patch.avatarValue)) {
      throw new SelfBuiltAgentError("请重新上传有效的头像", 400);
    }
  }

  const update: Partial<typeof agents.$inferInsert> = { updatedAt: Date.now() };
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.alias !== undefined) update.slug = patch.alias;
  if (patch.description !== undefined) update.description = patch.description;
  if (patch.systemPrompt !== undefined) update.systemPrompt = patch.systemPrompt;
  if (patch.permissionMode !== undefined) update.permissionMode = patch.permissionMode;
  if (patch.toolProfile !== undefined) update.toolProfile = patch.toolProfile;
  if (patch.capabilities !== undefined) {
    update.capabilities = patch.capabilities === null ? null : JSON.stringify(patch.capabilities);
  }
  if (patch.avatarKind !== undefined) update.avatarKind = patch.avatarKind;
  if (patch.avatarValue !== undefined) update.avatarValue = patch.avatarValue;

  getDb()
    .update(agents)
    .set(update)
    .where(eq(agents.id, id))
    .run();

  return getSelfBuiltAgentById(id);
}

export type ConversationUsageEntry = {
  conversationId: string;
  title: string;
  joinedAt: number;
  alias: string;
};

export type AgentDeletePrecheck = {
  canDelete: boolean;
  activeRunCount: number;
  conversationCount: number;
  activeRuns: Array<{ runId: string; conversationId: string; status: string; createdAt: number }>;
  conversationUsage: ConversationUsageEntry[];
};

type AgentRunStatus = "pending" | "running" | "done" | "error" | "cancelled" | "awaiting_interaction";
const ACTIVE_RUN_STATUSES: AgentRunStatus[] = ["pending", "running", "awaiting_interaction"];

export function precheckDeleteSelfBuiltAgent(id: string): AgentDeletePrecheck {
  const agent = getDb().select().from(agents).where(eq(agents.id, id)).get();
  if (!agent) {
    throw new SelfBuiltAgentError("Agent 不存在", 404);
  }
  if (agent.isSystem) {
    throw new SelfBuiltAgentError("内置 Agent 不可删除", 403);
  }

  const activeRuns = getDb()
    .select({
      runId: agentRuns.id,
      conversationId: agentRuns.conversationId,
      status: agentRuns.status,
      createdAt: agentRuns.createdAt
    })
    .from(agentRuns)
    .where(
      and(eq(agentRuns.agentId, id), inArray(agentRuns.status, ACTIVE_RUN_STATUSES))
    )
    .all();

  const conversationUsage: ConversationUsageEntry[] = getDb()
    .select({
      conversationId: conversationAgents.conversationId,
      title: conversations.title,
      joinedAt: conversationAgents.joinedAt,
      alias: conversationAgents.alias
    })
    .from(conversationAgents)
    .innerJoin(conversations, eq(conversations.id, conversationAgents.conversationId))
    .where(eq(conversationAgents.agentId, id))
    .orderBy(asc(conversationAgents.joinedAt))
    .all()
    .map((row) => ({
      conversationId: row.conversationId,
      title: row.title,
      joinedAt: row.joinedAt ?? 0,
      alias: row.alias
    }));

  return {
    canDelete: activeRuns.length === 0,
    activeRunCount: activeRuns.length,
    conversationCount: conversationUsage.length,
    activeRuns,
    conversationUsage
  };
}

export type AgentDeleteResponse = {
  ok: true;
  agentId: string;
  cascadedRoster: number;
  cancelledRuns: number;
};

export function deleteSelfBuiltAgent(id: string): AgentDeleteResponse {
  const agent = getDb().select().from(agents).where(eq(agents.id, id)).get();
  if (!agent) {
    throw new SelfBuiltAgentError("Agent 不存在", 404);
  }
  if (agent.isSystem) {
    throw new SelfBuiltAgentError("内置 Agent 不可删除", 403);
  }

  const precheck = precheckDeleteSelfBuiltAgent(id);
  if (!precheck.canDelete) {
    throw new SelfBuiltAgentError(
      `还有 ${precheck.activeRunCount} 个未完成 run，请先取消或等待`,
      409
    );
  }

  getDb().delete(agents).where(eq(agents.id, id)).run();

  return { ok: true, agentId: id, cascadedRoster: 0, cancelledRuns: 0 };
}

export function createConversation(input: CreateConversationInput = {}) {
  const mode = input.mode ?? "single";
  const now = Date.now();
  const row: typeof conversations.$inferInsert = {
    id: crypto.randomUUID(),
    mode,
    title: mode === "group" ? "新建群聊" : "新建聊天",
    status: "empty",
    workspacePath: input.workspacePath ? normalizeWorkspacePath(input.workspacePath) : defaultWorkspacePath(),
    createdAt: now,
    updatedAt: now
  };

  getDb().insert(conversations).values(row).run();
  return getConversation(row.id);
}

export function listConversations(options: { q?: string } = {}): ConversationSummary[] {
  const rows = getDb()
    .select({
      conversation: conversations,
      agent: agents
    })
    .from(conversations)
    .leftJoin(agents, eq(conversations.lockedAgentId, agents.id))
    .orderBy(desc(conversations.updatedAt))
    .all();

  const query = options.q?.trim().toLowerCase();

  return rows
    .filter(({ conversation }) => conversation.status !== "empty" || Boolean(conversation.lockedAgentId))
    .map(({ conversation, agent }) => {
      const latestMessage = getLatestMessage(conversation.id);
      return {
        summary: toConversationSummary(conversation, agent, latestMessage),
        latestMessage
      };
    })
    .filter(({ summary, latestMessage }) => {
      if (!query) {
        return true;
      }

      return (
        summary.title.toLowerCase().includes(query) ||
        (latestMessage?.content.toLowerCase().includes(query) ?? false)
      );
    })
    .map(({ summary }) => summary);
}

export function getConversation(id: string) {
  const row = getDb()
    .select({
      conversation: conversations,
      agent: agents
    })
    .from(conversations)
    .leftJoin(agents, eq(conversations.lockedAgentId, agents.id))
    .where(eq(conversations.id, id))
    .get();

  if (!row) {
    throw new ApiError("会话不存在。", 404);
  }

  return toConversationSummary(row.conversation, row.agent, getLatestMessage(id));
}

export function updateConversation(id: string, input: UpdateConversationInput) {
  const conversation = ensureConversation(id);
  if(conversation.status==="running" && (input.workspacePath!==undefined || input.archived)) throw new ApiError("请先停止当前任务，再更换工作区或归档。",409);
  const now = Date.now();
  const updates: Partial<typeof conversations.$inferInsert> = {
    updatedAt: now
  };

  if (input.title !== undefined) {
    const title = input.title.trim();

    if (!title) {
      throw new ApiError("会话名称不能为空。", 400);
    }

    if (title.length > 80) {
      throw new ApiError("会话名称不能超过 80 个字符。", 400);
    }

    updates.title = title;
  }

  if (input.archived !== undefined) {
    updates.archivedAt = input.archived ? now : null;
  }

  if (input.workspacePath !== undefined) {
    updates.workspacePath = normalizeWorkspacePath(input.workspacePath);
  }

  if (updates.title === undefined && input.archived === undefined && updates.workspacePath === undefined) {
    throw new ApiError("没有可更新的会话字段。", 400);
  }

  getDb().update(conversations).set(updates).where(eq(conversations.id, id)).run();
  return getConversation(id);
}

export function deleteConversation(id: string) {
  if(ensureConversation(id).status==="running") throw new ApiError("请先停止当前任务，再删除会话。",409);
  getDb().delete(conversations).where(eq(conversations.id, id)).run();
}

export function listMessages(conversationId: string): MockMessage[] {
  ensureConversation(conversationId);

  const rows = getDb()
    .select({
      message: messages,
      agent: agents
    })
    .from(messages)
    .leftJoin(agents, eq(messages.agentId, agents.id))
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt),asc(messages.id))
    .all();

  if (rows.length === 0) {
    return [];
  }

  const messageIds = rows.map(({ message }) => message.id);

  const attachmentRows = getDb()
    .select()
    .from(messageAttachments)
    .where(inArray(messageAttachments.messageId, messageIds))
    .orderBy(asc(messageAttachments.createdAt))
    .all();

  const attachmentsByMessage = new Map<string, MessageAttachmentRow[]>();
  for (const att of attachmentRows) {
    const list = attachmentsByMessage.get(att.messageId) ?? [];
    list.push(att);
    attachmentsByMessage.set(att.messageId, list);
  }

  const artifactRows = getDb()
    .select()
    .from(artifacts)
    .where(inArray(artifacts.messageId, messageIds))
    .orderBy(asc(artifacts.createdAt))
    .all();

  const artifactsByMessage = new Map<string, ArtifactRow[]>();
  for (const art of artifactRows) {
    if (!art.messageId) continue;
    const list = artifactsByMessage.get(art.messageId) ?? [];
    list.push(art);
    artifactsByMessage.set(art.messageId, list);
  }

  return rows.map(({ message, agent }) =>
    toMessage(message, agent, {
      attachments: attachmentsByMessage.get(message.id) ?? [],
      artifacts: artifactsByMessage.get(message.id) ?? []
    })
  );
}

export type ListMessagesPaginatedResult = {
  messages: MockMessage[];
  hasMore: boolean;
};

export function listMessagesPaginated(
  conversationId: string,
  options: { limit?: number; beforeId?: string } = {}
): ListMessagesPaginatedResult {
  ensureConversation(conversationId);

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);

  let beforeTime: number | undefined;
  if (options.beforeId) {
    const anchor = getDb()
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.id, options.beforeId), eq(messages.conversationId, conversationId)))
      .get();
    if (!anchor) throw new ApiError("分页起点不属于当前会话。",400);
    beforeTime = anchor.createdAt;
  }

  const conditions = beforeTime!==undefined && options.beforeId
    ? and(eq(messages.conversationId, conversationId), or(
        lt(messages.createdAt, beforeTime),
        and(eq(messages.createdAt,beforeTime),lt(messages.id,options.beforeId))
      ))
    : eq(messages.conversationId, conversationId);

  const rows = getDb()
    .select({
      message: messages,
      agent: agents
    })
    .from(messages)
    .leftJoin(agents, eq(messages.agentId, agents.id))
    .where(conditions)
    .orderBy(desc(messages.createdAt),desc(messages.id))
    .limit(limit + 1)
    .all();

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  // Reverse to chronological order for UI
  pageRows.reverse();

  if (pageRows.length === 0) {
    return { messages: [], hasMore: false };
  }

  const messageIds = pageRows.map(({ message }) => message.id);

  const attachmentRows = getDb()
    .select()
    .from(messageAttachments)
    .where(inArray(messageAttachments.messageId, messageIds))
    .orderBy(asc(messageAttachments.createdAt))
    .all();

  const attachmentsByMessage = new Map<string, MessageAttachmentRow[]>();
  for (const att of attachmentRows) {
    const list = attachmentsByMessage.get(att.messageId) ?? [];
    list.push(att);
    attachmentsByMessage.set(att.messageId, list);
  }

  const artifactRows = getDb()
    .select()
    .from(artifacts)
    .where(inArray(artifacts.messageId, messageIds))
    .orderBy(asc(artifacts.createdAt))
    .all();

  const artifactsByMessage = new Map<string, ArtifactRow[]>();
  for (const art of artifactRows) {
    if (!art.messageId) continue;
    const list = artifactsByMessage.get(art.messageId) ?? [];
    list.push(art);
    artifactsByMessage.set(art.messageId, list);
  }

  const mappedMessages = pageRows.map(({ message, agent }) =>
    toMessage(message, agent, {
      attachments: attachmentsByMessage.get(message.id) ?? [],
      artifacts: artifactsByMessage.get(message.id) ?? []
    })
  );

  return { messages: mappedMessages, hasMore };
}

export type IncomingAttachment = {
  fileName: string;
  mimeType: string;
  size: number;
  path: string;
};

export function sendMessage(
  conversationId: string,
  content: string,
  incomingAttachments: IncomingAttachment[] = [],
  options: { skillSlug?: string } = {}
) {
  const trimmed = content.trim();

  if (!trimmed && incomingAttachments.length === 0 && !options.skillSlug) {
    throw new ApiError("消息不能为空。", 400);
  }

  const conversation = ensureConversation(conversationId);

  for(const file of incomingAttachments) normalizeAttachmentPath(file,conversation.workspacePath);
  if (conversation.status==="running" && !(conversation.mode==="single" && options.skillSlug && trimmed==="/cancel" && ["agent-creator","skill-creator"].includes(options.skillSlug))) throw new ApiError("会话正在执行，请先停止或等待本轮结束。",409);
  if (conversation.mode === "group" && !trimmed && incomingAttachments.length === 0) {
    throw new ApiError("消息不能为空。", 400);
  }

  if (!conversation.workspacePath) {
    throw new ApiError("未选择工作区，不能发送消息。", 400);
  }

  if (conversation.mode === "group") {
    return sendGroupMessage(conversation, trimmed, incomingAttachments);
  }

  if (options.skillSlug) {
    return sendSkillCommand(conversation, options.skillSlug, trimmed, incomingAttachments);
  }

  return sendSingleMessage(conversation, trimmed, incomingAttachments);
}

function sendSkillCommand(
  conversation: typeof conversations.$inferSelect,
  skillSlug: string,
  trimmed: string,
  incomingAttachments: IncomingAttachment[]
) {
  const skill = getSkillBySlug(skillSlug);

  if (!skill) {
    throw new ApiError("未知斜杠命令。", 400);
  }

  const now = Date.now();
  const messageId = crypto.randomUUID();
  const displayContent = trimmed || `/${skillSlug}`;
  const db = getDb();

  db.insert(messages)
    .values({
      id: messageId,
      conversationId: conversation.id,
      role: "user",
      authorName: "你",
      content: displayContent,
      status: "done",
      createdAt: now
    })
    .run();

  storeMessageAttachments({
    conversationId: conversation.id,
    messageId,
    attachments: incomingAttachments,
    workspacePath: conversation.workspacePath,
    now
  });

  db.update(conversations)
    .set({
      title: conversation.title === "新建聊天" ? titleFromMessage(displayContent) : conversation.title,
      status: "running",
      updatedAt: now
    })
    .where(eq(conversations.id, conversation.id))
    .run();

  runSkill({
    slug: skillSlug,
    conversationId: conversation.id,
    userMessageId: messageId,
    input: trimmed
  });

  return {
    conversation: getConversation(conversation.id),
    messages: listMessages(conversation.id),
    run: null
  };
}

function sendSingleMessage(
  conversation: typeof conversations.$inferSelect,
  trimmed: string,
  incomingAttachments: IncomingAttachment[]
) {
  const systemAgents = listAgents({ conversationMode: "single" });
  const allAgents = listAgents();
  const fullParsed = parseAgentMentions(trimmed, allAgents);
  if (fullParsed.ok && fullParsed.mentions.some((agent) => !agent.isSystem)) {
    throw new ApiError("自建 Agent 仅可用于群聊，请新建群聊后 @ 该 Agent。", 400);
  }

  const parsed = parseAgentMentions(trimmed, systemAgents);

  if (!parsed.ok) {
    throw new ApiError(parsed.error, 400);
  }

  const existingLock = getLockedAgent(conversation.id);
  const selectedAgent = validateSingleChatMention(existingLock, parsed.mentions);
  const now = Date.now();
  const messageId = crypto.randomUUID();

  const db = getDb();
  let lockedConversationAgentId: string | undefined;

  if (!existingLock) {
    lockedConversationAgentId = crypto.randomUUID();
    db.insert(conversationAgents)
      .values({
        id: lockedConversationAgentId,
        conversationId: conversation.id,
        agentId: selectedAgent.id,
        alias: slugFor(selectedAgent),
        displayName: selectedAgent.name,
        role: "primary",
        status: "active",
        joinedAt: now,
        lockedAt: now,
        createdAt: now
      })
      .run();
  }

  db.insert(messages)
    .values({
      id: messageId,
      conversationId: conversation.id,
      role: "user",
      authorName: "你",
      content: trimmed,
      status: "done",
      createdAt: now
    })
    .run();

  const storedAttachments = storeMessageAttachments({
    conversationId: conversation.id,
    messageId,
    attachments: incomingAttachments,
    workspacePath: conversation.workspacePath,
    now
  });

  db.update(conversations)
    .set({
      title: conversation.title === "新建聊天" ? titleFromMessage(trimmed) : conversation.title,
      status: "running",
      lockedAgentId: selectedAgent.id,
      updatedAt: now
    })
    .where(eq(conversations.id, conversation.id))
    .run();

  if (existingLock) {
    lockedConversationAgentId = db
      .select({ id: conversationAgents.id })
      .from(conversationAgents)
      .where(
        and(
          eq(conversationAgents.conversationId, conversation.id),
          eq(conversationAgents.role, "primary")
        )
      )
      .get()?.id;
  }

  const run = startAgentRun({
    conversationId: conversation.id,
    agent: selectedAgent,
    workspacePath: conversation.workspacePath,
    attachments: storedAttachments.map(toAdapterAttachment),
    conversationAgentId: lockedConversationAgentId
  });

  return {
    conversation: getConversation(conversation.id),
    messages: listMessages(conversation.id),
    run
  };
}

function sendGroupMessage(
  conversation: typeof conversations.$inferSelect,
  trimmed: string,
  incomingAttachments: IncomingAttachment[]
) {
  const db = getDb();
  const roster = db
    .select()
    .from(conversationAgents)
    .where(eq(conversationAgents.conversationId, conversation.id))
    .orderBy(conversationAgents.joinedAt)
    .all();

  const now = Date.now();
  const messageId = crypto.randomUUID();

  if (roster.length === 0) {
    const allAgents = listAgents();
    const parsed = parseAgentMentionsForRoster(trimmed, allAgents);

    if (!parsed.ok) {
      throw new ApiError(parsed.error, 400);
    }

    if (parsed.mentions.length < 2) {
      throw new ApiError("群聊首条消息必须 @ 两个或以上 Agent。", 400);
    }

    const setupOnly = trimmed.startsWith("/room ");
    if (new Set(parsed.mentions.map(m=>m.alias)).size !== parsed.mentions.length) {
      throw new ApiError("成员别名重复，请调整成员组合。",400);
    }
    for (const mention of parsed.mentions) {
      db.insert(conversationAgents)
        .values({
          id: crypto.randomUUID(),
          conversationId: conversation.id,
          agentId: mention.agent.id,
          alias: mention.alias,
          displayName: mention.displayName,
          role: "member",
          status: "active",
          joinedAt: now,
          lockedAt: now,
          createdAt: now
        })
        .run();
    }

    db.insert(messages)
      .values({
        id: messageId,
        conversationId: conversation.id,
        role: "user",
        authorName: "你",
        content: trimmed,
        status: "done",
        createdAt: now
      })
      .run();

    storeMessageAttachments({
      conversationId: conversation.id,
      messageId,
      attachments: incomingAttachments,
      workspacePath: conversation.workspacePath,
      now
    });

    db.update(conversations)
      .set({
        title: setupOnly ? parsed.mentions.map(m=>m.displayName).join(" · ") : conversation.title === "新建群聊" ? titleFromMessage(trimmed) : conversation.title,
        status: setupOnly ? "done" : "running",
        updatedAt: now
      })
      .where(eq(conversations.id, conversation.id))
      .run();

    if (!setupOnly) void processGroupMessage(conversation.id, messageId, trimmed).catch(()=>backgroundFailure(conversation.id,messageId));

    return {
      conversation: getConversation(conversation.id),
      messages: listMessages(conversation.id),
      run: null
    };
  }

  const rosterAliases = roster.map((r) => r.alias);
  const aliasParse = parseAgentAliasMentions(trimmed, rosterAliases);

  if (!aliasParse.ok) {
    throw new ApiError(aliasParse.error, 400);
  }

  db.insert(messages)
    .values({
      id: messageId,
      conversationId: conversation.id,
      role: "user",
      authorName: "你",
      content: trimmed,
      status: "done",
      createdAt: now
    })
    .run();

  const storedAttachments = storeMessageAttachments({
    conversationId: conversation.id,
    messageId,
    attachments: incomingAttachments,
    workspacePath: conversation.workspacePath,
    now
  });

  db.update(conversations)
    .set({
      title: conversation.title === "新建群聊" ? titleFromMessage(trimmed) : conversation.title,
      status: "running",
      updatedAt: now
    })
    .where(eq(conversations.id, conversation.id))
    .run();

  // D1: direct assign when exactly one agent is mentioned
  if (aliasParse.aliases.length === 1) {
    const targetAlias = aliasParse.aliases[0];
    const targetConversationAgent = roster.find((r) => r.alias.toLowerCase() === targetAlias);
    if (targetConversationAgent) {
      const agentRow = db
        .select()
        .from(agents)
        .where(eq(agents.id, targetConversationAgent.agentId))
        .get();
      if (agentRow) {
        const run = startAgentRun({
          conversationId: conversation.id,
          agent: toAgentSummary(agentRow),
          workspacePath: conversation.workspacePath,
          attachments: storedAttachments.map(toAdapterAttachment),
          conversationAgentId: targetConversationAgent.id
        });
        return {
          conversation: getConversation(conversation.id),
          messages: listMessages(conversation.id),
          run
        };
      }
    }
  }

  void processGroupMessage(conversation.id, messageId, trimmed).catch(()=>backgroundFailure(conversation.id,messageId));

  return {
    conversation: getConversation(conversation.id),
    messages: listMessages(conversation.id),
    run: null
  };
}

export function regenerateMessage(messageId: string) {
  if(messageId.startsWith("orbit-")) throw new ApiError("请重新发起分工验收。",400);
  const message = getDb().select().from(messages).where(eq(messages.id, messageId)).get();

  if (!message) {
    throw new ApiError("消息不存在。", 404);
  }

  if (message.role !== "assistant") {
    throw new ApiError("只能重新生成 Agent 回复。", 400);
  }

  if (message.status === "running") {
    throw new ApiError("当前回复仍在生成中。", 400);
  }

  const conversation = ensureConversation(message.conversationId);

  if (conversation.status==="running") throw new ApiError("请先停止当前任务。",409);
  if (conversation.mode === "single") {
    const existingLock = getLockedAgent(message.conversationId);

    if (!existingLock || message.agentId !== existingLock.id) {
      throw new ApiError("只能重新生成当前锁定 Agent 的回复。", 400);
    }

    const latestAssistant = getDb()
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, message.conversationId), eq(messages.role, "assistant")))
      .orderBy(desc(messages.createdAt),desc(messages.id))
      .get();

    if (latestAssistant?.id !== messageId) {
      throw new ApiError("当前只支持重新生成最近一条 Agent 回复。", 400);
    }

    getDb().delete(messages).where(eq(messages.id, messageId)).run();

    const lockedConversationAgent = getDb()
      .select()
      .from(conversationAgents)
      .where(
        and(
          eq(conversationAgents.conversationId, conversation.id),
          eq(conversationAgents.role, "primary")
        )
      )
      .get();

    const run = startAgentRun({
      conversationId: message.conversationId,
      agent: existingLock,
      workspacePath: conversation.workspacePath || defaultWorkspacePath(),
      attachments: [],
      conversationAgentId: lockedConversationAgent?.id
    });

    return {
      conversation: getConversation(message.conversationId),
      messages: listMessages(message.conversationId),
      run
    };
  }

  if (conversation.mode === "group") {
    if (!message.authorConversationAgentId) {
      throw new ApiError("群聊中只能重新生成 Agent 的回复。", 400);
    }

    const ca = getDb()
      .select()
      .from(conversationAgents)
      .where(eq(conversationAgents.id, message.authorConversationAgentId))
      .get();
    if (!ca) {
      throw new ApiError("Agent 已不在当前群聊中。", 400);
    }

    const agentRow = getDb().select().from(agents).where(eq(agents.id, ca.agentId)).get();
    if (!agentRow) {
      throw new ApiError("Agent 不存在。", 400);
    }

    getDb().delete(messages).where(eq(messages.id, messageId)).run();

    if (message.orchestratorTaskId) {
      const task = getDb()
        .select()
        .from(orchestratorTasks)
        .where(eq(orchestratorTasks.id, message.orchestratorTaskId))
        .get();
      if (!task) {
        throw new ApiError("关联的任务已不存在。", 400);
      }

      getDb()
        .update(orchestratorTasks)
        .set({ status: "running", resultMessageId: null, resultSummary: null, error: null })
        .where(eq(orchestratorTasks.id, message.orchestratorTaskId))
        .run();

      const { runId, messageId: newMessageId } = invokeAgentForTask({
        conversationId: conversation.id,
        task: task as unknown as OrchestratorTaskRecord,
        workspacePath: conversation.workspacePath || defaultWorkspacePath()
      });
      return {
        conversation: getConversation(message.conversationId),
        messages: listMessages(message.conversationId),
        run: { runId, assistantMessageId: newMessageId }
      };
    }

    const run = startAgentRun({
      conversationId: message.conversationId,
      agent: toAgentSummary(agentRow),
      workspacePath: conversation.workspacePath || defaultWorkspacePath(),
      attachments: [],
      conversationAgentId: ca.id
    });
    return {
      conversation: getConversation(message.conversationId),
      messages: listMessages(message.conversationId),
      run
    };
  }

  throw new ApiError("不支持的会话模式。", 400);
}

function validateSingleChatMention(
  existingLock: AgentSummary | null,
  mentions: AgentSummary[]
) {
  if (!existingLock) {
    if (mentions.length === 0) {
      throw new ApiError("首条消息必须 @ 一个 Agent。", 400);
    }

    if (mentions.length > 1) {
      throw new ApiError("单聊首条消息只能 @ 一个 Agent。", 400);
    }

    return mentions[0];
  }

  if (mentions.some((agent) => agent.id !== existingLock.id)) {
    throw new ApiError(`当前会话已锁定 ${existingLock.name}，不能切换到其他 Agent。`, 400);
  }

  return existingLock;
}

function ensureConversation(id: string) {
  const conversation = getDb().select().from(conversations).where(eq(conversations.id, id)).get();

  if (!conversation) {
    throw new ApiError("会话不存在。", 404);
  }

  return conversation;
}

function getLockedAgent(conversationId: string) {
  const row = getDb()
    .select({ agent: agents })
    .from(conversationAgents)
    .innerJoin(agents, eq(conversationAgents.agentId, agents.id))
    .where(and(eq(conversationAgents.conversationId, conversationId), eq(conversationAgents.role, "primary")))
    .get();

  return row ? toAgentSummary(row.agent) : null;
}

function toConversationSummary(
  conversation: ConversationRow,
  agent: AgentRow | null,
  latestMessage?: MessageRow | null
): ConversationSummary {
  const fallbackPreview = agent ? `${agent.name} 已锁定` : "等待首条消息 @ 一个 Agent";

  return {
    id: conversation.id,
    mode: conversation.mode,
    title: conversation.title,
    preview: latestMessage ? previewFromMessage(latestMessage) : fallbackPreview,
    status: conversation.status,
    avatar: agent ? slugFor(toAgentSummary(agent)) : "claude-code",
    workspacePath: conversation.workspacePath || "",
    lockedAgent: agent ? toAgentSummary(agent) : null,
    archivedAt: conversation.archivedAt,
    updatedAt: conversation.updatedAt
  };
}

function getLatestMessage(conversationId: string) {
  return getDb()
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt),desc(messages.id))
    .get();
}

function previewFromMessage(message: MessageRow) {
  const authorPrefix = message.role === "user" ? "你" : message.authorName;
  if (message.status === "running" && message.role !== "user") {
    return authorPrefix + " · " + activityLabel({ activity: currentActivity(message.id), body: message.content });
  }
  if (message.status === "cancelled" && !message.content.trim()) return authorPrefix + " · 已停止";
  const content = message.content.replace(/\s+/g, " ").trim();
  return `${authorPrefix}: ${content || "（空消息）"}`.slice(0, 80);
}

function toConversationArtifact(artifact: ArtifactRow) {
  return {
    id: artifact.id,
    type: artifact.type,
    title: artifact.title,
    description: artifact.description,
    path: artifact.path
  };
}

function toMessage(
  message: MessageRow,
  agent: AgentRow | null,
  preloaded?: { attachments: MessageAttachmentRow[]; artifacts: ArtifactRow[] }
): MockMessage {
  return {
    id: message.id,
    author: message.authorName,
    avatar: agent ? slugFor(toAgentSummary(agent)) : undefined,
    tone:
      message.role === "user" ? "user" : message.role === "orchestrator" ? "orchestrator" : "agent",
    status:
      message.status === "running" || message.status === "done" || message.status === "error" || message.status === "cancelled"
        ? message.status
        : undefined,
    time: new Date(message.createdAt).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }),
    body: message.content,
    ...(message.status === "running" && { startedAt: message.createdAt, activity: currentActivity(message.id) }),
    attachments: (preloaded?.attachments ?? getMessageAttachments(message.id)).map(toPublicAttachment),
    artifacts: (preloaded?.artifacts ?? getMessageArtifacts(message.id)).map(toConversationArtifact),
    authorConversationAgentId: message.authorConversationAgentId ?? undefined
  };
}

export function getConversationRoster(conversationId: string) {
  ensureConversation(conversationId);

  return getDb()
    .select({
      id: conversationAgents.id,
      alias: conversationAgents.alias,
      displayName: conversationAgents.displayName,
      status: conversationAgents.status,
      slug: agents.slug,
      name: agents.name,
      isSystem: agents.isSystem,
      avatarKind: agents.avatarKind,
      avatarValue: agents.avatarValue,
      capabilities: agents.capabilities
    })
    .from(conversationAgents)
    .leftJoin(agents, eq(conversationAgents.agentId, agents.id))
    .where(eq(conversationAgents.conversationId, conversationId))
    .orderBy(conversationAgents.joinedAt)
    .all()
    .map((row, _index, rows) => {
      // V3.6：dangle 引用（agent 已被删除）降级为"已删除 Agent"占位
      if (!row.slug) {
        return {
          id: row.id,
          alias: row.alias,
          displayName: "已删除 Agent",
          status: row.status as "active" | "idle" | "running" | "unavailable",
          slug: row.alias,
          isSystem: false,
          avatarKind: "system" as const,
          avatarValue: "__deleted__",
          capabilities: null
        };
      }

      const currentDisplayName = row.displayName ?? row.name ?? row.alias;
      const sameSlugRows = rows.filter((candidate) => candidate.slug === row.slug);
      const displayNameSet = new Set(
        sameSlugRows.map((candidate) => candidate.displayName ?? candidate.name ?? candidate.alias)
      );
      const sameSlugIndex = sameSlugRows.findIndex((candidate) => candidate.id === row.id) + 1;
      const displayName =
        sameSlugRows.length > 1 && displayNameSet.size < sameSlugRows.length
          ? `${row.name ?? currentDisplayName} ${sameSlugIndex}`
          : currentDisplayName;

      const rawAvatarKind = row.avatarKind;
      const avatarKind: "system" | "emoji" | "uploaded" =
        rawAvatarKind === "emoji" || rawAvatarKind === "uploaded"
          ? rawAvatarKind
          : "system";
      const avatarValue = avatarKind === "system" ? row.slug : row.avatarValue ?? "";

      return {
        id: row.id,
        alias: row.alias,
        displayName,
        status: row.status as "active" | "idle" | "running" | "unavailable",
        slug: row.slug,
        isSystem: row.isSystem,
        avatarKind,
        avatarValue,
        capabilities: row.isSystem ? null : parseCapabilitiesJson(row.capabilities, `roster:${row.id}`)
      };
    });
}

function getMessageAttachments(messageId: string) {
  return getDb()
    .select()
    .from(messageAttachments)
    .where(eq(messageAttachments.messageId, messageId))
    .orderBy(asc(messageAttachments.createdAt))
    .all();
}

function getMessageArtifacts(messageId: string) {
  return getDb()
    .select()
    .from(artifacts)
    .where(eq(artifacts.messageId, messageId))
    .orderBy(asc(artifacts.createdAt))
    .all();
}

export function toAgentSummary(agent: AgentRow): AgentSummary {
  const rawKind = agent.avatarKind;
  const avatarKind: AgentAvatarKind =
    rawKind === "emoji" || rawKind === "uploaded" ? rawKind : "system";
  const avatarValue = avatarKind === "system" ? agent.slug : agent.avatarValue ?? "";
  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    platform: agent.platform as AgentSummary["platform"],
    description: agent.description,
    isSystem: agent.isSystem,
    systemPrompt: agent.systemPrompt,
    permissionMode: agent.permissionMode as AgentSummary["permissionMode"],
    toolProfile: agent.toolProfile as AgentSummary["toolProfile"],
    avatarKind,
    avatarValue,
    capabilities: agent.isSystem ? null : parseCapabilitiesJson(agent.capabilities, `agent:${agent.id}`)
  };
}

function toAvailableAgentSummary(agent: AgentRow): AvailableAgentSummary {
  const rawKind = agent.avatarKind;
  const avatarKind: AgentAvatarKind =
    rawKind === "emoji" || rawKind === "uploaded" ? rawKind : "system";
  const avatarValue = avatarKind === "system" ? agent.slug : agent.avatarValue ?? "";

  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    platform: agent.platform as AvailableAgentSummary["platform"],
    description: agent.description,
    isSystem: agent.isSystem,
    avatarKind,
    avatarValue,
    capabilities: agent.isSystem ? null : parseCapabilitiesJson(agent.capabilities, `available:${agent.id}`)
  };
}

function titleFromMessage(content: string) {
  return content.replace(/@[a-zA-Z0-9][a-zA-Z0-9_-]*/g, "").trim().slice(0, 34) || "新建聊天";
}

function defaultWorkspacePath():never {
  throw new ApiError("请明确选择工作区。",400);
}

function normalizeWorkspacePath(value: string) {
  const trimmed = value.trim();

  if (!trimmed) {
    throw new ApiError("工作区路径不能为空。", 400);
  }

  if(!path.isAbsolute(trimmed) || trimmed.includes("\0")) throw new ApiError("请使用工作区绝对路径。",400);
  const normalized = path.resolve(trimmed);

  if (!fs.existsSync(normalized)) {
    throw new ApiError("工作区路径不存在。", 400);
  }

  if (!fs.statSync(normalized).isDirectory()) {
    throw new ApiError("工作区路径必须是目录。", 400);
  }

  return fs.realpathSync.native(normalized);
}

function storeMessageAttachments({
  conversationId,
  messageId,
  attachments,
  workspacePath,
  now
}: {
  conversationId: string;
  messageId: string;
  attachments: IncomingAttachment[];
  workspacePath: string;
  now: number;
}) {
  if (attachments.length === 0) {
    return [];
  }

  if (attachments.length > 8) {
    throw new ApiError("单条消息最多引用 8 个附件。", 400);
  }

  const rows: Array<typeof messageAttachments.$inferInsert> = attachments.map((attachment, index) => {
    const id = crypto.randomUUID();
    const filePath = normalizeAttachmentPath(attachment, workspacePath);

    return {
      id,
      conversationId,
      messageId,
      fileName: sanitizeFileName(path.basename(filePath)),
      mimeType: mimeTypeForPath(filePath),
      size: fs.statSync(filePath).size,
      storagePath: filePath,
      createdAt: now + index
    };
  });

  getDb().insert(messageAttachments).values(rows).run();
  return rows;
}

function sanitizeFileName(fileName: string) {
  return path.basename(fileName).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_") || "attachment";
}

function normalizeAttachmentPath(attachment: IncomingAttachment, workspacePath: string) {
  if (!attachment.path?.trim()) {
    throw new ApiError("附件路径不能为空。", 400);
  }

  try {
    if(!workspacePath || !path.isAbsolute(attachment.path) || !isPathInside(workspacePath,attachment.path)) throw Error();
    const root=fs.realpathSync.native(workspacePath);
    const file=fs.realpathSync.native(attachment.path);
    if(!isPathInside(root,file) || !fs.statSync(file).isFile()) throw Error();
    fs.accessSync(file,fs.constants.R_OK);
    return file;
  }catch{throw new ApiError("附件必须是当前工作区内可读的普通文件。",400)}
}

function isPathInside(parentPath: string, childPath: string) {
  const relative = path.relative(path.resolve(parentPath), path.resolve(childPath));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function toPublicAttachment(attachment: MessageAttachmentRow) {
  return {
    id: attachment.id,
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    size: attachment.size,
    path: attachment.storagePath
  };
}

function toAdapterAttachment(attachment: typeof messageAttachments.$inferInsert): AdapterAttachment {
  return {
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    size: attachment.size,
    path: attachment.storagePath
  };
}
