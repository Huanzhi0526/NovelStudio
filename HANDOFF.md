# HANDOFF.md — 矢车菊（Centaurea）滚动交接台账

> **滚动维护规则**：本文件仅保留**当前状态快照、最近 2 个版本的精炼交接记录、已知问题/下阶段入口与版本索引表**（控制在 `<= 160` 行 / `<= 18 KB`）。每次发版时将更早版本迁入 [`docs/history/`](docs/history/) 归档（`v0.1.0 – v0.6.0` 见 [`handoff-v0.1-v0.6.md`](docs/history/handoff-v0.1-v0.6.md)，`v0.7.0` 见 [`handoff-v0.7.0.md`](docs/history/handoff-v0.7.0.md)，`v0.7.1` 见 [`handoff-v0.7.1.md`](docs/history/handoff-v0.7.1.md)，`v0.8.0` 见 [`handoff-v0.8.0.md`](docs/history/handoff-v0.8.0.md)）。

## 当前状态快照（2026-12-10）

- **当前阶段**：**`v1.0.0` 正式版已全链路发布上线并验收闭环**——三平台 CI、四目标打包、GitHub Release 全部 11 项资产，以及阿里云 ECS 官网主源 `https://huanzhi.me` 同步、HTTP/2 `206 Range` 差分下载与动态首屏公告均已实测通过。 [CI #48470281325](https://github.com/Huanzhi0526/NovelStudio/actions/runs/48470281325) · [Release #48470286293](https://github.com/Huanzhi0526/NovelStudio/actions/runs/48470286293) · [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v1.0.0)
- **开源主页与仓库整理（2026-12-10）**：重写 [`README.md`](README.md) 为面向作者的通俗图文主页并新增 5 张轻量展示图（`docs/assets/*.webp`，共 266 KB）；官网源码与 ECS 部署脚本已独立置于外层 `../huanzhi-website/`，宣传视频工程独立置于 `../promo-video/`，保证主仓库聚焦 MIT 开源桌面应用本身、零运维敏感信息入库。
- **核心工程基线**：
  - 许可证合规：`npm run check-licenses`（700 包，0 违规）
  - 测试与类型：`npm run typecheck` 0 错；Vitest **66 套 / 349 项用例**全绿
  - 结构与体积：全部源码文件 `<= 450` 行（门禁 `<= 460`），运行时循环依赖 **0** 条；主进程运行时 `dependencies` 仅 4 项
- **核心常驻文档入口**：[`AGENTS.md`](AGENTS.md)（红线与命令） · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（架构全景） · [`docs/SECURITY.md`](docs/SECURITY.md)（安全不变量） · [`docs/README.md`](docs/README.md)（文档中心与维护规则）
- **发版方式**：更新 `package.json` / `package-lock.json` / `src/shared/brand.ts` 的 `version` 后推送 `main` 与 `vX.Y.Z` 注解标签；GitHub Actions 自动校验标签一致性、四目标打包、`--strict` 校验并生成 `release-meta.json`（含 `.blockmap` 元数据与 `docs/releases/vX.Y.Z.md` 摘要）与 `latest*.yml`，随后由 ECS `novelstudio-sync.timer` 同步至 `https://huanzhi.me/releases/latest` 并动态刷新官网首屏公告。

---

## 最近交付：v1.0.0（2026-12-10，首个正式版：三档外部工具权限与二合一浮层、双端 CJK 加粗/删除线、章节统一命名与中文卷序、官网极速更新短路与全仓安全加固）

- **关联文档**：[使用反馈](docs/feedback/v0.9.0.md) · [开发方案](docs/plans/v1.0.0.md) · [ADR 0011](docs/adr/0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md) · [发布记录](docs/releases/v1.0.0.md)
- **Stage 4 与线上验收**：已核验 GitHub Release 全部 11 项资产字节数/SHA-256、5 个安装包 SHA-512 及 Windows 独立 / Linux 内嵌 blockmap；ECS `novelstudio-sync.service` 已将 `/var/www/huanzhi/releases/latest` 原子切换至 `v1.0.0`，实测 `https://huanzhi.me/releases/latest/release-meta.json`、`latest*.yml`、Windows/Linux `HTTP/2 206 Range` 及官网动态首屏公告全部正常。 [CI #48470281325](https://github.com/Huanzhi0526/NovelStudio/actions/runs/48470281325) · [Release #48470286293](https://github.com/Huanzhi0526/NovelStudio/actions/runs/48470286293) · [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v1.0.0)
- **核心变更**：
  - **外部 ACP 三档工具权限与二合一权限胶囊（M1）**：新增 `acpToolPermissionMode`（`balanced` 默认 / `autonomous` / `strict`）与 `acp-permission-policy.ts` / `acp-mcp-schema-validator.ts` / `acp-sensitive-paths.ts`：全档位最先阻断触碰或包含 `正文/` 父目录与敏感凭据/目录的写/删/移/命令操作；`balanced` 对活跃 MCP 会话且通过完整递归 JSON Schema 校验的受控工具及允许根目录只读/联网查阅自动放行；`autonomous` 严守正文、敏感目录与非隔离原生终端边界；会话记忆严格绑定策略纪元与规范目标路径并向驱动侧恒降级发送 `allow_once`；输入栏零新增胶囊升级为键盘/ARIA 无障碍二合一浮层 `AssistantPermissionPopover`，与「设置 → AI 引擎」共享文案与双向同步，修复 `本书允许 → 本会话允许` 同步清权。
  - **双端 CJK 标点加粗/删除线兼容（M2）**：助手端引入 MIT `remark-cjk-friendly` + `remark-cjk-friendly-gfm-strikethrough`（仅 `devDependencies`，主进程仍 4 项依赖）与 O(N) 线性流式尾星柔化（豁免缩进代码块与 URL）；编辑器端 `cjk-emphasis-extension.ts` 复用 Lezer 原生 `EmphasisAsterisk`/`Strikethrough` 仅放宽 CJK 全角标点侧翼判定（零回归 `*italic **and bold***`），表格渲染支持转义符。
  - **书架一键回收站删书、统一无前导零章名与全序中文卷序（M3）**：移除删书手输书名确认并在排队过渡前后贯通校验 `(dev:ino)` 目录身份防 TOCTOU 替换；新建章节统一按分卷从 `第1章 新章节` 起算（无前导零+空格，通过共享 `inferChapterDirectoryStyle` 一致兼容老书前导零与下划线风格）；`natural-zh-sort.ts` 落地数学严格全序中文数词自然排序（修复 `第二卷` 排在 `第一卷` 前与混合单位非传递性），贯通目录树、搜索、大纲扫描与全书导出。
  - **`huanzhi.me` 低延迟更新短路与动态官网公告（M4）**：统一 `isAuthoritativeOfficialBaseUrl` 发布源域策略；`official-custom` 零 GitHub 请求毫秒级返回，`auto` 在官网已是最新版时仅以 `2.5s` 短超时探测 GitHub 一次，异常响应主动取消响应体并支持切源/退出中止在途检查；设置页新增「访问官网」直达入口与准确增量更新提示；ECS 官网 `app.js` 改为从 `release-meta.json` 动态渲染首屏公告。
  - **侧栏分隔线防穿模、IME 保护与基线循环依赖清零（M5）**：修复悬停侧栏收起胶囊时垂直蓝线穿模问题；补齐高频输入法 `isComposing` 守卫；清理死代码 `ManuscriptPermissionModal` 并解耦 `board-starter-template.ts` 清零全仓运行时循环依赖。

---

## 上一版本：v0.9.0（2026-12-06，四大模式契约与 v2 技能、区分文体表格渲染、CodeBuddy 驱动、官网差分更新与护眼打磨）

- **关联文档**：[使用反馈](docs/feedback/v0.8.0.md) · [开发方案](docs/plans/v0.9.0.md) · [ADR 0010](docs/adr/0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md) · [发布记录](docs/releases/v0.9.0.md) · [CI #47539270467](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47539270467) · [Release #47539270352](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47539270352)
- **核心变更**：
  - **四大创作模式契约与 v2 技能包**：选题/大纲/人设/剧情推演首轮输出契约化，4 套脱敏技能升级至 v2 并带崩溃恢复日志。
  - **区分文体 GFM 表格与 `book_rename_file`**：`正文/` 与设定资料自动分流排版、零依赖 GFM 表格 Live Preview、第 33 个 MCP 工具 `book_rename_file` 及传递闭包原子撤回。
  - **专职 CodeBuddy 驱动、官网 Pinned-DNS `.blockmap` 差分更新与 APCA 6 主题**：修复 Windows 无后缀 `.cmd` 垫片解析，激活 `huanzhi.me` 主源与纯 Node `206 Range` 差分更新，校准 6 套护眼主题。

---

## 已知观察项与下一阶段入口

- **下一阶段入口**：收集 `v1.0.0` 正式版真实作者反馈并归档至 `docs/feedback/v1.0.0.md`，作为 `v1.0.x` / `v1.1.0` 迭代规划输入。
- **后续演进观察项**：
  1. `v0.9.0 → v1.0.0` 是首组跨主版本 `.blockmap` 增量升级，发布后将实测 Windows NSIS / Linux AppImage 块级差分命中率。
  2. CodeBuddy / Antigravity / Gemini 等外部 ACP 通道在缺乏进程级原生写/Shell 硬隔离前，维持「正文只读 + 非隔离原生终端仍询问」安全边界。

---

## 历史版本快速索引

| 版本 | 发布日期 | 核心主题 | 关键文档 |
| :---: | :---: | :--- | :--- |
| `v1.0.0` | 2026-12-10 | 首个正式版：三档外部 ACP 权限与二合一浮层、双端 CJK 加粗/删除线、章节统一命名与中文卷序、官网极速更新短路与循环依赖清零 | [方案](docs/plans/v1.0.0.md) · [ADR 0011](docs/adr/0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md) · [发布](docs/releases/v1.0.0.md) |
| `v0.9.0` | 2026-12-06 | 四大模式首轮契约与 v2 技能、区分文体表格渲染、`book_rename_file`、CodeBuddy 驱动、官网 Pinned-DNS 差分更新与 APCA 6 主题 | [方案](docs/plans/v0.9.0.md) · [ADR 0010](docs/adr/0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md) · [发布](docs/releases/v0.9.0.md) |
| `v0.8.0` | 2026-12-05 | 白板假死根治、5 模式与 4 套内置技能、可控正文改写、默认书库与手风琴目录树 | [方案](docs/plans/v0.8.0.md) · [ADR 0009](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布](docs/releases/v0.8.0.md) · [归档](docs/history/handoff-v0.8.0.md) |
| `v0.7.1` | 2026-12-05 | 全仓防屎山拆分、ASAR 减重 75.7%、三角色副窗隔离 | [方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布](docs/releases/v0.7.1.md) · [归档](docs/history/handoff-v0.7.1.md) |
| `v0.7.0` | 2026-12-04 | 三级安全更新、白板原位直编、回收站删书、按书 KB、国产 CLI | [方案](docs/plans/v0.7.0.md) · [ADR 0007](docs/adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布](docs/releases/v0.7.0.md) · [归档](docs/history/handoff-v0.7.0.md) |
| `v0.6.0` | 2026-12-03 | 进程单例锁、多书顶栏标签、统一白板、单篇首现自动双链、Codex 风助手 | [方案](docs/plans/v0.6.0.md) · [ADR 0006](docs/adr/0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) · [发布](docs/releases/v0.6.0.md) |
| `v0.5.0` | 2026-12-03 | 书架主页、一等卡片盒与悬浮便签、白板 v3、右侧多功能窄轨 | [方案](docs/plans/v0.5.0.md) · [ADR 0005](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) · [发布](docs/releases/v0.5.0.md) |
| `v0.4.0` | 2026-12-02 | 一体化无框顶栏、CLI 动态模型探测与交接、递归白板 v2、外部 KB 连接器 | [方案](docs/plans/v0.4.0.md) · [ADR 0004](docs/adr/0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) · [发布](docs/releases/v0.4.0.md) |
| `v0.3.0` | 2026-12-01 | 品牌更名「矢车菊」、无源码感编辑器与插件解耦、伏笔系统、通用 API 池 | [方案](docs/plans/v0.3.0.md) · [ADR 0003](docs/adr/0003-writer-first-editor-and-decoupled-feature-modules.md) · [发布](docs/releases/v0.3.0.md) |
| `v0.2.0` | 2026-12-01 | 数据安全底座、内置纯 TS Pi 引擎、扩写与助手解耦、本地参考书架 | [方案](docs/plans/v0.2.0.md) · [ADR 0001](docs/adr/0001-builtin-pi-harness-and-cli-driver-registry.md) · [ADR 0002](docs/adr/0002-zero-intrusion-local-kb-and-kb-first-retrieval.md) · [发布](docs/releases/v0.2.0.md) |
| `v0.1.0` | 2026-12-01 | 初始六大里程碑落地、跨平台打包、自动更新与首发 | [方案](docs/plans/v0.1.0.md) · [发布](docs/releases/v0.1.0.md) · [历史归档](docs/history/handoff-v0.1-v0.6.md) |
