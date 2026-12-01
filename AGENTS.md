# AGENTS.md — Novel Studio 开发与协作规范

> 本文档供人类贡献者与 AI Agent 阅读，沉淀项目长期有效的目录职责、架构约束、安全红线与验证命令。

## 1. 项目简介
**Novel Studio** 是一款基于 **MIT 协议** 开源的跨平台本地优先小说创作桌面工作台（Electron 35 + React 19 + TypeScript 5.8 + CodeMirror 6 + Dockview + react-arborist + `@xyflow/react` + `force-graph` + 原生 `node:sqlite` + 内置 OpenCode ACP + 多本机 CLI 探测）。

- 数据底座为磁盘上的纯文本 `.md`（以及标准 JSON Canvas 1.0 `.canvas`）文件夹，兼容 Obsidian 小说库。
- 支持多书总书库模式（`vault`）与单书专享模式（`single-book`）自动识别。

## 2. 不可违背的工程红线
1. **正文只读沙盒（`正文/`）**：AI Agent 及一切自动化写入工具严禁写入、patch 或覆盖 `正文/**`（必须由 `VaultBookAdapter` 拦截并抛出 `FORBIDDEN_MANUSCRIPT_WRITE`）。正文仅可由作者本人编辑或通过原位扩写审阅后显式采纳。
2. **单书 `realpath` 边界**：文件读写必须通过 `realpathSync` 锁死在 `bookRoot` 内，拦截 `..` 路径穿越、空字节、符号链接逃逸与 `.git`/`.obsidian`/`.trash` 等隐藏目录；随书配置仅开放受控校验的 `.novel-studio/{board,order,book}.json`。
3. **大众泛化与零私料**：严禁在公开仓库或安装包中夹带任何私人写作流派教材或私有拆书数据库；技能系统保持中立开放容器（用户自行导入标准 `SKILL.md`）。`tests/repo-hygiene.test.ts` 对 `src/`、`scripts/` 与根目录配置文件执行自动化门禁校验。
4. **MIT 协议纯净门禁**：严禁引入任何 `GPL`、`AGPL`、`LGPL`（静态/强传染）、`FCL`、`SSPL`、`BUSL` 或 `UNLICENSED`/`UNKNOWN` 依赖；每次新增依赖后必须通过 `npm run check-licenses`。
5. **全跨平台零硬编码**：严禁出现仅限 Windows 的硬编码（如 `powershell.exe`、`reg.exe`、硬编码 `.exe` 后缀或反斜杠路径假设）；默认在 Linux 原生开发、测试与打包，同时兼顾 Windows 与 macOS。
6. **零原生 C++ 编译依赖（`node:sqlite`）**：参考书架 FTS5 与正文本地时光机统一使用 Node 22 / Electron 35 原生内置的 `node:sqlite`（`DatabaseSync`），严禁引入需 `node-gyp` / Python 编译的 `better-sqlite3` 等原生模块，保障三端纯 JS 打包稳定性。
7. **打包资源路径对齐**：`electron-builder.yml` 通过 `extraResources` 将 `resources/bin`（排除 `.gitkeep`）映射到应用包 `bin` 目录，与 `src/main/agent/harness-registry.ts` 中 `join(process.resourcesPath, "bin")` 严格对齐；`release/` 与 `resources/bin/*` 二进制严禁进入 Git 跟踪。
8. **品牌解耦与防屎山约束**：应用名称、ID、数据目录名统一定义在 `src/shared/brand.ts`；职责单一、类型严格（`strict: true`），单源码文件原则上控制在 `200 ~ 450` 行以内，杜绝巨石组件与上帝类。
9. **视觉 Token 与公共组件约定**：除 `src/renderer/styles/tokens.css` 外严禁在其他样式或 TSX 中硬编码主题色值；全局按钮、徽标、输入框、原生 `<dialog>` 弹窗外壳（`src/renderer/layout/ModalShell.tsx`）与平台快捷键格式化（`src/shared/shortcut-label.ts`）统一复用公共实现，禁止在业务模块重复定义同名样式或 window 级全局 `Esc` 监听；布局预算由 `useLayoutBudget.ts` 保障写作区保底宽度 ≥ 560px。
10. **构建、打包与发版分工约定**：后续涉及应用构建、跨平台打包（`electron-builder`）、CI/Release 流水线排障与版本发布等工作，优先统一委派给 **GPT Sol**（Codex `gpt-6.2-sol`）负责执行与校验。

## 3. 目录与模块职责
```text
novel-studio-app/
├── .github/workflows/       # GitHub Actions CI（三端门禁）与 Release（v* 四目标发版）
├── build/                   # 应用图标矢量源 icon.svg 与 512×512 RGBA PNG icon.png
├── electron-builder.yml     # 跨平台打包配置（Linux AppImage/deb、Windows NSIS、macOS DMG）
├── resources/bin/           # 打包时注入的开源 opencode 二进制（.gitignore 忽略）
├── scripts/
│   ├── check-licenses.mjs   # 递归遍历 node_modules 的 MIT/Permissive 许可证门禁（含 UNLICENSED/UNKNOWN 拦截）
│   ├── fetch-opencode.mjs   # 跨平台 6 架构 opencode 二进制自动下载、解压与 SHA-256 校验
│   └── generate-icon.mjs    # 纯 Node + node:zlib 零依赖生成 512×512 抗锯齿 PNG 图标
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量与纯算法（diff/markdown-clean/materials-rank 等）
│   ├── main/
│   │   ├── agent/           # ACP 客户端、HarnessRegistry、16 工具 HTTP MCP Server、Checkpoint、SkillsManager
│   │   ├── book/            # 沙盒 FS、单书索引、码字统计、关系图谱、大纲扫描、时光机、顺序感知导出器
│   │   ├── ipc/             # 按领域拆分的 IPC 处理器（workspace/editor/board/settings/assistant/m5/updater）
│   │   ├── llm/             # 十大平台预设、OpenAI/Anthropic SSE 解析、DirectExpansionEngine
│   │   ├── reference/       # 基于 node:sqlite FTS5 的繁简归一化参考书架与外部只读 DB 挂载
│   │   ├── updater/         # 基于 electron-updater 与 GitHub Releases 的跨平台应用内自动更新服务
│   │   ├── workspace/       # 双模式书库管理、跨文件搜索、chokidar 监听与全局设置持久化
│   │   ├── secret-vault.ts  # safeStorage / AES-256-GCM 跨平台加密密钥库
│   │   └── index.ts         # Electron 主进程入口、窗口管理、统一退出清理与外链拦截
│   ├── preload/             # contextIsolation + sandbox: true 的安全 IPC 桥（window.novelApi + webUtils）
│   └── renderer/
│       ├── assistant/       # 右侧创作助手（/、@、Alt+L 胶囊、工具轨迹、charDiff 审阅、证据阅读弹窗）
│       ├── board/           # Alt+B 图形化故事看板（故事线卡片墙、起伏折线图、树状卷纲）
│       ├── canvas-graph/    # JSON Canvas 1.0 .canvas 白板与 force-graph 人物设定关系图谱
│       ├── editor/          # CodeMirror 6 Live Preview 编辑器、8 大扩展、Alt+E 原位扩写与时光机抽屉
│       ├── layout/          # Dockview 四区外壳、react-arborist 拖拽树、命令面板、独立副窗口
│       ├── settings/        # 设置中心（十大平台向导、Harness 探测、Skills 管理、参考书架、关于与更新）与导出弹窗
│       ├── stores/          # Zustand 状态仓库（workspace/board/assistant/settings/editor-prefs/draft/updater）
│       └── styles/          # 温润纸墨 / 深夜墨韵 / 护眼微黄三套 Design Tokens 与模块样式
└── tests/                   # 21 套 Vitest 自动化测试（os.tmpdir() 隔离 + 全仓卫生门禁）
```

## 4. 常用开发与验证命令
在 `novel-studio-app/` 目录下执行：
- 安装依赖：`npm install`
- 许可证合规扫描：`npm run check-licenses`
- 严格类型检查：`npm run typecheck`
- 自动化测试（`os.tmpdir()` 隔离）：`npm test`
- 生产构建：`npm run build`
- 本地开发启动：`npm run dev`
- 生成应用图标（`build/icon.png`）：`npm run generate:icon`
- 拉取内置 OpenCode 二进制（支持 `--dry-run` / `--platform` / `--arch`）：`npm run fetch:opencode`
- 本地目录预打包（验证 `release/linux-unpacked` 等）：`npm run package:dir`
- 平台安装包构建：`npm run package:linux` / `npm run package:win` / `npm run package:mac`
