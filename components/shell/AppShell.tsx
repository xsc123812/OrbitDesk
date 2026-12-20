"use client";
import {saveWithConfirmation} from "@/components/confirmExecutor";

import { useRef, useEffect, useState } from "react";
import { OrbitPanel } from "./OrbitPanel";
import { activityLabel } from "@/lib/conversations/activity";
import { Composer } from "@/components/chat/Composer";
import { MessageStream } from "@/components/chat/MessageStream";
import { ContextPanel } from "@/components/context/ContextPanel";
import { SettingsModal } from "@/components/settings/SettingsModal";
import { ConversationSidebar } from "@/components/shell/ConversationSidebar";
import type {
  AttachmentReference,
  ConversationSummary,
  ConversationView,
  GroupTask,
  MockMessage,
  RosterItem
} from "@/lib/conversations/types";
import type { AvailableAgentSummary } from "@/lib/agents/types";
import type { ConversationStreamEvent } from "@/lib/conversations/stream-bus";
import type { AgentInteraction, InteractionDecision } from "@/lib/interactions/types";
import type { AgentDraft } from "@/lib/skills/agent-creator/types";
import type { SkillDraft } from "@/lib/skills/skill-creator/types";

export function AppShell() {
  const [view, setView] = useState<ConversationView>("new-single");
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, selectId] = useState<string | null>(null);
  const activeId = useRef<string|null>(null);
  const messageRequest = useRef(0);
  const listRequest = useRef(0);
  function setActiveConversationId(id:string|null){
    if(activeId.current!==id){
      activeId.current=id;
      messageRequest.current++;
      setRoster([]);
      setPendingInteractions([]);
      setMessages([]);
      setIsLoadingMore(false);
      setAgentCreatorPreview({draft:null,status:null});
      setSkillCreatorPreview({draft:null,status:null});
    }
    selectId(id);
  }
  const [messages, setMessages] = useState<MockMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [pendingInteractions, setPendingInteractions] = useState<AgentInteraction[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [contextCollapsed, setContextCollapsed] = useState(false);
  const [contextMode, setContextMode] = useState<"context" | "terminal">("context");
  const [contextWidth, setContextWidth] = useState(312);
  const [draftWorkspacePath, setDraftWorkspacePath] = useState<string | undefined>();
  const [roster, setRoster] = useState<RosterItem[]>([]);
  const [availableAgents, setAvailableAgents] = useState<AvailableAgentSummary[]>([]);
  const [board,setBoard]=useState<{group:string;tasks:GroupTask[]}>({group:"",tasks:[]});
  const [orchestratorTasks, setOrchestratorTasks] = useState<GroupTask[]>([]);
  const [agentCreatorPreview, setAgentCreatorPreview] = useState<{
    draft: AgentDraft | null;
    status: "preview" | "saving" | "done" | "error" | null;
    error?: string;
  }>({ draft: null, status: null });
  const [skillCreatorPreview, setSkillCreatorPreview] = useState<{
    draft: SkillDraft | null;
    status: "preview" | "saving" | "done" | "error" | null;
    error?: string;
  }>({ draft: null, status: null });

  const isGroup = view === "group" || view === "new-group";
  const activeConversation =
    conversations.find((conversation) => conversation.id === activeConversationId) ?? null;
  const isActiveConversationRunning = activeConversation?.status === "running";
  const messagesWithInteractions = attachInteractions(messages, pendingInteractions);
  const runningMessage = messagesWithInteractions.findLast(m => m.status === "running" && m.tone !== "user");
  // Keep the finished reply visible while the conversation list refreshes.
  const latest = messagesWithInteractions.at(-1);
  const previewMessage = runningMessage ?? (latest?.tone === "agent" ? latest : undefined);
  const previewOwner = roster.find(member => member.id === previewMessage?.authorConversationAgentId);
  const previewName = previewOwner?.displayName ?? previewOwner?.alias ?? previewMessage?.author;
  const previewText = previewMessage?.status === "running"
    ? activityLabel(previewMessage)
    : previewMessage?.body.trim().replace(/\s+/g, " ").slice(0, 80)
      || (previewMessage?.status === "cancelled" ? "已停止" : undefined);
  const isNewConversation =
    view === "new-single" || view === "new-group" || (!isGroup && !activeConversation?.lockedAgent && messages.length === 0);

  useEffect(() => {
    void loadConversations();
  }, []);

  useEffect(() => {
    const conversationMode: "single" | "group" = isGroup ? "group" : "single";
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/agents?conversationMode=${conversationMode}`);
        const payload = (await response.json()) as { agents?: AvailableAgentSummary[] };
        if (!cancelled) {
          setAvailableAgents(payload.agents ?? []);
        }
      } catch {
        if (!cancelled) {
          setAvailableAgents([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isGroup]);

  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      setHasMoreMessages(true);
      setPendingInteractions([]);
      setRoster([]);
      setOrchestratorTasks([]);
      setAgentCreatorPreview({ draft: null, status: null });
      setSkillCreatorPreview({ draft: null, status: null });
      return;
    }

    setOrchestratorTasks([]);
    void loadMessages(activeConversationId);
    void loadPendingInteractions(activeConversationId);
    void loadRoster(activeConversationId);
    void loadAgentCreatorSession(activeConversationId);
    void loadSkillCreatorSession(activeConversationId);
  }, [activeConversationId]);

  useEffect(() => {
    if (!activeConversationId) {
      return;
    }

    const events = new EventSource(`/api/conversations/${activeConversationId}/stream`);

    events.addEventListener("message_replace", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "message_replace") {
        return;
      }

      setMessages((current) =>
        mergeMessageReplace(current, payload)
      );
    });

    events.addEventListener("message_activity", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "message_activity") return;
      setMessages((current) => current.map((message) =>
        message.id === payload.messageId && message.status === "running"
          ? { ...message, activity: payload.activity } : message
      ));
    });

    events.addEventListener("message_delta", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "message_delta") {
        return;
      }

      setMessages((current) =>
        current.map((message) =>
          message.id === payload.messageId ? { ...message, activity: payload.delta.trim() ? undefined : message.activity, body: `${message.body}${payload.delta}` } : message
        )
      );
    });

    events.addEventListener("message_status", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "message_status") {
        return;
      }

      setMessages((current) =>
        current.map((message) =>
          message.id === payload.messageId ? { ...message, status: payload.status } : message
        )
      );
    });

    events.addEventListener("run_status", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "run_status") {
        return;
      }

      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === activeConversationId
            ? {
              ...conversation,
              status:
                payload.status === "running" || payload.status === "awaiting_interaction"
                  ? "running"
                  : "done"
            }
            : conversation
        )
      );

      if (payload.status !== "running" && payload.status !== "awaiting_interaction") {
        void loadConversations();
        void loadMessages(activeConversationId);
      }
    });

    events.addEventListener("interaction_requested", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "interaction_requested") {
        return;
      }

      setPendingInteractions((current) => [
        ...current.filter((interaction) => interaction.id !== payload.interaction.id),
        payload.interaction
      ]);
    });

    events.addEventListener("interaction_resolved", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;

      if (payload.type !== "interaction_resolved") {
        return;
      }

      setPendingInteractions((current) =>
        current.filter((interaction) => interaction.id !== payload.interactionId)
      );
    });

    events.addEventListener("task_created", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "task_created") return;
      setOrchestratorTasks((current) => [
        ...current.filter((t) => t.id !== payload.taskId),
        {
          id: payload.taskId,
          assigneeAlias: payload.assigneeAlias,
          role: payload.role,
          description: payload.description,
          status: "pending"
        }
      ]);
    });

    events.addEventListener("task_status", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "task_status") return;
      setOrchestratorTasks((current) =>
        current.map((t) =>
          t.id === payload.taskId ? { ...t, status: payload.status, error: payload.error } : t
        )
      );
    });

    events.addEventListener("task_result", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "task_result") return;
      setOrchestratorTasks((current) =>
        current.map((t) =>
          t.id === payload.taskId ? { ...t, summary: payload.summary } : t
        )
      );
    });

    events.addEventListener("orchestrator_summary", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "orchestrator_summary") return;
      void loadMessages(activeConversationId);
    });

    events.addEventListener("agent_creator_session", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "agent_creator_session") return;
      applyAgentCreatorSession(payload.state, payload.draft, payload.lastSummary);
    });

    events.addEventListener("skill_creator_session", (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ConversationStreamEvent;
      if (payload.type !== "skill_creator_session") return;
      applySkillCreatorSession(payload.state, payload.draft, payload.lastSummary);
    });

    events.onerror = () => {
      // Let EventSource keep its built-in retry behavior.
      // Closing here makes the stream permanently dead after a transient error.
    };

    return () => events.close();
  }, [activeConversationId]);

  async function loadConversations() {
    const ticket=++listRequest.current;
    setError(null);

    try {
      const response = await fetch("/api/conversations");
      const payload = (await response.json()) as { conversations?: ConversationSummary[]; error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "加载会话失败。");
      }

      if(ticket!==listRequest.current) return;
      const nextConversations = payload.conversations ?? [];
      setConversations(nextConversations);
    } catch (loadError) {
      if(ticket!==listRequest.current) return;
      setError(loadError instanceof Error ? loadError.message : "加载会话失败。");
    } finally {
      if(ticket===listRequest.current) setIsLoading(false);
    }
  }

  async function loadMessages(conversationId: string) {
    if(activeId.current!==conversationId) return;
    const ticket=++messageRequest.current;
    setError(null);
    setHasMoreMessages(true);

    try {
      const response = await fetch(`/api/conversations/${conversationId}/messages`);
      const payload = (await response.json()) as {
        messages?: MockMessage[];
        hasMore?: boolean;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "加载消息失败。");
      }

      if(ticket!==messageRequest.current) return;
      setMessages(payload.messages ?? []);
      setHasMoreMessages(payload.hasMore ?? false);
    } catch (loadError) {
      if(activeId.current!==conversationId) return;
      setError(loadError instanceof Error ? loadError.message : "加载消息失败。");
    }
  }

  async function loadMoreMessages(conversationId: string) {
    if (isLoadingMore || !hasMoreMessages || messages.length === 0) {
      return;
    }

    setIsLoadingMore(true);
    setError(null);

    try {
      const beforeId = messages[0]?.id;
      const response = await fetch(
        `/api/conversations/${conversationId}/messages?beforeId=${encodeURIComponent(beforeId)}`
      );
      const payload = (await response.json()) as {
        messages?: MockMessage[];
        hasMore?: boolean;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "加载更多消息失败。");
      }

      const olderMessages = payload.messages ?? [];
      if(activeId.current!==conversationId) return;
      setMessages((current) => current[0]?.id===beforeId ? [...olderMessages,...current] : current);
      setHasMoreMessages(payload.hasMore ?? false);
    } catch (loadError) {
      if(activeId.current!==conversationId) return;
      setError(loadError instanceof Error ? loadError.message : "加载更多消息失败。");
    } finally {
      if(activeId.current===conversationId) setIsLoadingMore(false);
    }
  }

  async function loadPendingInteractions(conversationId: string) {
    try {
      const response = await fetch(`/api/conversations/${conversationId}/interactions?status=pending`);
      const payload = (await response.json()) as { interactions?: AgentInteraction[]; error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "加载交互请求失败。");
      }

      if(activeId.current===conversationId) setPendingInteractions(payload.interactions ?? []);
    } catch (loadError) {
      if(activeId.current!==conversationId) return;
      setError(loadError instanceof Error ? loadError.message : "加载交互请求失败。");
    }
  }

  async function loadRoster(conversationId: string) {
    try {
      const response = await fetch(`/api/conversations/${conversationId}/roster`);
      const payload = (await response.json()) as { roster?: RosterItem[]; error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "加载群聊成员失败。");
      }

      if(activeId.current===conversationId) setRoster(payload.roster ?? []);
    } catch (loadError) {
      if(activeId.current!==conversationId) return;
      setError(loadError instanceof Error ? loadError.message : "加载群聊成员失败。");
    }
  }

  async function loadAgentCreatorSession(conversationId: string) {
    try {
      const response = await fetch(`/api/agent-creator/${conversationId}/session`);
      const payload = (await response.json()) as {
        session?: { state: string; draft: Partial<AgentDraft> | null } | null;
        error?: string;
      };
      if(activeId.current!==conversationId) return;
      if (!response.ok || !payload.session) {
        setAgentCreatorPreview({ draft: null, status: null });
        return;
      }
      applyAgentCreatorSession(
        payload.session.state as "collecting" | "confirm_build" | "preview" | "saving" | "done" | "cancelled",
        payload.session.draft ?? null,
        ""
      );
    } catch {
      if(activeId.current!==conversationId) return;
      setAgentCreatorPreview({ draft: null, status: null });
    }
  }

  async function loadSkillCreatorSession(conversationId: string) {
    try {
      const response = await fetch(`/api/skill-creator/${conversationId}/session`);
      const payload = (await response.json()) as {
        session?: { state: string; draft: Partial<SkillDraft> | null } | null;
        error?: string;
      };
      if(activeId.current!==conversationId) return;
      if (!response.ok || !payload.session) {
        setSkillCreatorPreview({ draft: null, status: null });
        return;
      }
      applySkillCreatorSession(
        payload.session.state as "collecting" | "confirm_build" | "preview" | "saving" | "done" | "cancelled",
        payload.session.draft ?? null,
        ""
      );
    } catch {
      if(activeId.current!==conversationId) return;
      setSkillCreatorPreview({ draft: null, status: null });
    }
  }

  function applyAgentCreatorSession(
    state: "collecting" | "confirm_build" | "preview" | "saving" | "done" | "cancelled",
    draft: Partial<AgentDraft> | null,
    _lastSummary: string
  ) {
    if (state === "preview" || state === "saving" || state === "done") {
      if (!draft) {
        return;
      }
      setAgentCreatorPreview({ draft: draft as AgentDraft, status: state });
      return;
    }
    if (state === "cancelled") {
      setAgentCreatorPreview({ draft: null, status: null });
    }
  }

  function applySkillCreatorSession(
    state: "collecting" | "confirm_build" | "preview" | "saving" | "done" | "cancelled",
    draft: Partial<SkillDraft> | null,
    _lastSummary: string
  ) {
    if (state === "preview" || state === "saving" || state === "done") {
      if (!draft) {
        return;
      }
      setSkillCreatorPreview({ draft: draft as SkillDraft, status: state });
      return;
    }
    if (state === "cancelled") {
      setSkillCreatorPreview({ draft: null, status: null });
    }
  }

  async function saveAgentCreator() {
    if (!activeConversationId) return;
    setAgentCreatorPreview((current) => ({ ...current, status: "saving", error: undefined }));
    try {
      const response = await saveWithConfirmation(`/api/agent-creator/${activeConversationId}/save`, {
        method: "POST"
      });
      const payload = (await response.json()) as { result?: { kind: string }; error?: string };
      if (!response.ok) {
        const message = payload.error ?? "保存失败。";
        setAgentCreatorPreview((current) => ({ ...current, status: "error", error: message }));
        return;
      }
      if (payload.result?.kind === "saved") {
        setAgentCreatorPreview((current) => ({ ...current, status: "done" }));
        return;
      }
      if (payload.result?.kind === "error") {
        const message = (payload.result as { error?: string }).error ?? "保存失败。";
        setAgentCreatorPreview((current) => ({ ...current, status: "error", error: message }));
      }
    } catch (saveError) {
      setAgentCreatorPreview((current) => ({
        ...current,
        status: "error",
        error: saveError instanceof Error ? saveError.message : "保存失败。"
      }));
    }
  }

  async function regenerateAgentCreator() {
    if (!activeConversationId) return;
    setAgentCreatorPreview({ draft: null, status: null });
    try {
      await fetch(`/api/agent-creator/${activeConversationId}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
    } catch {
      // ignore — SSE will republish if it succeeds
    }
  }

  async function cancelAgentCreatorSession() {
    if (!activeConversationId) return;
    setAgentCreatorPreview({ draft: null, status: null });
    try {
      await fetch(`/api/agent-creator/${activeConversationId}/cancel`, {
        method: "POST"
      });
    } catch {
      // ignore
    }
  }

  async function saveSkillCreator() {
    if (!activeConversationId) return;
    setSkillCreatorPreview((current) => ({ ...current, status: "saving", error: undefined }));
    try {
      const response = await fetch(`/api/skill-creator/${activeConversationId}/save`, {
        method: "POST"
      });
      const payload = (await response.json()) as { result?: { kind: string }; error?: string };
      if (!response.ok) {
        const message = payload.error ?? "保存失败。";
        setSkillCreatorPreview((current) => ({ ...current, status: "error", error: message }));
        return;
      }
      if (payload.result?.kind === "saved") {
        setSkillCreatorPreview((current) => ({ ...current, status: "done" }));
        void loadConversations();
        return;
      }
      if (payload.result?.kind === "error") {
        const message = (payload.result as { error?: string }).error ?? "保存失败。";
        setSkillCreatorPreview((current) => ({ ...current, status: "error", error: message }));
      }
    } catch (saveError) {
      setSkillCreatorPreview((current) => ({
        ...current,
        status: "error",
        error: saveError instanceof Error ? saveError.message : "保存失败。"
      }));
    }
  }

  async function regenerateSkillCreator() {
    if (!activeConversationId) return;
    setSkillCreatorPreview({ draft: null, status: null });
    try {
      await fetch(`/api/skill-creator/${activeConversationId}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
    } catch {
      // ignore
    }
  }

  async function cancelSkillCreatorSession() {
    if (!activeConversationId) return;
    setSkillCreatorPreview({ draft: null, status: null });
    try {
      await fetch(`/api/skill-creator/${activeConversationId}/cancel`, {
        method: "POST"
      });
    } catch {
      // ignore
    }
  }

  function createSingleConversation() {
    setError(null);
    setDraftWorkspacePath(undefined);
    setActiveConversationId(null);
    setMessages([]);
    setView("new-single");
  }

  async function sendMessage(content: string, attachments: AttachmentReference[] = [], skillSlug?: string) {
    setError(null);

    try {
      let conversationId = activeConversationId;
      const workspacePath = activeConversation?.workspacePath ?? draftWorkspacePath;

      if (!workspacePath) {
        setError("请先选择当前工作区。");
        return false;
      }

      if (!conversationId) {
        const response = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: isGroup ? "group" : "single", workspacePath })
        });
        const payload = (await response.json()) as { conversation?: ConversationSummary; error?: string };

        if (!response.ok || !payload.conversation) {
          throw new Error(payload.error ?? "创建会话失败。");
        }

        if(activeId.current!==activeConversationId) return false;
        conversationId = payload.conversation.id;
        setActiveConversationId(conversationId);
        setDraftWorkspacePath(payload.conversation.workspacePath);
      }

      const response = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, content, attachments, skillSlug: isGroup ? undefined : skillSlug })
      });
      const payload = (await response.json()) as {
        conversation?: ConversationSummary;
        messages?: MockMessage[];
        run?: { runId: string; assistantMessageId: string };
        error?: string;
      };

      if (!response.ok || !payload.conversation || !payload.messages) {
        throw new Error(payload.error ?? "发送消息失败。");
      }

      setConversations((current) => [
        payload.conversation!,
        ...current.filter((conversation) => conversation.id !== payload.conversation!.id)
      ]);
      if(activeId.current!==conversationId) return true;
      messageRequest.current++;
      setMessages(payload.messages);
      setPendingInteractions([]);
      setActiveConversationId(payload.conversation.id);
      setDraftWorkspacePath(payload.conversation.workspacePath);
      setView(isGroup ? "group" : "single");
      if (payload.conversation.mode === "group") {
        void loadRoster(payload.conversation.id);
      }
      return true;
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "发送消息失败。");
      return false;
    }
  }

  async function stopMessage() {
    if (!activeConversationId) {
      return;
    }

    setError(null);

    try {
      const response = await fetch(`/api/conversations/${activeConversationId}/stop`, {
        method: "POST"
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "停止生成失败。");
      }

      markConversationIdle(activeConversationId);
      await loadMessages(activeConversationId);
      await loadConversations();
    } catch (stopError) {
      setError(stopError instanceof Error ? stopError.message : "停止生成失败。");
      markConversationIdle(activeConversationId);
    }
  }

  async function stopAgent(conversationAgentId: string) {
    if (!activeConversationId) {
      return;
    }

    setError(null);

    try {
      const response = await fetch(`/api/conversations/${activeConversationId}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationAgentId })
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "停止 Agent 失败。");
      }

      await loadMessages(activeConversationId);
      await loadConversations();
    } catch (stopError) {
      setError(stopError instanceof Error ? stopError.message : "停止 Agent 失败。");
    }
  }

  async function regenerateMessage(messageId: string) {
    setError(null);

    try {
      const response = await fetch(`/api/messages/${messageId}/regenerate`, {
        method: "POST"
      });
      const payload = (await response.json()) as {
        conversation?: ConversationSummary;
        messages?: MockMessage[];
        error?: string;
      };

      if (!response.ok || !payload.conversation || !payload.messages) {
        throw new Error(payload.error ?? "重新生成失败。");
      }

      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === payload.conversation!.id ? payload.conversation! : conversation
        )
      );
      setMessages(payload.messages);
      setPendingInteractions([]);
    } catch (regenerateError) {
      setError(regenerateError instanceof Error ? regenerateError.message : "重新生成失败。");
    }
  }

  async function respondInteraction(interactionId: string, decision: InteractionDecision) {
    setError(null);
    setPendingInteractions((current) => current.filter((interaction) => interaction.id !== interactionId));

    try {
      const response = await fetch(`/api/interactions/${interactionId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision)
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "提交回应失败。");
      }
    } catch (respondError) {
      setError(respondError instanceof Error ? respondError.message : "提交回应失败。");
      if (activeConversationId) {
        void loadPendingInteractions(activeConversationId);
      }
    }
  }

  async function renameConversation(conversationId: string, title: string) {
    await updateConversation(conversationId, { title }, "重命名会话失败。");
  }

  async function archiveConversation(conversationId: string, archived: boolean) {
    await updateConversation(conversationId, { archived }, archived ? "归档会话失败。" : "取消归档失败。");

    if (archived && activeConversationId === conversationId) {
      setActiveConversationId(null);
      setMessages([]);
      setView("new-single");
    }
  }

  async function updateWorkspacePath(conversationId: string, workspacePath: string) {
    await updateConversation(conversationId, { workspacePath }, "更新工作区失败。");
    setDraftWorkspacePath(workspacePath);
  }

  async function chooseWorkspacePath() {
    setError(null);

    try {
      const response = await fetch("/api/workspace/select", {
        method: "POST"
      });
      const payload = (await response.json()) as {
        cancelled?: boolean;
        error?: string;
        workspacePath?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "选择工作区失败。");
      }

      if (payload.cancelled || !payload.workspacePath) {
        return null;
      }

      return payload.workspacePath;
    } catch (selectError) {
      setError(selectError instanceof Error ? selectError.message : "选择工作区失败。");
      return null;
    }
  }

  async function selectWorkspacePath(conversationId: string) {
    const workspacePath = await chooseWorkspacePath();

    if (!workspacePath) {
      return;
    }

    await updateWorkspacePath(conversationId, workspacePath);
  }

  async function selectDraftWorkspacePath() {
    const workspacePath = await chooseWorkspacePath();

    if (workspacePath) {
      setDraftWorkspacePath(workspacePath);
    }
  }

  async function deleteConversation(conversationId: string) {
    setError(null);

    try {
      const response = await fetch(`/api/conversations/${conversationId}`, {
        method: "DELETE"
      });
      const payload = (await response.json()) as { error?: string };

      if (!response.ok) {
        throw new Error(payload.error ?? "删除会话失败。");
      }

      setConversations((current) => current.filter((item) => item.id !== conversationId));

      if (activeConversationId === conversationId) {
        setActiveConversationId(null);
        setMessages([]);
        setView("new-single");
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除会话失败。");
    }
  }

  async function updateConversation(
    conversationId: string,
    updates: { title?: string; archived?: boolean; workspacePath?: string },
    fallbackMessage: string
  ) {
    setError(null);

    try {
      const response = await fetch(`/api/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates)
      });
      const payload = (await response.json()) as { conversation?: ConversationSummary; error?: string };

      if (!response.ok || !payload.conversation) {
        throw new Error(payload.error ?? fallbackMessage);
      }

      setConversations((current) =>
        current
          .map((conversation) =>
            conversation.id === payload.conversation!.id ? payload.conversation! : conversation
          )
          .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      );
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : fallbackMessage);
    }
  }

  return (
    <main
      className="app-workspace"
      style={
        {
          "--context-panel-width": contextCollapsed ? "0px" : `${contextWidth}px`
        } as React.CSSProperties
      }
    >
      <ConversationSidebar
        activeConversationId={activeConversationId}
        activeView={view}
        conversations={previewText ? conversations.map(c => c.id === activeConversationId
          ? { ...c, preview: previewName + " · " + previewText }
          : c) : conversations}
        onArchiveConversation={archiveConversation}
        onCreateSingle={createSingleConversation}
        onDeleteConversation={deleteConversation}
        onOpenSettings={() => setSettingsOpen(true)}
        onRenameConversation={renameConversation}
        onSelectConversation={(conversationId) => {
          const conversation = conversations.find((c) => c.id === conversationId);
          setActiveConversationId(conversationId);
          setDraftWorkspacePath(conversation?.workspacePath);
          setView(conversation?.mode === "group" ? "group" : "single");
        }}
        onSelectView={(nextView) => {
          setView(nextView);
          if (nextView !== "single") {
            setActiveConversationId(null);
            setDraftWorkspacePath(undefined);
          }
        }}
      />
      <section className="chat-surface">
        <MessageStream
          taskPanel={isGroup && <OrbitPanel key={activeConversationId ?? "draft"} group={activeConversationId}
          workspace={activeConversation?.workspacePath ?? draftWorkspacePath}
          chooseWorkspace={activeConversationId ? ()=>selectWorkspacePath(activeConversationId) : selectDraftWorkspacePath}
          onTasks={setBoard} members={roster} agents={availableAgents} busy={!!isActiveConversationRunning}
          send={sendMessage} refresh={()=>{
            if(activeConversationId) void loadMessages(activeConversationId);
            void loadConversations();
          }} />}
          agentCreatorPreview={agentCreatorPreview}
          conversation={activeConversation}
          draftWorkspacePath={draftWorkspacePath}
          error={error}
          hasMoreMessages={hasMoreMessages}
          isContextCollapsed={contextCollapsed}
          isLoading={isLoading}
          isLoadingMore={isLoadingMore}
          messages={messagesWithInteractions}
          onAgentCreatorCancel={cancelAgentCreatorSession}
          onAgentCreatorRegenerate={regenerateAgentCreator}
          onAgentCreatorSave={saveAgentCreator}
          onSkillCreatorCancel={cancelSkillCreatorSession}
          onSkillCreatorRegenerate={regenerateSkillCreator}
          onSkillCreatorSave={saveSkillCreator}
          onLoadMore={() => {
            if (activeConversationId) {
              void loadMoreMessages(activeConversationId);
            }
          }}
          onRegenerate={regenerateMessage}
          onRespondInteraction={respondInteraction}
          onStopAgent={stopAgent}
          onToggleContext={() => setContextCollapsed((value) => !value)}
          onToggleTerminal={() => {
            setContextCollapsed(false);
            setContextMode((value) => (value === "terminal" ? "context" : "terminal"));
          }}
          roster={roster}
          skillCreatorPreview={skillCreatorPreview}
          view={view}
        />
        <Composer
          disabled={false}
          error={error}
          isGroup={isGroup}
          isNewConversation={isNewConversation}
          isRunning={isActiveConversationRunning}
          rosterAliases={isNewConversation ? availableAgents.filter(a=>!["agent-creator","skill-creator"].includes(a.slug)).map(a=>a.slug) : roster.map(r=>r.alias)}
          workspacePath={activeConversation?.workspacePath ?? draftWorkspacePath}
          onSend={sendMessage}
          onStop={stopMessage}
          onWorkspaceSelect={
            activeConversationId
              ? () => selectWorkspacePath(activeConversationId)
              : selectDraftWorkspacePath
          }
        />
      </section>
      {!contextCollapsed ? (
        <ContextPanel
          availableAgents={availableAgents}
          conversation={activeConversation}
          draftWorkspacePath={draftWorkspacePath}
          mode={contextMode}
          messages={messagesWithInteractions}
          onResize={setContextWidth}
          onCloseTerminal={() => setContextMode("context")}
          roster={roster}
          tasks={board.group===activeConversationId ? [...board.tasks,...orchestratorTasks] : orchestratorTasks}
          view={view}
        />
      ) : null}
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );

  function markConversationIdle(conversationId: string) {
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId ? { ...conversation, status: "done" } : conversation
      )
    );
    setMessages((current) =>
      current.map((message) =>
        message.status === "running" ? { ...message, status: "cancelled" } : message
      )
    );
    setPendingInteractions([]);
  }
}

function attachInteractions(messages: MockMessage[], interactions: AgentInteraction[]) {
  if (interactions.length === 0) {
    return messages;
  }

  return messages.map((message) => {
    const messageInteractions = interactions.filter((interaction) => interaction.messageId === message.id);

    if (messageInteractions.length === 0) {
      return message;
    }

    return {
      ...message,
      interactions: messageInteractions
    };
  });
}

function mergeMessageReplace(messages: MockMessage[], payload: Extract<ConversationStreamEvent, { type: "message_replace" }>) {
  const existing = messages.some((message) => message.id === payload.messageId);

  if (existing) {
    return messages.map((message) =>
      message.id === payload.messageId ? { ...message, ...payload.message, body: payload.content, status: payload.status } : message
    );
  }

  if (payload.message) {
    return [...messages, payload.message];
  }

  return [
    ...messages,
    {
      id: payload.messageId,
      author: "Orchestrator",
      avatar: "orchestrator",
      tone: "orchestrator" as const,
      status: payload.status,
      time: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
      body: payload.content
    }
  ];
}
