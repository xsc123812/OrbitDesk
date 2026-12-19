"use client";

import { Loader2, PanelRightClose, PanelRightOpen, TerminalSquare } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { AgentCreatorPreviewCard } from "@/components/chat/AgentCreatorPreviewCard";
import { ConversationSetup } from "@/components/chat/ConversationSetup";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { SkillCreatorPreviewCard } from "@/components/chat/SkillCreatorPreviewCard";
import type { ConversationSummary, ConversationView, MockMessage, RosterItem } from "@/lib/conversations/types";
import type { InteractionDecision } from "@/lib/interactions/types";
import type { AgentDraft } from "@/lib/skills/agent-creator/types";
import type { SkillDraft } from "@/lib/skills/skill-creator/types";

type AgentCreatorPreviewState = {
  draft: AgentDraft | null;
  status: "preview" | "saving" | "done" | "error" | null;
  error?: string;
};

type SkillCreatorPreviewState = {
  draft: SkillDraft | null;
  status: "preview" | "saving" | "done" | "error" | null;
  error?: string;
};

type MessageStreamProps = {
  taskPanel?: React.ReactNode;
  agentCreatorPreview?: AgentCreatorPreviewState;
  conversation: ConversationSummary | null;
  draftWorkspacePath?: string;
  error: string | null;
  hasMoreMessages?: boolean;
  isContextCollapsed: boolean;
  isLoading: boolean;
  isLoadingMore?: boolean;
  messages: MockMessage[];
  onAgentCreatorCancel?: () => Promise<void>;
  onAgentCreatorRegenerate?: () => Promise<void>;
  onAgentCreatorSave?: () => Promise<void>;
  onSkillCreatorCancel?: () => Promise<void>;
  onSkillCreatorRegenerate?: () => Promise<void>;
  onSkillCreatorSave?: () => Promise<void>;
  onLoadMore?: () => void;
  onRegenerate?: (messageId: string) => Promise<void>;
  onRespondInteraction?: (interactionId: string, decision: InteractionDecision) => Promise<void>;
  onStopAgent?: (conversationAgentId: string) => Promise<void>;
  onToggleContext: () => void;
  onToggleTerminal: () => void;
  roster?: RosterItem[];
  skillCreatorPreview?: SkillCreatorPreviewState;
  view: ConversationView;
};

export function MessageStream({
  taskPanel,
  agentCreatorPreview,
  conversation,
  draftWorkspacePath,
  error,
  hasMoreMessages,
  isContextCollapsed,
  isLoading,
  isLoadingMore,
  messages,
  onAgentCreatorCancel,
  onAgentCreatorRegenerate,
  onAgentCreatorSave,
  onSkillCreatorCancel,
  onSkillCreatorRegenerate,
  onSkillCreatorSave,
  onLoadMore,
  onRegenerate,
  onRespondInteraction,
  onStopAgent,
  onToggleContext,
  onToggleTerminal,
  roster,
  skillCreatorPreview,
  view
}: MessageStreamProps) {
  const isGroup = view === "group" || view === "new-group";
  const isNew =
    view === "new-single" ||
    view === "new-group" ||
    (!isGroup && !conversation?.lockedAgent && messages.length === 0);
  const title = getTitle(view, conversation);
  const workspacePath = conversation?.workspacePath ?? draftWorkspacePath;
  const threadRef = useRef<HTMLDivElement>(null);
  const prevScrollHeight = useRef(0);
  const latestId = messages.at(-1)?.id;

  const handleScroll = useCallback(() => {
    const el = threadRef.current;
    if (!el || !onLoadMore || isLoadingMore || !hasMoreMessages) return;

    if (el.scrollTop < 80) {
      prevScrollHeight.current = el.scrollHeight;
      onLoadMore();
    }
  }, [onLoadMore, isLoadingMore, hasMoreMessages]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;

    if (prevScrollHeight.current) {
      if (!isLoadingMore) {
        el.scrollTop += el.scrollHeight - prevScrollHeight.current;
        prevScrollHeight.current = 0;
      }
      return;
    }
    if (isGroup && !isLoading && !isLoadingMore && latestId) {
      const report=latestId.startsWith("orbit-report-");
      const showLatest=()=>{
        const last=el.querySelector(".message-thread")?.lastElementChild;
        if(last) last.scrollIntoView({block:report?"start":"nearest"});
      };
      const frame=requestAnimationFrame(showLatest);
      // The task panel returns to editing mode after the final SSE event.
      const resize=report ? new ResizeObserver(showLatest) : null;
      resize?.observe(el);
      return ()=>{cancelAnimationFrame(frame);resize?.disconnect()};
    }
    return undefined;
  }, [latestId,isGroup,isLoading,isLoadingMore]);

  return (
    <div className="message-stream">
      <header className="chat-header">
        <div>
          <h1>{title}</h1>
          <div className="header-meta">
            <span>
              {isGroup
                ? (roster?.length ? roster.length+" 位成员" : "群聊")
                : conversation?.lockedAgent
                  ? `${conversation.lockedAgent.name} 已锁定`
                  : "空白单聊"}
            </span>
            <span>当前工作区 {formatWorkspace(workspacePath)}</span>
          </div>
        </div>
        <div className="header-tools">
          <button
            aria-label={isContextCollapsed ? "展开右侧栏" : "收起右侧栏"}
            className="icon-button"
            onClick={onToggleContext}
            type="button"
          >
            {isContextCollapsed ? <PanelRightOpen size={17} /> : <PanelRightClose size={17} />}
          </button>
          <button aria-label="打开终端" className="icon-button" onClick={onToggleTerminal} type="button">
            <TerminalSquare size={17} />
          </button>
        </div>
      </header>
      {taskPanel}

      <div className="message-area" onScroll={handleScroll} ref={threadRef}>
        {isLoading ? (
          <div className="message-thread">
            <div className="empty-state">正在加载会话...</div>
          </div>
        ) : isNew ? (
          isGroup ? null : <ConversationSetup view="new-single" />
        ) : (
          <div className="message-thread">
            {hasMoreMessages ? (
              <div className="load-more-hint">
                {isLoadingMore ? (
                  <>
                    <Loader2 size={14} className="spin" />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span>向上滚动加载更多</span>
                )}
              </div>
            ) : null}
            <div className="message-date">今天</div>
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                onRegenerate={onRegenerate}
                onRespondInteraction={onRespondInteraction}
                onStopAgent={onStopAgent}
                roster={roster}
              />
            ))}
            {agentCreatorPreview?.draft && agentCreatorPreview.status ? (
              <AgentCreatorPreviewCard
                draft={agentCreatorPreview.draft}
                error={agentCreatorPreview.error}
                key="agent-creator-preview"
                onCancel={() => onAgentCreatorCancel?.()}
                onRegenerate={() => onAgentCreatorRegenerate?.()}
                onSave={() => onAgentCreatorSave?.()}
                status={agentCreatorPreview.status === "error" ? "error" : agentCreatorPreview.status}
              />
            ) : null}
            {skillCreatorPreview?.draft && skillCreatorPreview.status ? (
              <SkillCreatorPreviewCard
                draft={skillCreatorPreview.draft}
                error={skillCreatorPreview.error}
                key="skill-creator-preview"
                onCancel={() => onSkillCreatorCancel?.()}
                onRegenerate={() => onSkillCreatorRegenerate?.()}
                onSave={() => onSkillCreatorSave?.()}
                status={skillCreatorPreview.status === "error" ? "error" : skillCreatorPreview.status}
              />
            ) : null}
          </div>
        )}
        {error ? <div className="inline-error">{error}</div> : null}
      </div>
    </div>
  );
}

function formatWorkspace(workspacePath?: string) {
  if (!workspacePath) {
    return "未选择";
  }

  return workspacePath.split(/[\\/]/).filter(Boolean).pop() ?? workspacePath;
}

function getTitle(view: ConversationView, conversation: ConversationSummary | null) {
  switch (view) {
    case "new-single":
      return "新建聊天";
    case "new-group":
      return "新建群聊";
    case "group":
      return conversation?.title ?? "群聊";
    default:
      return conversation?.title ?? "新建聊天";
  }
}
