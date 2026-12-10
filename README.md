<div align="center">

<img src="./build/icon.svg" alt="矢车菊 Centaurea 图标" width="84" height="84" />

# 矢车菊 · Centaurea

**和 AI 一起写长篇 —— 本地优先、开源免费的中文小说创作桌面工作台**

[![官方网站](https://img.shields.io/badge/官网直连下载-huanzhi.me-4c6ef5?style=flat-square)](https://huanzhi.me)
[![最新版本](https://img.shields.io/github/v/release/Huanzhi0526/NovelStudio?style=flat-square&label=Release&color=748ffc)](https://github.com/Huanzhi0526/NovelStudio/releases)
[![开源协议](https://img.shields.io/badge/License-MIT-51cf66?style=flat-square)](./LICENSE)
[![全平台支持](https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-66d9e8?style=flat-square)](https://huanzhi.me/#download)

[官网国内直连下载](https://huanzhi.me) · [GitHub Releases](https://github.com/Huanzhi0526/NovelStudio/releases) · [更新日志](./docs/releases/v1.0.0.md) · [问题反馈](https://github.com/Huanzhi0526/NovelStudio/issues)

</div>

![矢车菊工作台全景](./docs/assets/workbench-hero.webp)

---

## 为什么做矢车菊？

写几十万字长篇时，最打断思路的往往不是卡文，而是到处找设定、在网页和编辑器之间来回复制粘贴，以及换个对话 AI 就把前面的人设和伏笔忘得一干二净。

**矢车菊（Centaurea）** 把写作环境与 AI 助手放进同一个本地桌面工作台里，只坚持三件事：

1. **书稿永远在你自己的硬盘里**：正文、大纲、人物、设定全都是普通 `.md` 文件，不绑定云端、不锁格式。
2. **用你已经拥有的 AI，或填一个 API Key 就能写**：支持通过官方 CLI 的 **ACP 标准协议**复用已有账号额度，也内置 **Pi 引擎**直接填 Key 开写，不赚差价、不额外收费。
3. **AI 永远记得“这一本书”**：每本书都有独立的 `AGENTS.md` 与 `创作日志.md`，换模型、换会话、隔几个月回来续写，它依然懂你的世界观和文风。

---

## 核心功能一览

### 1. 人机协作，一切皆 Markdown
每部作品都是硬盘里的一个普通文件夹（`正文/`、`大纲/`、`人物/`、`设定/` 及根目录 `AGENTS.md`、`创作日志.md`），随书配置仅存放在 `.novel-studio/` 下的少量 JSON。

- **无缝兼容与导出**：可直接用 Obsidian 打开或用 Git 备份；直接打开已有 Markdown 文件夹即可开写，全书一键导出 **TXT / DOCX / EPUB**。
- **协作有边界，改错随时回退**：`正文/` 默认严格只读；仅在你显式授权后，内置 Pi、Claude Code 或 Codex 才可受控改写正文。任何写入前都会自动保存快照，改动清晰可见并支持**一键撤回**。

![一切皆 Markdown 与透明 Diff](./docs/assets/markdown-diff.webp)

### 2. 两种 AI 接入方式，怎么顺手怎么来

| 接入方式 | 适合谁 | 支持范围与说明 |
| :--- | :--- | :--- |
| **复用已有 CLI 额度（推荐）** | 已登录 CodeBuddy、Antigravity、Gemini、Claude Code、Codex 等服务的用户 | 通过官方 CLI 公开的 **ACP（Agent Client Protocol）** 标准接口在本机直连 **CodeBuddy**（WorkBuddy 同属腾讯 CodeBuddy 账号体系，可通过 CodeBuddy CLI 复用额度）、**Antigravity**、**Gemini CLI**、**Qoder**、**OpenCode**，以及 **Claude Code / Codex / 自定义 CLI**。 |
| **内置 Pi 引擎 · 填 Key 即用** | 不想折腾命令行、手头有 API Key 的作者 | 内置通用连接表单，支持 **OpenAI 兼容 / Anthropic / Google Gemini / 本地 Ollama** 四种协议，轻松接入 **DeepSeek、Kimi、智谱 GLM、通义千问** 等服务；密钥仅在本机加密保存，自带 **33 项受控作品工具**，中途切换模型自动交接上下文不断档。 |

> **合规与安全承诺**：外部 CLI 通道仅在你的电脑上启动官方命令行程序并通过其公开标准接口通信——**不做反向代理、不抓包、不读取或转存登录凭据、不转售额度**。具体额度与使用范围请以各服务官方条款为准；CodeBuddy、Antigravity 等 ACP 通道始终对 `正文/` 保持只读，但可正常协作读写大纲、人物、设定、`AGENTS.md` 与 `创作日志.md`。

![ACP 标准协议直连与合规说明](./docs/assets/ai-channels.webp)

### 3. 内置写作技能 + `Alt+B` 统一故事线白板
- **懂长篇的内置写作技能**：提供 **5 种创作模式**（自由协作、选题立项、大纲构建、人设关系、剧情推演与卡文诊断）与 **4 套内置写作方法论技能**，助手通过 `skill_read` 按需精读，不浪费上下文窗口；支持最多 **40 套**自定义模式，并可导入 `SKILL.md` / `.zip` 技能包。
- **把整本书摊在一张白板上**：随时按 `Alt+B` 唤起多页无限画布，用分卷画框、情节卡片与连线梳理多线剧情，**双击卡片即可原位直编**；搭配随书卡片盒、最多 **3 张跨章置顶悬浮便签**、力导向人物关系图谱，以及旧版 `.canvas` 白板一键单向导入。

![统一故事线白板](./docs/assets/whiteboard.webp)

### 4. 每本书独立记忆，一直做这本书的助手
每本书根目录自动维护专属的 **`AGENTS.md`**（世界观、文风与写作禁忌）和 **`创作日志.md`**（已定稿的关键剧情与设定变更）。每轮对话自动注入本书 `AGENTS.md`（前 4000 字）与 `创作日志.md` 最近 3 条，内置引擎与外部 CLI 共用同一份记忆；使用 `/clear` 或 `/compact` 也会自动把要点归档进创作日志，多本书并行写作互不串台。

![每本书独立记忆与多书切换](./docs/assets/per-book-memory.webp)

### 5. 为每天码字打磨的顺手体验
- **无源码感双态编辑器**：写正文自动切换稿纸格线与段首缩进，隐藏 `#` 与 `.md`；看大纲、人物与设定自动切换清爽排版并实时渲染表格；首次提及角色/设定名自动高亮悬停查看，兼容中文标点紧邻加粗语法。
- **`Alt+E` 原位括号扩写**：在行内写下 `((描写雨夜对峙的氛围))`，按 `Alt+E` 原地流式扩写，`Enter` 采纳、`Alt+R` 重写，不打断心流。
- **伏笔、参考书架与时光机**：独立伏笔面板追踪「埋设 → 推进 → 回收」；本地参考书架支持导入 TXT / EPUB / DOCX / MD 并提供繁简互通全文检索；时光机每章自动保留最多 **200 个历史版本**，字符级 Diff 随时回退。
- **多书标签与 6 套护眼主题**：像浏览器标签一样同时打开多本书，内置 **矢车菊蓝、竹青护眼、雾霭紫、温润纸墨、暖黄羊皮、暗夜矢车菊** 6 套对比度校准主题与 4 套离线开源中文字体。

---

## 3 分钟快速上手

1. **下载安装**：推荐前往官网 **[https://huanzhi.me](https://huanzhi.me)** 国内主源直连下载（支持自动识别系统与校验），或前往 [GitHub Releases](https://github.com/Huanzhi0526/NovelStudio/releases) 获取对应平台安装包：
   - **Windows x64**：下载 `.exe` 安装包双击安装（支持应用内 `.blockmap` 增量更新）。
   - **macOS（Apple Silicon / Intel）**：下载 `.dmg` 拖入应用程序；首次打开如遇未公证提示，请在「系统设置 → 隐私与安全性」点击「仍要打开」。
   - **Linux x64**：支持 `.AppImage`（首次运行前执行 `chmod +x Centaurea-*.AppImage`，支持增量更新）与 `.deb`。
2. **创建或打开书稿**：首次打开即可一键新建作品、体验示例书，或直接选择你电脑上已有的 Markdown 小说文件夹。
3. **接入 AI 助手**：进入「设置 → AI 引擎」，勾选本机已登录的官方 CLI，或填入任意兼容协议的 API Key 测试连接即可开写。

---

## 常用快捷键

> macOS 用户请将 `Ctrl` 替换为 `Cmd`。

| 快捷键 | 功能 | 快捷键 | 功能 |
| :--- | :--- | :--- | :--- |
| `Alt+E` / `Alt+Shift+E` | 原位括号扩写 / 精细扩写 | `Alt+B` | 唤起或收起统一故事线白板 |
| `Alt+L` | 引用选中段落发往右侧助手 | `F2` | 跳至本章下一处待扩写括号 |
| `Ctrl+P` | 全局命令与全书文件跳转 | `Ctrl+Shift+F` | 按正文 / 大纲 / 设定全书检索 |
| `Ctrl+Shift+K` | 打开本地参考书架（繁简检索） | `Ctrl+Shift+C` / `F11` | 复制纯净正文 / 沉浸专注模式 |

---

## 给开发者：本地构建与文档

<details>
<summary>展开查看开发环境、构建命令与工程文档导航</summary>

- **环境要求**：Node.js `>= 22`（依赖内置 `node:sqlite`，零原生 C++ 编译依赖）。

```bash
npm install               # 安装依赖
npm run dev               # 本地开发启动
npm run check-licenses    # MIT 兼容依赖许可证门禁
npm run typecheck         # TypeScript 严格类型检查
npm test                  # 66 套 Vitest 自动化测试（含安全与卫生门禁）
npm run build             # 生产构建
npm run package:linux     # 打包安装包（另有 package:win / package:mac / package:dir）
```

| 文档 | 说明 |
| :--- | :--- |
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | 三进程架构、模块分层、本地存储布局与数据流 |
| [`docs/SECURITY.md`](./docs/SECURITY.md) | `正文/` 只读沙盒、副窗隔离、密钥加密与安全更新模型 |
| [`AGENTS.md`](./AGENTS.md) | 贡献者与 AI Agent 工程红线、目录职责与验证命令 |
| [`HANDOFF.md`](./HANDOFF.md) | 当前版本状态快照与最近交付记录 |
| [`docs/README.md`](./docs/README.md) | 完整文档中心（含 `adr/`、`plans/`、`feedback/`、`releases/`） |

</details>

---

## 开源协议

本项目基于 **[MIT License](./LICENSE)** 开源发布，软件免费使用、可自由审计与二次定制；全部第三方依赖均经 `npm run check-licenses` 门禁校验，确保宽松协议合规。
