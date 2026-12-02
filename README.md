# 矢车菊（Centaurea）

一款面向小说作者、采用 **MIT 开源协议** 的本地优先跨平台小说创作桌面工作台（原名 Novel Studio，基于 Electron + React 19 + TypeScript + CodeMirror 6 + Dockview + 原生 `node:sqlite` + 内置 Pi 引擎）。

---

## 核心特性

- **启动书架主页、单层一体化顶栏与 OFL 1.1 离线中文字体**：
  - **独立书架主页（Bookshelf Home）**：统一聚合主书库多部作品与本地导入单书目录，以书本封面卡片展示净字数与章节进度，支持自定义随书封面、一键新建/导入/导出与安全移出书架（绝不删磁盘文件）；顶栏 `[书架] | [当前作品]` 标签支持随时返架并在后台完整保活编辑器光标与撤销栈。
  - 彻底取消 Electron 原生菜单栏，融合系统窗口按钮为 40px 单层无框一体化顶栏；离线内置纯 `.woff2` **思源黑体（默认）/ 思源宋体 / 霞鹜文楷 / Inter** 四套商用友好 OFL 1.1 字体，搭配 Phosphor 线性图标体系与定制扁平控件，断网三端质感一致。
  - 以磁盘上的标准 `.md` 与 `.canvas` 为唯一真相源，原生兼容 Obsidian 小说库；通过 `.novel-studio/order.json` 持久化章节与分卷排序，绝不强改章节文件名；全界面隐藏 `.md` / `.canvas` 后缀，新建文档纯空白无模板干扰。
  - **默认自动保存与防丢稿闭环**：停笔自动保存默认开启；主/副窗口关闭、退出、切库与关标签统一三态确认，配合后台崩溃草稿恢复与重启恢复现场；内置 6 套一体式主题色卡（默认 **矢车菊蓝**）。
- **无源码感编辑器、快捷排版/网格线浮层与右侧多功能窄轨**：
  - **全程隐藏源码控制符 & 快捷排版浮层**：编辑大/中/小标题绝不蹦出 `#` / `##` 符号，历史设定文档顶部 YAML 属性自动隐藏；写作区顶栏直接弹出「字体与排版」「背景与网格」轻浮层，即时调节字体、字号、行距、页宽与实线/虚线稿纸网格线。
  - **紧凑纵向右键菜单**：告别划词误弹遮挡；正文右键即在鼠标旁弹出紧凑纵向菜单（支持已选净字数、6 色荧光标记、四档字号、一键创建灵感卡片、标记伏笔与 AI 扩写）。
  - **最右侧多功能垂直窄轨 & 轻量双栏对照**：右侧窄轨一键切换「创作助手 / 卡片盒 / 快捷双栏对照 / 伏笔 / 知识库」；点击左侧人物/设定文档优先弹出轻量阅读编辑浮窗，并可一键「收到右侧边栏」与正文并排对照。
  - **零原稿污染伏笔系统与单书 `[[双链]]`**：伏笔独立存于 `.novel-studio/foreshadows.json`，100% 不改动正文 `.md`；支持单书 `[[双链]]`、防吃书词条下划线悬停与无状态 `Alt+E` / `Alt+Shift+E` 原位扩写。
- **一等公民卡片盒、编辑区置顶悬浮便签与故事线白板 v3**：
  - **随书独立卡片盒（`.novel-studio/cards.json`）**：正文选中段落或目录树整篇文档可一键生成独立快照卡片并保留溯源跳转，支持 6 色便签分类、导出为 `.md`（严禁覆盖 `正文/`），以及最多 3 张卡片钉为编辑区**置顶悬浮便签**（任意拖拽且跨切章常驻、随窗口缩放自动防裁切）。
  - **`Alt+B` 故事线白板 v3**：卡片升级为高质感便签纸直编样式；支持左键框选/拖动双模式切换与 `Ctrl+滚轮` 精准缩放、自由缩放且支持嵌套联动拖拽的背景画框、将框选折线段或整图导出为新卡片、左侧文档与卡片盒双向拖入，并自动无损迁移旧版看板数据（迁移前自动生成 `board.legacy-backup.json` 备份）。
  - 原生支持 `.canvas` 自由白板编辑及轻量人物/设定关系图谱。
- **全模型思考强度、即时无缝切模型交接与 `正文/` 硬性只读保护**：
  - 主进程内置纯 TypeScript **Pi** 引擎，零外部二进制捆绑，开箱即用流式思考、回复与 31 个受控沙盒工具（含 5 项 `card_*` 卡片读写工具）。
  - **通用 API 连接与全模型思考档位**：支持 OpenAI 兼容、Anthropic、Gemini 与本地 Ollama，实时拉取账号最新模型勾选启用（API Key 加密存储）；API 模型全面开放思考强度调节（支持显式关闭 `off`、`low`～`xhigh`/`max` 及 Claude 自适应思考）。
  - **动态 CLI 模型探测与 `≥ 1` 轮即时交接**：原生适配 `Antigravity (agy)`、`Codex`、`Claude Code`、`Gemini CLI`、`OpenCode` 及自定义 CLI，实时探测本机 CLI 最新模型与完整 8 档思考强度；同一会话只要有 `≥ 1` 轮对话，中途切换模型或渠道时下一轮自动打包 `<handoff_context>` 上下文交接并在输入栏即时反馈。
  - 底层文件系统拦截一切对 `正文/` 的自动写入，AI 仅可受控读写大纲/人物/设定/看板/卡片盒/本书记忆/创作日志及只读检索知识库，每次写入生成滚动 Checkpoint 支持逆序撤回。
- **Agent 自适应外部知识库连接器 + 拖拽导入 Skills**：
  - **直连用户已有知识库（零本地模型下载、100% 只读）**：支持直接挂载用户现有 `.sqlite` / `.db` 拆书库或任意数据目录（通过原生 `node:sqlite` 只读探查任意表结构与 FTS5 索引），或连接外部只读 MCP Server（`stdio` / `HTTP`）与 HTTP 检索接口。首次接入自动生成精炼《知识库调用指南》，日常对话按指南一步精准检索。
  - 支持直接拖拽文件夹或 `.zip` 压缩包导入开放 `SKILL.md` 技能，并严格防路径穿越与符号链接逃逸。
- **正文本地历史快照与顺序感知导出**：
  - 针对 `正文/**/*.md` 的 SHA-256 去重本地历史快照（保留最近 200 版，字符级红删绿增 Diff，恢复前自动备份）。
  - 导出前自动检测未保存章节、预览章序与字数、支持章标题智能合并去重，一键导出 UTF-8 `.txt`、合规 EPUB 3（`.epub`）与 `.docx`。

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
| `Alt+B` | 唤起 / 收起底部故事线白板 | 切换同画布递归故事线白板与右侧轻量便签槽 |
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
  - **Windows（NSIS 安装包）与 Linux（AppImage）**：直接从 GitHub Releases 读取 `latest.yml` / `latest-linux.yml`，在应用内下载并通过 SHA-512 校验后静默覆盖安装并自动重启，无需重走安装向导。
  - **macOS（无签名开源 DMG）与 Linux `.deb`**：应用内检测新版本并展示更新日志，一键打开对应 GitHub Release 下载页覆盖安装（保留全部本地书库与配置）。
- **触发新版发布**：更新 `package.json`（及 `package-lock.json`、`src/shared/brand.ts`）中的 `version` 并推送 `vX.Y.Z` 标签（如 `git tag -a v0.4.0 -m "Release v0.4.0 (Centaurea)" && git push origin v0.4.0`）。GitHub Actions 强制校验标签与包版本一致，并在 Windows x64、Linux x64、macOS arm64 和 macOS x64 上执行完整门禁、构建安装包并校验更新清单（版本、体积、SHA-512 与 `.blockmap`）后自动发布 GitHub Release。

---

## 项目结构概览

```text
novel-studio-app/
├── .github/workflows/       # GitHub Actions CI（三端门禁）与 Release（v* 标签四目标自动发版）
├── build/                   # 矢车菊应用图标矢量源（icon.svg）与生成脚本产出的 512×512 PNG（icon.png）
├── docs/                    # 项目文档中心（plans 版本方案 / feedback 使用反馈 / adr 架构决策 / releases 发布记录）
├── electron-builder.yml     # 跨平台轻量化打包配置（Centaurea-* 安装包：AppImage/deb、NSIS、DMG）
├── scripts/
│   ├── check-licenses.mjs   # 递归扫描 node_modules 与 SPDX 表达式的 MIT 合规门禁
│   ├── generate-icon.mjs    # 零额外依赖生成抗锯齿 512×512 RGBA PNG 图标脚本
│   └── verify-update-manifest.mjs # 更新清单完整性校验脚本
├── src/
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量、卡片与白板 v3 契约及纯文本算法
│   ├── main/                # Electron 主进程、SecretVault、书架聚合、沙盒 FS、独立卡片与伏笔存储、通用 API 连接池、Pi/CLI 引擎、31 工具 MCP 与外部只读知识库
│   ├── preload/             # contextIsolation: true 的安全 IPC 桥（window.novelApi）
│   └── renderer/            # React 19 书架主页与写作工作台、无源码感 CM6 编辑器、一等卡片盒与悬浮便签、白板 v3、右侧多功能窄轨与去默认风公共控件库
└── tests/                   # 40 套 Vitest 自动化测试套件（os.tmpdir() 隔离 + 仓库卫生、解耦架构、全量 IPC 鉴权与跨模型安全回归门禁）
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。所有引入的第三方依赖均通过 `npm run check-licenses` 门禁校验，确保兼容 MIT 及同类宽松开源协议。
