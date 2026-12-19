# 本机验收记录

## 真实群聊验证 · Codex → DeepSeek Harness → Codex

在独立空工作目录和临时 SQLite 中对生产构建运行 scripts/orbit-live.mjs --live。首位由测试指定，后续接手人及任务由模型生成。未在普通会话库中插入测试记录。

| 轮次 | 成员 | 实际结果 |
| --- | --- | --- |
| 1 | Codex | 选择 347，派给 @deepseek 计算 347 × 7 + 13，要求生成两位校验码。 |
| 2 | DeepSeek Harness | 计算 2429 + 13 = 2442，自选校验码 42，发出 HANDOFF @codex 请求复核。 |
| 3 | Codex | 复述 2442 和校验码 42，输出 DONE。 |

脚本检查最终状态 done、三条回执的责任人顺序、前置依赖 ID 和明确的交接指令。手工复核计算与校验码一致。首次实测暴露 headless 的桌面登录和网络问题，应用级修复后重测通过。这验证了真实对话和双向交接，未测试真实文件写入或无人监督的复杂项目。

Edge 验证通过成员按钮、@de 优先匹配 DeepSeek、Tab、全角 ＠、方向键、Enter 和 Esc。模拟接口测试通过 @dsh 别名、同人重复点名去重和邮箱排除。

## DeepSeek 与自主协作更新（早期模拟测试）

- 真实 Windows 启动器从桌面快捷方式定位 DeepSeek Harness。官方 headless --help 与 OrbitDesk 健康检查通过。创建了 Harness 默认 headless 配置，没有读取凭据或提交模型请求。
- 使用独立测试数据库和模拟成员在 Edge 中组建 Codex、DeepSeek Harness 群，点击自主协作，确认两名负责人、两条回执和终止状态。
- 更新后的生产构建、类型检查与 scripts/orbit-smoke.mjs 通过。额外覆盖三轮返工、停止、过期停止请求、轮数上限、异常进程退出与重启解锁、DeepSeek 私聊和 dsh 别名。真实账号登录及模型输出格式尚未验证。
- 已在 Windows 当前用户桌面创建 OrbitDesk.lnk，指向工程中的 Start-OrbitDesk.cmd。

## 初始版本

Windows x64，Node 24.22.3，Next.js 15.5.18。上游基线 59c0a84。

- 构建成功，16 个静态页面生成完毕，tsc --noEmit 通过。
- scripts/orbit-smoke.mjs 通过。使用模拟适配器与临时 SQLite 检查拒绝跨站请求、私聊发起、只建群、成员校验、跨群隔离、任务删除保护、重复派发拦截、回执和后续派发。
- 使用 Start-OrbitDesk.cmd 启动，Edge 无界面模式打开生产首页，测试时替代系统目录选择弹窗以返回临时工作区。新建群聊，添加两次 Codex，出现 codex 和 codex-2。选择需求分析模板并加入清单，显示待派发。
- Codex CLI 0.179.0-alpha.5.1 可检测，默认只读。Claude Agent SDK 可加载。Hermes 依赖的 WSL 环境不可用，未找到 OpenCode 命令。没有测试真实付费模型请求、外部账号或自动规划。
- 上游图标依赖存在 React peer 版本提示。健康检测时 Node 报告旧式 shell 参数调用警告。未做全仓安全审计。
