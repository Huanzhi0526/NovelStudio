# HANDOFF.md — 矢车菊（Centaurea）滚动交接台账

> **滚动维护规则**：本文件仅保留**当前状态快照、最近 2 个版本的精炼交接记录、已知问题/下阶段入口与版本索引表**（控制在 `<= 160` 行 / `<= 18 KB`）。每次发版时将更早版本迁入 [`docs/history/`](docs/history/) 归档（`v0.1.0 – v0.6.0` 见 [`handoff-v0.1-v0.6.md`](docs/history/handoff-v0.1-v0.6.md)，`v0.7.0` 见 [`handoff-v0.7.0.md`](docs/history/handoff-v0.7.0.md)）。

## 当前状态快照（2026-12-05）

- **当前版本**：**`v0.8.0` 已正式发布**，注解标签对象 `b6a3fc3` 指向提交 `b22fd60`。三端 CI、四目标打包及 11 项线上资产验收均已通过。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.8.0) · [完整变更](https://github.com/Huanzhi0526/NovelStudio/compare/v0.7.1...v0.8.0) · [CI #47509541532](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509541532) · [Release #47509544114](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509544114)
- **核心工程基线**：
  - 许可证合规：`npm run check-licenses`（692 包，0 违规）
  - 测试与类型：`npm run typecheck` 0 错；Vitest **57 套 / 296 项用例**全绿
  - 结构与体积：全部源码文件 `<= 450` 行（门禁 `<= 460`），运行时循环依赖 **0** 条；主进程运行时 `dependencies` 仅 4 项；渲染端首屏入口 JS **`6.55 KB`**
- **核心常驻文档入口**：[`AGENTS.md`](AGENTS.md)（红线与命令） · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（架构全景） · [`docs/SECURITY.md`](docs/SECURITY.md)（安全不变量） · [`docs/README.md`](docs/README.md)（文档中心与维护规则）
- **发版方式**：更新 `package.json` / `package-lock.json` / `src/shared/brand.ts` 的 `version` 后推送 `main` 与 `vX.Y.Z` 注解标签；GitHub Actions 自动校验标签一致性、四目标打包、`--strict` 校验并生成 `release-meta.json` 与 `latest*.yml`。

---

## 最近交付：v0.8.0（2026-12-05，白板假死根治、创作模式/内置技能、可控正文改写与工作台打磨）

- **关联文档**：[使用反馈](docs/feedback/v0.7.1.md) · [开发方案](docs/plans/v0.8.0.md) · [ADR 0009](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布记录](docs/releases/v0.8.0.md)
- **核心变更**：
  - **P0 白板假死根治与 6 项重构回归修复（M1）**：稳定化 `StorylineCanvas` 选区浅比较与回调引用，合并外部同步节点时保留已有 `measured` / `selected` / 拖拽态，彻底消除 ReactFlow 无限重渲染假死；同步修复 Dockview 懒加载串行队列、共享弹窗 `<Suspense>` 边界、副编辑视图切出落盘、右键菜单多选触发与白板 `BoardDrawerPanel` 空态/边界处理。
  - **5 大内置创作模式 + 4 套脱敏内置技能预设 + `skill_read`（M2）**：落地 `assistant-mode-store.ts`（自由协作 / 选题立项 / 大纲构建 / 人设关系 / 情节诊断 + 最多 40 套自定义模式）与 `builtin-skills/` 4 套大众网文通用方法论技能包（首次释放不覆写用户改动，支持单套/全部重置）；新增第 32 个 MCP 工具 `skill_read` 实现渐进式披露，按模式精准隔离有效技能集并同步刷新 ACP 启动指纹；前端新增上下文栏模式选择器与「设置 → 模式与技能」可视化管理中心。
  - **默认只读 + 显式可选正文改写与深度安全加固（M3 & GPT Sol 独立验收 `PASS`）**：支持作者在主窗按「仅本次会话 / 本书长期记住」开启助手编辑正文并随时一键收回（编辑区顶栏实时徽章提示）；经多轮 GPT Sol (`high`) 独立审计，完成全链路安全闭环：单书授权独立存于 `<userData>/manuscript-permissions.json` 并由 `SecretVault` HMAC-SHA256 + 轮换防重放纪元密封（不入 `book.json`，删书/切库/切线即刻撤权并中止活跃回合）；仅驱动层原生隔离通道（内置 Pi / Claude Code / Codex）开放受控写入；HTTP MCP 升级为按回合签发/撤销 Bearer 凭据；写前强制 `ai_before_write` 非空时光机快照与隔离 HMAC 密封 `assistant-checkpoints/` 两阶段暂存和严格启动对账；彻底移除基于 ACP 自报工具名的自动批准，载荷扫描与权限纪元持久化均执行 fail-closed；Skills 落实词法+实路径双根校验与 `opendirSync` 流式预算。
  - **工作台体验升级（M4）**：未绑定主书库时支持零配置一键建书/体验示例作品（惰性排他初始化 `<Documents>/矢车菊书库`）；新增左右侧栏贴边折叠/展开把手；编辑器顶栏新增扩写快捷下拉浮层与常驻文风要求（250ms 防抖 + 单调序号防异步回弹，支持空串显式覆盖）；目录树按 `正文 → 大纲 → 人物 → 设定 → 资料` 直观排序并升级为手风琴单展（`Ctrl/Cmd+点击` 多展）+ 定位当前文档/全部折叠按钮。

---

## 上一版本：v0.7.1（2026-12-05，防屎山模块化重构、瘦身与安全加固）

- **关联文档**：[工程体检清单](docs/feedback/v0.7.0.md) · [重构方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布记录](docs/releases/v0.7.1.md) · [CI #47492696907](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696907) · [Release #47492696922](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696922)
- **核心变更**：
  - **体积与启动优化**：主进程运行时 `dependencies` 收敛为 4 项，Dockview 及重型面板全面按需懒加载，Linux `app.asar` 降至 `35 MB`（-75.7%），五端安装包缩小 9.32% – 13.80%。
  - **全仓防屎山重构与副窗隔离**：拆分全部超长源码与样式至 `<= 450` 行、清零运行时循环依赖；建立主窗/文件副窗/白板副窗三角色单书锚定隔离模型，通过 GPT Sol 独立验收 `PASS` 与三端跨平台发版核验。

---

## 已知观察项与下一阶段入口

- **下一版本（`v0.9.0`）立项已就绪**：
  1. 已完成 `v0.8.0` 桌面端实测 12 项图文反馈整理归档：[`docs/feedback/v0.8.0.md`](docs/feedback/v0.8.0.md)。
  2. 已完成 `/grill-me` 全分支设计决策对齐并落盘开发蓝图与架构决策记录：[`docs/plans/v0.9.0.md`](docs/plans/v0.9.0.md) · [`ADR 0010`](docs/adr/0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md)（涵盖四大模式首轮契约与 v2 写作技能覆盖升级、`book_rename_file` 与区分文体 GFM 表格无源码感渲染、独立 `CodeBuddyCliDriver`、`huanzhi.me` 主源与 `.blockmap` 差分增量更新及双备案挂载、顶栏全区域拖拽、目录树递归纯文档计数与 APCA 6 主题长时护眼调优）。

---

## 历史版本快速索引

| 版本 | 发布日期 | 核心主题 | 关键文档 |
| :---: | :---: | :--- | :--- |
| `v0.8.0` | 2026-12-05 | 白板假死根治、5 模式与 4 套内置技能、可控正文改写、默认书库与手风琴目录树 | [方案](docs/plans/v0.8.0.md) · [ADR 0009](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布](docs/releases/v0.8.0.md) |
| `v0.7.1` | 2026-12-05 | 全仓防屎山拆分、ASAR 减重 75.7%、三角色副窗隔离 | [方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布](docs/releases/v0.7.1.md) |
| `v0.7.0` | 2026-12-04 | 三级安全更新、白板原位直编、回收站删书、按书 KB、国产 CLI | [方案](docs/plans/v0.7.0.md) · [ADR 0007](docs/adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布](docs/releases/v0.7.0.md) · [归档](docs/history/handoff-v0.7.0.md) |
| `v0.6.0` | 2026-12-03 | 进程单例锁、多书顶栏标签、统一白板、单篇首现自动双链、Codex 风助手 | [方案](docs/plans/v0.6.0.md) · [ADR 0006](docs/adr/0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) · [发布](docs/releases/v0.6.0.md) |
| `v0.5.0` | 2026-12-03 | 书架主页、一等卡片盒与悬浮便签、白板 v3、右侧多功能窄轨 | [方案](docs/plans/v0.5.0.md) · [ADR 0005](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) · [发布](docs/releases/v0.5.0.md) |
| `v0.4.0` | 2026-12-02 | 一体化无框顶栏、CLI 动态模型探测与交接、递归白板 v2、外部 KB 连接器 | [方案](docs/plans/v0.4.0.md) · [ADR 0004](docs/adr/0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) · [发布](docs/releases/v0.4.0.md) |
| `v0.3.0` | 2026-12-01 | 品牌更名「矢车菊」、无源码感编辑器与插件解耦、伏笔系统、通用 API 池 | [方案](docs/plans/v0.3.0.md) · [ADR 0003](docs/adr/0003-writer-first-editor-and-decoupled-feature-modules.md) · [发布](docs/releases/v0.3.0.md) |
| `v0.2.0` | 2026-12-01 | 数据安全底座、内置纯 TS Pi 引擎、扩写与助手解耦、本地参考书架 | [方案](docs/plans/v0.2.0.md) · [ADR 0001](docs/adr/0001-builtin-pi-harness-and-cli-driver-registry.md) · [ADR 0002](docs/adr/0002-zero-intrusion-local-kb-and-kb-first-retrieval.md) · [发布](docs/releases/v0.2.0.md) |
| `v0.1.0` | 2026-12-01 | 初始六大里程碑落地、跨平台打包、自动更新与首发 | [方案](docs/plans/v0.1.0.md) · [发布](docs/releases/v0.1.0.md) · [历史归档](docs/history/handoff-v0.1-v0.6.md) |
