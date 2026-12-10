# AGENTS.md — 矢车菊（Centaurea）开发与协作规范

> 本文档是面向人类贡献者与 AI Agent 的**长期精简操作手册**，沉淀不可违背的工程红线、模块职责边界、文档维护/瘦身规则与常用验证命令。系统架构与数据流详述见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，安全模型与权限矩阵见 [`docs/SECURITY.md`](docs/SECURITY.md)，当前进度与交接见 [`HANDOFF.md`](HANDOFF.md)。

## 1. 项目定位与技术栈

**矢车菊（Centaurea）**（原名 Novel Studio）是一款基于 **MIT 协议** 开源的跨平台本地优先小说创作桌面工作台。核心栈为 Electron 35 + React 19 + TypeScript 5.8（strict）+ CodeMirror 6 + Dockview + `@xyflow/react` + `force-graph` + 原生 `node:sqlite` + 主进程内置纯 TS **Pi Harness**（兼容多协议外部 CLI）。数据底座为纯文本 `.md` 文件夹（兼容 Obsidian 小说库），随书结构化配置存放于 `.novel-studio/*.json`。

## 2. 不可违背的工程红线

1. **正文默认只读与受控可选改写（`正文/`）**：`正文/` 默认保持严格只读（未授权时由 `VaultBookAdapter` 拦截并抛出 `FORBIDDEN_MANUSCRIPT_WRITE`）；卡片导出 `.md` 与建书流程仍严禁覆写 `正文/`。仅当作者在主窗显式开启会话级或单书级授权（持久化于 `<userData>/manuscript-permissions.json` 并经 `SecretVault` HMAC + 防重放纪元密封）且当前通道具备驱动层原生写/Shell 隔离（内置 Pi / Claude Code / Codex）时，方可在活跃回合内通过认证 HTTP MCP 工具受控写入，写前强制记录 `ai_before_write` 时光机快照与隔离 HMAC 撤回账本（详见 [`docs/SECURITY.md`](docs/SECURITY.md)）。
2. **单书 `realpath` 边界**：文件读写必须通过 `realpathSync` 与逐段 `lstatSync` 锁死在 `bookRoot` 内，拦截 `..`、空字节、符号链接逃逸及隐藏目录；随书配置仅开放白名单 `.novel-studio/{board,board.legacy-backup,order,book,foreshadows,cards}.json`。
3. **大众泛化与零私料**：严禁在源码、脚本或公开文档中夹带任何私人写作流派教材、私有拆书库或个人绝对路径（由 `tests/repo-hygiene.test.ts` 自动化拦截）。
4. **MIT 协议纯净门禁**：严禁引入 `GPL`、`AGPL`、`LGPL`（静态/强传染）、`FCL`、`SSPL`、`BUSL` 或 `UNLICENSED`/`UNKNOWN` 依赖；变更依赖后必须通过 `npm run check-licenses`。
5. **全跨平台零硬编码**：严禁 Windows 独占硬编码（`powershell.exe`、`reg.exe`、硬编码 `.exe` 或反斜杠路径假设）；默认在 Linux 原生开发与验证，同时保证 Windows 与 macOS 兼容。
6. **零原生 C++ 编译依赖**：SQLite 一律使用 Node 22 / Electron 35 内置 `node:sqlite`（`DatabaseSync`），严禁引入需 `node-gyp` 编译的原生模块。
7. **轻量化打包与依赖边界**：主进程运行时 `package.json` `dependencies` 严格仅保留 **4 项**（`chardet`、`chokidar`、`electron-updater`、`jszip`），渲染端与可打包依赖一律放 `devDependencies`；`release/` 与 `out/` 严禁入库。
8. **模块化上限与单向解耦**：应用品牌与稳定 `userData` 目录名（`APP_USER_DATA_DIR_NAME = "Novel Studio"`）统一定义于 `src/shared/brand.ts`；编辑器核心（`src/renderer/editor/`）与可插拔特性（`src/renderer/features/*`）严守单向 `EditorFeaturePlugin` 边界；全部 `.ts`/`.tsx`/`.css` 源码（`tokens.css` 与字体映射除外）控制在 **`<= 450` 行**（测试硬门禁 `<= 460` 行）并保持 **0 条运行时循环依赖**。
9. **视觉 Token、公共控件与三角色 IPC 鉴权**：除 `src/renderer/styles/tokens.css` 外严禁硬编码主题色值；表单控件统一复用 `src/renderer/components/ui/`（全局零原生 `<select>`），弹窗复用 `ModalShell.tsx`；每个 `ipcMain.handle` 必须直接调用 `assertTrustedIpcSender`，高权限操作强制 `requireMainWindow: true`，副窗口按已存储规范化 `bookRoot` + `samePathString` 精确隔离且严禁重命名/复用时扩大范围（详见 [`docs/SECURITY.md`](docs/SECURITY.md)）。

## 3. 目录与模块职责

```text
novel-studio-app/
├── .github/workflows/   # 三端 CI 门禁（ci.yml）与四目标标签自动发版（release.yml）
├── build/               # 矢车菊图标资产（icon.svg / icon.png）及 OFL 1.1 字体许可证
├── docs/                # 文档中心（ARCHITECTURE / SECURITY / plans / feedback / adr / releases / history）
├── scripts/             # 许可证门禁、图标生成、release-meta 生成（--strict）与更新清单校验
├── src/
│   ├── shared/          # 零 Node/DOM 依赖的三端共享契约、品牌常量与纯算法
│   ├── main/
│   │   ├── bootstrap/   # 窗口管理、三角色安全隔离、IPC 装配与跨模块同步钩子
│   │   ├── ipc/         # 15 组领域 IPC 处理器、信任源守卫与副窗权限校验
│   │   ├── book/        # 单书沙盒 FS、索引/图谱、卡片/白板/伏笔、时光机与多格式导出
│   │   ├── workspace/   # 书架聚合、默认书库惰性初始化、回收站删书、设置迁移、草稿/会话、文件监听
│   │   ├── agent/       # 内置 Pi Harness、外部 CLI 驱动（含专职 CodeBuddy）、33 工具回合级 HTTP MCP、5 模式/v2 预设技能与 HMAC 撤回账本
│   │   ├── llm/         # 通用 API 连接池、Pi 模型工厂与无状态原位扩写引擎
│   │   ├── reference/   # 外部知识库连接器（只读 SQLite/MCP/HTTP）与本地参考书架（FTS5）
│   │   ├── updater/     # huanzhi.me 权威主源、纯 Node Pinned-DNS .blockmap 差分增量更新与权威 SHA-512 核验
│   │   ├── window/      # 无原生菜单栏一体化顶栏与三态关闭协调器
│   │   └── utils/       # 主进程公共原子写与规范化路径工具
│   ├── preload/         # sandbox: true 下 5 领域拆分的安全 IPC 桥（window.novelApi）
│   └── renderer/        # 书架主页、按需懒加载工作台、文体感知 CM6 编辑器与插件、白板/卡片/助手/设置与 APCA 6 主题
└── tests/               # 66 套 Vitest 自动化测试（349 用例，含架构/依赖/行数/安全/文档卫生门禁）
```

## 4. 文档分层、维护与定期瘦身规则

项目文档严禁在根目录随意堆砌或无限增长，所有常驻文档须遵守**职责分层 + 体积预算 + 滚动归档**三项规则（核心预算由 `tests/repo-hygiene.test.ts` 自动化守护）：

| 文档路径 | 定位与职责 | 目标预算（门禁上限） | 更新与定期瘦身规则 |
| :--- | :--- | :--- | :--- |
| `HANDOFF.md` | 滚动阶段交接台账 | `<= 160` 行 / `<= 18 KB`<br>（门禁 `<= 220` 行 / `24 KB`） | **每次发版必做瘦身**：仅保留当前快照 + **最近 2 个版本**精炼记录 + 待办入口 + 索引表；更早版本滚动迁入 `docs/history/handoff-vX.Y-vA.B.md`。 |
| `AGENTS.md` | 长期红线与协作契约 | `<= 130` 行 / `<= 14 KB`<br>（门禁 `<= 160` 行） | **仅红线/目录职责/命令变更时更新**；不写版本流水账，架构与安全细节下沉至 `docs/ARCHITECTURE.md` / `docs/SECURITY.md`。 |
| `README.md` | 对外产品主页 | `<= 150` 行 / `<= 15 KB`<br>（门禁 `<= 180` 行） | **始终面向当前现态**：大版本特性变化时合并改写，清理“彻底移除旧版某条”类历史过渡措辞。 |
| `docs/ARCHITECTURE.md` | 系统架构与数据流图 | `<= 240` 行 | 新增子系统、调整数据存储布局或进程通信拓扑时同步更新。 |
| `docs/SECURITY.md` | 安全模型与权限矩阵 | `<= 200` 行 | 修改沙盒、IPC 鉴权、副窗绑定、外连/更新校验或凭据存储时同步更新。 |
| `docs/plans/`、`feedback/`、`releases/`、`adr/`、`history/` | 版本不可变档案 | 按版本独立文件 | `feedback/v<prev>.md` 只写问题与需求；新一版规划前必先通读上一版反馈 + `AGENTS.md` + `HANDOFF.md`；重大架构取舍补录 `adr/NNNN-*.md`。 |

*注：全部 `docs/` 文件同样严守「零私料、零个人绝对路径、零密钥」红线；外层 `../novel-studio-handoff/` 仅作早期历史只读参考，不再作为活跃入口。*

## 5. 常用开发与验证命令

在 `novel-studio-app/` 目录下执行：
- 安装依赖：`npm install`
- 许可证合规扫描：`npm run check-licenses`
- 严格类型检查：`npm run typecheck`
- 自动化测试（含仓库与文档卫生门禁）：`npm test`
- 生产构建：`npm run build`
- 本地开发启动：`npm run dev`
- 生成应用图标：`npm run generate:icon`
- 本地目录预打包 / 平台安装包：`npm run package:dir` · `npm run package:linux` / `package:win` / `package:mac`
