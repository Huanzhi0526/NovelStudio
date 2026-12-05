# 安全模型与隔离边界（Security Model）

> 本文档是**矢车菊（Centaurea）**安全不变量的单一事实来源。凡涉及文件系统、IPC 通道、副窗口管理、外部知识库、技能导入、凭据存储或自动更新的改动，均须满足下列约束并通过对应自动化测试。

## 1. 核心安全不变量

| 编号 | 安全防线 | 关键约束与实现机制 | 关键代码与门禁 |
| :--- | :--- | :--- | :--- |
| **S1** | **正文默认只读与受控可选改写（`正文/`）** | 默认严格拦截一切对 `正文/**` 的 AI/MCP 写入（抛 `FORBIDDEN_MANUSCRIPT_WRITE`）；卡片导出 `.md` 与建书流程永久禁写 `正文/`。仅当作者在主窗显式开启会话级或单书级授权，且通道具备驱动层原生写/Shell 隔离（仅限内置 Pi / Claude Code / Codex；泛型 ACP 通道维持只读），方可在活跃回合内通过按回合签发/撤销的 Bearer 鉴权 HTTP MCP 受控写入：单书持久授权独立存于 `<userData>/manuscript-permissions.json`（不写入 `book.json`，且经 `SecretVault` HMAC-SHA256 + 轮换防重放纪元密封，删书/切库/切线立即清权）；写前强制完成 `ai_before_write` 非空时光机快照与隔离 HMAC 密封的 `<userData>/assistant-checkpoints/` 两阶段暂存与启动对账；ACP 权限守卫彻底移除基于自报工具名的自动批准，并对载荷执行递归 fail-closed 扫描。 | `src/main/book/vault-book-adapter.ts`<br>`src/main/agent/manuscript-permission-store.ts`<br>`src/main/agent/integrity-seal.ts`<br>`src/main/agent/mcp-book-write-helpers.ts`<br>`src/main/agent/cli-drivers/acp-permission-guard.ts` |
| **S2** | **单书规范化路径与防符号链接逃逸** | 所有书内读写经 `realpathSync` 与逐段 `lstatSync` 锁死在 `bookRoot` 内，拦截 `..`、空字节、符号链接逃逸及 `.git`/`.obsidian`/`.trash` 等隐藏目录；随书配置仅开放白名单 `.novel-studio/{board,board.legacy-backup,order,book,foreshadows,cards}.json`。 | `src/main/book/book-sandbox-fs.ts`<br>`src/main/book/workspace-file-io.ts` |
| **S3** | **全量 IPC 信任源与三角色副窗隔离** | 每个 `ipcMain.handle` 必须直接调用 `assertTrustedIpcSender`（校验顶层主 Frame 与已注册窗口）。主进程严格区分**主窗口 / 文件副窗口 / 白板副窗口**，未登记窗口默认 fail-closed 拒绝。 | `src/main/ipc/ipc-guard.ts`<br>`src/main/bootstrap/window-manager.ts`<br>`tests/repo-hygiene.test.ts` |
| **S4** | **副窗单书锚定、防漂移与防范围扩张** | 副窗口存储规范化 `workspaceRoot` / `bookRoot`，校验时使用直接字符串比对 `samePathString`（严禁对已存路径二次 `realpathSync`，防范祖先目录被替换为符号链接）；重命名与 `window:openPopout` 创建/复用严格继承授权 `bookRoot`（即使多书库出现顶层 `正文/` 也不得扩大范围或复用主窗宽作用域副窗）。 | `src/main/bootstrap/window-security-helpers.ts`<br>`src/main/ipc/workspace-request-helpers.ts`<br>`tests/v071-review-fixes.test.ts` |
| **S5** | **加密凭据库与外连防 SSRF** | API Key 与外部连接器令牌统一由 `SecretVault` 加密持久化（桌面优先 `safeStorage`，Linux 无密钥环时降级为 `0o600` CSPRNG 密钥文件 + AES-256-GCM）；变更协议/主机/鉴权头自动清空旧令牌；外部 HTTP/更新下载执行逐跳防 SSRF 重定向与 DNS 私有 IP 拦截，错误与建档样本经 `redactKnownSecret` 脱敏。 | `src/main/secret-vault.ts`<br>`src/main/updater/update-url-security.ts`<br>`src/main/reference/kb-http-api-client.ts` |
| **S6** | **三级自动更新权威哈希锚定** | 更新元数据与期望 `SHA-512` 优先锚定于权威源（自有 HTTPS 官网主源 → GitHub 官方源）；第三方国内加速镜像与 `customUpdateBaseUrl` 仅作传输加速，下载落盘后须经本地流式 SHA-512 与字节长度复核方可执行静默安装；未核验镜像严禁静默安装，仅允许跳转官方 Release 页。 | `src/main/updater/app-updater.ts`<br>`src/main/updater/verified-asset-downloader.ts`<br>`src/main/updater/verified-installer-launcher.ts` |
| **S7** | **只读外部知识库、技能沙盒与资源预算** | 外部知识库连接器 100% 只读（SQLite 严格 AST/只读 SQL 门禁、MCP 写/执行黑名单前置、输出包裹 `data_only="true"` 防 Prompt 注入）；Skills 导入、同步、`skill_read` 与原生技能自动批准严格执行词法+实路径双根校验、逐段符号链接拦截、普通文件检验、`opendirSync` 增量节点/深度/字节预算与两阶段事务化重置回滚；线程文件读写从固定 `sessionDir` 锚点逐段校验 `threadId` 路径边界；DOCX/EPUB/旧 `.canvas` 导入执行流式解压预算；默认书库初始化执行保护区与排他创建校验；书架删书强制走系统回收站（零 `rmSync` 回退）并复核非空作品完整书名。 | `src/main/reference/kb-sql-query-guard.ts`<br>`src/main/book/zip-budget.ts`<br>`src/main/agent/skills-security.ts`<br>`src/main/agent/skills-manager.ts`<br>`src/main/workspace/bookshelf-delete-guard.ts` |

## 2. 窗口角色权限矩阵

| 能力域 | 主窗口 (`main`) | 文件副窗口 (`file-popout`) | 白板副窗口 (`board-popout`) | 未登记窗口 |
| :--- | :---: | :---: | :---: | :---: |
| 切库 / 书架管理 / 回收站删书 / 设置与更新源修改 | 允许 | 拒绝 | 拒绝 | 拒绝 |
| 创作助手 / 技能包导入与列表 / 模板列表 / 知识库进度 | 允许 | 拒绝 | 拒绝 | 拒绝 |
| 读写普通文件 (`file:read` / `file:write` / `file:rename`) | 全工作区 | 仅限绑定文件（且在绑定 `bookRoot` 内） | 仅读绑定 `bookRoot` 内文件；禁写/禁改名 | 拒绝 |
| 打开新文件副窗 (`window:openPopout`) | 全工作区 | 仅限绑定 `bookRoot` 内且子窗锁定同 `bookRoot` | 仅限绑定 `bookRoot` 内且子窗锁定同 `bookRoot` | 拒绝 |
| 工作区快照 (`workspace:open` / `refresh`) | 完整工作区 | 按绑定 `bookRoot` 裁剪 | 按绑定 `bookRoot` 裁剪 | 拒绝 |
| 白板 / 卡片 / 伏笔 / 时光机 / 单书知识库查询 | 全工作区 | 仅限绑定 `bookRoot` | 仅限绑定 `bookRoot` | 拒绝 |
| 草稿恢复列表 (`drafts:listForWorkspace`) | 全工作区 | O(1) 仅查绑定单文件 | 拒绝 | 拒绝 |
| 实时广播 (`workspace:changed` / `board:changed` / `cards:changed`) | 当前工作区 | 仅绑定文件 / 绑定 `bookRoot` | 仅绑定 `bookRoot`（含自身 `cards.json`） | 不推送 |
| 原位扩写 (`expansion:generate` / `cancel` / `chunk`) | 归一化 `requestId` 归属隔离，仅发往发起窗口 | 同左（且受单书边界约束） | 同左（且受单书边界约束） | 拒绝 |

## 3. 进程与渲染安全配置

- 所有 `BrowserWindow` 强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 全窗口挂载 `will-navigate` 白名单与 `setWindowOpenHandler`（仅放行 `http:`/`https:` 通过 `shell.openExternal` 打开）。
- 助手 Markdown 渲染使用 `react-markdown` + `remark-gfm`（零 `rehype-raw`，不执行任意 HTML）。

## 4. 安全回归与自动化门禁

修改安全敏感路径后，至少运行以下自动化测试与门禁：
- `npm run check-licenses`（MIT 宽松许可证纯净门禁，拦截 `UNLICENSED`/`UNKNOWN` 与强传染协议）
- `npx vitest run tests/repo-hygiene.test.ts`（零私料/零 Windows 硬编码/全量 `ipcMain.handle` 守卫/依赖边界/行数上限）
- `npx vitest run tests/v080-modes-skills-and-manuscript-guard.test.ts tests/v080-security-review-fixes.test.ts tests/v071-review-fixes.test.ts tests/v07-review-regressions.test.ts tests/m4-review-security-regressions.test.ts tests/updater-tiered-sources.test.ts`
