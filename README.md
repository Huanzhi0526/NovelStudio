# Novel Studio

一款面向大众、采用 **MIT 开源协议** 的本地优先跨平台小说创作桌面工作台（基于 Electron + React 19 + TypeScript + CodeMirror 6 + Dockview + 原生 `node:sqlite` + 内置 Pi Harness）。

---

## 核心特性

- **双模式纯文本书库与数据安全兜底**：
  - 自动识别多书总书库（`vault`）与单书专享目录（`single-book`），以磁盘上的标准 `.md` 与 `.canvas` 为唯一真相源，原生兼容 Obsidian 小说库；通过 `.novel-studio/order.json` 持久化章节与分卷排序，绝不强改章节文件名。
  - **防丢稿全链路闭环**：主/副窗口关闭、退出、切库与关标签统一三态确认（「保存并关闭 / 放弃修改 / 取消」），配合 `<userData>/draft-recovery/` 后台 1.2s 防抖崩溃草稿暂存、可选停笔自动保存、以及重启自动恢复上次标签页与光标滚动位置。
  - 统一分类新建与模板面板（自动递增默认章节序号、扫描自定义 `模板/` 目录）与空书库/新书引导。
- **CodeMirror 6 小说增强编辑与无状态 `Alt+E` 原位扩写**：
  - 支持 Live Preview 实时隐藏源码符号、中文段首两字缩进、打字机居中、单书 `[[双链]]` 自动补全与 `Ctrl/Cmd+Click`（`Shift` 右侧分栏）跳转、正文防吃书词条淡色虚线悬停卡片、底部反链面板与纯净字数统计。
  - 支持全半角 `()` / `(())` / `(AI:...)` 原位括号扩写（`Alt+E` / `Alt+Shift+E`）：与右侧创作助手**彻底解耦**（独立选择渠道/模型、无状态零工具、绝不污染助手记录）；支持多版本流式对比与审阅采纳；`Alt+Shift+E` 高级扩写弹窗支持按需附加最多 3 张本地知识库写作技巧/文风卡。
- **主进程内置 Pi Harness + 多协议外部/自定义 CLI 与 `正文/` 硬性只读保护**：
  - 内置纯 TypeScript **Pi Harness**（`@earendil-works/pi-agent-core` + `@earendil-works/pi-ai`），零外部二进制捆绑，开箱即用流式思考、回复与受控沙盒工具。
  - 支持 **十大平台一键填 Key 向导**（DeepSeek、Kimi、硅基流动、通义千问、智谱、OpenRouter、OpenAI、Anthropic、Gemini、Ollama），API Key 通过系统密钥库 / AES-256-GCM `SecretVault` 加密存储。
  - 多协议本机 CLI 驱动原生适配 `Antigravity (agy)`、`Codex`、`Claude Code`、`Gemini CLI`、`OpenCode`，并支持 **「+ 添加自定义 CLI」**（标准 ACP stdio 或非交互命令行），支持登录态/模型自动探测与就地级联切换。
  - 通过本地受控 HTTP MCP Server 暴露 **20 项工具**，**底层文件系统拦截一切对 `正文/` 的写入**（`FORBIDDEN_MANUSCRIPT_WRITE`），AI 仅可受控读写大纲/人物/设定/看板/`AGENTS.md`/`创作日志.md` 及只读检索知识库，每次写入生成滚动 Checkpoint 支持逆序一键撤回；内置中立 `SKILL.md` 技能容器与可开关的「当前打开文档」实时上下文感知胶囊。
- **零侵入外部本地知识库与「知识库优先输出」**：
  - 零 C++ 编译依赖，基于原生 `node:sqlite` + FTS5 + 繁简归一化分词，支持只读挂载任意多个本地知识库文件夹（对原文件夹 100% 零改动，索引独立缓存于 `userData`），兼容 `.md`、`.txt`（UTF-8 / GB18030 / GBK / Big5）、`.epub`、`.docx`、`.canvas`（同时保留单本参考书导入与外部 `reference-v2.sqlite` 兼容）。
  - 自适应双粒度索引（短篇技巧/方法论/设定卡保全文，长篇原著自动分卷切块）+ 创作助手三层「知识库优先输出」（目录地图 + 提问前 FTS5 技巧卡高权预检索 + 完整深读工具链与来源胶囊）。
  - 左侧栏常驻第 3 标签 **「知识库」**（`Ctrl/Cmd+Shift+K`），支持日常繁简检索、只读精读、一键复制摘录与引用到助手。
- **`Alt+B` 图形化故事看板、`.canvas` 白板与关系图谱**：
  - 底部弹性故事看板抽屉（支持拆出独立 Electron 副窗口并跨窗实时联动）：多故事线卡片连线墙、起伏折线图、自动聚合+自定义树状卷纲；章节重命名自动同步看板绑定路径，历史断链支持就地重绑。
  - 原生支持 JSON Canvas 1.0（`.canvas`）自由白板编辑及轻量力导向人物/设定关系图谱。
- **正文本地历史快照与顺序感知导出**：
  - 仅针对 `正文/**/*.md` 的 SHA-256 去重本地历史快照（保留最近 200 版，字符级红删绿增 Diff，恢复前强制自动备份）。
  - 导出前自动检查未保存章节、预览最终章节顺序与字数、支持章标题「智能合并去重」，一键导出整书或分卷为 UTF-8 `.txt`、合规 EPUB 3（`.epub`）与 `.docx`。

---

## 常用快捷键一览

> macOS 用户请将 `Ctrl` 替换为 `Cmd`。

| 快捷键 | 功能 | 说明 |
| --- | --- | --- |
| `Ctrl+P` | 全局命令与文件跳转面板 | 模糊搜索全书文件并执行常用工作台动作 |
| `Ctrl+Shift+F` | 切换左侧全书搜索 | 按正文 / 大纲 / 设定分组实时检索 |
| `Ctrl+Shift+K` | 切换左侧本地知识库 | 繁简检索已挂载外部知识库、只读精读与一键引用 |
| `Alt+E` | 原位括号扩写 | 在当前光标所在的 `()` / `(())` / `(AI:...)` 处唤起或直接流式扩写 |
| `Alt+Shift+E` | 带设定弹窗的精细扩写 | 打开参数弹窗，自由勾选关联设定、知识库技巧卡、篇幅与补充要求 |
| `F2` | 跳至下一处待扩写括号 | 快速定位本章中的下一处扩写括号标记 |
| `Alt+L` | 投递选中正文至右侧助手 | 将选中段落或当前行作为引用胶囊发往右侧创作助手 |
| `Alt+B` | 唤起 / 收起底部故事看板 | 切换故事线卡片墙、起伏折线图与树状卷纲 |
| `Ctrl+Shift+C` | 一键复制纯净正文 | 去除 Markdown 标记、双链括号与未采纳扩写提示后复制 |
| `Ctrl+S` | 保存当前文件 | 将编辑器 / `.canvas` 白板改动写回磁盘并记录历史快照 |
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

### 跨平台打包
得益于内置纯 TypeScript Pi Harness，打包全程无需预先下载任何大体积外部二进制：

```bash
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
- **软件内更新**：内置基于 `electron-updater`（MIT）的应用内更新能力，支持启动静默检查、设置中心「关于与更新」一键检查与进度下载、重启安装前自动检查并保存全部窗口未保存草稿。
  - **Windows（NSIS 安装包）与 Linux（AppImage）**：直接从 GitHub Releases 读取 `latest.yml` / `latest-linux.yml`，在应用内下载并通过 SHA-512 校验后一键重启升级。
  - **macOS（无签名开源 DMG）与 Linux `.deb`**：应用内检测新版本并展示更新日志，一键打开对应 GitHub Release 下载页覆盖安装（保留全部本地书库与配置）。
- **触发新版发布**：更新 `package.json`（及 `package-lock.json`、`src/shared/brand.ts`）中的 `version` 并推送 `vX.Y.Z` 标签（如 `git tag -a v0.2.0 -m "Release v0.2.0" && git push origin v0.2.0`）。GitHub Actions 在 Windows x64、Linux x64、macOS arm64 和 macOS x64 上执行完整门禁、构建安装包并校验更新清单（版本、体积、SHA-512 与 `.blockmap`）后自动发布 GitHub Release。

---

## 项目结构概览

```text
novel-studio-app/
├── .github/workflows/       # GitHub Actions CI（三端门禁）与 Release（v* 标签四目标自动发版）
├── build/                   # 应用图标矢量源（icon.svg）与生成脚本产出的 512×512 PNG（icon.png）
├── docs/                    # 项目文档中心（plans 版本方案 / feedback 使用反馈 / adr 架构决策 / releases 发布记录）
├── electron-builder.yml     # 跨平台轻量化打包配置（AppImage/deb、NSIS、DMG）
├── scripts/
│   ├── check-licenses.mjs   # 递归扫描 node_modules 与 SPDX 表达式的 MIT 合规门禁
│   ├── generate-icon.mjs    # 零额外依赖生成抗锯齿 512×512 RGBA PNG 图标脚本
│   └── verify-update-manifest.mjs # 更新清单完整性校验脚本
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量与纯文本算法
│   ├── main/                # Electron 主进程、SecretVault、沙盒 FS、Pi/CLI 引擎、20 工具 MCP 与本地知识库
│   ├── preload/             # contextIsolation: true 的安全 IPC 桥（window.novelApi）
│   └── renderer/            # React 19 工作台、CM6 编辑器、右侧助手、知识库面板、看板、白板与设置弹窗
└── tests/                   # 28 套 Vitest 自动化测试套件（os.tmpdir() 隔离 + 全仓卫生与 IPC 鉴权门禁）
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。所有引入的第三方依赖均通过 `npm run check-licenses` 门禁校验，确保兼容 MIT 及同类宽松开源协议。
