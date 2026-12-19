import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { runProcess } from "./process-runner";
import { formatAttachmentContext, noInteractionCapabilities, type AgentAdapter } from "./types";

// Mirror the desktop distribution's dsh.cmd without sending model text through cmd.exe.
function harness() {
  const exe = process.env.ORBIT_DSH_EXE;
  if (!exe || !existsSync(exe)) throw Error("未找到 DeepSeek Harness，请检查桌面快捷方式或 ORBIT_DSH_EXE。");
  const cli = join(dirname(exe), "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js");
  return { exe, args: ["--expose-internals", cli, "headless"], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

export const deepseekAdapter: AgentAdapter = {
  platform: "deepseek",
  capabilities: noInteractionCapabilities,
  async healthcheck() {
    try {
      const {exe,args,env}=harness();
      const r=await runProcess(exe,[...args,"--help"],{env,timeoutMs:20000});
      const ok=r.exitCode===0 && r.stdout.includes("--permission-mode") && r.stdout.includes("--approval-policy");
      return {ok,message:ok?"DeepSeek Harness · headless 可用（未验证账号）":"Harness 版本不支持所需的 headless 参数"};
    } catch(e) {
      return {ok:false,message:e instanceof Error?e.message:"Harness 检测失败"};
    }
  },
  async *run(params) {
    const {exe,args,env}=harness();
    const input = params.messages.filter(m=>m.content.trim()).slice(-12)
      .map(m=>m.role+": "+m.content.slice(-24000)).join("\n\n")
      +formatAttachmentContext(params.attachments);
    const mode=process.env.ORBIT_WRITE==="1"?"workspace-write":"read-only";
    const r=await runProcess(exe,[...args,"--permission-mode",mode,"--approval-policy","never","-"],{
      cwd:params.workspacePath,env,input,timeoutMs:300000,signal:params.signal
    });
    if(r.exitCode!==0 || !r.stdout.trim()){
      const reason=/401|credential|api.key|unauthorized|login|登录/i.test(r.stderr)?"请检查 Harness 的登录及 headless 凭据":
        /quota|balance|402/i.test(r.stderr)?"请检查模型额度":"请检查 Harness 的 headless 配置、模型和网络";
      yield {type:"message_error",error:"DeepSeek Harness 未返回结果（"+r.exitCode+"），"+reason};
      return;
    }
    yield {type:"text_delta",delta:r.stdout.trim()};
    yield {type:"message_done"};
  }
}
