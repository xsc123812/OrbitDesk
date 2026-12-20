// Only public action categories cross the message stream. Never forward tool inputs.
export const activityLabels = {
  connecting: "已接单，正在连接 Codex",
  working: "正在处理任务",
  reading: "正在读取文件",
  searching: "正在搜索内容",
  editing: "正在修改文件",
  executing: "正在执行命令",
  browsing: "正在查询网页",
  tool: "正在调用工具",
  planning: "正在梳理任务",
  reviewing: "正在整理执行结果",
  readComplete: "已读取文件，正在整理结果",
  searchComplete: "已完成搜索，正在整理结果",
  commandFailed: "命令执行失败，正在检查结果",
  writing: "正在生成回复"
};

export type Activity = keyof typeof activityLabels;

export function activityLabel(message: {
  activity?: Activity;
  body: string;
  interactions?: { status: string; kind: string }[];
}) {
  const pending = message.interactions?.find(item => item.status === "pending");
  if (pending) return pending.kind === "approval" ? "等待你批准" : "等待你选择";
  return activityLabels[message.activity ?? (message.body.trim() ? "writing" : "working")];
}

export function commandActivity(item: Record<string, unknown>, completed: boolean): Activity {
  const actions = Array.isArray(item.commandActions) ? item.commandActions : [];
  const kind = actions[0]?.type;
  if (completed) {
    if (item.status === "failed" || (typeof item.exitCode === "number" && item.exitCode !== 0)) return "commandFailed";
    if (item.exitCode !== 0) return "reviewing";
  }
  if (actions.every(action => action?.type === kind)) {
    if (kind === "read") return completed ? "readComplete" : "reading";
    if (kind === "search") return completed ? "searchComplete" : "searching";
  }
  return completed ? "reviewing" : "executing";
}

export function toolActivity(kind: unknown): Activity {
  switch (kind) {
    case "read": case "Read": case "imageView": return "reading";
    case "search": case "Grep": case "Glob": return "searching";
    case "edit": case "Edit": case "Write": case "fileChange": return "editing";
    case "execute": case "Bash": case "commandExecution": return "executing";
    case "fetch": case "WebSearch": case "WebFetch": case "webSearch": return "browsing";
    default: return "tool";
  }
}
