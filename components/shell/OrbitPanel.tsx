"use client";

import { useEffect, useState } from "react";
import type { AvailableAgentSummary } from "@/lib/agents/types";
import type { RosterItem } from "@/lib/conversations/types";
import { ListChecks, Plus, X } from "lucide-react";

type Flow={lead:string;phase:string;jobs:{owner:string;task:string;parent?:number;reviewer?:string;evidence?:string;feedback?:string}[]};
type Team={flow?:Flow;id:string;owner:string;turn:number;limit:number;status:string;note:string;receipt:string};
type Card = {
  id:string; owner:string; title:string; status:string; receipt:string|null;
  blocked:string[]; result:string|null; dependencies:string[];
};
const labels:Record<string,string> = {open:"待派发",pending:"排队中",running:"执行中",done:"已回执",error:"失败",cancelled:"已取消"};
const templates = ["梳理需求，列出验收条件与待确认项","根据前置回执制定实施方案，注明影响文件","复核前置结果，列出证据、风险和缺失测试"];

export function OrbitPanel({group,members,agents,busy,send,refresh}:{
  group:string|null; members:RosterItem[]; agents:AvailableAgentSummary[]; busy:boolean;
  send:(text:string)=>Promise<boolean>; refresh:()=>void;
}) {
  const [expanded,setExpanded]=useState(true);
  const [picks,setPicks]=useState<string[]>([]);
  const [cards,setCards]=useState<Card[]>([]);
  const [title,setTitle]=useState("");
  const [owner,setOwner]=useState("");
  const [deps,setDeps]=useState<string[]>([]);
  const [waiting,setWaiting]=useState(false);
  const [error,setError]=useState("");
  const [team,setTeam]=useState<Team|null>(null);
  const [limit,setLimit]=useState(8);
  const active=team?.status==="running";
  const ready=Boolean(group && members.length);
  const running=active || cards.some(c=>["pending","running"].includes(c.status));
  useEffect(()=>{
    if(!group) return;
    let cancelled=false;
    async function load(){
      try{
        const res=await fetch("/api/board?group="+encodeURIComponent(group!),{cache:"no-store"});
        if(!res.ok) throw Error();
        const next=await res.json() as Card[];
        const state=await fetch("/api/team?group="+encodeURIComponent(group!),{cache:"no-store"});
        if(!state.ok) throw Error();
        const updated=await state.json() as Team|null;
        if(!cancelled){
          setCards(next);
          if(team?.receipt!==updated?.receipt || team?.status!==updated?.status) refresh();
          setTeam(updated);
        }
      }catch{if(!cancelled) setError("无法读取任务，请检查本地服务。")}
    }
    if(!waiting) void load();
    const timer=running && !waiting ? setInterval(load,2000):undefined;
    return ()=>{cancelled=true;clearInterval(timer)};
  },[group,running,waiting,team?.receipt,team?.status]);

  async function collaborate(action:"start"|"stop",mode:"delegate"|"relay"="relay"){
    setWaiting(true);
    setError("");
    try {
      const res=await fetch("/api/team",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,mode,group,id:team?.id,goal:title,limit,owner:owner||members[0]?.alias})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error);
      setTeam(data);
      if(action==="start") setTitle("");
      refresh();
    }catch(e){setError(e instanceof Error?e.message:"协作请求失败")}
    finally{setWaiting(false)}
  }

  async function change(action:string,id?:string){
    setWaiting(true);
    setError("");
    try{
      const res=await fetch("/api/board",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,id,group,title,owner:owner||members[0]?.alias,dependencies:deps})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error);
      setCards(data);
      if(action==="add"){setTitle("");setDeps([])}
      if(action==="remove") setDeps(d=>d.filter(x=>x!==id));
      if(action==="dispatch") refresh();
    } catch(e){setError(e instanceof Error?e.message:"提交失败")}
    finally{setWaiting(false)}
  }
  return <section className="orbit">
    <button className="orbit-top" onClick={()=>setExpanded(!expanded)} aria-expanded={expanded}>
      <ListChecks size={18}/>{ready?"群任务":"组建团队"}
      <small>{ready?cards.filter(c=>c.status==="done").length+" / "+cards.length+" 已回执":"先选择工作区 · 建群不调用模型"}</small>
      <span>{expanded?"收起":"展开"}</span>
    </button>
    {expanded && (!ready ? <>
      <div className="orbit-line">{agents.filter(a=>!["agent-creator","skill-creator"].includes(a.slug)).map(a=><button key={a.id} onClick={()=>setPicks([...picks,a.slug])}>
        <Plus size={13}/>{a.name}</button>)}</div>
      <div className="orbit-line">
        {picks.map((p,i)=><button key={i} onClick={()=>setPicks(picks.filter((_,j)=>i!==j))}>@{p}<X size={12}/></button>)}
        {!picks.length && <small>选择至少两位成员，可重复添加同一个 AI。</small>}
        <button className="accent" disabled={waiting||busy||picks.length<2} onClick={async()=>{
          setWaiting(true);
          try {await send("/room "+picks.map(p=>"@"+p).join(" "))} finally{setWaiting(false)}
        }}>只建群</button>
      </div>
    </> : <>
      <form className="orbit-line" onSubmit={e=>{e.preventDefault();void change("add")}}>
        <select aria-label="负责人" value={owner||members[0]?.alias} onChange={e=>setOwner(e.target.value)}>
          {members.map(m=><option key={m.id} value={m.alias}>@{m.alias}</option>)}
        </select>
        <input aria-label="任务" maxLength={120} value={title} onChange={e=>setTitle(e.target.value)} placeholder="输入目标和验收要求"/>
        <button className="accent" disabled={waiting||!title.trim()}>加入清单</button>
      </form>
      <div className="orbit-line orbit-team">
        {active ? <button className="stop-team" disabled={waiting} onClick={()=>collaborate("stop")}>停止协作</button> : <>
          <select aria-label="协作轮次上限" value={limit} onChange={e=>setLimit(Number(e.target.value))}>
            {[2,3,4,5,6,7,8,10,12,16].map(n=><option key={n} value={n}>最多 {n} 轮</option>)}
          </select>
          <button className="accent" disabled={waiting||running||busy||!title.trim()||!!deps.length||limit<4}
            onClick={()=>collaborate("start","delegate")}>分工验收</button>
          <button disabled={waiting||running||busy||!title.trim()||!!deps.length||limit>8}
            onClick={()=>collaborate("start")}>自主协作</button>
        </>}
        {team && <strong role="status">{team.turn}/{team.limit} · {team.note}</strong>}
        {!active && <small>{deps.length?"前置任务用于手动清单，请取消勾选后启动协作":"分工验收需 4–16 轮，负责人拆分、成员执行、交叉复核、负责人汇报。自主协作按顺序交接，最多 8 轮。每轮都可能消耗模型额度。"}</small>}
      </div>
      {team?.flow && <div className="orbit-flow">
        <strong>负责人 @{team.flow.lead} · {team.flow.jobs.filter(j=>j.evidence).length}/{team.flow.jobs.length} 项通过复核</strong>
        {team.flow.jobs.map((job,i)=><details key={i}>
          <summary>{job.parent!==undefined?"↳ 协助 @"+team.flow!.jobs[job.parent].owner+" · ":""}@{job.owner} · {job.task}
            <b>{job.evidence?"✓ @"+job.reviewer+" 已通过":!active?"未通过":job.feedback?"返工复核":job.reviewer?"等待 @"+job.reviewer+" 复核":"待验收"}</b>
          </summary>
          {job.feedback && <div>返工意见 · {job.feedback}</div>}
          {job.evidence || "暂无通过记录"}
        </details>)}
      </div>}
      <div className="orbit-line">{templates.map((t,i)=><button key={t} title={t} onClick={()=>setTitle(t)}>{["需求分析","实施方案","交叉复核"][i]}</button>)}
      {cards.length>0 && <small>勾选下方任务作为前置条件</small>}</div>
      {cards.map((c,i)=><div className="orbit-task" key={c.id}>
        <label><input type="checkbox" checked={deps.includes(c.id)} onChange={e=>setDeps(e.target.checked?[...deps,c.id]:deps.filter(d=>d!==c.id))}/>
          <b>#{i+1} · @{c.owner}</b> {c.title}</label>
        <small>{c.blocked.length?"等待 "+c.blocked.map(d=>"#"+(cards.findIndex(x=>x.id===d)+1)).join(" "):labels[c.status]}</small>
        {!c.receipt?.startsWith("orbit-step-") && ["open","error","cancelled"].includes(c.status) && <button disabled={waiting||busy||running||!!c.blocked.length} onClick={()=>change("dispatch",c.id)}>{c.status==="open"?"派发":"重试"}</button>}
        <button aria-label={"移除任务 "+c.title} disabled={active||waiting||["pending","running"].includes(c.status)} onClick={()=>change("remove",c.id)}><X size={14}/></button>
        {c.result && <details><summary>回执摘录</summary>{c.result}</details>}
      </div>)}
      {error && <p role="alert">{error}</p>}
    </>)}
  </section>
}
