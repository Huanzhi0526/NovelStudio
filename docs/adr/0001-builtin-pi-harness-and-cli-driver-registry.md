# 0001. 内置默认 Harness 切换为 Pi、双模块通道解耦与多协议外部 CLI 注册表

- **状态**：Accepted
- **日期**：2026-12-01
- **关联版本 / 文档**：`v0.2.0` / [`docs/plans/v0.2.0.md`](../plans/v0.2.0.md)

## 背景与问题

在 `v0.1.0` 中，Novel Studio 的 AI 运行层存在三项痛点（详见 [`docs/feedback/v0.1.0.md`](../feedback/v0.1.0.md)）：
1. **捆绑外部二进制过重且双轨冗余**：安装包捆绑了单平台 61–78 MB 的 `opencode` 二进制（需额外子进程、隔离环境变量与本地 HTTP MCP 回环），同时又维护了一套手写 SSE 循环 `direct-chat-runner.ts`，维护与打包成本偏高。
2. **外部 CLI 协议失真与模型源硬绑定**：`activeModel` 硬绑定在 API 平台预设（默认 `deepseek-chat`），切换到本机 `agy`、`codex`、`claude` 等外部 CLI 后界面与请求仍残留旧模型名；且原生 `codex` 与 `claude` CLI 并无 `--acp` 参数，导致外部 CLI 渠道无法正常用于助手与扩写。
3. **创作助手与 AI 扩写状态耦合**：全局仅有一份激活引擎/平台状态，扩写未建立独立通道槽位，一方切换或异常容易波及另一方。

## 候选方案对比

### 1. 内置默认 Agent Harness 选型
- **方案 A：继续捆绑 `anomalyco/opencode` 二进制**（MIT，`https://github.com/anomalyco/opencode`）
  - 优点：原生支持 ACP。
  - 缺点：单平台增加 61–78 MB 体积，面向终端编程场景需复杂沙盒覆盖，跨平台杀进程与杀毒误报隐患较高。
- **方案 B：采用 `@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`**（`v1.7.0`，MIT，`https://github.com/earendil-works/pi`）
  - 优点：纯 TypeScript 模块化实现，MIT 宽松协议；支持按需注册各平台 Provider Factory（Tree-shaking 友好）、统一流式思考/文本/工具事件以及任意 OpenAI/Anthropic/Google 兼容接口；可直接在 Electron 主进程内把受控沙盒函数注册为内存级 `Tool[]`，零外部二进制、零子进程、零 HTTP 回环开销。
- **方案 C：Vercel AI SDK (`ai`) 自建 Agent 循环**（Apache-2.0，`https://github.com/vercel/ai`）
  - 优点：生态广。
  - 缺点：缺少开箱即用的有状态 Agent 上下文转换管线（`transformContext` / `convertToLlm`），需自行维护更多状态胶水层。

### 2. 本机外部 CLI 接入模型
- **方案 A：仅支持单一固定 `--acp` 参数假设**（`v0.1.0` 旧方案）
  - 缺点：与原生 `codex`（`codex app-server` / `codex exec --json`）及 `claude`（`claude -p --output-format stream-json`）真实命令不兼容，且不支持导入第三方 CLI。
- **方案 B：借鉴 `pingdotgg/t3code`（MIT，`https://github.com/pingdotgg/t3code`）的 `ProviderInstance + Driver` 注册表架构**
  - 优点：为 `agy`、`codex`、`claude`、`gemini`、`opencode` 提供契合各自原生协议的专门驱动与登录态/模型探测，同时开放通用的「自定义 CLI 实例」（支持 `CodeBuddy`、`Kiro` 等标准 ACP stdio 或非交互流式 CLI），每个实例独立维护专属模型目录与当前选中模型。

## 最终决策

1. **单一内置引擎收敛为 Pi**：引入 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 作为唯一内置默认 Harness，退役捆绑 `opencode` 二进制（移除 `scripts/fetch-opencode.*` 与打包 `extraResources`）及手写 `direct-chat-runner.ts`。
2. **共享凭据池 + 双独立通道槽位**：底层统一存储加密 API Keys 与 CLI 实例配置，上层拆分为完全独立的 `assistantTarget`（创作助手）与 `expansionTarget`（AI 扩写）。AI 扩写固定走无状态、零工具、零对话历史的一次性请求引擎。
3. **多协议外部 CLI 驱动 + 自定义 CLI 导入**：落地预设原生驱动与用户自定义 CLI 注册能力；在助手输入栏胶囊与扩写界面分别提供就地「渠道 → 模型」级联选择器与登录态检测；保留本地受控 `McpHttpServer` 供外部 CLI 读写作品设定/看板/知识库，并在 ACP 权限回调与 `VaultBookAdapter` 双重拦截 `正文/` 写操作，界面统一展示如实分级安全徽标。

## 影响与权衡

- **正面收益**：单平台安装包缩减约 60–75 MB；内置对话告别子进程启动延迟；创作助手与原位扩写互不干扰；作者可直接复用本机已订阅的 `agy`、`codex`、`claude` 或自定义 `CodeBuddy` 等 CLI 并自由切换真实模型。
- **约束与注意事项**：引入 `@earendil-works/pi-*` 时需按 Provider Factory 按需导入避免打入未使用的云厂商 SDK（如 AWS Bedrock），并强制通过 `npm run check-licenses` 校验全部传递依赖许可证；外部 CLI 自身能力差异需通过诚实的琥珀色状态徽标清晰告知用户。
