# 安全模型与隔离边界（Security Model）

> 本文档是**矢车菊（Centaurea）**安全不变量的单一事实来源。凡涉及文件系统、IPC 通道、副窗口管理、外部知识库、技能导入、凭据存储或自动更新的改动，均须满足下列约束并通过对应自动化测试。

## 1. 核心安全不变量

| 编号 | 安全防线 | 关键约束与实现机制 | 关键代码与门禁 |
| :--- | :--- | :--- | :--- |
| **S1** | **正文默认只读、受控可选改写与三档外部 ACP 工具权限（`正文/`）** | 默认严格拦截一切对 `正文/**` 的 AI/MCP 写入与重命名（抛 `FORBIDDEN_MANUSCRIPT_WRITE`）；卡片导出 `.md` 与建书流程永久禁写 `正文/`。仅当作者在主窗显式开启会话级或单书级授权（切回会话级时立即清除已保存单书授权），且通道具备可验证进程级写/Shell 隔离（仅限内置 Pi / Claude Code / Codex；CodeBuddy 等 `--acp` 通道因缺进程级工具禁用开关维持 `正文/` 只读），方可在活跃回合内通过按回合签发/撤销的 Bearer 鉴权 HTTP MCP 受控写入或重命名：单书持久授权存于 `<userData>/manuscript-permissions.json`（经 `SecretVault` HMAC-SHA256 + 防重放纪元密封）；写/改名前强制完成 `ai_before_write` 快照与隔离 HMAC 密封账本（`<userData>/assistant-checkpoints/`）完整预计算暂存。外部 ACP 通道实施三档主进程载荷级策略（`balanced` 默认 / `autonomous` / `strict`）：全档位最先硬拒绝触碰或包含 `正文/` 父容器目录及敏感凭据/目录（`<userData>/secrets*`、`manuscript-permissions.json`、`assistant-checkpoints`、`.env*`、`~/.ssh` 等及其祖先目录）的一切写/删/移/命令操作；`balanced` 仅对活跃 MCP 已绑定、无冲突 `serverName`、无原生 `locations`/写 `kind` 且通过完整递归 JSON Schema 与开放对象禁 Shell 键校验的**只读** `novel_studio` MCP 工具或允许根目录只读/联网查阅自动放行；`autonomous` 仅按白名单自动放行已分类的受控 MCP、只读/联网查阅与书内非正文结构化写入（不透明/标题式终端与未分类工具仍询问）；会话记忆严格绑定策略纪元与规范目标路径（禁记不透明 Shell/重命名/删除/敏感路径），严格仅向驱动下发 `allow_once`（驱动未提供 `allow_once` 时绝不回落至 `allow_always`），并在配置变更同步即时失效纪元与取消挂起确认。 | `src/main/book/vault-book-adapter.ts`<br>`src/main/agent/acp-permission-policy.ts`<br>`src/main/agent/acp-mcp-schema-validator.ts`<br>`src/main/agent/cli-drivers/acp-permission-guard.ts`<br>`src/main/agent/cli-drivers/acp-sensitive-paths.ts`<br>`src/main/agent/checkpoint-undo-engine.ts`<br>`src/main/agent/manuscript-permission-store.ts` |
| **S2** | **单书规范化路径、防竞态改名与防符号链接逃逸** | 所有书内读写与 `book_rename_file` 校验固定 `bookRoot` 未被符号链接重定向，经 `realpathSync` 与逐段 `lstatSync` 锁死边界，拦截 `..`、空字节、符号链接逃逸及隐藏目录；引用同步的每个目标统一过 `resolveVaultWritableTarget` 防止目录重定向至 `正文/`；改名与撤回全部采用内核原子 `linkSync`+`unlinkSync`（`EEXIST` 防并发覆盖，不支持硬链的文件系统在变更前 fail-closed 拒收，不降级为覆盖式 `renameSync`）并在每次 `linkSync`/`unlinkSync`/恢复清理前复核父目录链与 inode；撤回前落盘 HMAC 密封 `undo-journal.json`（仅在账本持久化或验证完整回滚后清理，存在未恢复日志时阻塞新撤回，并支持虚拟盘态模拟多步依赖链与纯大小写三态崩溃恢复）；因项目坚持零原生 C++ 插件，纯 Node `node:fs` 无 POSIX `linkat`/`unlinkat` 原语，同 UID 本机并发替换父目录属桌面进程同权边界（已通过隔离通道禁 Shell/禁写收敛）；随书配置仅开放白名单 `.novel-studio/{board,board.legacy-backup,order,book,foreshadows,cards}.json`。 | `src/main/book/book-sandbox-fs.ts`<br>`src/main/book/vault-rename-plan.ts`<br>`src/main/book/vault-rename-ops.ts`<br>`src/main/agent/undo-journal.ts`<br>`src/main/book/workspace-file-io.ts` |
| **S3** | **全量 IPC 信任源与三角色副窗隔离** | 每个 `ipcMain.handle` 必须直接调用 `assertTrustedIpcSender`（校验顶层主 Frame 与已注册窗口）。主进程严格区分**主窗口 / 文件副窗口 / 白板副窗口**，未登记窗口默认 fail-closed 拒绝。 | `src/main/ipc/ipc-guard.ts`<br>`src/main/bootstrap/window-manager.ts`<br>`tests/repo-hygiene.test.ts` |
| **S4** | **副窗单书锚定、防漂移与防范围扩张** | 副窗口存储规范化 `workspaceRoot` / `bookRoot`，校验时使用直接字符串比对 `samePathString`（严禁对已存路径二次 `realpathSync`，防范祖先目录被替换为符号链接）；重命名与 `window:openPopout` 创建/复用严格继承授权 `bookRoot`（即使多书库出现顶层 `正文/` 也不得扩大范围或复用主窗宽作用域副窗）。 | `src/main/bootstrap/window-security-helpers.ts`<br>`src/main/ipc/workspace-request-helpers.ts`<br>`tests/v071-review-fixes.test.ts` |
| **S5** | **加密凭据库、Pinned-DNS 防 SSRF 与 Windows 垫片收敛** | API Key 与外部连接器令牌统一由 `SecretVault` 加密持久化（桌面优先 `safeStorage`，Linux 无密钥环时降级为 `0o600` CSPRNG 密钥文件 + AES-256-GCM）；外部更新请求执行逐跳防 SSRF 重定向、DNS 公网校验并通过 `pinned-https-transport.ts` 绑定已核验公网 IP（带 TLS SNI）防范 DNS 重绑定；Windows `.cmd`/`.bat` 垫片全分支（`.js`/无后缀/`.exe`）统一校验无符号链接与 `shimDir` 实路径包含，无后缀分支强制精确 Node shebang，严禁 `shell: true`；CodeBuddy `~/.codebuddy/models.json` 经 `O_NOFOLLOW` + 512 KiB 硬上限只读提取公开字段。 | `src/main/secret-vault.ts`<br>`src/main/updater/update-url-security.ts`<br>`src/main/updater/pinned-https-transport.ts`<br>`src/main/agent/cli-drivers/binary-discovery.ts`<br>`src/main/agent/cli-drivers/codebuddy-driver.ts` |
| **S6** | **三级自动更新权威哈希锚定、官网短路与 Pinned-DNS `.blockmap` 差分校验** | 更新元数据与期望 `SHA-512` 锚定于权威发布源（统一校验官方发布源域 `huanzhi.me` 及其子路径，第三方自定义域一律归为 `mirror-unverified` 禁静默安装）；`official-custom` 模式严格隔离零 GitHub 请求；`auto` 模式官网返回最新版时仅以 `2.5s` 短超时探测 GitHub `release-meta.json` 一次，超时即采信官网结果，且异常响应主动取消未读响应体、切源/退出即刻中止在途检查；纯 Node `.blockmap` HTTP `206 Range` 差分与全量下载全部经逐跳 HTTPS + Pinned-DNS、校验 `.blockmap` SHA-256 及整包流式 SHA-512，退出确认前后双次复核同一产物方可执行静默安装。 | `src/main/updater/app-updater.ts`<br>`src/main/updater/metadata-fetcher.ts`<br>`src/main/updater/update-source-resolver.ts`<br>`src/main/updater/differential-updater.ts`<br>`src/main/updater/blockmap-engine.ts` |
| **S7** | **只读外部知识库、技能沙盒与回收站删书身份防替换** | 外部知识库连接器 100% 只读（SQLite 严格 AST/只读 SQL 门禁、MCP 写/执行黑名单前置、输出包裹 `data_only="true"`）；Skills 导入、同步、`skill_read` 与 v1→v2 预设升级严格执行双根校验、符号链接拒绝、`opendirSync` 增量预算、区分配置缺失与损坏及 `.preset-migration-journal.json` 崩溃回滚；模式配置分离解析与迁移持久化防止瞬态写锁清空自定义模式；副窗重命名广播按固定 `bookRoot` 与绑定单文件精准过滤；删书强制走系统回收站，并在排队过渡前后贯通校验规范路径与 `(dev:ino)` 目录身份防 TOCTOU 替换。 | `src/main/reference/kb-sql-query-guard.ts`<br>`src/main/agent/skills-manager.ts`<br>`src/main/agent/skills-fs-ops.ts`<br>`src/main/workspace/bookshelf-delete-guard.ts`<br>`src/main/bootstrap/workspace-sync-hooks.ts` |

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
- 助手 Markdown 渲染使用 `react-markdown` + `remark-gfm` + `remark-cjk-friendly` + `remark-cjk-friendly-gfm-strikethrough`（零 `rehype-raw`，不执行任意 HTML）。

## 4. 安全回归与自动化门禁

修改安全敏感路径后，至少运行以下自动化测试与门禁：
- `npm run check-licenses`（MIT 宽松许可证纯净门禁，拦截 `UNLICENSED`/`UNKNOWN` 与强传染协议）
- `npx vitest run tests/repo-hygiene.test.ts`（零私料/零 Windows 硬编码/全量 `ipcMain.handle` 守卫/依赖边界/行数上限）
- `npx vitest run tests/v100-acp-permissions.test.ts tests/v100-updater-official.test.ts tests/v100-bookshelf-chapters-sort.test.ts tests/v100-cjk-markdown.test.ts tests/v090-security-review-fixes.test.ts tests/v090-differential-updater.test.ts tests/v090-rename-and-codebuddy.test.ts tests/v080-security-review-fixes.test.ts tests/v071-review-fixes.test.ts tests/updater-tiered-sources.test.ts`
