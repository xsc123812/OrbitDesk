"use client";

import { FileText, GripVertical, TerminalSquare, X } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar } from "@/components/agents/AgentAvatar";
import { AgentIcon } from "@/components/agents/AgentIcon";
import type { AvailableAgentSummary } from "@/lib/agents/types";
import type {
  ConversationArtifact,
  ConversationSummary,
  ConversationView,
  GroupTask,
  MockMessage,
  RosterItem
} from "@/lib/conversations/types";

type ContextPanelProps = {
  availableAgents: AvailableAgentSummary[];
  conversation: ConversationSummary | null;
  draftWorkspacePath?: string;
  mode: "context" | "terminal";
  messages: MockMessage[];
  onCloseTerminal: () => void;
  onResize: (width: number) => void;
  view: ConversationView;
  roster?: RosterItem[];
  tasks?: GroupTask[];
};

export function ContextPanel({
  availableAgents,
  conversation,
  draftWorkspacePath,
  mode,
  messages,
  onCloseTerminal,
  onResize,
  view,
  roster,
  tasks
}: ContextPanelProps) {
  const isGroup = view === "group" || view === "new-group";
  const isNew = view === "new-single" || view === "new-group" || (!conversation?.lockedAgent && messages.length === 0);

  function handleMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const width = Math.min(460, Math.max(240, window.innerWidth - moveEvent.clientX));
      onResize(width);
    };

    const handleMouseUp = () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }

  return (
    <aside className="context-panel">
      <div className="context-resizer" onMouseDown={handleMouseDown}>
        <GripVertical size={14} />
      </div>
      <div className="context-topbar">
        <h2>{mode === "terminal" ? "Terminal" : isGroup ? "团队概览" : "当前上下文"}</h2>
        {mode === "terminal" ? (
          <button aria-label="关闭终端视图" className="icon-button" onClick={onCloseTerminal} type="button">
            <X size={15} />
          </button>
        ) : null}
      </div>

      {mode === "terminal" ? (
        <TerminalView conversation={conversation} />
      ) : isNew ? (
        <NewConversationContext
          availableAgents={availableAgents}
          draftWorkspacePath={draftWorkspacePath}
          isGroup={isGroup}
        />
      ) : isGroup ? (
        <GroupContext roster={roster ?? []} tasks={tasks ?? []} />
      ) : (
        <SingleContext conversation={conversation} messages={messages} />
      )}
    </aside>
  );
}

function NewConversationContext({
  availableAgents,
  draftWorkspacePath,
  isGroup
}: {
  availableAgents: AvailableAgentSummary[];
  draftWorkspacePath?: string;
  isGroup: boolean;
}) {
  const systemAgents = availableAgents.filter((agent) => agent.isSystem && (!isGroup || !["agent-creator","skill-creator"].includes(agent.slug)));
  const customAgents = availableAgents.filter((agent) => !agent.isSystem);

  return (
    <div className="context-content">
      <section className="context-section">
        <div className="section-title">{isGroup?"组建团队":"初始化规则"}</div>
        <div className="status-card">
          <span className="status-dot idle" />
          <div>
            <strong>{isGroup ? "选择两位或更多成员" : "等待一个 @Agent"}</strong>
            <p>{isGroup ? "建群后即可自动分工或手动指派" : "发送成功后锁定当前 Agent"}</p>
          </div>
        </div>
      </section>
      <section className="context-section">
        <div className="section-title">工作区</div>
        <div className="status-card">
          <FileText size={16} />
          <div>
            <strong>{draftWorkspacePath ? formatWorkspace(draftWorkspacePath) : "未选择"}</strong>
            <p>{draftWorkspacePath ?? "可在发送首条消息前选择 Agent 的活动目录"}</p>
          </div>
        </div>
      </section>
      <section className="context-section">
        <div className="section-title">可用 Agent</div>
        {systemAgents.length > 0 ? (
          <>
            <div className="subsection-title">系统</div>
            <ul className="file-list">
              {systemAgents.map((agent) => (
                <li key={agent.id}>
                  <AgentAvatar kind={agent.avatarKind} slug={agent.slug} value={agent.avatarValue} size={18} />
                  {agent.name}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {isGroup ? (
          customAgents.length > 0 ? (
            <>
              <div className="subsection-title">自建</div>
              <ul className="file-list">
                {customAgents.map((agent) => (
                  <li key={agent.id} className="available-agent-row">
                    <AgentAvatar kind={agent.avatarKind} slug={agent.slug} value={agent.avatarValue} size={18} />
                    <div className="available-agent-meta">
                      <strong>{agent.name}</strong>
                      {agent.capabilities?.length ? (
                        <div className="capability-tags">
                          {agent.capabilities.map((tag) => (
                            <span className="capability-tag" key={tag}>
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="context-note">还没有自建 Agent。去单聊里调 /agent-creator 创建一个。</p>
          )
        ) : null}
      </section>
    </div>
  );
}

function SingleContext({ conversation, messages }: { conversation: ConversationSummary | null; messages: MockMessage[] }) {
  const agent = conversation?.lockedAgent;
  const pendingInteraction = messages.flatMap((message) => message.interactions ?? [])[0];
  const statusText = pendingInteraction
    ? pendingInteraction.kind === "approval"
      ? "等待审批"
      : "等待选择"
    : conversation?.status === "running"
      ? "运行中"
      : "待命";

  const allArtifacts = messages.flatMap((message) => message.artifacts ?? []);

  return (
    <div className="context-content">
      <section className="context-section">
        <div className="section-title">Agent 状态</div>
        <div className="status-card">
          <span className="context-agent-icon"><AgentIcon agent={agent?.slug ?? "claude-code"} size={24} /></span>
          <div>
            <strong>{agent?.name ?? "等待锁定 Agent"}</strong>
            <p>{agent ? `已锁定 · ${statusText}` : "首条消息发送后锁定"}</p>
          </div>
        </div>
      </section>
      <section className="context-section">
        <div className="section-title">工作区</div>
        <div className="status-card">
          <FileText size={16} />
          <div>
            <strong>{conversation?.workspacePath ? formatWorkspace(conversation.workspacePath) : "未选择"}</strong>
            <p>{conversation?.workspacePath ?? "创建单聊后自动绑定默认目录"}</p>
          </div>
        </div>
      </section>
      <section className="context-section">
        <div className="section-title">进度</div>
        <ul className="todo-list">
          <li className="done">会话已落库</li>
          <li className="done">消息历史可刷新恢复</li>
          <li className={conversation?.status === "running" ? undefined : "done"}>SSE 与运行状态已接入</li>
        </ul>
      </section>
      <section className="context-section">
        <div className="section-title">产出文件</div>
        <ArtifactFileList artifacts={allArtifacts} />
      </section>
    </div>
  );
}

function ArtifactFileList({ artifacts }: { artifacts: ConversationArtifact[] }) {
  if (artifacts.length === 0) {
    return (
      <ul className="file-list">
        <li>
          <FileText size={14} />
          暂无 Agent 产出文件
        </li>
      </ul>
    );
  }

  return (
    <ul className="file-list">
      {artifacts.map((artifact) => (
        <li key={artifact.id}>
          <FileText size={14} />
          <span title={artifact.path ?? undefined}>{artifact.title}</span>
        </li>
      ))}
    </ul>
  );
}

function TerminalView({ conversation }: { conversation: ConversationSummary | null }) {
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState(conversation ? "正在连接 Terminal..." : "请先打开一个单聊会话。");

  useEffect(() => {
    if (!conversation || !terminalRef.current) {
      setStatus("请先打开一个单聊会话。");
      return;
    }

    const currentConversation = conversation;
    let socket: WebSocket | null = null;
    let terminal: import("@xterm/xterm").Terminal | null = null;
    let fitAddon: import("@xterm/addon-fit").FitAddon | null = null;
    let disposed = false;

    async function connectTerminal() {
      setStatus("正在连接 Terminal...");

      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit")
      ]);
      const response = await fetch("/api/terminal/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: currentConversation.id })
      });
      const payload = (await response.json()) as { error?: string; url?: string };

      if (!response.ok || !payload.url) {
        throw new Error(payload.error ?? "Terminal 会话创建失败。");
      }

      if (disposed || !terminalRef.current) {
        return;
      }

      terminal = new Terminal({
        cursorBlink: true,
        fontFamily: "var(--font-mono)",
        fontSize: 12,
        convertEol: true,
        theme: {
          background: "#1f252b",
          foreground: "#d9e2ec",
          cursor: "#ffffff",
          selectionBackground: "#34515a"
        }
      });
      fitAddon = new FitAddon();
      terminal.loadAddon(fitAddon);
      terminal.open(terminalRef.current);
      fitAddon.fit();

      socket = new WebSocket(payload.url);
      socket.onopen = () => {
        setStatus(`已连接 · ${formatWorkspace(currentConversation.workspacePath)}`);
        fitAddon?.fit();
      };
      socket.onmessage = (event) => {
        terminal?.write(typeof event.data === "string" ? event.data : "");
      };
      socket.onclose = () => {
        setStatus("Terminal 已断开。");
      };
      socket.onerror = () => {
        setStatus("Terminal 连接失败。");
      };
      terminal.onData((data) => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(data);
        }
      });

      window.addEventListener("resize", fitTerminal);
    }

    function fitTerminal() {
      fitAddon?.fit();
    }

    connectTerminal().catch((error: unknown) => {
      setStatus(error instanceof Error ? error.message : "Terminal 连接失败。");
    });

    return () => {
      disposed = true;
      window.removeEventListener("resize", fitTerminal);
      socket?.close();
      terminal?.dispose();
    };
  }, [conversation]);

  return (
    <div className="context-content terminal-view">
      <div className="terminal-status">
        <TerminalSquare size={14} />
        <span>{status}</span>
      </div>
      <div className="terminal-xterm" ref={terminalRef} />
    </div>
  );
}

function formatWorkspace(workspacePath: string) {
  return workspacePath.split(/[\\/]/).filter(Boolean).pop() ?? workspacePath;
}

const taskLabels:Record<string,string>={internal:"过程记录",pending:"排队中",running:"执行中",done:"已回执",open:"待派发",blocked:"待前置完成",error:"失败",cancelled:"已取消",awaiting_interaction:"等你确认"};

function GroupContext({ roster, tasks }: { roster: RosterItem[]; tasks: GroupTask[] }) {
  return (
    <div className="context-content">
      <section className="context-section">
        <div className="section-title">群成员</div>
        <div className="agent-stack-card">
          {roster.map((member) => (
            <RosterAgentState key={member.id} member={member} />
          ))}

        </div>
      </section>
      <section className="context-section">
        <div className="section-title">任务进度{tasks.length>12?" · 最近 12 项":""}</div>
        {tasks.length === 0 ? (
          <p className="context-note">分工后可在这里查看进度</p>
        ) : (
          tasks.slice(0,12).map(task=>(
            <details className="orbit-progress" key={task.id}>
              <summary>
                <span>@{task.assigneeAlias}</span>
                <b data-state={task.status}>{taskLabels[task.status]??task.status}</b>
                <p>{task.description}</p>
              </summary>
              {task.error||task.summary||"等待回执"}
            </details>
          ))
        )}
      </section>
    </div>
  );
}

function RosterAgentState({ member }: { member: RosterItem }) {
  return (
    <div className="agent-state-row">
      <span className="context-agent-icon">
        <AgentAvatar
          kind={member.avatarKind}
          slug={member.slug}
          value={member.avatarValue}
          size={22}
        />
      </span>
      <div>
        <strong>{member.displayName}</strong>
        <p>{`@${member.alias} · ${statusLabel(member.status)}`}</p>
        {!member.isSystem && member.capabilities?.length ? (
          <div className="capability-tags">
            {member.capabilities.map((tag) => (
              <span className="capability-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function statusLabel(status: string) {
  switch (status) {
    case "running":
      return "运行中";
    case "idle":
      return "待命";
    case "active":
      return "已激活";
    case "unavailable":
      return "不可用";
    default:
      return status;
  }
}
