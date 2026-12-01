# Novel Studio

一款面向大众、采用 **MIT 开源协议** 的本地优先跨平台小说创作桌面工作台（基于 Electron + React 19 + TypeScript + CodeMirror 6 + Dockview + 原生 `node:sqlite` + 内置 OpenCode ACP）。

---

## 核心特性

- **双模式纯文本书库**：自动识别多书总书库（`vault`）与单书专享目录（`single-book`），以磁盘上的标准 `.md` 与 `.canvas` 为唯一真相源，原生兼容 Obsidian 小说库；通过 `.novel-studio/order.json` 持久化章节与分卷排序，绝不强改你的章节文件名。
- **CodeMirror 6 小说增强编辑与 `Alt+E` 原位扩写**：
  - 支持 Live Preview 实时隐藏源码符号、中文段首两字缩进、打字机居中、单书 `[[双链]]` 自动补全与 `Ctrl/Cmd+Click`（`Shift` 右侧分栏）跳转、正文防吃书词条淡色虚线悬停卡片、底部反链面板与纯净字数统计。
  - 支持全半角 `()` / `(())` / `(AI:...)` 原位括号扩写（`Alt+E` / `Alt+Shift+E`），自动召回关联人物/设定、支持多版本流式对比、逐条审阅采纳（不满意两次 `Esc` 安全撤回，绝不污染原稿）。
- **多通道 Agent Harness 与 `正文/` 硬性只读保护**：
  - 集成内置开源 `opencode acp` 引擎、自动探测本机 `opencode` / `gemini` / `claude` / `codex` / `agy` CLI，并提供零 CLI 的内置直连引擎。
  - 内置 **十大平台一键填 Key 向导**（DeepSeek、Kimi、硅基流动、通义千问、智谱、OpenRouter、OpenAI、Anthropic、Gemini、Ollama），API Key 通过系统密钥库 / AES-256-GCM `SecretVault` 加密落盘，隔离配置仅使用 `{env:...}` 占位符。
  - 通过本地受控 HTTP MCP Server 暴露 16 项工具，**底层文件系统拦截一切对 `正文/` 的写入**（`FORBIDDEN_MANUSCRIPT_WRITE`），AI 仅可受控读写大纲/人物/设定/看板/`AGENTS.md`/`创作日志.md`，每次写入均生成滚动 Checkpoint 支持逆序一键撤回；内置中立 `SKILL.md` 技能容器。
- **`Alt+B` 图形化故事看板、`.canvas` 白板与关系图谱**：
  - 底部弹性故事看板抽屉（支持拆出独立 Electron 副窗口并跨窗实时联动）：多故事线卡片连线墙、最多 4 条自定义故事/情绪起伏折线图（节点拖拽改值联动正文）、自动聚合+自定义树状卷纲。
  - 原生支持 JSON Canvas 1.0（`.canvas`）自由白板编辑（无缝兼容 Obsidian Canvas）及轻量力导向人物/设定关系图谱。
- **本地参考书架（FTS5）与外部只读库挂载**：
  - 零 C++ 本地编译依赖，直接复用 Node 22 / Electron 35 原生 `node:sqlite` + FTS5 + 繁简归一化分词，支持 GB18030/GBK/UTF-8 TXT 零乱码分卷导入、EPUB/MD 导入，支持挂载外部只读 `reference-v2.sqlite` 并通过右侧 `/search` 与双向分页证据阅读器一键引用到对话。
- **正文本地时光机与顺序感知导出**：
  - 仅针对 `正文/**/*.md` 的 SHA-256 去重本地快照时光机（保留最近 200 版，字符级红删绿增 Diff，恢复前强制自动备份）。
  - 严格按 `.novel-studio/order.json` 顺序剥离扩写提示与双链，一键导出整书或分卷为 UTF-8 `.txt`、合规 EPUB 3（`.epub`）与 `.docx`。

---

## 常用快捷键一览

> macOS 用户请将 `Ctrl` 替换为 `Cmd`。

| 快捷键 | 功能 | 说明 |
| --- | --- | --- |
| `Ctrl+P` | 全局命令与文件跳转面板 | 模糊搜索全书文件并执行常用工作台动作 |
| `Ctrl+Shift+F` | 切换左侧全局全文搜索 | 按正文 / 大纲 / 设定分组实时检索 |
| `Alt+E` | 原位括号扩写 | 在当前光标所在的 `()` / `(())` / `(AI:...)` 处唤起或直接流式扩写 |
| `Alt+Shift+E` | 带设定弹窗的精细扩写 | 强制打开参数弹窗，自由勾选关联设定、篇幅与补充要求 |
| `F2` | 跳至下一处待扩写括号 | 快速定位本章中的下一处扩写括号标记 |
| `Alt+L` | 投递选中正文至右侧助手 | 将选中段落或当前行作为引用胶囊发往右侧创作助手 |
| `Alt+B` | 唤起 / 收起底部故事看板 | 切换故事线卡片墙、起伏折线图与树状卷纲 |
| `Ctrl+Shift+C` | 一键复制纯净正文 | 去除 Markdown 标记、双链括号与未采纳扩写提示后复制 |
| `Ctrl+S` | 保存当前文件 | 将编辑器 / `.canvas` 白板改动写回磁盘并记录快照 |
| `F11` / `Ctrl+Shift+Enter` | 切换专注写作模式 | 收起周边面板，专注中央稿纸 |

---

## 环境要求与开发构建

### 环境要求
- **Node.js >= 22**（强依赖 Node 22 / Electron 35 内置 `node:sqlite`）
- **npm**（随 Node 22 附带）

### 本地开发与质量门禁
```bash
# 1. 安装依赖
npm install

# 2. 四项工程门禁（许可证合规、严格类型检查、Vitest 测试、生产构建）
npm run check-licenses
npm run typecheck
npm test
npm run build

# 3. 启动本地开发模式
npm run dev
```

### 拉取内置 OpenCode 引擎与三端打包
默认仓库与 Git 记录不包含大体积二进制，打包前可按平台自动拉取 MIT 协议的 `opencode` 二进制至 `resources/bin/`（已被 `.gitignore` 忽略）：

```bash
# 预览当前平台下载计划（不实际联网写入）
node scripts/fetch-opencode.mjs --dry-run

# 拉取当前平台内置 opencode 二进制（可选传入 --platform / --arch）
npm run fetch:opencode

# 重新生成 512x512 应用图标 PNG（build/icon.png）
npm run generate:icon

# 本地解压目录打包（快速验证打包结构）
npm run package:dir

# 打包各平台安装包（产物输出至 release/）
npm run package:linux   # AppImage + deb（含 latest-linux.yml 更新清单）
npm run package:win     # Windows x64 NSIS 安装包（含 latest.yml 更新清单）
npm run package:mac     # macOS arm64 / x64 DMG 镜像
```

### 应用内自动更新与发版流程
- **软件内更新**：内置基于 `electron-updater`（MIT）的应用内更新能力，支持启动静默检查、设置中心「关于与更新」一键检查与进度下载、重启安装前自动保存未保存草稿。
  - **Windows（NSIS 安装包）与 Linux（AppImage）**：直接从 GitHub Releases 读取 `latest.yml` / `latest-linux.yml`，在应用内下载并通过 SHA-512 校验后一键重启升级。
  - **macOS（无签名开源 DMG）与 Linux `.deb`**：应用内检测新版本并展示更新日志，一键打开对应 GitHub Release 下载页覆盖安装（保留全部本地书库与配置）。
- **触发新版发布**：更新 `package.json` 中的 `version` 并推送 `vX.Y.Z` 标签（如 `git tag -a v0.1.0 -m "Release v0.1.0" && git push origin v0.1.0`）。GitHub Actions 在 Windows x64、Linux x64、macOS arm64 和 macOS x64 上构建安装包并运行内置 OpenCode 冒烟检查。发布前校验 Windows 和 Linux 更新清单与制品的版本、大小和 SHA-512，并检查 Windows 安装包的 `.blockmap`。

---

## 项目结构概览

```text
novel-studio-app/
├── .github/workflows/       # GitHub Actions CI（三端门禁）与 Release（v* 标签自动发版）
├── build/                   # 应用图标矢量源（icon.svg）与生成脚本产出的 512×512 PNG（icon.png）
├── docs/                    # 项目文档中心（plans 版本方案 / feedback 使用反馈 / adr 架构决策 / releases 发布记录）
├── electron-builder.yml     # 跨平台打包配置（AppImage/deb、NSIS、DMG）
├── resources/bin/           # 打包时注入的内置 opencode 二进制目录（仅保留 .gitkeep）
├── scripts/
│   ├── check-licenses.mjs   # 递归扫描 node_modules 与 SPDX 表达式的 MIT 合规门禁
│   ├── fetch-opencode.mjs   # 三端 6 架构 opencode 二进制拉取与 SHA-256 校验脚本
│   └── generate-icon.mjs    # 零额外依赖生成抗锯齿 512×512 RGBA PNG 图标脚本
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量与纯文本算法
│   ├── main/                # Electron 主进程、SecretVault、沙盒 FS、Agent/MCP/LLM 与参考书架
│   ├── preload/             # contextIsolation: true 的安全 IPC 桥（window.novelApi）
│   └── renderer/            # React 19 工作台、CM6 编辑器、右侧助手、看板、白板与设置弹窗
└── tests/                   # Vitest 自动化测试套件（os.tmpdir() 隔离 + 全仓卫生门禁）
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。所有引入的第三方依赖均通过 `npm run check-licenses` 门禁校验，确保兼容 MIT 及同类宽松开源协议。
