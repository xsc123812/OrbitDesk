// A job may open one child. The parent resumes only after the child passes review.
type Job = {
  owner:string; task:string; parent?:number; reviewer?:string;
  result?:string; evidence?:string; feedback?:string;
};
export type Delegation = {
  lead:string; phase:"plan"|"work"|"review"|"report"; index:number; jobs:Job[];
};
export class WorkflowError extends Error {}

function candidates(flow:Delegation, members:string[]) {
  return members.filter(alias=>alias!==flow.lead && !flow.jobs.some(j=>j.owner===alias));
}

function capacity(flow:Delegation, remaining:number) {
  if(flow.phase==="plan") return Math.min(3,Math.floor((remaining-1)/2));
  // Reserve two calls per unfinished job (including the resumed parent) and a report.
  const required=2*flow.jobs.filter(j=>!j.evidence).length+1;
  const job=flow.jobs[flow.index];
  return job.parent===undefined && !job.feedback && !flow.jobs.some(j=>j.parent===flow.index)
    && remaining>=required+2 ? 1 : 0;
}

export function instructions(flow:Delegation, members:string[], remaining:number) {
  const job=flow.jobs[flow.index];
  const available=candidates(flow,members);
  const count=Math.min(available.length,capacity(flow,remaining));
  const delegate="仅从 "+available.map(a=>"@"+a).join("、")+" 中选择。每行严格写 DELEGATE @别名 具体任务及验收标准（限120字），不要编号或加代码块。";
  switch(flow.phase){
    case "plan": return "你是总负责人。按目标选择必要成员，分派 1 至 "+count+" 项互不重复的工作，每人一项。"+delegate+"只输出分工行。";
    case "work": return [
      "完成分配给你的任务，并提供可复核的结果、依据和局限。末行单写 RESULT。正文最多 3000 个 Unicode 码点（不含末行标记）。",
      count ? "如确有需要，可以先委派一项辅助任务。此时只输出一行。"+delegate : "不得再委派。",
      "任务、返工意见及已验收的辅助成果："+JSON.stringify({job,children:flow.jobs.filter(j=>j.parent===flow.index)})
    ].join("\n");
    case "review": return [
      "你负责独立验收。只读检查，按标准重算、比对原始资料或运行安全的检查。不得仅凭自述通过。",
      "写出核验方法、观察结果和理由，末行单写 PASS 或 REVISE（列出返工要求）。无法核实则 PAUSE。正文限 1200 个 Unicode 码点（不含末行标记）。",
      "待核验任务："+JSON.stringify(job)
    ].join("\n");
    case "report": return [
      "你是最上层负责人。对照用户目标检查覆盖情况，缺项或冲突时 PAUSE。",
      "仅依据已验收内容向用户提交一份最终报告，列出结论、验证依据、局限及用户需要处理的事项。末行单写 FINAL。",
      "验收记录："+JSON.stringify(flow.jobs.map(({feedback,...accepted})=>accepted))
    ].join("\n");
  }
}

export type Outcome =
  | {owner:string; task:string; note:string}
  | {report:string}
  | {stop:string; limit?:boolean};

export function advanceDelegation(flow:Delegation, members:string[], output:string, remaining:number):Outcome {
  const lines=output.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const marker=lines.at(-1);
  const body=lines.slice(0,-1).join("\n").trim();
  const job=flow.jobs[flow.index];
  const work=(index:number)=>{
    flow.phase="work";
    flow.index=index;
    const next=flow.jobs[index];
    const label=next.feedback?"返工":next.parent===undefined?"执行":"协助";
    return {owner:next.owner,task:label+" · "+next.task,note:"@"+next.owner+" "+label};
  };
  if(marker==="PAUSE") return {stop:"需要你处理，请展开最后一条过程记录。"};
  if(lines.slice(0,-1).some(l=>/^(PASS|PAUSE|REVISE|FINAL|RESULT)$/.test(l))) return {stop:"回执指令冲突，未交付。"};
  if(flow.phase==="report"){
    if(marker!=="FINAL" || !body || !flow.jobs.length || flow.jobs.some(j=>!j.evidence || !j.result || !j.reviewer || j.reviewer===j.owner))
      return {stop:"汇报未确认，未交付。"};
    return {report:body};
  }
  if(!remaining) return {stop:"已到调用上限，未完成验收。",limit:true};
  if(flow.phase==="plan" || (flow.phase==="work" && lines[0]?.startsWith("DELEGATE "))){
    const planning=flow.phase==="plan";
    if(!lines.length || lines.length>capacity(flow,remaining)) return {stop:"分工超出层级或预算，未交付。"};
    const first=flow.jobs.length;
    for(const line of lines){
      const match=/^DELEGATE @([a-z0-9_-]+) (.{1,120})$/u.exec(line);
      if(!match || !match[2].trim() || !candidates(flow,members).includes(match[1]) ||
        flow.jobs.some(j=>j.task===match[2].trim())) throw new WorkflowError("无效分工、重复任务或成员不可用。");
      flow.jobs.push({owner:match[1],task:match[2].trim(),parent:planning?undefined:flow.index});
    }
    return work(first);
  }
  if(!body || lines.slice(0,-1).some(l=>/^DELEGATE\b/.test(l)))
    return {stop:"缺少实质回执或指令冲突，未交付。"};
  if(flow.phase==="work"){
    if(marker!=="RESULT" || Array.from(body).length>3000) return {stop:"执行回执格式错误或过长，未交付。"};
    job.result=body;
    job.reviewer=members.find(a=>a!==job.owner && a!==flow.lead && !flow.jobs.some(j=>j.owner===a))
      ??flow.lead;
    flow.phase="review";
    return {owner:job.reviewer,task:"验收 · "+job.task,note:"@"+job.reviewer+" 验收 @"+job.owner};
  }
  if(Array.from(body).length>1200 || !["PASS","REVISE"].includes(marker??"")) return {stop:"验收结论不明确，未交付。"};
  if(marker==="REVISE"){
    if(job.feedback) return {stop:"返工后仍未通过验收，请人工处理。"};
    if(remaining<2*flow.jobs.filter(j=>!j.evidence).length+1) return {stop:"剩余调用不足以返工并复核，未交付。",limit:true};
    job.feedback=body;
    return work(flow.index);
  }
  job.evidence=body;
  if(job.parent!==undefined) return work(job.parent);
  const next=flow.jobs.findIndex(j=>!j.evidence);
  if(next>=0) return work(next);
  flow.phase="report";
  return {owner:flow.lead,task:"负责人汇报",note:"@"+flow.lead+" 汇总已验收成果"};
}
