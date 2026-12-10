# HANDOFF.md — 矢车菊（Centaurea）滚动交接台账

> **滚动维护规则**：本文件仅保留**当前状态快照、最近 2 个版本的精炼交接记录、已知问题/下阶段入口与版本索引表**（控制在 `<= 160` 行 / `<= 18 KB`）。每次发版时将更早版本迁入 [`docs/history/`](docs/history/) 归档（`v0.1.0 – v0.6.0` 见 [`handoff-v0.1-v0.6.md`](docs/history/handoff-v0.1-v0.6.md)，`v0.7.0` 见 [`handoff-v0.7.0.md`](docs/history/handoff-v0.7.0.md)，`v0.7.1` 见 [`handoff-v0.7.1.md`](docs/history/handoff-v0.7.1.md)）。

## 当前状态快照（2026-12-09）

- **当前阶段**：**`v0.9.0` 已正式发布并完成线上 ECS 镜像核验；`v1.0.0` 正式版反馈归档与开发方案已完成 `/grill-me` 对齐立项**（见 [`docs/feedback/v0.9.0.md`](docs/feedback/v0.9.0.md) · [`docs/plans/v1.0.0.md`](docs/plans/v1.0.0.md) · [`ADR 0011`](docs/adr/0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md)），待进入 `v1.0.0` 施工阶段。 [CI](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47539270467) · [Release 工作流](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47539270352) · [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.9.0)
- **核心工程基线**：
  - 许可证合规：`npm run check-licenses`（692 包，0 违规）
  - 测试与类型：`npm run typecheck` 0 错；Vitest **62 套 / 330 项用例**全绿
  - 结构与体积：全部源码文件 `<= 450` 行（门禁 `<= 460`），运行时循环依赖 **0** 条；主进程运行时 `dependencies` 仅 4 项
- **核心常驻文档入口**：[`AGENTS.md`](AGENTS.md)（红线与命令） · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（架构全景） · [`docs/SECURITY.md`](docs/SECURITY.md)（安全不变量） · [`docs/README.md`](docs/README.md)（文档中心与维护规则）
- **发版方式**：更新 `package.json` / `package-lock.json` / `src/shared/brand.ts` 的 `version` 后推送 `main` 与 `vX.Y.Z` 注解标签；GitHub Actions 自动校验标签一致性、四目标打包、`--strict` 校验并生成 `release-meta.json`（含 `.blockmap` 元数据）与 `latest*.yml`，随后由 ECS `novelstudio-sync.timer` 同步至 `https://huanzhi.me/releases/latest`。

---

## 最近交付：v0.9.0（2026-12-06，四大模式契约与 v2 技能、区分文体表格渲染、CodeBuddy 驱动、官网差分更新与护眼打磨）

- **关联文档**：[使用反馈](docs/feedback/v0.8.0.md) · [开发方案](docs/plans/v0.9.0.md) · [ADR 0010](docs/adr/0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md) · [发布记录](docs/releases/v0.9.0.md)
- **核心变更**：
  - **四大创作模式首轮输出契约与 v2 写作技能包（M1）**：选题（五要素）、大纲（结构速览 + 择优直出初稿）、人设（四项基础档案）、剧情推演与卡文诊断（锁进度防剧透）全部契约化；4 套脱敏方法论技能包升级至 `BUILTIN_SKILL_SEED_VERSION = 2`，新增 `.preset-migration-journal.json` 崩溃恢复日志与损坏配置保护，分离模式解析与迁移持久化。
  - **区分文体排版、GFM 表格 Live Preview 与 `book_rename_file`（M2）**：通过 `isManuscriptProsePath` 将 `正文/`（稿纸+2em 缩进）与结构化资料文档分流；基于 `markdownLanguage` 零新依赖落地 `live-preview-tables.ts` GFM 表格/列表/分割线无源码感渲染与单元格/键盘编辑回跳；新增第 33 个 MCP 工具 `book_rename_file`（预计算同步双链/卡片/伏笔/`order.json`、`linkSync` 防覆盖与 `checkpoint-undo-engine.ts` 传递闭包逆序撤回、孤立 HMAC 账本整份校验与副窗精准过滤）。
  - **专职 `CodeBuddyCliDriver` 与 Windows 无后缀 `.cmd` 垫片解析（M3）**：统一 `.js`/无后缀/`.exe` 全分支 `shimDir` 无符号链接收敛与精确 Node shebang 校验（零 `shell: true`，优先调用系统 `node.exe`）；安全只读 512 KiB 限长解析 `~/.codebuddy/models.json`；遵循 Rule #1 维持 CodeBuddy `正文/` 只读边界。
  - **`huanzhi.me` 权威主源、纯 Node Pinned-DNS `.blockmap` 差分更新与 ECS 双备案（M4）**：激活 `https://huanzhi.me/releases/latest` 为第一顺位权威源；落地 `pinned-https-transport.ts` + `blockmap-engine.ts` + `differential-updater.ts` 纯 Node HTTP `206 Range` 差分更新（逐跳 HTTPS + 固定公网 IP + `.blockmap` SHA-256 + 退出确认前后双次 SHA-512 校验 + 纪元门控原生事件 + 无缝全量回退）；ECS 官网落地 ICP 与公安联网双备案、`systemd` 10 分钟定时同步与最近 3 版滚动保留。
  - **工作台去噪、顶栏全区域拖拽与 APCA 6 主题护眼校准（M5）**：修复顶栏白色区域无法拖拽、目录树右侧展示递归纯文档计数、移除会话列表 `(N条)` 后缀并默认折叠 Diff 卡片、按 APCA 对比度校准 6 套主题消除刺眼纯白与暗夜光晕。

---

## 上一版本：v0.8.0（2026-12-05，白板假死根治、创作模式/内置技能、可控正文改写与工作台打磨）

- **关联文档**：[使用反馈](docs/feedback/v0.7.1.md) · [开发方案](docs/plans/v0.8.0.md) · [ADR 0009](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布记录](docs/releases/v0.8.0.md) · [CI #47509541532](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509541532) · [Release #47509544114](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509544114)
- **核心变更**：
  - **白板假死根治与重构回归收口**：稳定化 `StorylineCanvas` 选区浅比较与外部同步状态保留，修复懒加载 Dockview 串行队列、共享弹窗 `<Suspense>` 与副视图落盘。
  - **5 模式/4 套内置技能与可控正文改写**：落地模式与开放 `SKILL.md` 容器及 `skill_read`；建立 `SecretVault` HMAC + 防重放纪元密封的隔离授权存储、回合级 Bearer HTTP MCP、`ai_before_write` 时光机快照与隔离撤回账本；补齐零配置默认书库、侧栏贴边把手、扩写快捷浮层与手风琴目录树。

---

## 已知观察项与下一阶段入口

- **下一阶段入口（`v1.0.0` 正式版收官，蓝图已锁定）**：
  - **反馈档案**：[`docs/feedback/v0.9.0.md`](docs/feedback/v0.9.0.md)（7 项实测反馈与 4 张界面截图场景）
  - **执行方案**：[`docs/plans/v1.0.0.md`](docs/plans/v1.0.0.md) · [`ADR 0011`](docs/adr/0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md)
  - **五大待施工里程碑**：① 外部 ACP 三档工具权限策略（默认 `balanced` 创作省心模式）与二合一零膨胀权限胶囊浮层；② 助手（`remark-cjk-friendly`）与 CM6 编辑器双端 CJK 标点加粗/斜体兼容；③ 书架删书移除手输书名确认、正文章节统一无前导零命名（按分卷从 `第1章 新章节` 起算）与中文卷号自然序全局修复；④ `huanzhi.me` 国内更新检查短路防卡顿、设置页官网直达 UI 与 ECS 官网动态公告收口；⑤ 侧栏分隔蓝线与收起胶囊防穿模及 `v1.0.0` 正式版全仓边界除虫。
- **后续演进观察项**：
  1. `v0.8.0 → v0.9.0` 首次升级尚无本地基准缓存包，将自动执行一次全量校验下载并落盘 `current.blockmap` 基准；自 `v0.9.0 → v1.0.0` 起正式触发 `.blockmap` 块级差分增量更新。
  2. CodeBuddy CLI 当前维持 `正文/` 只读边界；若上游未来提供可验证的进程级原生写/Shell 禁用参数（类比 Codex `--sandbox read-only` / Claude `--disallowedTools`），可再评估纳入隔离改写白名单。

---

## 历史版本快速索引

| 版本 | 发布日期 | 核心主题 | 关键文档 |
| :---: | :---: | :--- | :--- |
| `v0.9.0` | 2026-12-06 | 四大模式首轮契约与 v2 技能、区分文体表格渲染、`book_rename_file`、CodeBuddy 驱动、官网 Pinned-DNS 差分更新与 APCA 6 主题 | [方案](docs/plans/v0.9.0.md) · [ADR 0010](docs/adr/0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md) · [发布](docs/releases/v0.9.0.md) |
| `v0.8.0` | 2026-12-05 | 白板假死根治、5 模式与 4 套内置技能、可控正文改写、默认书库与手风琴目录树 | [方案](docs/plans/v0.8.0.md) · [ADR 0009](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布](docs/releases/v0.8.0.md) |
| `v0.7.1` | 2026-12-05 | 全仓防屎山拆分、ASAR 减重 75.7%、三角色副窗隔离 | [方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布](docs/releases/v0.7.1.md) · [归档](docs/history/handoff-v0.7.1.md) |
| `v0.7.0` | 2026-12-04 | 三级安全更新、白板原位直编、回收站删书、按书 KB、国产 CLI | [方案](docs/plans/v0.7.0.md) · [ADR 0007](docs/adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布](docs/releases/v0.7.0.md) · [归档](docs/history/handoff-v0.7.0.md) |
| `v0.6.0` | 2026-12-03 | 进程单例锁、多书顶栏标签、统一白板、单篇首现自动双链、Codex 风助手 | [方案](docs/plans/v0.6.0.md) · [ADR 0006](docs/adr/0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) · [发布](docs/releases/v0.6.0.md) |
| `v0.5.0` | 2026-12-03 | 书架主页、一等卡片盒与悬浮便签、白板 v3、右侧多功能窄轨 | [方案](docs/plans/v0.5.0.md) · [ADR 0005](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) · [发布](docs/releases/v0.5.0.md) |
| `v0.4.0` | 2026-12-02 | 一体化无框顶栏、CLI 动态模型探测与交接、递归白板 v2、外部 KB 连接器 | [方案](docs/plans/v0.4.0.md) · [ADR 0004](docs/adr/0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) · [发布](docs/releases/v0.4.0.md) |
| `v0.3.0` | 2026-12-01 | 品牌更名「矢车菊」、无源码感编辑器与插件解耦、伏笔系统、通用 API 池 | [方案](docs/plans/v0.3.0.md) · [ADR 0003](docs/adr/0003-writer-first-editor-and-decoupled-feature-modules.md) · [发布](docs/releases/v0.3.0.md) |
| `v0.2.0` | 2026-12-01 | 数据安全底座、内置纯 TS Pi 引擎、扩写与助手解耦、本地参考书架 | [方案](docs/plans/v0.2.0.md) · [ADR 0001](docs/adr/0001-builtin-pi-harness-and-cli-driver-registry.md) · [ADR 0002](docs/adr/0002-zero-intrusion-local-kb-and-kb-first-retrieval.md) · [发布](docs/releases/v0.2.0.md) |
| `v0.1.0` | 2026-12-01 | 初始六大里程碑落地、跨平台打包、自动更新与首发 | [方案](docs/plans/v0.1.0.md) · [发布](docs/releases/v0.1.0.md) · [历史归档](docs/history/handoff-v0.1-v0.6.md) |
