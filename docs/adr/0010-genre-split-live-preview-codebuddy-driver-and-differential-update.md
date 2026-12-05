# 0010. 区分文体无源码感结构块渲染、专职 CodeBuddy 驱动隔离与官网差分增量更新架构

- **状态**：Accepted
- **日期**：2026-12-05
- **关联版本 / 文档**：`v0.9.0` / [`docs/plans/v0.9.0.md`](../plans/v0.9.0.md) · 延伸 [`ADR 0001`](./0001-builtin-pi-harness-and-cli-driver-registry.md)、[`ADR 0003`](./0003-writer-first-editor-and-decoupled-feature-modules.md)、[`ADR 0007`](./0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md)、[`ADR 0009`](./0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md)

## 背景与问题

在 `v0.8.0` 真实创作实测中，暴露出三项跨模块架构级瓶颈：

1. **小说正文排版与设定/人设/大纲结构化文档排版耦合冲突**：
   - `ADR 0003` 构建的无源码感编辑器默认对所有 `.md` 文档统一施加「中文首行 `2em` 缩进 + 每行底部整行稿纸段间距（`--editor-line-stride`）+ 虚线/实线稿纸背景」，且 `live-preview.ts` 尚未对 `@codemirror/lang-markdown`（`markdownLanguage`）解析出的 GFM `Table` 与 `BulletList`/`OrderedList` 生成可视化装饰。当创作助手向 `人物/`、`大纲/` 写入 Markdown 表格或列表时，每一行被硬生生劈开空白虚线行并裸露原始竖线 `|---|---|`；同时因缺少受控重命名 MCP 工具，助手只能把真实标题塞进 `新提纲.md` 正文顶部。
2. **通用 ACP 驱动无法兼顾 CodeBuddy Windows 垫片解析与受控写正文隔离**：
   - `@tencent-ai/codebuddy-code` 在 npm 中声明了无 `.js` 后缀的 Node 脚本入口（`"bin": { "codebuddy": "bin/codebuddy" }`），原有 `parseWindowsCmdShimTarget` 仅匹配 `.(js|mjs|cjs|exe)` 导致连接直接报错；同时通用 `AcpGenericDriver` 无法拦截 CodeBuddy 自带本地文件写工具并将其安全纳入 `ADR 0009` 的受控「允许编辑正文」白名单。
3. **三级安全更新下载器绕过了 `.blockmap` 块级增量更新**：
   - `ADR 0007` 引入的 `verified-asset-downloader.ts` 每次均流式拉取完整百兆安装包；现自有域名 `https://huanzhi.me/releases/latest` 已在阿里云 ECS 上线 HTTPS 静态分发，具备支持 HTTP `Range` 的权威更新源条件。

## 候选方案对比

| 领域 | 候选路线 | 优缺点评估 |
| :--- | :--- | :--- |
| **1. 结构化文档与表格排版** | **路线 A**：禁止助手输出表格，在写入层强转纯文本列表。<br>**路线 B（采纳）**：**按文体自动分流排版 + CM6 原生 GFM 表格/列表无源码感渲染 + `book_rename_file` 工具**。 | 路线 A 无法兼容作者导入的既有 Obsidian 表格设定集；路线 B 零新增依赖直接复用已安装的 `@codemirror/lang-markdown`（内置 GFM `Table` 语法树），对 `正文/` 保留稿纸格线与 `2em` 缩进，对 `设定/人物/大纲` 自动切换清爽文档排版并在光标移出表格时渲染整洁可视化表格 Widget。 |
| **2. CodeBuddy 接入模型** | **路线 A**：仅放宽 `.cmd` 正则，仍走通用 `AcpGenericDriver`。<br>**路线 B（采纳，经 Stage 2 审计收口）**：**独立 `CodeBuddyCliDriver` + 统一含目录校验的无后缀 Node 垫片解析 + `正文/` 维持严格只读 + ACP 防御纵深**。 | 路线 B 既杜绝危险的 `shell: true`（防范 CVE-2024-27980）并在全部 `.js`/无后缀/`.exe` 分支统一执行 `shimDir` 实路径边界与精确 Node shebang 校验、优先调用本机 `node.exe` 保障原生模块 ABI 兼容；同时遵循 Rule #1 审慎原则：由于 CodeBuddy `--acp` 进程尚无类似 Codex `--sandbox read-only` 或 Claude `--disallowedTools` 的进程级原生写/Shell 禁用开关，`CodeBuddyCliDriver` 在 ACP 权限回调中执行防御纵深拒绝，但**不**将其列入可选改写 `正文/` 白名单（维持 `正文/` 只读）。 |
| **3. 增量自动更新** | **路线 A**：直接将 `electron-updater` 指向 Generic Feed 由 Chromium `net.request` 执行差分下载。<br>**路线 B（采纳，经 Stage 2 审计加固）**：**激活 `huanzhi.me` 为默认权威主源 + 纯 Node Pinned-DNS `.blockmap` HTTP Range 差分引擎（`blockmap-engine.ts` / `differential-updater.ts`）+ 失败无缝回退多源全量校验下载**。 | 独立安全审计发现 `electron-updater` 内置 `ElectronHttpExecutor` 无法在每一跳重定向与 Range/blockmap 请求中绑定已核验公网 DNS IP 且切换源时存在原生事件竞态；改为纯 Node 零新依赖实现 `.blockmap` v2 解析与 HTTP `206 Range` 块拼接，100% 复用 `fetchWithSafeRedirects` + `pinned-https-transport.ts` 固定公网 IP、校验 `.blockmap` SHA-256 与整包权威 SHA-512，并在退出确认后再次复核产物；任何前置条件不满足时无缝回退既有全量多源校验通道。 |

## 最终决策

1. **文体感知编辑器与受控重命名（延伸 `ADR 0003` / `ADR 0009`）**：
   - 根据打开文档所属路径自动判定文体模式：仅 `正文/**/*.md` 启用小说稿纸格线（`solid`/`dashed`）与中文段首 `2em` 缩进；`设定/`、`人物/`、`大纲/`、`AGENTS.md`、`创作日志.md` 等非正文文档自动关闭稿纸虚线与 `2em` 缩进，消除表格/列表行间大空行断层；
   - 基于 `markdownLanguage` 已解析的 `Table` / `BulletList` / `OrderedList` 语法节点扩展 `live-preview.ts`：光标位于表格外时以块级 `Decoration.replace` 渲染整洁可视化表格（支持内部加粗、行内代码与可点击 `[[双链]]`），点击任一单元格自动定位光标回源码行编辑；
   - 新增第 33 个受控 MCP 工具 `book_rename_file`：复用单书 `realpath` 沙盒、系统文档锁（禁改 `AGENTS.md` / `创作日志.md`）与 `正文/` 可选改写门禁，重命名时原子同步全书 `[[双链]]`、白板卡片绑定路径及 `order.json`，并写入 HMAC 密封撤回账本（支持一键逆序撤回回退原文件名与引用）。
2. **专职 `CodeBuddyCliDriver` 与统一边界校验的 `.cmd` 垫片解析（延伸 `ADR 0001` / `ADR 0009`）**：
   - 统一 `parseWindowsCmdShimTarget` 全部分支（`.js`/`.mjs`/`.cjs`、无后缀脚本、`.exe`）均执行 `shimDir` 逐段无符号链接实路径收敛校验，无后缀分支强制校验精确 `node` shebang，继续严禁 `shell: true`，优先使用系统 `node.exe` 启动；补充 `%LOCALAPPDATA%\codebuddy\bin` 及 `cbc`/`codebuddy-code` 候选探测；
   - 新增 `CodeBuddyCliDriver`：只读无符号链接、严格 512 KiB 限长解析 `~/.codebuddy/models.json` 合并用户自定义模型列表（绝不读取或回传 `apiKey`），在 ACP `onPermissionRequest` 中拒绝一切原生本地文件写与 Shell 执行请求作为防御纵深；因 CodeBuddy `--acp` 尚缺进程级写/Shell 硬禁用参数，按 `AGENTS.md` Rule #1 维持其 `正文/` 只读，待上游提供可验证进程级隔离参数后再评估开放。
3. **`huanzhi.me` 权威主源与纯 Node Pinned-DNS 差分增量更新（延伸 `ADR 0007`）**：
   - 将 `APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL` 正式设为 `"https://huanzhi.me/releases/latest"`；ECS 同步脚本补齐 `*.blockmap` 同步、历史版本滚动保留（最近 3 版）与 `systemd` 定时巡检；
   - 在 Windows（NSIS）与 Linux（AppImage）原生更新模式下，当权威清单包含有效 `blockmap`（含 SHA-256 与体积）且本地存在未篡改基准包与 `current.blockmap` 时，由纯 Node `blockmap-engine.ts` + `differential-updater.ts` 通过 `fetchWithSafeRedirects` + `pinned-https-transport.ts`（逐跳 HTTPS + 权威主机 + 固定公网 DNS 解析）执行 HTTP `206 Range` 块级差分拼接并严格核验权威 SHA-512（切换更新源即刻失效旧纪元，安装前与退出确认后双次复核）；任何条件不满足时无缝回退 `verified-asset-downloader.ts` 多源全量 SHA-512 校验下载。

## 影响与权衡

- **正面收益**：零新增第三方运行时依赖，彻底消除助手写设定/人物卡时的表格破碎与正文重复标题问题，打通 Windows 下 CodeBuddy 开箱即连、模型发现与安全设定协作闭环，并将国内日常迭代升级下载量从百兆级压缩至数兆差分块同时守住 Pinned-DNS 防 SSRF 与双次 SHA-512 强校验底线。
- **边界与约束**：首次从 `v0.8.0` 升级至 `v0.9.0` 时（客户端尚运行 `v0.8.0` 旧更新器且本地尚无已验证基准缓存）执行一次全量下载并落盘基准，自 `v0.9.0 → v0.9.1+` 起正式触发 `.blockmap` 块级差分增量更新；macOS 因开源版未挂载付费 Apple Developer ID 签名，维持 `manual` 模式引导从 `huanzhi.me` 高速直连下载最新 DMG。
