# 系统架构全景（Architecture）

> 本文档面向人类贡献者与 AI Agent，说明**矢车菊（Centaurea）**的进程拓扑、模块分层、数据持久化模型与核心数据流。安全边界与鉴权细节见 [`SECURITY.md`](./SECURITY.md)；工程红线与命令见 [`../AGENTS.md`](../AGENTS.md)。

## 1. 三进程拓扑与代码分层

```mermaid
flowchart LR
  subgraph R["Renderer 进程 (React 19 + Zustand + CM6 + Dockview)"]
    Home["BookshelfHomeView\n书架主页 / 更新横幅"]
    WB["WorkbenchShell\n单书工作台 / 多书顶栏"]
    Ed["NovelEditorPane (CM6)\n+ features/* 单向插件"]
    Side["RightDockShell\n助手 / 卡片盒 / 双栏 / 伏笔 / 参考书架"]
    Board["StorylineCanvas\n统一白板 & 关系图谱"]
    Stores["Zustand Stores\nworkspace / editor / board / card / assistant"]
  end

  subgraph P["Preload 桥 (sandbox: true, contextIsolation: true)"]
    Bridge["window.novelApi\nworkspace / book / agent / kb / events"]
  end

  subgraph M["Main 进程 (Electron 35 + Node 22)"]
    Boot["bootstrap/\nMainWindowManager / IPC 装配 / 同步钩子"]
    IPC["ipc/\n15 领域 IPC 处理器 (全量 assertTrustedIpcSender)"]
    Book["book/ & workspace/\n沙盒 FS / 书架 / 索引 / 卡片 / 白板 / 时光机 / 导出"]
    Agent["agent/ & llm/\nPi Harness / 外部 CLI(含 CodeBuddy) / 33 工具回合级 HTTP MCP / 5 模式与 v2 技能 / 扩写引擎"]
    Ref["reference/\n外部知识库连接器 + 本地参考书架 (node:sqlite FTS5)"]
    Upd["updater/\nhuanzhi.me 主源 + Pinned-DNS .blockmap 差分更新 + SHA-512"]
  end

  subgraph S["src/shared/ (零 Node / DOM 依赖)"]
    Shared["品牌常量 / 三端契约 / 首现双链 Trie / Diff / 纯文本算法"]
  end

  R -->|"ipcRenderer.invoke / on"| P
  P -->|"ipcMain.handle / webContents.send"| IPC
  Boot --> IPC
  IPC --> Book
  IPC --> Agent
  IPC --> Ref
  IPC --> Upd
  Shared -.-> R
  Shared -.-> P
  Shared -.-> M
```

### 目录职责与依赖方向

- **`src/shared/`**：零 Node / DOM 依赖的纯 TypeScript 契约与算法（品牌与官网常量 `brand.ts`、前后端共享类型与外部工具权限文案 `acp-permission-labels.ts`、首现自动双链 Trie 匹配器 `entity-matcher.ts`、扩写括号解析 `expansion-selection.ts`、全序中文卷/章自然排序 `natural-zh-sort.ts`、章节命名与样式推导 `doc-templates.ts`、线性流式 Markdown 稳态化 `cjk-markdown-helpers.ts`、Markdown 清洗与净字数统计 `markdown-clean.ts`、字符级 Diff `diff.ts`、快捷键文案 `shortcut-label.ts`）。
- **`src/main/`**：
  - `bootstrap/`：窗口生命周期与三角色隔离管理（`window-manager.ts`、`window-security-helpers.ts`）、领域 IPC 装配（`ipc-wiring.ts`、`app-ipc.ts`）、跨模块同步钩子（`workspace-sync-hooks.ts`）与 KB 迁移（`kb-scope-migration.ts`）。
  - `ipc/`：按领域拆分的 15 组 IPC 处理器与统一错误封装（`ipc-wrap.ts`）、信任发送者门禁（`ipc-guard.ts`）、文件/副窗访问校验（`workspace-request-helpers.ts`）。
  - `book/`：单书沙盒文件系统（`book-sandbox-fs.ts`、`vault-book-adapter.ts`）、事务化预计算重命名与全书双链/配置同步（`vault-rename-plan.ts`、`vault-rename-ops.ts`）、目录与文件读写（`workspace-fs.ts`、`workspace-file-io.ts`、`workspace-snapshot.ts`）、索引与图谱（`book-index.ts`、`entity-graph.ts`）、伏笔/卡片/白板持久化与旧版 `.canvas` 迁移、本地时光机（`time-machine.ts`）、多格式导出（`book-exporter.ts`）。
  - `workspace/`：书架聚合、未绑主书库时默认书库（`<Documents>/矢车菊书库`）惰性排他初始化与回收站删书（`bookshelf-catalog.ts`、`bookshelf-roots.ts`、`default-vault-path.ts`）、应用设置与迁移（`app-settings-store.ts`）、崩溃草稿恢复（`draft-recovery-store.ts`）、会话恢复（`workspace-session-store.ts`）、`chokidar` 文件监听（`file-watcher.ts`）。
  - `agent/` & `llm/`：内置纯 TS **Pi Harness**（`pi-assistant-runner.ts`、`pi-model-factory.ts`）、多协议外部 CLI 驱动（`cli-drivers/` 含 Codex/Claude/Gemini/OpenCode/Antigravity/专职 `CodeBuddyCliDriver`/Qoder + ACP 及 Windows `.cmd` 垫片解析）、三档外部 ACP 载荷级权限引擎（`acp-permission-policy.ts`、`acp-mcp-schema-validator.ts`、`cli-drivers/acp-permission-guard.ts`、`cli-drivers/acp-sensitive-paths.ts`）、33 工具本地回环回合级 Bearer 鉴权 HTTP MCP Server（含 `book_rename_file` 与 `skill_read`）、5 套内置首轮契约创作模式 + 自定义模式（`assistant-mode-store.ts`）、4 套 v2 脱敏内置技能预设与带崩溃恢复日志的迁移器、`SecretVault` HMAC 密封的隔离授权存储与隔离 Checkpoint 事务撤回引擎、通用 API 连接池与无状态原位扩写引擎。
  - `reference/`：双轨只读参考资料——外部「知识库连接器」（本地目录/SQLite/只读 MCP/HTTP API + 自动识库建档）与本地「参考书架」（TXT/EPUB/DOCX/MD 分块 + `node:sqlite` FTS5 繁简检索）。
  - `updater/`：三级多源安全更新底座（`https://huanzhi.me/releases/latest` 权威主源 → 国内镜像加速池 → GitHub 官方源）、`official-custom` 零 GitHub 隔离与 `auto` 2.5s 短超时复核（`metadata-fetcher.ts`、`update-source-resolver.ts`）、纯 Node Pinned-DNS `.blockmap` HTTP `206 Range` 差分更新引擎（`blockmap-engine.ts`、`differential-updater.ts`、`pinned-https-transport.ts`）、官网直达入口（`updater:openWebsite`）与双次权威 SHA-512 校验。
  - `utils/`：主进程公共原子写入（`atomic-fs.ts`）与规范化路径/非漂移字符串比较（`path-utils.ts`）。
- **`src/preload/`**：`sandbox: true` 下拆分为 `workspace` / `book` / `agent` / `kb` / `events` 5 个领域桥接模块，汇总暴露 `window.novelApi`。
- **`src/renderer/`**：
  - 按需懒加载重型模块（Dockview 布局及 161 KB 样式表、白板引擎、关系图谱、设置中心、弹窗与副窗口入口），首屏入口 JS 保持在 ~6.5 KB。
  - `editor/` 与 `features/{expansion,foreshadow,entity-links}/` 严守**单向插件解耦**：核心编辑器通过 `EditorFeaturePlugin` 协议接入外围特性，按 `isManuscriptProsePath` 自动分流 `manuscript`（稿纸+缩进）与 `structured`（清爽排版+`live-preview-tables.ts` GFM 表格/列表渲染）双文体，通过 `cjk-emphasis-extension.ts` 保留 Lezer 原生嵌套配对并补齐 CJK 标点强调/删除线，绝不反向依赖 `features/*`；创作助手通过 `AssistantPermissionPopover`（二合一浮层）与 `assistant-markdown-plugins.ts`（`remark-cjk-friendly` 家族）提供零冗余胶囊权限控制与 CJK Markdown 渲染。
  - `styles/` 采用 6 套经 APCA 对比度校准的一体式 Design Tokens（`tokens.css`）+ 8 组按模块拆分的子样式目录（`workbench`/`editor`/`board`/`cards`/`assistant`/`settings`/`home`/`kb`）。

## 2. 数据持久化布局

所有小说正文与随书资产均为本地纯文本/JSON，用户随时可用 Obsidian 或任意编辑器直接打开：

| 存储位置 | 路径 / 文件 | 职责与特性 |
| :--- | :--- | :--- |
| 作品磁盘目录（`bookRoot`） | `正文/*.md` | 小说正文（默认 AI 只读；仅作者在主窗显式授权且于原生隔离通道下可受控写入，写前强制 `ai_before_write` 时光机快照） |
| 作品磁盘目录 | `大纲/`、`人物/`、`设定/`、`资料/` | 创作资料；默认子目录含 `人物/主要人物`、`人物/次要人物`，默认按 `正文 → 大纲 → 人物 → 设定 → 资料` 排序 |
| 作品磁盘目录 | `AGENTS.md`、`创作日志.md` | 本书记忆与时间线创作日志 |
| 随书结构化配置 | `.novel-studio/book.json` | 单书偏好、封面设置与排版配置（不承载 AI 正文写权限） |
| 随书结构化配置 | `.novel-studio/order.json` | 拖拽排章与目录排序（不篡改原始文件名） |
| 随书结构化配置 | `.novel-studio/cards.json` | 一等公民卡片盒与溯源关联 |
| 随书结构化配置 | `.novel-studio/board.json` | 统一白板 v3（画框 / 卡片摆放 / 连线；旧 `.canvas` 幂等迁入） |
| 随书结构化配置 | `.novel-studio/foreshadows.json` | 零原稿污染伏笔记录（随章节改名原子同步） |
| 应用数据目录（`<userData>`） | 锁定目录名 `Novel Studio` | 跨品牌与跨版本升级零丢数锚点（见 `src/shared/brand.ts`） |
| 应用数据目录 | `app-settings.json`、`secrets.v2.json` | 全局设置（含常驻扩写文风）与 `safeStorage`/AES-256-GCM 加密凭据库 |
| 应用数据目录 | `assistant-modes.json`、`skills/` | 5 套内置 + 最多 40 套自定义创作模式配置与开放 `SKILL.md` 技能容器（含 4 套官方预设） |
| 应用数据目录 | `manuscript-permissions.json`、`assistant-checkpoints/` | 独立于书库与 CLI `cwd`、经 `SecretVault` HMAC + 防重放纪元密封的正文授权与撤回账本 |
| 应用数据目录 | `draft-recovery/`、`sessions/` | 1.2s 防抖崩溃草稿（按路径哈希 O(1) 定位）与标签/光标现场 |
| 应用数据目录 | `time-machine/*.sqlite` | 单书独立 `node:sqlite` 正文历史快照（SHA-256 去重，200 版，含 `ai_before_write`） |
| 应用数据目录 | `kb-index.sqlite`、`kb-connectors.json` | 本地参考书架 FTS5 索引与外部知识库连接器配置 |

## 3. 核心数据流

### 3.1 文档编辑、防覆盖与多窗同步
1. `NovelEditorPane`（CM6）通过 `useEditorPersistence` 以乐观并发 `expectedHash` 调用 `file:write`。
2. 主进程原子落盘后登记 1200ms `WorkspaceSelfWriteTracker` 抑制自身 watcher 回弹，并按发送窗口与作品边界精准广播 `workspace:changed`。
3. 章节重命名或 `workspace:normalizeChapters` 触发 `workspace-sync-hooks.ts` 串行同步白板、卡片、伏笔、时光机与副窗口绑定，并向匹配窗口广播 `workspace:entriesRenamed`。

### 3.2 AI 创作助手与原位扩写双通道
- **创作助手（有状态）**：`AssistantService` 根据 `assistantTarget` 路由至内置 `PiAssistantRunner` 或外部 CLI 驱动（通过按回合签发/撤销 Bearer 凭据的本地回环 HTTP MCP 暴露 33 项受控工具，含 `book_rename_file` 与渐进式披露 `skill_read`）；支持 5 套内置首轮契约模式 + 自定义模式及模式绑定技能包隔离；所有文件写入与重命名经 `VaultBookAdapter` 事务化预计算并生成 HMAC 密封的隔离 Checkpoint，由 `checkpoint-undo-engine.ts` 支持跨关联文件传递闭包逆序撤回与异常回滚；对话 `>= 1` 轮后切模型自动组装 `<handoff_context>` 即时交接。
- **原位扩写（无状态）**：`StatelessExpansionRunner` 零工具、不读写助手会话，支持编辑器顶栏快捷浮层就近调整通道/模型/篇幅/语法与常驻文风要求；扩写 `requestId` 归一化隔离归属窗口，流式分片 `expansion:chunk` 仅定向发往发起窗口。

### 3.3 打包体积与运行态依赖边界
- `package.json` 的 `dependencies` 严格仅保留 **4 个**主进程外部依赖（`chardet`、`chokidar`、`electron-updater`、`jszip`），其余渲染端库与可 tree-shake 依赖全部置于 `devDependencies` 并由 `electron-vite` 打包收敛，确保跨平台纯 JS 打包且零原生 C++ 编译依赖（SQLite 使用 Node 22 / Electron 35 内置 `node:sqlite`）。
