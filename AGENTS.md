# AGENTS.md — 矢车菊（Centaurea）开发与协作规范

> 本文档供人类贡献者与 AI Agent 阅读，沉淀项目长期有效的目录职责、架构约束、安全红线与验证命令。

## 1. 项目简介
**矢车菊（Centaurea）**（原名 Novel Studio）是一款基于 **MIT 协议** 开源的跨平台本地优先小说创作桌面工作台（Electron 35 + React 19 + TypeScript 5.8 + CodeMirror 6 + Dockview + react-arborist + `@xyflow/react` + `force-graph` + 原生 `node:sqlite` + 主进程内置 Pi Harness + 动态探测多协议外部 CLI 驱动 + Agent 自适应只读外部知识库连接器 + 独立书架主页 + 一等公民卡片盒与故事线白板 v3）。

- 数据底座为磁盘上的纯文本 `.md`（以及标准 JSON Canvas 1.0 `.canvas`）文件夹，兼容 Obsidian 小说库。
- 支持独立书架主页聚合多书主书库（`vault`）与本地单书专享目录（`single-book`），顶栏单活动作品标签随时往返书架与写作区。

## 2. 不可违背的工程红线
1. **正文只读沙盒（`正文/`）**：AI Agent 及一切自动化写入工具严禁写入、patch 或覆盖 `正文/**`（必须由 `VaultBookAdapter` 拦截并抛出 `FORBIDDEN_MANUSCRIPT_WRITE`）；卡片导出 `.md` 与新建作品目录同样拦截 `正文/` 路径与名称。正文仅可由作者本人编辑或通过原位扩写审阅后显式采纳。
2. **单书 `realpath` 边界**：文件读写必须通过 `realpathSync` 锁死在 `bookRoot` 内，拦截 `..` 路径穿越、空字节、符号链接逃逸与 `.git`/`.obsidian`/`.trash` 等隐藏目录；随书配置仅开放受控校验的 `.novel-studio/{board,board.legacy-backup,order,book,foreshadows,cards}.json`。
3. **大众泛化与零私料**：严禁在公开仓库或安装包中夹带任何私人写作流派教材或私有拆书数据库；技能系统保持中立开放容器（用户自行导入标准 `SKILL.md`）。`tests/repo-hygiene.test.ts` 对 `src/`、`scripts/` 与根目录配置文件执行自动化门禁校验。
4. **MIT 协议纯净门禁**：严禁引入任何 `GPL`、`AGPL`、`LGPL`（静态/强传染）、`FCL`、`SSPL`、`BUSL` 或 `UNLICENSED`/`UNKNOWN` 依赖；每次新增依赖后必须通过 `npm run check-licenses`。
5. **全跨平台零硬编码**：严禁出现仅限 Windows 的硬编码（如 `powershell.exe`、`reg.exe`、硬编码 `.exe` 后缀或反斜杠路径假设）；默认在 Linux 原生开发、测试与打包，同时兼顾 Windows 与 macOS。
6. **零原生 C++ 编译依赖（`node:sqlite`）**：外部本地知识库 FTS5、传统参考书架与正文本地时光机统一使用 Node 22 / Electron 35 原生内置的 `node:sqlite`（`DatabaseSync`），严禁引入需 `node-gyp` / Python 编译的 `better-sqlite3` 等原生模块，保障三端纯 JS 打包稳定性。
7. **轻量化纯 JS 打包与产物隔离**：主进程内置纯 TS **Pi Harness**（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`），不再捆绑大体积外部 CLI 二进制（`electron-builder.yml` 保持零 `resources/bin` 依赖并排除已打包入 `out/main` 的冗余大型 SDK）；`release/` 与临时打包产物严禁进入 Git 跟踪。
8. **品牌解耦、升级兼容与防屎山约束**：应用名称（`矢车菊` / `Centaurea`）、ID、更新源与稳定 `userData` 目录名（`APP_USER_DATA_DIR_NAME = "Novel Studio"`，保障跨版升级零数据丢失）统一定义在 `src/shared/brand.ts`；编辑器核心（`src/renderer/editor/`）与可插拔特性（`src/renderer/features/{expansion,foreshadow,entity-links}/`）严守单向插件解耦边界（由 `tests/repo-hygiene.test.ts` 静态门禁守护）；职责单一、类型严格（`strict: true`），单源码文件原则上控制在 `200 ~ 450` 行以内，杜绝巨石组件与上帝类。
9. **视觉 Token、公共控件与 IPC 鉴权约定**：除 `src/renderer/styles/tokens.css` 外严禁在其他样式或 TSX 中硬编码主题色值；表单下拉/开关/勾选/拖拽导入区统一复用 `src/renderer/components/ui/`（`FlatSelect`/`SwitchToggle`/`MinimalCheck`/`DropZoneBox`，全局零原生 `<select>`），弹窗外壳统一复用 `ModalShell.tsx`，平台快捷键格式化复用 `shortcut-label.ts`；所有 `ipcMain.handle` 强制通过 `assertTrustedIpcSender`，书架/技能导入/外部连接器变更等高权限操作额外强制 `requireMainWindow: true`（缺失或非主窗时 fail-closed），跨窗口 `board:changed`/`cards:changed` 严格按 `bookRoot` 隔离广播。

## 3. 目录与模块职责
```text
novel-studio-app/
├── .github/workflows/       # GitHub Actions CI（三端门禁）与 Release（v* 四目标发版 + 标签版本门禁）
├── build/                   # 矢车菊应用图标矢量源 icon.svg、512×512 PNG icon.png 及捆绑 OFL 1.1 字体许可证（licenses/fonts/）
├── docs/                    # 项目工程与迭代文档中心（详见第 4 节文档规范）
│   ├── plans/               # 版本开发方案（按目标开发版本命名：v0.1.0.md、v0.2.0.md、v0.3.0.md ...）
│   ├── feedback/            # 版本使用反馈与迭代需求（按被测版本命名：v0.1.0.md、v0.2.0.md ...）
│   ├── adr/                 # 跨版本重大架构决策记录（NNNN-topic.md）
│   └── releases/            # 各版本发布说明与跨平台验收摘要（v0.1.0.md、v0.2.0.md、v0.3.0.md ...）
├── electron-builder.yml     # 跨平台打包配置（productName: 矢车菊，Centaurea-* 制品名，AppImage/deb、NSIS、DMG，排除非 woff2 与冗余字体包）
├── scripts/
│   ├── check-licenses.mjs   # 递归遍历 node_modules 的 MIT/Permissive 许可证门禁（含 UNLICENSED/UNKNOWN 拦截）
│   ├── generate-icon.mjs    # 纯 Node + node:zlib 零依赖生成 512×512 抗锯齿矢车菊 PNG 图标
│   └── verify-update-manifest.mjs # Release 更新清单版本、体积、SHA-512 与 NSIS blockmap 校验脚本
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量、窗口顶栏配色（window-chrome-config.ts）、书架契约（bookshelf-types.ts）、独立卡片契约（card-types.ts）、看板 v3（board-types.ts）、外部知识库连接器契约（kb-connector-types.ts）与纯算法
│   ├── main/
│   │   ├── agent/           # 主进程内置 PiAssistantRunner、动态探测外部/自定义 CLI 驱动（cli-drivers/ + acp-client + 8 档思考强度归一化）、>=1 轮切模型即时交接（assistant-handoff.ts）、31 工具 HTTP MCP Server（含 5 项 card_* 工具）、Checkpoint、SkillsManager（安全暂存替换 + unsafeOriginalName 校验）
│   │   ├── book/            # 沙盒 FS、单书索引、码字统计、伏笔旁路存储、独立卡片存储（card-store.ts）、看板 v1/v2→v3 无损迁移与旧版备份（board-migration.ts）、大纲预设扫描（outline-scanner.ts）、关系图谱、时光机、顺序感知导出器与流式 ZIP 预算守卫
│   │   ├── ipc/             # 按领域拆分的 IPC 处理器（workspace/editor/foreshadow/cards/board/settings/assistant/m5/kb/kb-connector/session/updater，全量 assertTrustedIpcSender + 高权限 requireMainWindow）
│   │   ├── llm/             # 通用 API 连接池与实时 `/v1/models` 拉取（api-connection-manager.ts / api-connection-http.ts）、Pi 模型工厂（支持显式 off 关停/xhigh/max/Claude 自适应思考）、无状态 StatelessExpansionRunner 与 SSE 解析
│   │   ├── reference/       # Agent 自适应外部知识库连接器（kb-connector-store.ts / kb-readonly-primitives.ts / kb-external-mcp.ts / kb-agent-onboarding.ts）+ 轻量内置参考书架（kb-* + FTS5）
│   │   ├── updater/         # 基于 electron-updater 与 GitHub Releases 的应用内自动更新服务（静默覆盖重启安装）
│   │   ├── window/          # 三端无原生菜单栏与一体化自定义顶栏 overlay 协调（window-chrome.ts）
│   │   ├── workspace/       # 书架聚合与封面安全校验（bookshelf-catalog.ts）、双模式书库管理、跨文件搜索、chokidar 监听、崩溃草稿恢复、会话恢复与默认自动保存全局设置持久化
│   │   ├── secret-vault.ts  # safeStorage / AES-256-GCM 跨平台加密密钥库
│   │   └── index.ts         # Electron 主进程入口（锁定 userData 为 Novel Studio）、按 bookRoot 隔离事件广播、窗口关闭三态协调、统一退出清理与外链拦截
│   ├── preload/             # contextIsolation + sandbox: true 的安全 IPC 桥（window.novelApi + webUtils + clipboard）
│   └── renderer/
│       ├── assistant/       # 右侧创作助手（气泡消息流、/、@、Alt+L 胶囊、当前打开文档感知、本书记忆入口、知识库优先开关与来源胶囊、charDiff 审阅、权威切模型交接提示条）
│       ├── board/           # Alt+B 故事线白板 v3（便签式卡片直编、左键框选/拖动切换与 Ctrl+滚轮缩放、自由缩放嵌套画框与联动拖拽、折线段/整图导出为新卡片）
│       ├── canvas-graph/    # JSON Canvas 1.0 .canvas 白板与 force-graph 人物设定关系图谱
│       ├── cards/           # 一等公民卡片盒面板（CardBoxPanel）、编辑区置顶悬浮便签层（FloatingStickyCards，最多 3 张跨切章常驻）与溯源卡片项
│       ├── components/      # 去「默认风」公共控件库（ui/FlatSelect/SwitchToggle/MinimalCheck/DropZoneBox/PathToken）与「渠道 / 模型 / 思考强度」三段独立选择器
│       ├── editor/          # 无源码感 CM6 核心编辑器（永久隐藏 #/YAML、四档字号与按字号折叠、6 色标记、字体/排版与背景/实虚网格线浮层、紧凑纵向右键菜单、EditorFeaturePlugin 插槽协议）
│       ├── features/        # 可插拔独立特性模块（expansion 原位扩写 / foreshadow 伏笔标记与列表 / entity-links 双链与词条悬停卡片）
│       ├── home/            # 启动「书架主页（BookshelfHomeView）」与新建/封面裁剪/导入本地单书弹窗
│       ├── layout/          # 单层一体化顶栏（[书架]|[当前作品] 标签，返架保活编辑器）、Dockview 四区外壳、最右侧多功能垂直窄轨（助手/卡片盒/双栏对照/知识库/伏笔/弹窗收到侧栏）、可拖拽调高底部看板抽屉与命令面板
│       ├── settings/        # 设置中心（通用 API 连接管理、AI 渠道/模型/思考配置、Skills 拖拽导入、精简外部知识库连接器、关于与更新）与导出预览弹窗
│       ├── stores/          # Zustand 状态仓库（workspace/card/board/assistant/settings/editor-prefs/foreshadow/draft/updater）
│       └── styles/          # 捆绑 OFL 1.1 中文字体（思源黑体/思源宋体/霞鹜文楷/Inter）、6 套精选一体式 Design Tokens 与模块样式
└── tests/                   # 40 套 Vitest 自动化测试（191 用例，os.tmpdir() 隔离 + 仓库卫生/解耦架构/IPC 鉴权/跨模型审阅安全回归门禁）
```

## 4. 文档存放与版本迭代流转规范

为保证跨会话协作、需求追溯与工程质量闭环，项目文档按职责严格分层存放，禁止在根目录随意散落零散方案或反馈文件：

1. **版本开发方案（`docs/plans/`）**
   - **命名规范**：以**即将开发的目标版本号**命名，格式为 `v<major>.<minor>.<patch>.md`（如初始方案 `docs/plans/v0.1.0.md`，规划 0.2.0 版本时落盘为 `docs/plans/v0.2.0.md`）。
   - **职责边界**：记录目标版本的产品范围、架构设计、模块拆分、风险评估、里程碑施工计划与发布验收标准。
2. **版本使用反馈与需求汇总（`docs/feedback/`）**
   - **命名规范**：以**实际试用/被测的版本号**命名，格式为 `v<major>.<minor>.<patch>.md`（如试用 `0.1.0` 后的反馈与下一版待办需求统一归档为 `docs/feedback/v0.1.0.md`）。
   - **职责边界**：集中记录真实试用缺陷（P0–P3 复现步骤）、用户体验痛点与面向下一版的功能/架构需求；**仅陈述问题、需求与验收关注点，不混写具体施工方案**，保持需求输入与工程方案解耦。
   - **迭代前置红线**：**每次开启新版本迭代规划前，规划者必须先完整阅读上一版本的 `docs/feedback/v<prev>.md`（以及 `AGENTS.md` 与 `HANDOFF.md`），梳理全部待改进项与需求优先级后，再起草新版本的 `docs/plans/v<next>.md`**。
3. **架构决策记录（`docs/adr/`）**
   - **命名规范**：`NNNN-short-kebab-title.md`（见 `docs/adr/README.md`）。
   - **职责边界**：沉淀跨版本长期生效的重大技术选型与架构取舍（如替换内置 Agent Harness、重构本地知识库索引或安全边界），避免后续会话重复推翻关键决定；局部修复与常规 UI 改动不写 ADR。
4. **版本发布记录（`docs/releases/`）**
   - **命名规范**：以**已发布的版本号**命名，格式为 `v<major>.<minor>.<patch>.md`（如 `docs/releases/v0.1.0.md`）。
   - **职责边界**：沉淀面向用户的版本变更说明、跨平台门禁与构建校验摘要，作为 GitHub Release Notes 的单一事实来源。
5. **根目录常驻文档各司其职**
   - `README.md`：对外项目主页（核心特性、快捷键、开发构建与发版指南）。
   - `AGENTS.md`：长期有效的工程红线、目录职责、文档流转准则与验证命令（不堆砌阶段流水账）。
   - `HANDOFF.md`：滚动维护的当前阶段交接台账（当前所处版本、近期已完成事项、验证结果与下一步交接入口）。
   - *注：公开仓库内所有 `docs/` 文件同样严守「零私料、零个人路径、零密钥」红线；外层工作区 `../novel-studio-handoff/` 仅作项目启动期历史只读参考，不再作为活跃文档入口。*

## 5. 常用开发与验证命令
在 `novel-studio-app/` 目录下执行：
- 安装依赖：`npm install`
- 许可证合规扫描：`npm run check-licenses`
- 严格类型检查：`npm run typecheck`
- 自动化测试（`os.tmpdir()` 隔离）：`npm test`
- 生产构建：`npm run build`
- 本地开发启动：`npm run dev`
- 生成应用图标（`build/icon.png`）：`npm run generate:icon`
- 本地目录预打包（验证 `release/linux-unpacked` 等）：`npm run package:dir`
- 平台安装包构建：`npm run package:linux` / `npm run package:win` / `npm run package:mac`
