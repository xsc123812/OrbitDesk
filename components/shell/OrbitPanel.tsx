"use client";

import { useEffect, useRef, useState } from "react";
import type { AvailableAgentSummary } from "@/lib/agents/types";
import {AgentAvatar} from "@/components/agents/AgentAvatar";
import type { GroupTask, RosterItem } from "@/lib/conversations/types";
import { ListChecks, Plus, X, FolderOpen, Check, ChevronUp, ChevronDown, ArrowRight, Network, UserRound, Repeat2 } from "lucide-react";

const modes=[
  {id:"delegate",name:"分工验收",icon:Network,tip:"负责人拆分任务，成员执行并交叉复核，最后由负责人汇报。按轮调用模型。"},
  {id:"manual",name:"手动指派",icon:UserRound,tip:"直接交给一位成员，或加入清单稍后派发。"},
  {id:"relay",name:"自主接力",icon:Repeat2,tip:"成员依次交接，由最后一位成员总结。按轮调用模型。"}
] as const;
type Flow={lead:string;phase:string;jobs:{owner:string;task:string;parent?:number;reviewer?:string;evidence?:string;feedback?:string}[]};
type Team={flow?:Flow;id:string;owner:string;turn:number;limit:number;status:string;note:string;receipt:string};
type Card = {
  id:string; owner:string; title:string; status:string; receipt:string|null;
  blocked:string[]; result:string|null; dependencies:string[];
};
const labels:Record<string,string> = {internal:"过程记录",open:"待派发",pending:"排队中",running:"执行中",done:"已回执",error:"失败",cancelled:"已取消"};
const templates = ["梳理需求，列出验收条件与待确认项","根据前置回执制定实施方案，注明影响文件","复核前置结果，列出证据、风险和缺失测试"];

export function OrbitPanel({group,members,agents,busy,send,refresh,workspace,chooseWorkspace,onTasks}:{
  workspace?:string; chooseWorkspace:()=>Promise<void>; onTasks:(state:{group:string;tasks:GroupTask[]})=>void;
  group:string|null; members:RosterItem[]; agents:AvailableAgentSummary[]; busy:boolean;
  send:(text:string)=>Promise<boolean>; refresh:()=>void;
}) {
  const input=useRef<HTMLInputElement>(null);
  const [mode,setMode]=useState<typeof modes[number]["id"]>("delegate");
  const [history,setHistory]=useState(false);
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
  const focusAfterSubmit=useRef(false);
  useEffect(()=>{
    if(!waiting && focusAfterSubmit.current){input.current?.focus();focusAfterSubmit.current=false}
  },[waiting]);
  useEffect(()=>{
    if(group) onTasks({group,tasks:cards.map(c=>({
      id:c.id,assigneeAlias:c.owner,role:"board",description:c.title,
      status:c.blocked.length?"blocked":c.status,summary:c.result??undefined
    })).reverse()});
  },[cards,group,onTasks]);
  const active=team?.status==="running";
  const ready=Boolean(group && members.length);
  const running=active || cards.some(c=>["pending","running"].includes(c.status));
  useEffect(()=>{
    if(!group) return;
    let cancelled=false;
    let loading=false;
    async function load(){
      if(loading) return;
      loading=true;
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
      finally{loading=false}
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
        body:JSON.stringify({action,mode,group,id:team?.id,goal:title,limit,owner:selected})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error);
      setTeam(data);
      if(action==="start"){setTitle("");setHistory(false)}
      refresh();
    }catch(e){setError(e instanceof Error?e.message:"协作请求失败")}
    finally{setWaiting(false)}
  }

  async function change(action:string,id?:string){
    setWaiting(true);
    setError("");
    try{
      const res=await fetch("/api/board",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,id,group,title,owner:selected,dependencies:deps})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error);
      setCards(data);
      if(action==="add"||action==="assign"){setTitle("");setDeps([]);setHistory(action==="add");focusAfterSubmit.current=true}
      if(action==="remove") setDeps(d=>d.filter(x=>x!==id));
      if(action==="dispatch"||action==="assign") refresh();
    } catch(e){setError(e instanceof Error?e.message:"提交失败")}
    finally{setWaiting(false)}
  }
  const available=agents.filter(a=>!["agent-creator","skill-creator"].includes(a.slug));
  const choices=members.filter(m=>m.status!=="unavailable" && !["agent-creator","skill-creator"].includes(m.slug));
  const selected=choices.find(m=>m.alias===owner)?.alias ?? choices[0]?.alias;
  const manual=mode==="manual";
  const locked=busy||waiting||running;
  const blocked=deps.some(id=>cards.find(c=>c.id===id)?.status!=="done");
  const disabled=locked||!title.trim()||!selected||(manual?blocked:choices.length<2);
  const flow=team?.flow;
  const done=flow?.jobs.filter(j=>j.evidence).length??0;
  const actionLabel=manual?"直接派发":mode==="delegate"?"开始分工":"开始接力";
  function submit(){
    if(!disabled) void (manual?change("assign"):collaborate("start",mode));
  }
  return <section className={"orbit"+(ready?"":" setup")} aria-label={ready?"群任务":"组建团队"}>
    {!ready ? <>
      <div className="orbit-row"><strong>组建团队</strong><small>至少选两位，可重复添加</small></div>
      <div className="orbit-row">{available.map(a=><button key={a.id} aria-label={a.name} onClick={()=>setPicks([...picks,a.slug])}>
        <AgentAvatar kind={a.avatarKind} value={a.avatarValue} slug={a.slug} size={18}/>{a.name}<Plus size={13}/></button>)}</div>
      <div className="orbit-row">
        {picks.map((p,i)=><button className="picked" key={i} aria-label={"移除 "+p} onClick={()=>setPicks(picks.filter((_,j)=>i!==j))}>@{p}<X size={12}/></button>)}
        {!picks.length && ["codex","deepseek"].every(slug=>available.some(a=>a.slug===slug)) &&
          <button className="link" onClick={()=>setPicks(["codex","deepseek"])}>选用 Codex + DeepSeek</button>}
      </div>
      <div className="orbit-row">
        <button className="folder" title={workspace||"选择可信的项目目录"} onClick={chooseWorkspace}><FolderOpen size={15}/>{workspace?.split(/[\\/]/).filter(Boolean).pop()||"选择工作区"}</button>
        <small>建群不调用模型</small>
        <button className="accent push" disabled={waiting||busy||picks.length<2||!workspace} onClick={async()=>{
          setWaiting(true);
          try {await send("/room "+picks.map(p=>"@"+p).join(" "))} finally{setWaiting(false)}
        }}>只建群</button>
      </div>
    </> : <>
      <div className="orbit-row">
        {active ? <strong role="status">{team.turn}/{team.limit} · {team.note}</strong> :
          <div className="orbit-modes" role="group" aria-label="分工方式">
            {modes.map(m=><button key={m.id} aria-pressed={mode===m.id} disabled={waiting} title={m.tip}
              onClick={()=>{setMode(m.id);input.current?.focus();setError("");setLimit(n=>m.id==="relay"?Math.min(n,8):Math.max(n,4));setHistory(false)}}>
              <m.icon size={14}/>{m.name}</button>)}
          </div>}
        {active && <button className="stop-team" disabled={waiting} onClick={()=>collaborate("stop")}>停止协作</button>}
        <div className="orbit-row push">
          {!!cards.length && <button className="link" aria-expanded={history} onClick={()=>{setHistory(!expanded||!history);setExpanded(true)}}><ListChecks size={15}/>清单 {cards.length}{manual&&deps.length?" · 已选 "+deps.length:""}</button>}
          <button className="link" aria-expanded={expanded} aria-label={expanded?"收起任务栏":"展开任务栏"} onClick={()=>setExpanded(!expanded)}>{expanded?<ChevronUp size={16}/>:<ChevronDown size={16}/>}</button>
        </div>
      </div>
      {expanded && <>
        {!active && <fieldset disabled={waiting}>
          <div className="orbit-row">
            <small>{manual?"执行人":"负责人"}</small>
            {choices.map(m=><button key={m.id} className="member" aria-pressed={m.alias===selected} onClick={()=>{setOwner(m.alias);input.current?.focus()}}>
              <AgentAvatar kind={m.avatarKind} slug={m.slug} value={m.avatarValue} size={16}/>@{m.alias}{selected===m.alias&&<Check size={13}/>}
            </button>)}
            {!manual && <select aria-label="协作轮次上限" className="push" value={limit} onChange={e=>setLimit(Number(e.target.value))}>
              {(mode==="delegate"?[4,5,6,7,8,10,12,16]:[2,3,4,5,6,7,8]).map(n=><option key={n} value={n}>最多 {n} 轮</option>)}
            </select>}
          </div>
          <div className="orbit-row">
            <div className="orbit-input">
              <input ref={input} aria-label="任务" value={title} onChange={e=>setTitle(Array.from(e.target.value).slice(0,120).join(""))}
                onKeyDown={e=>{if(e.key==="Enter" && (e.ctrlKey||e.metaKey) && !e.nativeEvent.isComposing) submit()}}
                placeholder={manual?"描述这位成员要完成的任务":"输入目标和验收要求"}/>
              <select aria-label="任务模板" value="" onChange={e=>{setTitle(templates[Number(e.target.value)]);input.current?.focus()}}>
                <option value="" disabled>模板</option>
                {["需求分析","实施方案","交叉复核"].map((name,i)=><option value={i} key={name}>{name}</option>)}
              </select>
            </div>
            {manual&&<button disabled={!selected||!title.trim()} onClick={()=>change("add")}>加入清单</button>}
            <button className="accent" title="Ctrl + Enter" disabled={disabled} onClick={submit}>{actionLabel}<ArrowRight size={15}/></button>
          </div>
          <small>{!manual && choices.length<2?"协作需要至少两名可用成员":manual&&deps.length?"已选 "+deps.length+" 项前置任务"+(blocked?"，完成后可派发":""):modes.find(m=>m.id===mode)?.tip}</small>
        </fieldset>}
        {team && (active||(team.flow?mode==="delegate":mode==="relay")) && <div className="orbit-result" key={team.id}>
          {!active&&<div role="status">{team.note}</div>}
          {!!flow?.jobs.length && <details open={active||undefined}>
            <summary>负责人 @{flow.lead} · {done}/{flow.jobs.length} 项通过复核</summary>
            {flow.jobs.map((job,i)=><details key={i}>
              <summary>{job.parent!==undefined?"↳ 协助 @"+flow.jobs[job.parent].owner+" · ":""}@{job.owner} · {job.task}
                <b>{job.evidence?"✓ @"+job.reviewer+" 已通过":!active?"未通过":job.feedback?"返工复核":job.reviewer?"等待 @"+job.reviewer+" 复核":"待验收"}</b>
              </summary>
              {job.feedback && <div>返工意见 · {job.feedback}</div>}
              {job.evidence || "暂无通过记录"}
            </details>)}
          </details>}
        </div>}
        {history && !!cards.length && <div className="orbit-history">
          {manual&&!active&&<small>勾选任务作为前置条件，派发时会附上回执摘录。</small>}
          {cards.map((c,i)=><div className="orbit-task" key={c.id}>
            <label>{manual&&!active&&!c.receipt?.startsWith("orbit-step-")&&<input type="checkbox" checked={deps.includes(c.id)} onChange={e=>setDeps(e.target.checked?[...deps,c.id]:deps.filter(d=>d!==c.id))}/>}
              <b>#{i+1} · @{c.owner}</b> {c.title}</label>
            <small>{c.blocked.length?"等待 "+c.blocked.map(d=>"#"+(cards.findIndex(x=>x.id===d)+1)).join(" "):labels[c.status]}</small>
            {!c.receipt?.startsWith("orbit-step-") && ["open","error","cancelled"].includes(c.status) && <button disabled={locked||!!c.blocked.length} onClick={()=>change("dispatch",c.id)}>{c.status==="open"?"派发":"重试"}</button>}
            <button aria-label={"移除任务 "+c.title} disabled={active||waiting||["pending","running"].includes(c.status)} onClick={()=>change("remove",c.id)}><X size={14}/></button>
            {c.result && <details><summary>回执摘录</summary>{c.result}</details>}
          </div>)}
        </div>}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
