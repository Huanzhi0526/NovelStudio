# 矢车菊（Centaurea）

一款面向小说作者、采用 **MIT 开源协议** 的本地优先跨平台小说创作桌面工作台（原名 Novel Studio，基于 Electron + React 19 + TypeScript + CodeMirror 6 + Dockview + 原生 `node:sqlite` + 内置 Pi 引擎）。

---

## 核心特性

- **双模式纯文本书库、手风琴书架与默认自动保存**：
  - 自动识别多书总书库（`vault`）与单书专享目录（`single-book`），以磁盘上的标准 `.md` 与 `.canvas` 为唯一真相源，原生兼容 Obsidian 小说库；通过 `.novel-studio/order.json` 持久化章节与分卷排序，绝不强改章节文件名。
  - **书架手风琴卡片视图**：多书模式下每部作品以独立书本卡片与归属导引线清晰呈现，点开新书自动收起其他书籍；全界面隐藏 `.md` / `.canvas` 后缀，新建文档纯空白无模板干扰。
  - **默认自动保存与防丢稿闭环**：停笔自动保存默认开启；主/副窗口关闭、退出、切库与关标签统一三态确认，配合后台崩溃草稿恢复与重启恢复上次标签页与光标位置。
  - **6 套一体式主题色卡**：默认 **矢车菊蓝**，内置 **竹青护眼、雾霭紫、温润纸墨、暖黄羊皮、暗夜矢车菊** 一键切换。
- **无源码感编辑器、选中浮动栏与零污染伏笔标记**：
  - **全程隐藏源码控制符**：编辑大/中/小标题绝不蹦出 `#` / `##` 符号，历史设定文档顶部 YAML 属性自动隐藏；支持四档字号与按字号优先级点击折叠收纳下属内容。
  - **选中文本浮动操作栏**：框选文本即就近展示已选净字数、6 色荧光标记（导出与复制纯净正文自动剥离）、四档字号切换、剪切/复制/全选、一键标记伏笔；框选 `（…）` 括号提示时自动浮现「AI 扩写」。
  - **零原稿污染伏笔系统**：伏笔数据独立存于 `.novel-studio/foreshadows.json`，100% 不改动正文 `.md`，支持待回收 / 已回收筛选、章节改名自动同步与一键点击跳转。
  - **单书 `[[双链]]`、防吃书词条卡片与无状态原位扩写**：支持 `Alt+E`（默认识别双括号 `（（…））` 并兼容旧 `(AI:…)`）与 `Alt+Shift+E` 高级扩写弹窗（可选附加本地知识库技巧卡），与右侧创作助手彻底解耦。
- **通用 API 连接管理 + 多协议本机/自定义 CLI + `正文/` 硬性只读保护**：
  - 主进程内置纯 TypeScript **Pi** 引擎，零外部二进制捆绑，开箱即用流式思考、回复与受控沙盒工具。
  - **通用 API 连接管理**：支持 OpenAI 兼容、Anthropic、Gemini 与本地 Ollama，填写地址与密钥后点击「获取模型列表」实时拉取账号最新模型勾选启用（API Key 经系统密钥库 / AES-256-GCM 加密存储）。
  - **独立三控件选择与多协议 CLI**：原生适配 `Antigravity (agy)`、`Codex`、`Claude Code`、`Gemini CLI`、`OpenCode` 及自定义 CLI，渠道 / 模型 / 思考强度三个独立控件随处切换；右侧助手消息采用清晰气泡对话展示。
  - 底层文件系统拦截一切对 `正文/` 的自动写入，AI 仅可受控读写大纲/人物/设定/看板/本书记忆/创作日志及只读检索知识库，每次写入生成滚动 Checkpoint 支持逆序撤回。
- **零侵入外部本地知识库与「知识库优先输出」**：
  - 零 C++ 编译依赖，基于原生 `node:sqlite` + FTS5 + 繁简归一化分词，只读挂载任意多个本地知识库文件夹，兼容 `.md`、`.txt`（UTF-8 / GB18030 / GBK / Big5）、`.epub`、`.docx`、`.canvas`。
  - 自适应双粒度索引 + 创作助手三层「知识库优先输出」与可点击来源胶囊；左侧栏常驻 **「知识库」**（`Ctrl/Cmd+Shift+K`）与 **「伏笔」** 视图。
- **`Alt+B` 图形化故事看板、`.canvas` 白板与关系图谱**：
  - 底部弹性故事看板抽屉（支持拆出独立副窗口并实时联动）：故事线卡片墙、起伏折线图、树状卷纲；章节改名自动同步看板与伏笔路径。
  - 原生支持 `.canvas` 自由白板编辑及轻量人物/设定关系图谱。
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
- **触发新版发布**：更新 `package.json`（及 `package-lock.json`、`src/shared/brand.ts`）中的 `version` 并推送 `vX.Y.Z` 标签（如 `git tag -a v0.3.0 -m "Release v0.3.0 (Centaurea)" && git push origin v0.3.0`）。GitHub Actions 强制校验标签与包版本一致，并在 Windows x64、Linux x64、macOS arm64 和 macOS x64 上执行完整门禁、构建安装包并校验更新清单（版本、体积、SHA-512 与 `.blockmap`）后自动发布 GitHub Release。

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
│   ├── shared/              # 零 Node/DOM 依赖的三端共享契约、品牌常量与纯文本算法
│   ├── main/                # Electron 主进程、SecretVault、沙盒 FS、伏笔存储、通用 API 连接池、Pi/CLI 引擎、20 工具 MCP 与本地知识库
│   ├── preload/             # contextIsolation: true 的安全 IPC 桥（window.novelApi）
│   └── renderer/            # React 19 工作台、无源码感 CM6 核心编辑器、可插拔特性模块（features/）、右侧助手、知识库与伏笔面板、看板、白板与设置弹窗
└── tests/                   # 33 套 Vitest 自动化测试套件（os.tmpdir() 隔离 + 仓库卫生、解耦架构与全量 IPC 鉴权门禁）
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。所有引入的第三方依赖均通过 `npm run check-licenses` 门禁校验，确保兼容 MIT 及同类宽松开源协议。
