# AGENTS.md — Novel Studio 开发与协作规范

> 本文档供人类贡献者与 AI Agent 阅读，沉淀项目长期有效的目录职责、架构约束、安全红线与验证命令。

## 1. 项目简介
**Novel Studio** 是一款基于 **MIT 协议** 开源的跨平台本地优先小说创作桌面工作台（Electron + React 19 + TypeScript + CodeMirror 6 + Dockview + react-arborist + `@xyflow/react` + `force-graph` + 内置 OpenCode ACP + 多本机 CLI 探测）。

- 数据底座为磁盘上的纯文本 `.md`（以及标准 JSON Canvas 1.0 `.canvas`）文件夹，兼容 Obsidian 小说库。
- 支持多书总书库模式（`vault`）与单书专享模式（`single-book`）自动识别。

## 2. 不可违背的工程红线
1. **正文只读沙盒（`正文/`）**：AI Agent 及一切自动化写入工具严禁写入、patch 或覆盖 `正文/**`（必须由 `VaultBookAdapter` 拦截并抛出 `FORBIDDEN_MANUSCRIPT_WRITE`）。正文仅可由作者本人编辑或通过原位扩写审阅后显式采纳。
2. **单书 `realpath` 边界**：文件读写必须通过 `realpathSync` 锁死在 `bookRoot` 内，拦截 `..` 路径穿越、空字节、符号链接逃逸与 `.git`/`.obsidian`/`.trash` 等隐藏目录；随书配置仅开放受控校验的 `.novel-studio/{board,order,book}.json`。
3. **大众泛化与零私料**：严禁在公开仓库或安装包中夹带任何私人写作流派教材或私有拆书数据库；技能系统保持中立开放容器（用户自行导入标准 `SKILL.md`）。
4. **MIT 协议纯净门禁**：严禁引入任何 `GPL`、`AGPL`、`LGPL`（静态/强传染）、`FCL`、`SSPL`、`BUSL` 依赖；每次新增依赖后必须通过 `npm run check-licenses`。
5. **全跨平台零硬编码**：严禁出现仅限 Windows 的硬编码（如 `powershell.exe`、`reg.exe`、硬编码 `.exe` 后缀或反斜杠路径假设）；默认在 Linux 原生开发、测试与打包，同时兼顾 Windows 与 macOS。
6. **品牌解耦**：应用名称、ID、数据目录名统一定义在 `src/shared/brand.ts`。
7. **防屎山模块化约束**：职责单一、类型严格（`strict: true`），单源码文件原则上控制在 `200 ~ 450` 行以内，杜绝巨石组件与上帝类。

## 3. 目录与模块职责
```text
novel-studio-app/
├── scripts/                 # 合规与构建辅助脚本（check-licenses.mjs、后续 fetch-opencode.mjs）
├── resources/bin/           # 打包时注入的开源 opencode 二进制（.gitignore 忽略）
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享类型、品牌常量与纯算法
│   ├── main/                # Electron 主进程、安全密钥库、沙盒文件服务、Agent/LLM/参考书架后端
│   ├── preload/             # contextIsolation: true 的安全 IPC 桥（window.novelApi）
│   └── renderer/            # React 19 前端工作台、全局设计系统 Token 与各功能模块
└── tests/                   # Vitest 单元测试与集成测试（全部基于 os.tmpdir() 隔离运行）
```

## 4. 常用开发与验证命令
在 `novel-studio-app/` 目录下执行：
- 安装依赖：`npm install`
- 许可证合规扫描：`npm run check-licenses`
- 严格类型检查：`npm run typecheck`
- 自动化测试（`os.tmpdir()` 隔离）：`npm test`
- 生产构建：`npm run build`
- 本地开发启动：`npm run dev`
