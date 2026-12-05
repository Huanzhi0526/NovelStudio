# HANDOFF.md — 矢车菊（Centaurea）滚动交接台账

> **滚动维护规则**：本文件仅保留**当前状态快照、最近 2 个版本的精炼交接记录、已知问题/下阶段入口与版本索引表**（控制在 `<= 200` 行 / `<= 20 KB`）。每次发版时将更早版本迁入 [`docs/history/`](docs/history/) 归档，避免交接入口无限膨胀。历史 `v0.1.0 – v0.6.0` 完整记录见 [`docs/history/handoff-v0.1-v0.6.md`](docs/history/handoff-v0.1-v0.6.md)。

## 当前状态快照（2026-12-05）

- **最新发布版本**：**`v0.7.1`**（注解标签 `1bb93d8`，已于 2026-12-05 正式发布）
  - [GitHub Release v0.7.1](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.7.1) · [版本对比](https://github.com/Huanzhi0526/NovelStudio/compare/v0.7.0...v0.7.1) · [发版 CI #47492696907](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696907) · [Release #47492696922](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696922)
- **核心工程基线**：
  - 许可证合规：`npm run check-licenses`（692 包，0 违规）
  - 测试与类型：`npm run typecheck` 0 错；Vitest **53 套 / 277 项用例**三端全绿
  - 结构与体积：全部源码文件 `<= 450` 行（门禁 `<= 460`），运行时循环依赖 **0** 条；主进程运行时 `dependencies` 仅 4 项；Linux `app.asar` **`35 MB`**（较 `v0.7.0` 降 75.7%），五端安装包缩小 **9.32% – 13.80%**，首屏入口 JS **`6.54 KB`**。
- **核心常驻文档入口**：[`AGENTS.md`](AGENTS.md)（红线与命令） · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（架构全景） · [`docs/SECURITY.md`](docs/SECURITY.md)（安全不变量） · [`docs/README.md`](docs/README.md)（文档中心与维护规则）
- **发版方式**：更新 `package.json` / `package-lock.json` / `src/shared/brand.ts` 的 `version` 后推送 `main` 与 `vX.Y.Z` 标签；GitHub Actions 自动校验标签一致性、四目标打包、`--strict` 校验并生成 `release-meta.json` 与 `latest*.yml`。

---

## 最近交付：v0.7.1（2026-12-05，防屎山模块化重构、瘦身与安全加固）

- **关联文档**：[工程体检清单](docs/feedback/v0.7.0.md) · [重构方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布记录](docs/releases/v0.7.1.md)
- **核心变更**：
  - **体积与启动优化（M1）**：移除死组件 `BasicMarkdownPane.tsx` 与未用依赖（`lucide-react`、`@dnd-kit/core`、`@lezer/markdown`），主进程运行时 `dependencies` 收敛为 4 项（`chardet`/`chokidar`/`electron-updater`/`jszip`）；Dockview 及其 161 KB 样式表与重型面板全量按需懒加载；修正 `vendor-graph` 分包规则避免 `vendor-xyflow` 误牵连图谱依赖。
  - **缺陷修复与运行态优化（M2–M3）**：修复旧版 `.canvas` 迁移上限截断与原地修复重导入、外部知识库 HTTP/SQLite 边界、Claude CLI 混合流去重与词边界保真、等长编辑下首现双链高亮失效，以及草稿按路径 O(1) 哈希直查与编辑器滚动/落盘防抖。
  - **全仓解耦与门禁升级（M4）**：新增 `src/main/bootstrap/` 与 `src/main/utils/`，将 `src/preload/` 拆为 5 个领域桥，将全部超长 TS/TSX 与 7 份渲染端巨石样式拆至 `<= 450` 行并清零运行时循环依赖；`tests/repo-hygiene.test.ts` 纳入行数上限、运行时依赖边界与全仓 `ipcMain.handle` 递归鉴权校验。
  - **副窗口安全隔离闭环（GPT Sol 独立验收 `PASS`）**：主进程统一区分主窗、文件副窗与白板副窗（未登记窗口默认 fail-closed）；副窗快照与事件广播按绑定 `bookRoot` 精准裁剪（保留白板副窗自身 `cards.json` 实时同步）；采用 `samePathString` 防祖先符号链接重定向漂移；重命名与 `window:openPopout` 严格继承并复验授权 `bookRoot` 杜绝范围扩张；高权限/助手/技能/模板限定主窗，扩写 `requestId` 归一化隔离归属。
- **跨平台发版验收**：首轮修复 macOS 临时目录别名与 Windows SQLite 夹具超时（提交 `1bb93d8`），随后三端 CI、四目标打包、11 项线上资产双哈希及 `release-meta.json` 全部核验通过。

---

## 上一版本：v0.7.0（2026-12-04，三级多源更新、白板原位直编与按书知识库）

- **关联文档**：[使用反馈](docs/feedback/v0.6.0.md) · [开发方案](docs/plans/v0.7.0.md) · [ADR 0007](docs/adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布记录](docs/releases/v0.7.0.md) · [CI #47175771880](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175771880) · [Release #47175779582](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175779582)
- **核心变更**：
  - **三级多源安全自动更新**：落地官网主源（预留）→ 国内加速镜像 → GitHub 官方源自动切源、权威 SHA-512 锚定校验、逐跳防 SSRF 重定向校验、`generate-release-meta.mjs --strict` 及书架主页顶部折叠更新横幅。
  - **白板原位直编与多目录导出**：卡片双击原位直编 + 展开大弹窗精修，退役底部窄编辑条；支持单卡/多卡自由选目录导出 `.md` 并回绑来源；根治画框拖拽热区失效。
  - **回收站分级删书与单书知识库挂载**：书架删书强制走系统回收站（非空作品由主进程核验完整书名）；设置中心确立为全局知识库/参考书架资源池（新库默认不自动全局挂载），四处入口复用 `BookKbMountPopover` 按书勾选；新建作品人物目录正名为 `主要人物` / `次要人物`。
  - **编辑器打磨与国产 CLI 内置**：修复首行缩进空行光标对齐与行内高亮内边距；原生内置腾讯云 `CodeBuddy CLI` 与 `Qoder CLI`（ACP + `正文/` 只读守卫）；补齐 7 标签完整设置中心。

---

## 已知观察项与下一阶段入口（v0.8.0 已完成立项规划）

- **待修复首要问题与观察项**：
  1. **[P0 已定位待修复]**：`v0.7.1` 打开白板时因 `StorylineCanvas` 内联选区回调与整包 `actions` 依赖抹除 `measured` 引发无限重渲染死循环；连同重构回归审查发现的懒加载 `DockviewWorkspace` 标签队列、共享弹窗 `<Suspense>` 等 6 项问题已全部纳入 `v0.8.0` M1 清单。
  2. `v0.7.1` 发版阶段 Ubuntu CI 曾出现一次偶发编辑器测试断言波动，后续若重现可一并排查时序等待条件。
- **v0.8.0 施工接手入口**：
  1. 已归档真实使用反馈：[`docs/feedback/v0.7.1.md`](docs/feedback/v0.7.1.md)
  2. 已完成 `/grill-me` 全量设计对齐并落盘蓝图：[`docs/plans/v0.8.0.md`](docs/plans/v0.8.0.md) · [`ADR 0009`](docs/adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md)
  3. 按 `v0.8.0` 五大里程碑（M1 白板假死与重构回归清零 → M2 创作助手 5 模式 + 4 套可替换内置技能 + `skill_read` → M3 可选编辑正文权限与时光机护栏 → M4 默认书库/边缘把手/扩写浮层/手风琴目录树 → M5 交叉审阅与文档同步）推进开发。

---

## 历史版本快速索引

| 版本 | 发布日期 | 核心主题 | 关键文档 |
| :---: | :---: | :--- | :--- |
| `v0.7.1` | 2026-12-05 | 全仓防屎山拆分、ASAR 减重 75.7%、三角色副窗隔离 | [方案](docs/plans/v0.7.1.md) · [ADR 0008](docs/adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布](docs/releases/v0.7.1.md) |
| `v0.7.0` | 2026-12-04 | 三级安全更新、白板原位直编、回收站删书、按书 KB、国产 CLI | [方案](docs/plans/v0.7.0.md) · [ADR 0007](docs/adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布](docs/releases/v0.7.0.md) |
| `v0.6.0` | 2026-12-03 | 进程单例锁、多书顶栏标签、统一白板、单篇首现自动双链、Codex 风助手 | [方案](docs/plans/v0.6.0.md) · [ADR 0006](docs/adr/0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) · [发布](docs/releases/v0.6.0.md) |
| `v0.5.0` | 2026-12-03 | 书架主页、一等卡片盒与悬浮便签、白板 v3、右侧多功能窄轨 | [方案](docs/plans/v0.5.0.md) · [ADR 0005](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) · [发布](docs/releases/v0.5.0.md) |
| `v0.4.0` | 2026-12-02 | 一体化无框顶栏、CLI 动态模型探测与交接、递归白板 v2、外部 KB 连接器 | [方案](docs/plans/v0.4.0.md) · [ADR 0004](docs/adr/0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) · [发布](docs/releases/v0.4.0.md) |
| `v0.3.0` | 2026-12-01 | 品牌更名「矢车菊」、无源码感编辑器与插件解耦、伏笔系统、通用 API 池 | [方案](docs/plans/v0.3.0.md) · [ADR 0003](docs/adr/0003-writer-first-editor-and-decoupled-feature-modules.md) · [发布](docs/releases/v0.3.0.md) |
| `v0.2.0` | 2026-12-01 | 数据安全底座、内置纯 TS Pi 引擎、扩写与助手解耦、本地参考书架 | [方案](docs/plans/v0.2.0.md) · [ADR 0001](docs/adr/0001-builtin-pi-harness-and-cli-driver-registry.md) · [ADR 0002](docs/adr/0002-zero-intrusion-local-kb-and-kb-first-retrieval.md) · [发布](docs/releases/v0.2.0.md) |
| `v0.1.0` | 2026-12-01 | 初始六大里程碑落地、跨平台打包、自动更新与首发 | [方案](docs/plans/v0.1.0.md) · [发布](docs/releases/v0.1.0.md) · [历史交接归档](docs/history/handoff-v0.1-v0.6.md) |
