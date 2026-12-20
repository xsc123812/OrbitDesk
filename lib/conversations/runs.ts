import type { Activity } from "./activity";
import {backgroundFailure} from "./failure";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import { getAdapterForAgent } from "@/lib/adapters/registry";
import type { AdapterAttachment, AdapterMessage, AgentEvent } from "@/lib/adapters/types";
import { getDb } from "@/lib/db/client";
import { agentExternalSessions, agentRuns, artifacts, conversationAgents, conversations, messages } from "@/lib/db/schema";
import { publishConversationEvent } from "@/lib/conversations/stream-bus";
import type { AgentSummary } from "@/lib/agents/types";
import { slugFor } from "@/lib/agents/mention";
import { cancelPendingRunInteractions, createInteraction } from "@/lib/interactions/service";
import { waitForInteractionResponse } from "@/lib/interactions/run-bridge";
import type { PendingAgentInteraction } from "@/lib/interactions/types";

const globals = globalThis as typeof globalThis & { orbitActive?: Map<string,AbortController> };
const activeRuns = globals.orbitActive ??= new Map<string, AbortController>();
const live = globalThis as typeof globalThis & { orbitActivities?: Map<string, Activity> };
const activities = live.orbitActivities ??= new Map<string, Activity>();

export function currentActivity(messageId: string) {
  return activities.get(messageId);
}

const maxSnapshotFiles = 2500;
const ignoredArtifactDirs = new Set([
  ".git",
  ".next",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".turbo",
  ".vercel",
  "data"
]);

type StartRunParams = {
  conversationId: string;
  agent: AgentSummary;
  workspacePath: string;
  attachments?: AdapterAttachment[];
  conversationAgentId?: string;
  orchestratorTaskId?: string;
  taskPrompt?: string;
  internalStep?: boolean;
  teamPrompt?: string;
  onSettled?: () => void;
};

let onTaskCompleted: ((taskId: string, status: "done" | "error" | "cancelled", messageId?: string, error?: string) => void) | null = null;

export function setTaskCompletedCallback(
  callback: ((taskId: string, status: "done" | "error" | "cancelled", messageId?: string, error?: string) => void) | null
) {
  onTaskCompleted = callback;
}

export function startAgentRun({
  conversationId,
  agent,
  workspacePath,
  attachments = [],
  conversationAgentId,
  orchestratorTaskId,
  taskPrompt,
  teamPrompt,
  internalStep,
  onSettled
}: StartRunParams) {
  const now = Date.now();
  const runId = crypto.randomUUID();
  const assistantMessageId = (internalStep ? "orbit-step-" : "") + crypto.randomUUID();
  const controller = new AbortController();
  const db = getDb();
  const initialContent = taskPrompt ? `<任务>\n${taskPrompt}\n</任务>\n\n` : "";

  db.insert(agentRuns)
    .values({
      id: runId,
      assistantMessageId,
      conversationId,
      agentId: agent.id,
      conversationAgentId: conversationAgentId ?? null,
      status: "running",
      startedAt: now,
      createdAt: now,
      updatedAt: now
    })
    .run();

  db.insert(messages)
    .values({
      id: assistantMessageId,
      conversationId,
      role: "assistant",
      authorName: agent.name,
      agentId: agent.id,
      authorConversationAgentId: conversationAgentId ?? null,
      orchestratorTaskId: orchestratorTaskId ?? null,
      content: initialContent,
      status: "running",
      createdAt: now + 1
    })
    .run();

  db.update(conversations)
    .set({ status: "running", updatedAt: now })
    .where(eq(conversations.id, conversationId))
    .run();

  activeRuns.set(runId, controller);
  publishConversationEvent(conversationId, {
    type: "message_replace",
    messageId: assistantMessageId,
    content: initialContent,
    status: "running",
    message: {
      id: assistantMessageId,
      author: agent.name,
      avatar: slugFor(agent),
      tone: "agent",
      status: "running",
      time: formatMessageTime(now + 1),
      body: initialContent,
      startedAt: now,
      authorConversationAgentId: conversationAgentId
    }
  });
  publishConversationEvent(conversationId, { type: "run_status", runId, status: "running" });

  void drainAgentRun({
    runId,
    conversationId,
    messageId: assistantMessageId,
    agent,
    workspacePath,
    attachments,
    conversationAgentId,
    orchestratorTaskId,
    teamPrompt: teamPrompt ?? taskPrompt,
    signal: controller.signal
  }).then(onSettled).catch(()=>backgroundFailure(conversationId));

  return { runId, assistantMessageId };
}

export function stopConversationRun(
  conversationId: string,
  conversationAgentId?: string,
  expectedRunId?: string
): { runId: string; taskId?: string } | null {
  const db = getDb();
  const runs = db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.conversationId, conversationId))
    .orderBy(agentRuns.createdAt)
    .all();

  const target = runs
    .reverse()
    .find((item) => {
      const active = item.status === "running" || item.status === "pending" || item.status === "awaiting_interaction";
      if (!active || (expectedRunId && item.id!==expectedRunId)) return false;
      if (conversationAgentId) {
        return item.conversationAgentId === conversationAgentId;
      }
      return true;
    });

  if (!target) {
    return null;
  }

  activeRuns.get(target.id)?.abort();
  markRunCancelled(conversationId, target.id, target.assistantMessageId ?? undefined);
  const task = target.assistantMessageId ? db.select({id:messages.orchestratorTaskId}).from(messages).where(eq(messages.id,target.assistantMessageId)).get() : undefined;
  return { runId: target.id, taskId: task?.id ?? undefined };
}

async function drainAgentRun({
  runId,
  conversationId,
  messageId,
  agent,
  workspacePath,
  attachments,
  conversationAgentId,
  orchestratorTaskId,
  teamPrompt,
  signal
}: {
  runId: string;
  conversationId: string;
  messageId: string;
  agent: AgentSummary;
  workspacePath: string;
  attachments: AdapterAttachment[];
  conversationAgentId?: string;
  orchestratorTaskId?: string;
  teamPrompt?: string;
  signal: AbortSignal;
}) {
  let content = "";
  try {
    const adapter = getAdapterForAgent(agent);
    const beforeSnapshot = snapshotWorkspace(workspacePath);
    const externalSession = teamPrompt ? undefined : getExternalSession(conversationId, agent.id, agent.platform, conversationAgentId);

    const activity = adapter.platform === "codex" ? "connecting" : "working";
    activities.set(messageId, activity);
    publishConversationEvent(conversationId, { type: "message_activity", messageId, activity });
    for await (const event of adapter.run({
      runId,
      conversationId,
      agent,
      workspacePath,
      messages: teamPrompt ? [{role:"user",content:teamPrompt}] : getAdapterMessages(conversationId),
      attachments,
      externalSessionId: externalSession?.externalSessionId,
      signal,
      requestInteraction(interaction) {
        return requestRunInteraction({
          interaction: {
            ...interaction,
            conversationAgentId: interaction.conversationAgentId ?? conversationAgentId ?? null,
            orchestratorTaskId: interaction.orchestratorTaskId ?? orchestratorTaskId ?? null
          },
          conversationId,
          runId,
          messageId,
          agentId: agent.id,
          signal
        });
      },
      saveExternalSessionId(sessionId, capabilities) {
        if (teamPrompt) return;
        saveExternalSession({
          conversationId,
          agentId: agent.id,
          conversationAgentId,
          platform: agent.platform,
          externalSessionId: sessionId,
          capabilities
        });
      }
    })) {
      if(signal.aborted) break;
      content = await handleAgentEvent({
        event,
        content,
        conversationId,
        messageId,
        runId,
        workspacePath,
        beforeSnapshot,
        signal,
        conversationAgentId,
        orchestratorTaskId
      });
      if (["message_done","message_error","message_cancelled"].includes(event.type)) return;
    }
    if(signal.aborted) markRunCancelled(conversationId,runId,messageId);
    else markRunErrored({conversationId,runId,messageId,error:"适配器未提供完成状态。"});
  } catch (error) {
    if (signal.aborted) {
      markRunCancelled(conversationId, runId, messageId);
      return;
    }

    markRunErrored({
      conversationId,
      runId,
      messageId,
      error: error instanceof Error ? error.message : "运行失败。"
    });
  } finally {
    activities.delete(messageId);
    activeRuns.delete(runId);
  }
}

function getExternalSession(
  conversationId: string,
  agentId: string,
  platform: string,
  conversationAgentId?: string
) {
  const sessions = getDb()
    .select()
    .from(agentExternalSessions)
    .where(
      and(
        eq(agentExternalSessions.conversationId, conversationId),
        eq(agentExternalSessions.agentId, agentId),
        eq(agentExternalSessions.platform, platform)
      )
    )
    .all();

  if (conversationAgentId) {
    const exactSession = sessions.find((session) => session.conversationAgentId === conversationAgentId);

    if (exactSession) {
      return exactSession;
    }

    if (!canUseLegacyExternalSession(conversationId, agentId)) {
      return undefined;
    }
  }

  return sessions.find((session) => !session.conversationAgentId);
}

function saveExternalSession({
  conversationId,
  agentId,
  conversationAgentId,
  platform,
  externalSessionId,
  capabilities
}: {
  conversationId: string;
  agentId: string;
  conversationAgentId?: string;
  platform: string;
  externalSessionId: string;
  capabilities?: Record<string, unknown>;
}) {
  const now = Date.now();
  const db = getDb();
  const sessions = db
    .select()
    .from(agentExternalSessions)
    .where(
      and(
        eq(agentExternalSessions.conversationId, conversationId),
        eq(agentExternalSessions.agentId, agentId),
        eq(agentExternalSessions.platform, platform)
      )
    )
    .all();
  const existing = conversationAgentId
    ? sessions.find((session) => session.conversationAgentId === conversationAgentId)
    : sessions.find((session) => !session.conversationAgentId);

  if (existing) {
    db.update(agentExternalSessions)
      .set({
        externalSessionId,
        capabilitiesJson: capabilities ? JSON.stringify(capabilities) : null,
        updatedAt: now
      })
      .where(eq(agentExternalSessions.id, existing.id))
      .run();
    return;
  }

  db
    .insert(agentExternalSessions)
    .values({
      id: crypto.randomUUID(),
      conversationId,
      agentId,
      conversationAgentId: conversationAgentId ?? null,
      platform,
      externalSessionId,
      capabilitiesJson: capabilities ? JSON.stringify(capabilities) : null,
      createdAt: now,
      updatedAt: now
    })
    .run();
}

function canUseLegacyExternalSession(conversationId: string, agentId: string) {
  const matchingConversationAgents = getDb()
    .select({ id: conversationAgents.id })
    .from(conversationAgents)
    .where(
      and(
        eq(conversationAgents.conversationId, conversationId),
        eq(conversationAgents.agentId, agentId)
      )
    )
    .all();

  return matchingConversationAgents.length <= 1;
}

async function handleAgentEvent({
  event,
  content,
  conversationId,
  messageId,
  runId,
  workspacePath,
  beforeSnapshot,
  signal,
  conversationAgentId,
  orchestratorTaskId
}: {
  event: AgentEvent;
  content: string;
  conversationId: string;
  messageId: string;
  runId: string;
  workspacePath: string;
  beforeSnapshot: WorkspaceSnapshot;
  signal: AbortSignal;
  conversationAgentId?: string;
  orchestratorTaskId?: string;
}) {
  if (event.type === "activity") {
    activities.set(messageId, event.activity);
    publishConversationEvent(conversationId, { type: "message_activity", messageId, activity: event.activity });
    return content;
  }

  if (event.type === "text_delta") {
    if (event.delta.trim()) activities.delete(messageId);
    const nextContent = `${content}${event.delta}`;
    getDb().update(messages).set({ content: nextContent }).where(eq(messages.id, messageId)).run();
    publishConversationEvent(conversationId, {
      type: "message_delta",
      messageId,
      delta: event.delta
    });
    return nextContent;
  }

  if (event.type === "message_done") {
    recordWorkspaceArtifacts({ conversationId, messageId, runId, workspacePath, beforeSnapshot });
    markRunDone(conversationId, runId, messageId);
  }

  if (event.type === "message_cancelled") {
    markRunCancelled(conversationId, runId, messageId);
  }

  if (event.type === "message_error") {
    markRunErrored({ conversationId, runId, messageId, error: event.error });
  }

  if (event.type === "artifact_created") {
    if (event.artifact.path && hasArtifactForRunPath(runId, event.artifact.path)) {
      return content;
    }

    const now = Date.now();
    getDb()
      .insert(artifacts)
      .values({
        id: crypto.randomUUID(),
        conversationId,
        messageId,
        runId,
        type: event.artifact.type,
        title: event.artifact.title,
        description: event.artifact.description ?? "",
        path: event.artifact.path,
        metadata: event.artifact.metadata ? JSON.stringify(event.artifact.metadata) : null,
        createdAt: now
      })
      .run();
  }

  if (event.type === "interaction_required") {
    await requestRunInteraction({
      interaction: {
        kind: event.interaction.kind,
        messageId: event.interaction.messageId,
        payload: event.interaction.payload,
        conversationAgentId: event.interaction.conversationAgentId ?? conversationAgentId ?? null,
        orchestratorTaskId: event.interaction.orchestratorTaskId ?? orchestratorTaskId ?? null
      },
      conversationId,
      runId,
      messageId,
      agentId: event.interaction.agentId,
      signal
    });
  }

  return content;
}

async function requestRunInteraction({
  interaction,
  conversationId,
  runId,
  messageId,
  agentId,
  signal
}: {
  interaction: Omit<PendingAgentInteraction, "conversationId" | "runId" | "agentId">;
  conversationId: string;
  runId: string;
  messageId: string;
  agentId: string;
  signal: AbortSignal;
}) {
  const created = createInteraction({
    ...interaction,
    conversationId,
    runId,
    messageId: interaction.messageId || messageId,
    agentId
  });

  return waitForInteractionResponse(created, signal);
}

function hasArtifactForRunPath(runId: string, artifactPath: string) {
  return Boolean(
    getDb()
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(eq(artifacts.path, artifactPath), eq(artifacts.runId, runId)))
      .get()
  );
}

type FileFingerprint = {
  mtimeMs: number;
  size: number;
};

type WorkspaceSnapshot = Map<string, FileFingerprint>;

function snapshotWorkspace(workspacePath: string): WorkspaceSnapshot {
  const snapshot: WorkspaceSnapshot = new Map();

  if (!fs.existsSync(workspacePath)) {
    return snapshot;
  }

  walkWorkspace(workspacePath, workspacePath, snapshot);
  return snapshot;
}

function walkWorkspace(root: string, current: string, snapshot: WorkspaceSnapshot) {
  if (snapshot.size >= maxSnapshotFiles) {
    return;
  }

  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (snapshot.size >= maxSnapshotFiles) {
      return;
    }

    const absolutePath = path.join(current, entry.name);
    const relativePath = path.relative(root, absolutePath);

    if (entry.isDirectory()) {
      if (!ignoredArtifactDirs.has(entry.name)) {
        walkWorkspace(root, absolutePath, snapshot);
      }
      continue;
    }

    if (!entry.isFile() || isIgnoredArtifactPath(relativePath)) {
      continue;
    }

    try {
      const stat = fs.statSync(absolutePath);
      snapshot.set(relativePath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size
      });
    } catch {
      continue;
    }
  }
}

function isIgnoredArtifactPath(relativePath: string) {
  const normalized = relativePath.replace(/\\/g, "/");

  return (
    normalized.startsWith("data/attachments/") ||
    normalized.endsWith(".db") ||
    normalized.endsWith(".sqlite") ||
    normalized.endsWith(".sqlite3") ||
    normalized.endsWith(".log")
  );
}

function recordWorkspaceArtifacts({
  conversationId,
  messageId,
  runId,
  workspacePath,
  beforeSnapshot
}: {
  conversationId: string;
  messageId: string;
  runId: string;
  workspacePath: string;
  beforeSnapshot: WorkspaceSnapshot;
}) {
  const afterSnapshot = snapshotWorkspace(workspacePath);
  const changedPaths = [...afterSnapshot.entries()]
    .filter(([relativePath, after]) => {
      const before = beforeSnapshot.get(relativePath);
      return !before || before.mtimeMs !== after.mtimeMs || before.size !== after.size;
    })
    .map(([relativePath]) => relativePath)
    .slice(0, 20);

  if (changedPaths.length === 0) {
    return;
  }

  const now = Date.now();
  const db = getDb();

  for (const [index, relativePath] of changedPaths.entries()) {
    const absolutePath = path.join(workspacePath, relativePath);
    const existing = db
      .select({ id: artifacts.id })
      .from(artifacts)
      .where(and(eq(artifacts.path, absolutePath), eq(artifacts.runId, runId)))
      .get();

    if (existing) {
      continue;
    }

    db.insert(artifacts)
      .values({
        id: crypto.randomUUID(),
        conversationId,
        messageId,
        runId,
        type: artifactTypeForPath(relativePath),
        title: path.basename(relativePath),
        description: relativePath,
        path: absolutePath,
        metadata: JSON.stringify({ source: "workspace_diff", relativePath }),
        createdAt: now + index
      })
      .run();
  }
}

function artifactTypeForPath(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();

  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(extension)) {
    return "image";
  }

  if ([".md", ".txt", ".json", ".ts", ".tsx", ".js", ".jsx", ".css", ".html", ".py", ".go", ".rs"].includes(extension)) {
    return "code";
  }

  return "file";
}

function getAdapterMessages(conversationId: string): AdapterMessage[] {
  return getDb()
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(messages.createdAt)
    .all()
    .filter((message) => message.role !== "orchestrator" && !message.id.startsWith("orbit-step-"))
    .map((message) => ({
      role: message.role as AdapterMessage["role"],
      content: message.content
    }));
}

function markRunDone(conversationId: string, runId: string, messageId: string) {
  if (!isRunActive(runId)) {
    return;
  }

  const now = Date.now();
  cancelPendingRunInteractions(runId);
  getDb().update(messages).set({ status: "done" }).where(eq(messages.id, messageId)).run();
  getDb()
    .update(agentRuns)
    .set({ status: "done", finishedAt: now, updatedAt: now })
    .where(eq(agentRuns.id, runId))
    .run();
  finishIfIdle(conversationId,now);
  publishConversationEvent(conversationId, { type: "message_status", messageId, status: "done" });
  publishConversationEvent(conversationId, { type: "run_status", runId, status: "done" });

  const msg = getDb().select({ orchestratorTaskId: messages.orchestratorTaskId }).from(messages).where(eq(messages.id, messageId)).get();
  if (msg?.orchestratorTaskId && onTaskCompleted) {
    onTaskCompleted(msg.orchestratorTaskId, "done", messageId);
  }
}

function markRunErrored({
  conversationId,
  runId,
  messageId,
  error
}: {
  conversationId: string;
  runId: string;
  messageId: string;
  error: string;
}) {
  if (!isRunActive(runId)) {
    return;
  }

  const now = Date.now();
  cancelPendingRunInteractions(runId);
  const currentMessage = getDb().select().from(messages).where(eq(messages.id, messageId)).get();
  getDb()
    .update(messages)
    .set({
      status: "error",
      content: currentMessage?.content ? currentMessage.content : `运行失败：${error}`
    })
    .where(eq(messages.id, messageId))
    .run();
  getDb()
    .update(agentRuns)
    .set({ status: "error", error, finishedAt: now, updatedAt: now })
    .where(eq(agentRuns.id, runId))
    .run();
  finishIfIdle(conversationId,now);
  publishConversationEvent(conversationId, { type: "message_status", messageId, status: "error", error });
  publishConversationEvent(conversationId, { type: "run_status", runId, status: "error", error });

  if (currentMessage?.orchestratorTaskId && onTaskCompleted) {
    onTaskCompleted(currentMessage.orchestratorTaskId, "error", messageId, error);
  }
}

function markRunCancelled(conversationId: string, runId: string, messageId?: string) {
  if (!isRunActive(runId)) {
    return;
  }

  const now = Date.now();
  const db = getDb();
  cancelPendingRunInteractions(runId);
  const assistantMessage = messageId ? db.select({id:messages.id,orchestratorTaskId:messages.orchestratorTaskId})
    .from(messages).where(and(eq(messages.id,messageId),eq(messages.conversationId,conversationId))).get()
    : undefined;

  if (assistantMessage) {
    db.update(messages).set({ status: "cancelled" }).where(eq(messages.id, assistantMessage.id)).run();
    publishConversationEvent(conversationId, {
      type: "message_status",
      messageId: assistantMessage.id,
      status: "cancelled"
    });
  }

  db.update(agentRuns)
    .set({ status: "cancelled", finishedAt: now, updatedAt: now })
    .where(eq(agentRuns.id, runId))
    .run();
  finishIfIdle(conversationId,now);
  publishConversationEvent(conversationId, { type: "run_status", runId, status: "cancelled" });

  if (assistantMessage?.orchestratorTaskId && onTaskCompleted) {
    onTaskCompleted(assistantMessage.orchestratorTaskId, "cancelled", assistantMessage.id);
  }
}

function finishIfIdle(conversationId:string,updatedAt:number) {
  const db=getDb();
  const other=db.select({id:agentRuns.id}).from(agentRuns).where(and(
    eq(agentRuns.conversationId,conversationId),
    isNotNull(agentRuns.assistantMessageId),
    inArray(agentRuns.status,["pending","running","awaiting_interaction"])
  )).get();
  if(!other) db.update(conversations).set({status:"done",updatedAt}).where(eq(conversations.id,conversationId)).run();
}

function isRunActive(runId: string) {
  const run = getDb().select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId)).get();
  return run?.status === "running" || run?.status === "pending" || run?.status === "awaiting_interaction";
}

function formatMessageTime(createdAt: number) {
  return new Date(createdAt).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit"
  });
}
