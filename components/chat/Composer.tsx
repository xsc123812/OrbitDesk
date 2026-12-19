"use client";

import { ArrowUp, FileUp, FolderGit2, ImagePlus, Loader2, Square, X } from "lucide-react";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { groupMentions } from "@/lib/agents/mention";
import { SlashCommandPanel } from "@/components/chat/SlashCommandPanel";
import type { AttachmentReference } from "@/lib/conversations/types";
import type { SkillSummary } from "@/lib/skills/types";

const builtinSkills: SkillSummary[] = [
  {
    id: "skill_agent_creator",
    slug: "agent-creator",
    name: "Agent Creator",
    description: "Create a custom Agent through a guided conversation.",
    kind: "built-in",
    version: 1
  },
  {
    id: "skill_skill_creator",
    slug: "skill-creator",
    name: "Skill Creator",
    description: "Create a reusable slash-command Skill.",
    kind: "built-in",
    version: 1
  }
];

type ComposerProps = {
  disabled: boolean;
  error: string | null;
  isGroup: boolean;
  isNewConversation: boolean;
  isRunning: boolean;
  rosterAliases?: string[];
  workspacePath?: string;
  onSend: (content: string, attachments?: AttachmentReference[], skillSlug?: string) => Promise<boolean>;
  onStop: () => Promise<void>;
  onWorkspaceSelect?: () => Promise<void>;
};

export function Composer({
  disabled,
  error,
  isGroup,
  isNewConversation,
  isRunning,
  rosterAliases,
  workspacePath,
  onSend,
  onStop,
  onWorkspaceSelect
}: ComposerProps) {
  const [content, setContent] = useState("");
  const [attachments, setAttachments] = useState<AttachmentReference[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillSummary[]>(builtinSkills);
  const [activeSkillIndex, setActiveSkillIndex] = useState(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isSelectingWorkspace, setIsSelectingWorkspace] = useState(false);
  const contentRef = useRef(content);
  const attachmentsRef = useRef(attachments);
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret,setCaret]=useState(0);
  const [picked,setPicked]=useState(0);
  const [dismissed,setDismissed]=useState(false);
  const [composing,setComposing]=useState(false);
  const people=isGroup ? rosterAliases??[] : [];
  const selected=groupMentions(content,people);
  const token=content.slice(0,caret).match(/(?<![a-zA-Z0-9_.+%-])[@＠]([a-zA-Z0-9_-]*)$/);
  const query=token?.[1].toLowerCase();
  const prefix=people.filter(a=>query!==undefined && (a.toLowerCase().startsWith(query) ||
    (a==="deepseek" && "dsh".startsWith(query))));
  const options=prefix.length ? prefix : people.filter(a=>query && a.toLowerCase().includes(query));
  const menu=!!token && options.length>0 && !dismissed && !composing &&
    !(options.length===1 && options[0]===query);
  const index=picked%Math.max(1,options.length);
  useEffect(()=>{
    if(menu) document.getElementById("orbit-option-"+index)?.scrollIntoView({block:"nearest"});
  },[menu,index]);

  function insertMember(alias:string){
    const el=input.current;
    if(!el) return;
    const start=menu ? caret-token![0].length : el.selectionStart;
    const end=menu ? caret+(content.slice(caret).match(/^[a-z0-9_-]*/i)?.[0].length??0) : el.selectionEnd;
    const before=content.slice(0,start);
    const after=content.slice(end);
    const left=before+(before && !/\s$/.test(before)?" ":"")+"@"+alias+" ";
    const value=left+after.replace(/^ /,"");
    contentRef.current=value;
    setContent(value);
    setValidationError(null);
    setCaret(left.length);
    setDismissed(true);
    requestAnimationFrame(()=>{el.focus();el.setSelectionRange(left.length,left.length)});
  }
  const displayWorkspace = workspacePath ?? "未选择";
  const placeholder = isGroup
    ? isNewConversation
      ? "@claude-code @codex 帮我并行做设置页 UI 和接口校验"
      : "点击成员点名，或输入 @ 搜索群成员"
    : isNewConversation
      ? "@claude-code 帮我 review 当前分支改动"
      : "继续补测试、帮我 review 这段代码，或整理当前产物到工作区";
  const slashQuery = getSlashQuery(content);
  const matchingSkills = useMemo(() => {
    if (isGroup || slashQuery === null) {
      return [];
    }

    return skills.filter((skill) => skill.slug.includes(slashQuery.toLowerCase()));
  }, [content, isGroup, skills, slashQuery]);
  const showSlashPanel = !isGroup && slashQuery !== null && matchingSkills.length > 0;

  useEffect(() => {
    if (isGroup || slashQuery === null) {
      return;
    }

    let cancelled = false;

    async function loadSkills() {
      const response = await fetch("/api/skills");
      const payload = (await response.json()) as { skills?: SkillSummary[] };

      if (!cancelled && response.ok) {
        setSkills(payload.skills ?? []);
      }
    }

    void loadSkills();
    return () => {
      cancelled = true;
    };
  }, [isGroup, slashQuery]);

  useEffect(() => {
    setActiveSkillIndex(0);
  }, [slashQuery]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();

    if (disabled) {
      return;
    }

    if (isRunning) {
      await onStop();
      return;
    }

    if (isSending) {
      return;
    }

    if (!content.trim() && attachments.length === 0) {
      return;
    }

    setValidationError(null);

    if (isGroup && !isNewConversation && rosterAliases && rosterAliases.length > 0) {
      const mentions = groupMentions(content,rosterAliases);
      const normalizedRosterAliases = rosterAliases.map((alias) => alias.toLowerCase());
      const unknown = mentions.filter((m) => !normalizedRosterAliases.includes(m));
      if (unknown.length > 0) {
        setValidationError(`@${unknown[0]} 不在当前群聊中。可用 alias：${normalizedRosterAliases.map((alias) => `@${alias}`).join("、")}`);
        return;
      }
    }

    const originalContent = content;
    const selectedSkill = !isGroup ? parseKnownSkillCommand(content, skills) : null;
    const sentContent = selectedSkill ? selectedSkill.input : content;
    const sentSkillSlug = selectedSkill?.slug;
    const sentAttachments = attachments;
    setIsSending(true);
    contentRef.current = "";
    attachmentsRef.current = [];
    setContent("");
    setAttachments([]);

    try {
      const sent = await onSend(sentContent, sentAttachments, sentSkillSlug);

      if (!sent && contentRef.current === "" && attachmentsRef.current.length === 0) {
        contentRef.current = originalContent;
        attachmentsRef.current = sentAttachments;
        setContent(originalContent);
        setAttachments(sentAttachments);
      }
    } finally {
      setIsSending(false);
    }
  }

  async function handleWorkspaceClick() {
    if (!onWorkspaceSelect || disabled || isSelectingWorkspace) {
      return;
    }

    setIsSelectingWorkspace(true);
    try {
      await onWorkspaceSelect();
    } finally {
      setIsSelectingWorkspace(false);
    }
  }

  async function selectAttachments(imageOnly = false) {
    setAttachmentError(null);

    try {
      const response = await fetch("/api/attachments/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageOnly })
      });
      const payload = (await response.json()) as {
        attachments?: AttachmentReference[];
        cancelled?: boolean;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "选择附件失败。");
      }

      if (payload.cancelled || !payload.attachments?.length) {
        return;
      }

      const nextAttachments = payload.attachments
        .filter((attachment) => !imageOnly || attachment.mimeType.startsWith("image/"))
        .map((attachment) =>
          isExternalPath(attachment.path, workspacePath)
            ? { ...attachment, allowExternal: confirmExternalAttachment(attachment.path) }
            : attachment
        )
        .filter((attachment) => !isExternalPath(attachment.path, workspacePath) || attachment.allowExternal);

      setAttachments((current) => {
        const updated = [...current, ...nextAttachments].slice(0, 8);
        attachmentsRef.current = updated;
        return updated;
      });
    } catch (selectError) {
      setAttachmentError(selectError instanceof Error ? selectError.message : "选择附件失败。");
    }
  }

  function removeAttachment(index: number) {
    setAttachments((current) => {
      const updated = current.filter((_, currentIndex) => currentIndex !== index);
      attachmentsRef.current = updated;
      return updated;
    });
  }

  return (
    <div className={disabled ? "composer-wrap disabled" : "composer-wrap"}>
      <div className="composer-status">
        <span>
          {isSending
            ? "正在发送..."
            : validationError ?? attachmentError ?? error ?? "Ctrl / ⌘ + Enter 发送"}
        </span>
      </div>
      <form className="composer-shell" onSubmit={handleSubmit}>
        {showSlashPanel ? (
          <SlashCommandPanel
            activeIndex={Math.min(activeSkillIndex, matchingSkills.length - 1)}
            skills={matchingSkills}
            onSelect={selectSkill}
          />
        ) : null}
        {attachments.length > 0 ? (
          <div className="attachment-preview-list">
            {attachments.map((attachment, index) => (
              <span className="attachment-preview" key={`${attachment.path}-${attachment.size}-${index}`}>
                <span>{attachment.fileName}</span>
                <small>{formatBytes(attachment.size)}</small>
                <button aria-label={`移除 ${attachment.fileName}`} onClick={() => removeAttachment(index)} type="button">
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {people.length>0 && <div className="quick-mentions" aria-label="快捷点名">
          {people.map(alias=><button type="button" key={alias} disabled={disabled}
            title={"插入 @"+alias} className={selected.includes(alias)?"mentioned":""}
            onMouseDown={e=>e.preventDefault()} onClick={()=>insertMember(alias)}>@{alias}</button>)}
        </div>}
        {menu && <div id="orbit-mentions" role="listbox" aria-label="群成员" className="mention-menu">
          {options.map((alias,i)=><button type="button" role="option" key={alias}
            id={"orbit-option-"+i} aria-selected={i===index} tabIndex={-1}
            onMouseDown={e=>e.preventDefault()} onClick={()=>insertMember(alias)}>
            @{alias}{i===index && <small>Enter / Tab 选中</small>}</button>)}
        </div>}
        <textarea
          ref={input}
          aria-label="聊天消息"
          aria-autocomplete={isGroup?"list":undefined}
          aria-controls={menu?"orbit-mentions":undefined}
          aria-activedescendant={menu?"orbit-option-"+index:undefined}
          onCompositionStart={()=>setComposing(true)}
          onCompositionEnd={()=>setComposing(false)}
          onBlur={()=>setDismissed(true)}
          onSelect={e=>setCaret(e.currentTarget.selectionStart)}
          disabled={disabled}
          onChange={(event) => {
            contentRef.current = event.target.value;
            setContent(event.target.value);
            setCaret(event.target.selectionStart);
            setDismissed(false);
            setPicked(0);
            if (validationError) {
              setValidationError(null);
            }
          }}
          onKeyDown={(event) => {
            if(composing || event.nativeEvent.isComposing || event.keyCode===229) return;
            if(menu && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey){
              if(event.key==="ArrowDown" || event.key==="ArrowUp"){
                event.preventDefault();
                setPicked((index+(event.key==="ArrowDown"?1:-1)+options.length)%options.length);
                return;
              }
              if(event.key==="Escape"){event.preventDefault();setDismissed(true);return}
              if(event.key==="Enter" || event.key==="Tab"){event.preventDefault();insertMember(options[index]);return}
            }
            if (showSlashPanel) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveSkillIndex((index) => (index + 1) % matchingSkills.length);
                return;
              }

              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveSkillIndex((index) => (index - 1 + matchingSkills.length) % matchingSkills.length);
                return;
              }

              if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
                event.preventDefault();
                selectSkill(matchingSkills[Math.min(activeSkillIndex, matchingSkills.length - 1)]);
                return;
              }

              if (event.key === "Escape") {
                event.preventDefault();
                setContent("");
                contentRef.current = "";
                return;
              }
            }

            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={placeholder}
          rows={3}
          value={content}
        />
        <div className="composer-toolbar">
          <button
            aria-label="选择图片路径"
            className={disabled ? "tool-button disabled" : "tool-button"}
            disabled={disabled}
            onClick={() => selectAttachments(true)}
            type="button"
          >
            <ImagePlus size={17} />
          </button>
          <button
            aria-label="选择附件路径"
            className={disabled ? "tool-button disabled" : "tool-button"}
            disabled={disabled}
            onClick={() => selectAttachments()}
            type="button"
          >
            <FileUp size={17} />
          </button>
          <button
            className="workspace-pill"
            disabled={disabled || !onWorkspaceSelect || isSelectingWorkspace}
            onClick={handleWorkspaceClick}
            type="button"
          >
            {isSelectingWorkspace ? <Loader2 size={16} className="spin" /> : <FolderGit2 size={16} />}
            <span>
              <small>当前工作区</small>
              <strong>{isSelectingWorkspace ? "正在打开…" : displayWorkspace}</strong>
            </span>
          </button>
          <button
            aria-label={isRunning ? "停止生成" : "发送消息"}
            className={isRunning ? "send-button stop" : "send-button"}
            disabled={disabled || isSending || (!isRunning && !content.trim() && attachments.length === 0)}
            type="submit"
          >
            {isRunning ? <Square size={15} /> : <ArrowUp size={17} />}
          </button>
        </div>
      </form>
    </div>
  );

  function selectSkill(skill: SkillSummary) {
    const rest = content.replace(/^\/[^\s]*\s*/, "");
    const nextContent = `/${skill.slug}${rest ? ` ${rest}` : " "}`;
    contentRef.current = nextContent;
    setContent(nextContent);
    setActiveSkillIndex(0);
  }
}

function getSlashQuery(text: string) {
  const match = text.match(/^\/([a-zA-Z0-9_-]*)$/);
  return match ? match[1] : null;
}

function parseKnownSkillCommand(text: string, skills: SkillSummary[]) {
  const match = text.trimStart().match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);

  if (!match) {
    return null;
  }

  const slug = match[1];

  if (!skills.some((skill) => skill.slug === slug)) {
    return null;
  }

  return {
    slug,
    input: match[2]?.trim() ?? ""
  };
}

function formatBytes(size: number) {
  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function isExternalPath(filePath: string, workspacePath?: string) {
  if (!workspacePath) {
    return true;
  }

  const normalizedWorkspace = normalizePath(workspacePath);
  const normalizedFile = normalizePath(filePath);
  return normalizedFile !== normalizedWorkspace && !normalizedFile.startsWith(`${normalizedWorkspace}/`);
}

function normalizePath(filePath: string) {
  return filePath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function confirmExternalAttachment(filePath: string) {
  return window.confirm(`该附件不在当前工作区内，是否仍要作为上下文提供给 Agent？\n\n${filePath}`);
}
