# OrbitDesk 设计与来源

## 继承边界

| 来源 | 原有设计 | 在本工程中的落点 |
| --- | --- | --- |
| [Conflux 59c0a84](https://github.com/rosemary1812/conflux/tree/59c0a84887f2c3a5f946173b87729328f4951af6) | Next.js、React、Drizzle 与 SQLite。会话保存工作目录，首次点名锁定私聊对象。群聊由成员别名路由，单人点名直派，多人协作交给调度器。 | 在原仓库创建 personal/orbitdesk 分支。保留 lib/adapters、lib/conversations、lib/orchestrator 与聊天界面，沿用执行、停止、审批及流式消息链路。 |
| [CrewVela 群任务源码](https://github.com/token-hunter/CrewVela/blob/a9f1bc3bccf5345f4657153195d60a202b598c88/src-tauri/src/bots/tasks.rs) | Rust/Tauri 桌面客户端。把任务、群消息和执行回执关联起来，校验依赖，阻止重复或越过前置条件派发。 | 在 lib/orbit/tasks.ts 移植依赖遍历、24 项上限、群内约束与回执关联。使用同一 SQLite 连接和即时事务。前端 components/shell/OrbitPanel.tsx 展示回执、依赖和重试。 |
| [CrewVela 启动模式](https://github.com/token-hunter/CrewVela/blob/a9f1bc3bccf5345f4657153195d60a202b598c88/src/runtimeLaunchModes.json) | 每种 CLI 有自己的启动模式和权限含义。 | third_party/CrewVela 保留原始配置与 MIT 许可。Codex 适配器只取只读和工作区写入两项，使用原有 on-request 审批。 |

Conflux 的 README 标注 MIT，当前基线没有独立 LICENSE 文件，保留上游文件和提交信息。本地开发未发布。对外发布前应再核对上游署名、素材及第三方依赖。

## 一次派发如何运转

1. 「只建群」使用 /room 加成员列表写入原有群聊和成员表。相同工具可以有不同别名，如 codex 和 codex-2，仍共用本机账号与工作目录。
2. 清单任务只能引用本群已有任务，删除仍被引用的任务会被拒绝。任务标题最多 120 字，负责人独立选择。三个模板仅填写标题。
3. 点击派发后，后端重新检查群状态、依赖和成员，把任务变成一次定向消息。每个前置回执最多附带开头 500 字。模型也能读到群聊上下文，敏感资料请放在不同会话中。
4. 以助手消息 ID 关联执行状态。完成回执解锁下一项，失败或取消后手动重试。下一项须点击派发。移除卡片保留聊天记录。清单跟随会话删除。
5. 普通群消息仍走原有调度入口。自动规划需要配置可用的规划模型，单人点名与清单派发可绕开该依赖。

## 自主协作与交接

- `lib/adapters/deepseek.ts` 复用桌面版 dsh.cmd 的 Electron 启动方式。直接调用官方 headless 命令，以 stdin 输入最近 12 条非空消息，stdout 接收最终回复。单次运行超时 5 分钟。未复制账号文件或读取 API 密钥。模型由 Harness 的 headless 配置决定。参考 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。
- `POST /api/team` 接收群、目标、首位负责人和轮次上限。运行时只读取当前目标和本次历史回执，每条最多取末尾 2600 字。每轮使用独立上下文，不沿用普通聊天的外部会话。群内交接可能将结果发送到其他成员对应的模型服务。
- 成员在末行输出 `HANDOFF @deepseek 复核接口` 一类的交接指令。接手人必须在本群，任务限 120 字，只能指定一个不同的成员。普通聊天里的相同文字不会启动接力。第一轮没有交接指令时，默认请另一位成员复核。需要人类决定时输出 PAUSE。后续轮次以 DONE 收尾。最后一轮只总结，达到上限不代表任务已经验收。
- 每轮复用原有 startAgentRun，传递关联回执并自动写入 orbit_tasks。最新协作状态写入 orbit_teams。运行期间不允许第二轮协作抢占同群。重复分配、自我交接、未知成员、执行失败或取消会中止接力。手动停止绑定本次协作 ID 和执行 ID，旧按钮无法取消新任务。
- 仅面向单机单服务进程。服务意外退出后，下次查询会检查旧进程，确认已退出时标记中断，不自动重放。停止不会回滚已执行的文件改动。手动清单仍需点击派发。

## DeepSeek 桌面身份与网络

[官方 headless 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md)记录了桌面登录与命令行默认配置的差异。OrbitDesk 通过 --patch 临时加载 config/deepseek-desktop.yml，交由 Harness 自己使用账号和授权服务，不导出密钥。配置匹配本机桌面当前使用的 deepseek-account / deepseek-flash；不会自动跟随以后桌面切换模型。ORBIT_DSH_AUTH=api 可跳过覆盖。

网络选项仅传给 DeepSeek 子进程。启用系统受信任 CA，优先使用现有 HTTPS_PROXY。否则读取当前 Windows 用户已启用的单一回环代理地址。保留 TLS 校验，不更改注册表。遇到登录失败与传输错误时分别提示。

真实回归测试需先构建，明确设置 ORBIT_CODEX 和 ORBIT_DSH_EXE 为两个可执行文件的路径，然后运行 node scripts/orbit-live.mjs --live。此脚本会使用真实额度，以独立临时目录和数据库在 33427 端口启动服务。仅验证点对点交接链路，算式与验证码需对照输出复核。常规测试继续使用模拟模式。

## 使用与验证

- 服务绑定 127.0.0.1:3217。浏览器只在本机使用，不应做公网映射或共享给不可信用户。API 中间件验证本次启动凭证、Host 和跨站请求。仅支持本机单用户。[升级与安全设置](security-hardening.md)
- 在工作区内选择可信项目。默认只读适用于 Codex 和 DeepSeek 适配器，其他助手和内置终端各自管理权限。模型服务可能接收上下文，仍需相应的登录与额度。
- 重新构建可用 npm ci 和 npm run build。Windows 原生 better-sqlite3 需要与 Node ABI 匹配的预编译模块或编译工具。本次使用 Node 24 x64、ABI 137、better-sqlite3 12.10.0。
- node scripts/orbit-smoke.mjs 用独立临时目录和 33217 端口启动生产构建，以模拟适配器检查会话、权限边界与派发。它无法验证云端账号或模型的回答质量。
- git diff main...personal/orbitdesk 可查全部定制改动。上游名为 upstream，禁用向其推送。浅克隆仅保留基线及此后本地提交。
