# HANDOFF.md — 矢车菊（Centaurea）阶段交接台账

> 记录各 Milestone 进展、核心技术决策、验证结果与下一步待办。

## 当前所处阶段
- **`v0.7.1` 已于 2026-12-05 正式发布**，注解标签指向 `1bb93d8c4b20c93f1b4232fcabd392988ae3fd27`。三端 CI、四目标打包和发布任务通过，11 项资产均已核验。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.7.1) · [CI #47492696907](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696907) · [Release #47492696922](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696922)
  - 关联文档：[v0.7.0 工程体检清单](docs/feedback/v0.7.0.md) · [v0.7.1 优化与重构方案](docs/plans/v0.7.1.md) · [v0.7.1 发布记录](docs/releases/v0.7.1.md)
- **`v0.7.0` 已于 2026-12-04 正式发布**，注解标签指向 `099822384ea868d26def0d8b50bc5747de7c06b6`。三端 CI、四目标打包和发布任务通过，11 项资产均已核验。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.7.0) · [CI #47175771880](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175771880) · [Release #47175779582](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175779582) · [发布记录](docs/releases/v0.7.0.md)
- **`v0.6.0` 已于 2026-12-03 正式发布**，注解标签指向 `564cea0c4db9cb9503bda8e415c3e44d76591024`。三端 CI、四目标打包和发布任务通过，10 项资产均已核验。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.6.0) · [CI #47081047416](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47081047416) · [Release #47081053953](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47081053953) · [发布记录](docs/releases/v0.6.0.md)
- `v0.6.0` 需求、方案与架构决策见 [v0.5.0 使用反馈](docs/feedback/v0.5.0.md) · [v0.6.0 开发方案](docs/plans/v0.6.0.md) · [ADR 0006](docs/adr/0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md)。
- **`v0.5.0` 已于 2026-12-03 正式发布**，三端 CI、四目标打包和发布任务通过，10 项资产均已核验。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.5.0) · [发布记录](docs/releases/v0.5.0.md)
- **`v0.4.0` 已于 2026-12-02 正式发布**，三端 CI、四目标打包和发布任务通过，10 项资产的字节大小和 SHA-256 已确认。[GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.4.0) · [CI](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46835844897) · [Release 工作流](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46835850960) · [发布记录](docs/releases/v0.4.0.md)
- 历史需求与架构决策见 [v0.4.0 使用反馈](docs/feedback/v0.4.0.md) · [v0.5.0 开发方案](docs/plans/v0.5.0.md) · [ADR 0005（书架主页、一等公民卡片盒、白板 v3 与右侧多功能侧栏）](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md)。
- **发版方式**：更新 `package.json` / `package-lock.json` / `src/shared/brand.ts` 的 `version` 后推送 `main` 与 `vX.Y.Z` 标签。GitHub Actions 强制校验标签与 `package.json` 版本一致，在对应架构 runner 上执行四目标打包，以 `--strict` 校验并生成 `release-meta.json` 与 `latest.yml` / `latest-linux.yml` 及 `.blockmap` 完整性。

## v0.7.1 里程碑交付记录（2026-12-05）

### v0.7.1 Stage 1（M1 瘦身与懒加载 / M2 缺陷清零 / M3 性能优化 / M4 全仓模块化拆分）
- **M1 打包体积瘦身与首屏懒加载**：移除死组件 `BasicMarkdownPane.tsx`，完成 `lucide-react` → `@phosphor-icons/react` 全量替换并移除未用依赖（`lucide-react`、`@dnd-kit/core`、`@lezer/markdown`）；将 `package.json` 的 `dependencies` 收敛为 4 个主进程运行时外部依赖（`chardet`、`chokidar`、`electron-updater`、`jszip`），并排除主进程冗余外置依赖；按需懒加载重型视图/弹窗及 `dockview/dist/styles/dockview.css`（161.37 KB），修正 `electron.vite.config.ts` 中 `vendor-graph` 分包规则避免 `vendor-xyflow` 误牵连图谱依赖。实测 `app.asar` 由 **`144 MB` 降至 `35 MB`（-75.7%）**，渲染端首屏入口 JS 压缩至 **`6.54 KB`**。
- **M2–M3 核心缺陷修复与运行态优化**：修复旧版 `.canvas` 迁移预算截断与原地修复重导入、外部知识库 HTTP/SQLite 边界、Claude CLI 混合流式去重与词边界保真、等长编辑下首现双链高亮失效，以及主进程/编辑器滚动防抖与草稿 O(1) 哈希查询优化。
- **M4 全仓防屎山模块化拆分与架构门禁**：将主进程装配拆至 `src/main/bootstrap/` 与 `src/main/utils/`，将 `src/preload/` 按 5 个领域拆分，并将全仓超长 TS/TSX 与 7 份巨石 CSS 拆分至 **`<= 450` 行**；通过 `bookshelf-roots.ts` 与 `registerWorkspaceTabOpener` 彻底消除最后 2 条运行时循环依赖（**`0` 条循环依赖**）；升级 `tests/repo-hygiene.test.ts` 纳入单文件 `<= 460` 行上限、运行时外部依赖白名单与全量 `ipcMain.handle` 递归 `assertTrustedIpcSender` 静态校验。

### v0.7.1 Stage 2 & Stage 3：GPT Sol 独立安全与系统验收（最终结论 `PASS`）
- **副窗口统一角色与单书边界闭环**：在 `MainWindowManager` 与 `workspace-request-helpers.ts` 落地主窗 / 文件副窗 / 白板副窗统一鉴权；未登记窗口默认 fail-closed 拒绝；副窗口快照、重命名与 `workspace:changed` 广播严格按绑定 `bookRoot` 裁剪（保留白板副窗自身的 `.novel-studio/cards.json` 实时事件并屏蔽兄弟书与 `.git/config`）；所有副窗口边界核验采用 `samePathString` 直接比对已存储规范化路径（防止祖先目录符号链接重定向绕过）。
- **防范围扩张与高权限隔离**：`remapPopoutFileBindings`、`remapPopoutBoardBinding` 与 `window:openPopout` 创建/复用路径严格继承并复验授权 `bookRoot`（按 `makePopoutFileKey` 隔离且复核 `matchesFilePopoutBinding`），即使多书库出现顶层 `正文/` 也不会将子书副窗扩大至整个书库或复用主窗宽作用域副窗；`assistant:*`、`skills:list`、`workspace:listTemplates` 与 `kb:progress` 限定主窗口；扩写 `requestId` 归一化防跨窗碰撞且 `expansion:chunk` 仅发往发起窗口；`DraftRecoveryStore.listForWorkspace(..., { onlyRelPath })` 改为 O(1) 哈希直查杜绝读取兄弟草稿。
- **全量回归与门禁验证**：新增 `tests/v071-refactor-and-fixes.test.ts` 与 `tests/v071-review-fixes.test.ts`，本地门禁与 GPT Sol 独立复核全绿（`check-licenses` 692 包 0 违规、`typecheck` 0 errors、`vitest` **53/53 套件 277/277 用例全绿**、`electron-vite build` 与 `npm run package:dir` 通过、`app.asar` 35 MB、运行时循环依赖 0）。

### v0.7.1 Stage 4 跨平台发版验收

- 本地 Linux x64 AppImage 和 deb 打包通过，已核验 `latest-linux.yml` 的版本、文件大小和 SHA-512。发布元数据试运行识别两项安装包并嵌入发布说明。
- 首轮 macOS 测试遇到临时目录别名，Windows 测试遇到 SQLite 文件名差异和测试数据写入超时。提交 `1bb93d8` 修正测试夹具后重新运行。 [首轮 CI](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492363094) · [首轮 Release](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492365854)
- Ubuntu、Windows 和 macOS 的 CI 均通过。Ubuntu 首次出现一次编辑器断言失败，同提交重跑通过。 [CI #47492696907](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696907)
- Linux x64、Windows x64、macOS arm64、macOS x64 打包均通过，发布任务通过严格模式校验并生成 `release-meta.json`。 [Release #47492696922](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696922)
- 11 项线上资产全部下载复核，文件大小和 SHA-256 均与 GitHub 一致。两份更新清单和发布元数据的版本均为 `0.7.1`。五项安装包的 SHA-512 与实际文件一致，Windows 和 Linux 的更新清单也通过校验。GitHub Release 正文及元数据内嵌的发布说明均与标签内文档一致。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.7.1) · [发布记录](docs/releases/v0.7.1.md)

## v0.7.0 里程碑交付记录（2026-12-04）

### v0.7.0 Stage 1（Milestone 1–4 研发与主进程集成落地）
- **M1 三级多源安全自动更新与书架主页横幅**：新增 `update-source-resolver.ts`、`verified-asset-downloader.ts` 与升级 `app-updater.ts`，实现「官网主源 → 国内加速镜像 → GitHub 官方源」阶梯拉取、连接超时与低速熔断切源及权威清单 SHA-512 流式校验；新增 `scripts/generate-release-meta.mjs` 并接入 `.github/workflows/release.yml`；落地书架主页顶部可折叠 `HomeUpdateBanner.tsx` 及设置中心「关于与更新」源策略配置。
- **M2 统一白板原位直编、双通道导出与画框拖拽根治**：重构 `StickyStoryCardNode.tsx` 支持双击原位直编并彻底退役底部拥挤编辑条，新增 `CardDetailEditorModal.tsx` 展开精修弹窗与 `ExportCardToDocModal.tsx` 自由目录（含新建子目录）导出弹窗；扩充 `storyline-card-exporter.ts` 与 `card-store.ts` 支持单卡回绑来源与白板多卡批量导出；根治 `StoryFrameNode` 拖拽失效（顶栏整体 + 四条加宽内侧边带 `.ns-story-frame-drag-zone` 稳定拖拽且不冲突 `NodeResizer`）。
- **M3 书架安全回收站删书、单书知识库挂载勾选与人物子目录正名**：`workspace-scope.ts` 将新书人物预设子目录由 `主角`/`配角` 正名为 `主要人物`/`次要人物`；`bookshelf-catalog.ts` 与 `DeleteBookConfirmModal.tsx` 落地强制走系统回收站（零 `rmSync` 回退）的分级防误删删书；将设置中心确立为全局知识库/参考书架资源池（新库默认 `enabledByDefault: false`），并落地跨书架菜单/新建弹窗/右侧栏/助手输入栏四入口复用的 `BookKbMountPopover.tsx`。
- **M4 编辑器排版打磨、CodeBuddy/Qoder CLI 内置与设置中心全量覆盖**：`novel-formatting.ts` 与 `editor.css` 修复空行首行两格缩进光标对齐及行内荧光高亮呼吸感内边距；`cli-registry.ts` / `acp-generic-driver.ts` / `harness-registry.ts` 原生内置腾讯云 `CodeBuddy CLI` 与 `Qoder CLI`（ACP 协议 + `正文/` 只读守卫）；新增 `AppearanceGeneralTab.tsx` 组成 7 标签完整设置中心。

### v0.7.0 Stage 2 & Stage 3：跨模型独立审阅与主控全量收口加固
- **GPT 6.2 Sol (`high`) 系统与安全审阅修复（1 P0 / 7 P1 / 6 P2 / 1 P3 全收口）**：
  - **M1 更新信任根与网络安全**：用户 `customUpdateBaseUrl` 严格降级为传输加速节点与未核验元数据镜像，绝不作为独立静默安装信任根；新增 `sourceEpoch` 机制在切换更新源时中止旧下载并清除/删除待装缓存；`settings:updateApp`（更新源字段）与 `updater:download`/`updater:install` 强制 `requireMainWindow: true`；元数据与二进制下载全面切换至逐跳防 SSRF 重定向校验（`fetchWithSafeRedirects` + DNS 私有 IP 拦截，兼容 GitHub 302 签名下载参数）；未核验镜像强制将外部打开 URL 锁定为 `APP_RELEASES_URL`；权威清单缺失当前平台 SHA-512 时继续顺延扫描 `latest*.yml` 且绝不误调未初始化的 `electron-updater.downloadUpdate()`；Windows NSIS 补齐 `["/S", "--updated", "--force-run"]` 并等待 `spawn`/`error` 后再退出，Linux AppImage 强化绝对路径与非符号链接检查、同目录 `COPYFILE_EXCL` 暂存、权限保留、暂存二次哈希复检、`dev:ino` 防 TOCTOU 及 `app.quit()` 优雅退出；`generate-release-meta.mjs` 新增 `--strict` 模式校验全部 5 端资产与 `latest*.yml` 哈希一致性并在 Release workflow 强制启用。
  - **M2 卡片导出并发安全与预算**：多卡直接导出放宽至 `500,000` 字显式报错（杜绝静默 `.slice(0, 100_000)` 截断）；导出建档采用 `flag: "wx"` 排他创建与序号重试防并发覆盖；`bindOrigin` 改为重读 `cards.json` 后仅更新 `origin` 字段（保留并发精修的标题与正文）。
  - **M3 删书防线与副窗口 KB 隔离**：`bookshelf-catalog.ts` 补齐系统/配置目录及其祖先目录黑名单、删除前 `dev:ino` 目录身份复检，以及主进程侧非空作品 `expectedTitle` 强制书名核验；拆分可逆句柄释放 `beforeDeleteBook`（含暂停多书库 watcher 与 `kbStore.stopWatchersUnder`）与删后清理 `afterDeleteBook`，失败时自动恢复 watcher 且不关闭前端标签或销毁草稿；副窗口 KB 请求按 `getBoundBookRootForSender` 精确锁死单书并剥离响应中的 `bookScopes` 映射；拆分为 `kbMountsScopeMigrated` / `kbConnectorsScopeMigrated` 双存储独立迁移并覆盖 `recentWorkspaces` 多书库展开。
  - **M4 CLI 统一解析与安全守卫**：统一 `HarnessRegistry` 与 `CliRegistry` 共用 `resolveCommandBinary`，显式 `NOVEL_STUDIO_*_BIN` 无效时禁止静默回退 PATH 并输出清晰提示；`AcpGenericDriver` 探测与扩写阶段全量拒绝权限请求（`selectRejectOutcome`）；按检测到的 `qoder` / `qodercli` 精确生成登录提示。
- **Lead Gemini 4 Neon (`xhigh`) 前端架构与 UX 自审修复（5 项全收口）**：修复 `StickyStoryCardNode` `useEffect` 依赖 `commitAndExit` 导致原位输入被重渲染清空的问题；打通原位直编点击展开大弹窗时的 `initialDraft` 传递消除竞态丢字；将画框顶栏拖曳热区 `.ns-story-frame-hit-top` 扩宽至 `36px` 并对标题添加 `user-select: none`；`BookKbMountPopover` 勾选切换后联动刷新空闲助手状态；依据 Modern Web Guidance 为 `dialog.ns-dialog:modal` 与 `::backdrop` 补充 `overscroll-behavior: contain` 防止弹窗滚动穿透。
- **全量回归验证**：新增 `tests/updater-tiered-sources.test.ts`、`tests/board-v07-card-frame.test.ts`、`tests/bookshelf-delete-and-book-kb.test.ts`、`tests/editor-formatting-v07.test.ts`、`tests/cli-drivers-domestic.test.ts` 与 `tests/v07-review-regressions.test.ts`，本地门禁全绿（`check-licenses` 693 包 0 违规、`typecheck` 0 errors、`vitest` 51/51 套件 257/257 用例全绿、`electron-vite build` 与 `npm run package:dir` 通过）。

### v0.7.0 Stage 4 跨平台发版验收

- 版本号升级至 `0.7.0`。许可证扫描、类型检查、51 套测试（257 项用例）、生产构建、Linux x64 AppImage 和 deb 打包均通过。本地更新清单校验与发布元数据试运行通过。
- Ubuntu、Windows、macOS CI 通过。Linux x64、Windows x64、macOS arm64、macOS x64 打包通过，发布任务已通过 `--strict` 校验。 [CI #47175771880](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175771880) · [Release #47175779582](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175779582)
- 首轮依赖下载连接重置，macOS 的副窗口知识库测试也因临时目录别名断言失败。提交 `0998223` 改用 npm 官方下载地址并按规范路径断言。修复后的 macOS CI 首次因托管 runner 容量不足被取消，原提交单独重跑后通过。 [首轮 CI](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47173739972) · [首轮 Release](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47173745326)
- 11 项资产的下载字节数与 SHA-256 均与 GitHub 一致。已核验 `latest.yml`、`latest-linux.yml` 的安装包大小和 SHA-512，以及 `release-meta.json` 五项安装包的大小、双哈希和标签内发布说明。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.7.0) · [发布记录](docs/releases/v0.7.0.md)

## v0.6.0 里程碑交付记录（2026-12-03）

### v0.6.0 Stage 1（Milestone 1–5B 研发落地）
- **M1 P0 进程单例锁与缓存迁移**：新增 `src/main/single-instance.ts`，实现进程单例唤醒锁、1.8s 窗口显示看门狗、辅助 SQLite 容错隔离及 1.5s 硬退出看门狗；`AppSettingsStore` 与 `editor-prefs-store.ts` 实施 schema v1 → v2 一次性无损迁移（恢复默认自动保存与思源黑体）。
- **M2 顶栏多书标签与纯单书隔离工作台**：书架点击任意作品统一直接打开其单书目录，顶栏支持 `[书架] | [多书标签]` 自由切换并支持拖拽窗口留白区；写作区左侧目录树重构为纯单书目录（支持预置二级分组与可见 `AGENTS.md`）、清理未用筛选器并修正侧栏动态限位与最小宽度。
- **M3 编辑器排版、独立文档标题栏与双栏精简**：新增 `DocumentTitleHeader.tsx`（顶部大标题输入框与文件名同步，防 IME 误提交，回车/下键跳入正文）；移除首开黄色提示条；稿纸横线提升对比度并做两侧留白与 H1/H2 遮罩防横穿；双栏对照与侧栏停靠副编辑器采用精简轻栏；放大 Dockview 标签关闭按钮并彻底退役独立 `.canvas` 编辑器标签。
- **M4 统一白板引擎（`Alt+B`）**：新增 `board-starter-template.ts` 为新书预置「主线白板」开篇三步引导模板；在 `board-migration.ts` 中落地旧版 `白板/*.canvas` 无损兼容自动导入（不删原文件）；重写白板手势（滚轮直接缩放、中键/空格平移、左键直接框选）、支持卡片四角调大与右键快捷菜单、画框居中标题与内嵌卡片联动拖拽。
- **M5A 单篇首现自动双链（零原稿污染）**：新增前后端共享 `src/shared/entity-matcher.ts`，全书正文/大纲/人物/设定无需手打 `[[双链]]` 即可对实体/别名首次出现自动高亮并生成悬停卡片与跳转；`book-index.ts` 与 `entity-graph.ts` 同步生成 `outgoingBySource`、自动 `backlinksByTarget` 与自然提及图谱边；`BacklinksPanel.tsx` 升级为「本文关联 / 提及本文」双栏面板。
- **M5B 现代海报默认封面、「知识库/参考书架」正名与 Codex 风助手**：生成并内置 8 款高质感 WebP 默认海报封面（`poster-01..08.webp`）及卡片换肤弹窗；全局理顺「知识库（外部连接器）」与「参考书架（本地资料检索）」并列关系；右侧创作助手全面焕新为极简高信噪比 Codex 风格文档流、单行折叠思考/工具轨迹与融合扁平输入卡。

### v0.6.0 Stage 2 & Stage 3：跨模型独立审阅与主控全量收口加固
- **GPT 6.2 Sol (`high`) 系统与安全审阅修复（14 项全收口）**：
  - **P0 切书数据一致性与按根锁死写操作**：主进程与渲染端双侧串行化工作区切换队列，渲染端引入提交锁（`committingTransition`）阻断切书异步窗口内击键丢稿；`file:create/createFolder/rename/delete` 全部透传并强制校验 `workspaceRoot`，杜绝慢请求误改另一本书；关闭活动书签仅在替换书目成功打开后再改写 `openBookTabs`（支持失效路径顺延）。
  - **P1 安全与数据完整性防线**：参考书架拖拽挂载改由主进程解析规范化真实路径、识别符号链接并弹出原生确认框显式核准后再挂载；`setBookCoverPreset` 严格校验内置预设白名单且先原子提交 `book.json` 再清除自定义封面；新增 `DraftRecoveryStore.migrateVaultBookDraftsToBookRoot` 与 `WorkspaceSessionStore.migrateVaultBookSessionToBookRoot`，打开旧多书库中的单书时自动无损迁移对应草稿与会话且不干扰兄弟作品；旧版 `.canvas` 导入增设 4MB/400节点/50文件/10,000卡片硬预算与 SHA-256 确定性卡片 ID（中断重试零重复），`readBoard()` 容错包裹防止单文件异常阻断已有白板；`seedStarterWhiteboardIfEmpty` 失败自动回滚 `cards.json`；`prepareForInstallQuit` 移除提前销毁服务（移至 `will-quit` 有界 1.5s 清理），确保安装启动失败时应用完整可用。
  - **P2/P3 性能、容错与隔离加固**：辅助 SQLite 服务初始化失败时仍注册全套 IPC 并按服务粒度返回结构化 `SERVICE_UNAVAILABLE`，不影响导出等独立能力；`AppSettings` 新增显式 `primaryVaultPath` 绑定保护主书库；`editor-prefs-store.ts` 改用规范化 `bookRoot` 作为多书单书工作区缓存键并加单调序号防旧书晚到响应覆盖新书设置，同时用 `try/catch` 保护 `localStorage` 访问与快捷动作校验；`entity-matcher.ts` 升级为预编译 Trie 线性匹配器、`expansion-selection.ts` 消除嵌套括号二次扫描并将已配置 `expansionPrefs` 透传至 `book-index.ts` 与 `entity-graph.ts` 保证前后端 100% 一致；`AppSettingsStore.load()` 首次迁移 v1 → v2 即原子落盘，macOS `activate` 统一经由 `SingleInstanceController`。
- **Lead Gemini 4 Neon (`xhigh`) 前端架构与 UX 自审修复（6 项全收口）**：清理 `workbench.css` 与 `home-cards.css` 顶栏多书标签重复样式并补齐溢出缩略；`WhiteboardContextMenu` 改用 `createPortal(..., document.body)` 避免视口裁剪；为 `StoryFrameNode` 与 `AssistantComposer` 补齐中文 IME `isComposing` 守卫与画框色板外部点击/Esc 关闭；精简助手 Markdown 引用块为编辑部轻竖线风格；从书架移出独立单书时同步关闭其顶栏标签。
- **全量回归验证**：新增 `tests/single-instance-lifecycle.test.ts`、`tests/board-v06-whiteboard.test.ts`、`tests/auto-bidirectional-links.test.ts`、`tests/v06-integration.test.ts`、`tests/v06-review-regressions.test.ts`，本地门禁全绿（`check-licenses` 693 包 0 违规、`typecheck` 0 errors、`vitest` 45/45 套件 219/219 用例全绿、`electron-vite build` 与 `electron-builder --dir` 通过）。

### v0.6.0 Stage 4 跨平台发版验收

- 注解标签 `v0.6.0` 指向 `564cea0`。本地许可证扫描、类型检查、219 项测试和生产构建通过。Linux x64 AppImage 与 deb 打包及 `latest-linux.yml` 校验通过。
- macOS CI 首轮因 GitHub 托管 runner 容量不足被取消，原提交重跑后通过。
- 三端 CI、四目标打包和发布任务均通过。流水线校验了更新清单和安装包 SHA-512，正式发布的 `latest-linux.yml`、`latest.yml` 也已下载复核，10 项资产的字节大小和 SHA-256 已归档。 [CI #47081047416](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47081047416) · [Release #47081053953](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47081053953) · [发布记录](docs/releases/v0.6.0.md)

## v0.5.0 里程碑交付记录（2026-12-03）

### v0.5.0 Stage 1（Milestone 1–5 研发落地，`e9e0913` / `e9215dd`）
- **M1 视觉底座与去默认风控件**：离线捆绑 SIL OFL 1.1 **思源黑体（Noto Sans SC）** 与 Phosphor 图标体系，落地 `FlatSelect` / `SwitchToggle` / `MinimalCheck` / `DropZoneBox` / `PathToken` 公共控件库；精简设置中心参考书架并支持拖拽路径直接导入开放 `SKILL.md` 技能包。
- **M2 独立书架主页与顶栏导航**：新增 `bookshelf-catalog.ts` 与 `BookshelfHomeView`，统一聚合主书库多部作品与本地单书目录，支持随书封面图、净字数/章节统计与安全移出书架（不删文件）；顶栏改为 `[书架] | [当前作品]` 单活动作品标签切换。
- **M3 一等公民卡片盒与悬浮便签**：落地 `.novel-studio/cards.json` 随书独立存储（`card-store.ts` / `cards-ipc.ts`）、5 项 AI `card_*` MCP 工具（总计 31 工具并接入 Checkpoint 撤回）、`CardBoxPanel` 与编辑区最多 3 张可拖拽跨章常驻的 `FloatingStickyCards`，支持正文选区/整篇文档快照建卡、溯源跳转与导出 `.md`（严禁覆盖 `正文/`）。
- **M4 故事线白板 v3**：升级 `BookVisualBoard` 至 `version: 3`（`frames` / `placements` / `edges`），卡片升级为便签纸直编样式，支持左键框选/拖动双模式、`Ctrl+滚轮` 缩放、自由缩放背景画框、框选折线段/整图导出为新卡片，以及 `v1/v2 → v3` 自动迁移。
- **M5 编辑器浮层、右侧多功能窄轨与 AI 体验升级**：编辑区顶栏新增「字体与排版」「背景与网格」快捷浮层及实线/虚线稿纸网格线；右键菜单升级为紧凑纵向列表；落地最右侧垂直窄轨（助手/卡片盒/双栏对照/知识库/伏笔）及设定浮窗「收到侧栏」；API 模型全面开放思考强度，对话 `≥ 1` 轮切模型自动触发 `<handoff_context>` 即时交接。

### v0.5.0 Stage 2 & Stage 3：双模型独立交叉审阅与主控全量收口加固
- **GPT 6.2 Sol (`high`) 系统与安全审阅修复**：
  - **IPC 权限与跨窗隔离**：`requireMainWindow` 缺失主窗时 fail-closed；全部 9 项 `bookshelf:*` 与 `skills:importPath` 强制主窗校验及 `bookKey` 作用域核验；`board:changed` / `cards:changed` 改为按 `bookRoot` 精准隔离广播，消除跨书副窗口数据泄露。
  - **技能导入与书架文件系统防线**：`SkillsManager` 严校验 `unsafeOriginalName` 拦阻 ZIP `../` 路径穿越、点前缀/保留名与目标符号链接，并改为 `.staging-*` + 可回滚备份交换；`bookshelf-catalog.ts` 拒绝在 `正文/` / `.novel-studio/` / 已有单书树内建书、建书名保留字校验、基于受限 `fd` 的 5MB 封面魔数/尺寸校验（先检封面再建目录、失败回滚）及未登记目录移出报错。
  - **白板 v3 零丢数迁移与链接同步**：`VaultBookAdapter` 对 `readBoard` / `writeBoard` / `restoreSnapshot` 统一走 `migrateAndPersistLegacyBoard`（预检双文件 + 自动留存 `.novel-studio/board.legacy-backup.json` 一次备份），保留超长标题与旧分组备注/关联路径/跨组连线（通过画框内伴随锚点卡），重试幂等防重复；修复章节互换规范化重复触发卡片重映射问题，Windows 路径重映射不区分大小写；提升卡片上限至 10,000 张 / 100,000 字。
  - **AI 思考参数与交接状态机**：Pi 模型工厂在显式 `off` 时保留 `model.reasoning = true` 以确保发送关停参数，新增 `resolveThinkingLevelMap` 透传 `xhigh`/`max` 并为 Claude 4.5+/5+ 启用 `forceAdaptiveThinking`；`AssistantService` 将回合前置逻辑纳入 `try/finally` 杜绝 `busy` 卡死、仅在回合成功后提交交接分割线与 `lastTargetSignature`，并在运行态下发权威 `currentTargetSignature` / `currentTargetLabel`。
- **Claude Opus 5.5 (`high`) 前端架构与 UX 审阅修复**：
  - 返书架时通过 CSS 隐藏保活 `.ns-workbench-main`（Dockview 标签/编辑器光标/撤销栈零丢失）；双编辑器同步改用最小字符 Diff 并抑制副编辑器重复自动保存定时器；新增 `backgroundOnly` 防止双栏对照/浮窗文档污染会话恢复标签；切换书目自动清理双栏/浮窗状态，书架导出等待切书成功后再开弹窗。
  - `CardStore` 新增 `upsertCardForBook` 杜绝跨书劫持与静默丢错；悬浮便签层 z-index 降至顶栏与浮层侧栏下方并加入视口缩放实时防裁切与卸载刷盘；卡片删除带画布引用数确认并联动清理各页 placements/edges。
  - 画框拖拽改为原子增量 `patchBoard` 并支持嵌套画框联动；`board-store.ts` 引入单调修订号防过期失败回滚；`StorylineCanvas` 保留选区态并规整导出卡片缩略折线；补齐全部剩余原生 `<select>` / 复选框替换为公共扁平控件，修复网格线段落间距、纵向菜单视口上限与浮窗内 `Esc` 隔离。
- **回归测试补齐**：新增 [`tests/v05-review-regressions.test.ts`](tests/v05-review-regressions.test.ts)（6 项专项回归用例），同步完善 `tests/board-store.test.ts` 与卡片迁移断言；全部 40 套件 191 用例通过。

### v0.5.0 Stage 4 跨平台发版验收

- 首轮 macOS CI 与两个 macOS 打包目标因临时目录别名导致书架路径断言失败。断言改用 `realpathSync` 后重新运行全套门禁，标签更新至修复提交。
- 注解标签 `v0.5.0` 指向 `dd55d0f`。本地许可证扫描、类型检查、191 项测试和生产构建通过。Linux x64 AppImage 与 deb 打包通过，`latest-linux.yml` 校验通过。
- 三端 CI 和四目标 Release 均通过，正式发布的 10 项资产均非空，字节大小和 SHA-256 已写入发布记录。 [CI](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46934775233) · [Release 工作流](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46934777834) · [发布记录](docs/releases/v0.5.0.md)

## v0.4.0 里程碑交付记录（2026-12-02）

### v0.4.0 Milestone 1：单层一体化顶栏、重绘矢车菊图标、OFL 字体、编辑器 UX 与静默热更新（`62b295c`）
- 彻底取消 Electron 原生菜单栏并落地 40px 单层一体化无框顶栏（`window-chrome-config.ts` / `window-chrome.ts`），6 套主题精确联动 Windows/Linux `titleBarOverlay` 配色。
- 重绘简洁对称多瓣矢车菊图标（`build/icon.svg`、`scripts/generate-icon.mjs`、`build/icon.png`），同步内联顶栏/欢迎页品牌图标。
- 离线捆绑 MIT/OFL 1.1 纯 `.woff2` 三套字体（思源宋体 / 霞鹜文楷 / Inter，`fonts.css`），`electron-builder.yml` 剔除 `.woff` 与原始字体包并随包打包 `build/licenses/fonts/*-OFL.txt`；设置中心字体预设改为直观中文字体名称。
- 将划词自动弹窗改为编辑器右键鼠标旁精确浮标菜单（`EditorCursorContextMenu.tsx`），修复点击打开章节标题重复、打开后自动聚焦到正文下方、手风琴卡片高亮跟随当前激活文档、侧栏顺滑展开/折叠动效，并将应用内更新升级为静默覆盖重启（`quitAndInstall(true, true)`）。

### v0.4.0 Milestone 2：外部 CLI 动态模型探测、`agy` 纯 ACP 扩写与切模型自动交接（`89b295c`）
- 扩展 `ReasoningEffortLevel` 至完整 8 档（`default`/`off`/`low`/`medium`/`high`/`xhigh`/`max`/`ultra`），消除 `max` 折叠为 `xhigh` 的信息丢失；各 CLI 驱动（`codex`/`claude`/`gemini`/`opencode`/`agy`）升级为按本机 CLI 动态探测最新模型与真实思考档位，前端三段选择器实时联动并支持一键刷新。
- 全面切换 `Antigravity CLI (agy)` 原位扩写至纯 `AcpClient` JSON-RPC 零工具隔离流式会话（零 `agy -p` 非法参数调用），并修复非 0 退出码误判与退出清理。
- 新增 `assistant-handoff.ts`：单线程对话中途切换渠道或模型且历史超 8 条消息时，零耗时确定性组装 `<handoff_context>` 交接块自动无缝衔接上下文，并在时间线展示透明切换胶囊。

### v0.4.0 Milestone 3：同画布递归故事线白板 v2 + 轻量暂存便签槽（`dbb3845`）
- 重构 `BookVisualBoard` 为 `version: 2` 统一画布契约（`board-types.ts`、`board-migration.ts`），无损自动迁移 v1 故事线卡片、起伏折线与大纲树；支持最多 3 层可折展卷/幕分组（收起即展示微缩起伏折线、自动重路由跨组连线）、多选打包/解包分组、节奏高度参考线、可选「目录自动串联」预设（含修改冲突二选一弹窗）与右侧可折叠轻量暂存便签槽（支持与画布双向流转）。

### v0.4.0 Milestone 4：Agent 自适应外部知识库连接器 + 只读 SQLite/MCP 原语（`ab872f0`）
- 坚守「零本地语义小模型下载、零侵入、100% 只读」原则，落地四类外部知识库连接器（`local-data` 目录或单 `.sqlite/.db` 文件、`mcp-stdio`、`mcp-http`、`http-api`），鉴权令牌统一加密存于 `SecretVault` 并支持全局/按书独立启停。
- 基于原生 `node:sqlite` 与严格 AST/关键字 SQL 门禁落地 6 个只读 Agent 原语（`kb_explore_dir`/`kb_grep_files`/`kb_read_file_slice`/`kb_sqlite_inspect`/`kb_sqlite_query`/`kb_external_query`，总计 26 个受控 MCP 工具）与 `data_only="true"` 防注入围栏；首次接入自动探查建档并生成 `<= 1200` 字《知识库调用指南》自动注入后续对话。

### v0.4.0 Stage 2 & Stage 3：GPT Sol (`high`) 独立安全审阅 + 主控 UX 自审与全量加固
- **安全与可靠性加固**：补齐 IPv4-mapped IPv6（`::ffff:a9fe:a9fe` 等）/ `0.0.0.0` / `fe80::` / DNS 解析后复核与 `redirect: "error"` 防 SSRF；更新端点域名或鉴权头自动清空旧令牌；MCP 写/执行黑名单前置防 `readOnlyHint: true` 绕过；全量接入 `redactKnownSecret` 脱敏外部错误与建档样本；所有变更/执行类 `kbConnector:*` IPC 强制 `requireMainWindow: true`；为 `kb_grep_files` 增设 ReDoS 守卫与行长上限、为 `kb_sqlite_inspect`/`kb_sqlite_query` 增设有界计数与 24KB 硬上限、为识库建档写入增加修订号并发乐观锁防已删连接器孤儿文件回写；`app-updater` 安装失败时主动清除锁态并通知前端解锁；新增 `clipboard:readText` 受控 IPC、`outline-scanner` 符号链接/隐藏路径拦截与 8KB 预览上限、`codex`/`claude`/`acp` 缓冲字节与进程树清理守卫、`assistant-handoff` 超长标签安全闭合与失败不提前提交切换状态。
- **交互体验打磨**：修复故事线白板跨书切页预设竞态与重复扫描、补齐拖拽卡片进出分组自动归属与 3 层嵌套拦截、新增检视栏一键「移至便签槽」、补齐 Windows 专注模式退出胶囊避让顶栏按钮与折叠侧栏键盘聚焦隔离、`BottomBoardDrawer` `rAF` 丝滑调高、将 `KbConnectorSection` 模块化拆分为三文件并精简卡片徽标与工程黑话；补齐 `tests/m4-v04-review-regressions.test.ts`（10 项专项安全/回归用例）。

## v0.3.0 里程碑交付记录（2026-12-01）

### v0.3.0 Milestone 1：品牌焕新、6 套主题色卡、默认自动保存与书架手风琴（`8c50563`）
- 完成应用更名 **「矢车菊（Centaurea）」** 与 512×512 矢车菊蓝新图标生成（`build/icon.svg`、`scripts/generate-icon.mjs`、`build/icon.png`），更新三端安装包命名 `Centaurea-${version}-*` 并保持 `appId` 与 GitHub 更新源不变。
- 落地默认「矢车菊蓝」在内的 6 套一体式主题色卡（`cornflower`/`bamboo`/`iris`/`light`/`sepia`/`dark`）与顶栏双色色卡切换器；将停笔自动保存改为默认开启（`autoSaveEnabled: true`）。
- 彻底移除新建文档模板选择与内置骨架（统一创建纯空白文档），全界面隐藏 `.md` / `.canvas` 后缀，左侧目录树升级为「书架手风琴卡片模式」并隐藏树内 `AGENTS.md`（移至右侧助手顶栏「本书记忆」入口）。

### v0.3.0 Milestone 2：无源码感编辑器、浮动操作栏、插件解耦与伏笔系统（`623eb59`）
- 确立核心编辑器与外围特性模块的 `EditorFeaturePlugin` 插件化解耦边界（`src/renderer/features/{expansion,foreshadow,entity-links}/`），并在 `tests/repo-hygiene.test.ts` 增加防反向依赖与防跨特性耦合静态门禁。
- 落地永久隐藏 `#` / `##` 与顶部 YAML 属性块、行首 `Backspace` 自然退回正文、四档字号（正文 / 小标题 / 中标题 / 大标题）与按字号优先级的标题点击折叠收纳。
- 落地选中文本浮动操作栏（已选净字数、6 色荧光标记与清除、四档字号、剪切/复制/全选、标记伏笔、括号选区条件浮现「AI 扩写」），并在 `markdown-clean.ts` 与导出链路自动剥离颜色标签。
- 落地随书独立存储 `.novel-studio/foreshadows.json`（零 `.md` 污染、随章节改名与整理章号原子同步）的轻量伏笔系统与左侧「伏笔」标签页。

### v0.3.0 Milestone 3：`agy` 扩写修复、三控件拆分、通用 API 连接池与助手气泡（`1fd65db`）
- 修复 `Antigravity CLI (agy)` `-p` 与 `--output-format stream-json` 参数错位问题并透传 `--effort` 思考强度（长提示回退零工具隔离 ACP 会话）；`Alt+E` 默认扩写语法调整为双括号 `（（…））` 配合浮动栏单括号框选扩写。
- 新增 `model-normalizer.ts` 自动归并带思考档位后缀的重复模型变体，前端将渠道、模型、思考强度拆分为三个独立控件（`ChannelTargetControls.tsx`）并修复下拉框右端溢出；清除 CLI 卡片中的绝对路径与协议黑话。
- 彻底退役十平台静态卡片与过时模型芯片，落地通用「API 连接管理」（`api-connection-manager.ts` / `api-connection-http.ts` / `ApiConnectionsTab.tsx`），支持 OpenAI 兼容 / Anthropic / Gemini / Ollama 实时拉取 `/v1/models`（或 `/api/tags`）并无损迁移 `v0.2.0` 已配置接口；右侧助手回复升级为独立圆角气泡框。

### v0.3.0 Milestone 4：全软件文案清扫、双维度交叉审阅与收口加固（`dc60e69`、`8ab2226`）
- 完成全软件 UI 文案「去 AI 味 / 去括号废话 / 去工程黑话」专项清扫。
- 完成 **GPT Sol（`high`）独立系统安全审阅** 与 **Neon（`xhigh`）前端 UX 自审**，由主管亲自完成全部采纳项修复并补齐 `tests/m4-review-security-regressions.test.ts`：
  - **升级零丢数**：实测 Electron 35 更改 `app.setName("矢车菊")` 会切换 `userData` 路径，主进程显式锁定 `app.setPath("userData", join(app.getPath("appData"), "Novel Studio"))` 确保老用户配置/密钥/草稿 100% 保留；Release workflow 增设标签与 `package.json` 版本校验门禁。
  - **API 密钥与网络防线**：校验 `connectionId`、阻断变更 `protocol`/`baseUrl` 后静默复用旧密钥、禁用带鉴权请求自动重定向（`redirect: "error"`）、拒绝 URL query/hash、增设响应体流式字节上限与安全模型 ID 过滤，修复删除最后一个 API 连接后目标残留问题。
  - **沙盒作用域与并发隔离**：`resolveScopedBook` 严格核验规范化注册书目、跳过符号链接目录；伏笔更新改为按工作区窗口精准广播，看板与伏笔重命名同步拆分为独立容错块；OpenCode 扩写改用按请求独立临时沙盒目录并在 `finally` 清理、修复 `useExactEnv` 环境变量保真、补齐 ACP 复用会话 `thought_level` 持久化与 CLI 模型 ID 注入校验；修复标题折叠在围栏代码块内误截断、嵌套 `<span>` 颜色标签配对与整行标题涂色保护。
  - **前端交互打磨**：自动保存开启时隐藏空白章 `Ctrl+S` 横幅、纯 YAML 文件防锁死、源码模式显露颜色标记、选区滚出视口隐藏浮动栏、消除测试结果跨表单串扰、展开书架卡片同步激活当前作品。

### v0.3.0 Milestone 5 跨平台发版验收

- 本地 Linux x64 正式 AppImage 和 deb 构建通过，`verify-update-manifest.mjs` 校验了 `latest-linux.yml` 的 `0.3.0` 版本和两个安装包的大小与 SHA-512。
- Ubuntu 和 Windows 的 CI 验证均通过。macOS 独立 CI 的前两次尝试因 GitHub 未分配托管 arm64 runner 被取消，第三次在发布验收时仍排队。同一提交的 macOS arm64 和 x64 已在 Release 流水线通过许可证、类型检查、测试和生产构建。 [CI #46686888654](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46686888654)
- Linux x64、Windows x64、macOS arm64、macOS x64 的打包任务与发布任务全部通过。流水线验证了 `latest-linux.yml` 和 `latest.yml` 的版本、安装包大小和 SHA-512，以及 NSIS `.blockmap`。 [Release #46686918275](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46686918275)
- 正式发布页的 10 项资产均已上传且非空，GitHub 为每项资产提供了字节大小和 SHA-256。 [GitHub Release](https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.3.0) [逐项资产大小与 SHA-256](docs/releases/v0.3.0.md#发布资产)

## v0.2.0 里程碑交付记录（2026-12-01）

### v0.2.0 Milestone 1：数据安全底座、P0–P3 缺陷清零与核心 UX 修复（`29b4496`）
- 落地主/副窗口关闭、退出、切库与关标签三态确认协调器（`CloseCoordinator` + `UnsavedChangesModal`）、`<userData>/draft-recovery/` 1.2s 防抖崩溃草稿恢复、可选「停笔自动保存」、重启恢复标签页与光标滚动现场、保存状态徽标与「历史快照」去歧义。
- 落地导出前未保存章节检测与一键保存、最终导出章序与字数预览、章标题 `smart_dedupe` / `filename_strip_h1` / `body_only` 三策略。
- 落地章节/目录改名与规范化原子更新 `board.json` 全量引用与断链就地重绑；落地分类新建模板弹窗（智能序号防重名、扫描 `模板/` 目录）、空书库引导、保存实时刷新树状卷纲字数、单节点图谱缩放限幅与命令面板 `<dialog>` `Esc` 隔离。
- 完成 Claude Opus + GPT Sol 双模型独立交叉审阅与主控收口修复（含多窗取消放行重置、更新重启副窗检查、草稿哈希基线保护、窗口作用域校验等）。

### v0.2.0 Milestone 2：内置 Pi Harness 切换与构建瘦身（`29a1dee`）
- 集成 MIT 协议 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai`（`v1.7.0`），新增 `pi-model-factory.ts` 与 `pi-assistant-runner.ts` 替换旧版 `direct-chat-runner.ts`。
- 彻底退役捆绑 `opencode` 二进制下载脚本（`scripts/fetch-opencode.*`）与打包映射，CI / Release 流水线与 `electron-builder.yml` 完成瘦身配置。

### v0.2.0 Milestone 3：AI 扩写与创作助手解耦 + 多协议外部/自定义 CLI 注册表（`830be1f`）
- 落地共享凭据池 + 独立的 `assistantTarget` / `expansionTarget` 通道配置与无状态 `StatelessExpansionRunner`（零工具、不读写助手会话）；自动迁移 `v0.1.0` 旧设置。
- 落地多协议 CLI 驱动（`agy`、`codex`、`claude`、`gemini`、`opencode` 与用户自定义 ACP / 非交互 CLI）、独立模型探测与登录态检测、右侧助手与扩写双处就地级联选择器、助手「当前打开文档」上下文胶囊及统一外部 CLI 安全边界徽标与 `正文/` 写拦截。
- 完成 Claude Opus + GPT Sol 对 Milestone 2 + Milestone 3 的双模型独立交叉审阅与主控收口修复。

### v0.2.0 Milestone 4：外部本地知识库零侵入挂载与知识库优先输出（`f858d5c`）
- 落地零侵入多文件夹只读知识库引擎（`kb-docx-parser.ts`、`kb-folder-scanner.ts`、`kb-sqlite-index.ts`、`kb-mount-manager.ts`、`kb-first-retriever.ts`、`kb-ipc.ts`），兼容 `.md`/`.txt`（UTF-8/GB18030/GBK/Big5）/`.epub`/`.docx`/`.canvas`，支持短篇卡片全篇入库与长篇原著分卷切块双粒度索引、增量同步与全局/按书启停。
- 落地创作助手三层「知识库优先输出」（目录地图 + 提问前 FTS5 预检索 + `kb_list_tree`/`kb_search`/`kb_read_doc`/`kb_read_range` 共 20 工具 MCP & Pi 沙盒工具 + 来源胶囊与 `KbReaderModal`）、左侧栏第 3 常驻标签「知识库」（`Ctrl+Shift+K`）及 `Alt+Shift+E` 技巧卡附加。
- 完成 GPT Sol 独立审阅与主控自检全量加固（注：因 Opus 额度耗尽按作者指令跳过 M4 Opus 审阅改由主控自检补齐）：强制全路径每书挂载作用域与 IPC `bookKey` 越界鉴权、剥离 Agent 工具响应中的宿主机路径与禁用库元数据、挂载目录身份锚定与受限 `fd` 读字节上限、外部知识库数据边界防 Prompt 注入隔离、并发 `removeMount` 排空与外键防孤儿行、多卷 TXT/EPUB 全局段落编号、SQLite 字面量路径前缀防 `LIKE` 通配符泄露、DOCX/EPUB 实体越界与 ZIP 条目预检、助手回合并发锁、`/compact` 引用保留、`Alt+Shift+E` 技巧卡主进程侧鉴权解析，以及 `HeadlessTemplateDriver` `{{system}}` 去重。

### v0.2.0 Milestone 5：跨平台发版验收
- 修复 Windows 知识库短路径解析和 CLI 测试的 `.cmd` 包装脚本，并统一发布任务生成的 Linux x64 安装包文件名。 [三系统 CI #46636076150](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46636076150)
- 四个打包目标与发布任务全绿，发布页的 10 项资产齐全并记录了文件大小和 SHA-256。流水线校验了 Linux 和 Windows 的更新清单、SHA-512 和 NSIS `.blockmap`。 [Release #46636429052](https://github.com/Huanzhi0526/NovelStudio/actions/runs/46636429052)

## 已完成里程碑记录

### Milestone 0（2026-11-30）
- **工程脚手架与合规门禁**：初始化 `electron-vite` + React 19 + TypeScript 5.8 严格模式工程（MIT License），实现支持 SPDX `OR/AND/WITH` 解析的 `scripts/check-licenses.mjs` 许可证合规门禁。
- **桌面设计系统基座**：落地 `light`（温润纸墨）、`dark`（深夜墨韵）、`sepia`（护眼微黄）三套主题 CSS Design Tokens（`src/renderer/styles/tokens.css` & `base.css`）及可切换主题的安全预览壳。
- **共享纯算法库（`src/shared/`）**：
  - `brand.ts` / `types.ts`（含 `BookVisualBoard` v1、`BookOrderConfig`、`BookPreferences` 等全套契约）
  - `expansion-selection.ts`（`paren` / `double` / `prefixed` 全半角平衡括号解析 + `stripExpansionPrompts`）
  - `markdown-clean.ts`（Frontmatter / `aliases`、双链抽取、纯净正文复制清洗与精准小说净字数统计；默认保护普通括注只剔除前缀扩写提示）
  - `diff.ts`（LCS 行级 Diff、中文字符级 `charDiff` 与超 2000 字降级、工具步骤折叠）
  - `materials-rank.ts`（双链/提及加权设定召回、类别均衡预算裁剪与首尾重复原句裁剪 `trimRepeatedContext`）
- **核心后端服务（`src/main/`）**：
  - `secret-vault.ts`：跨平台 `SecretVault`（支持 Electron `safeStorage` 注入与无桌面环境 `AES-256-GCM` + `scryptSync` 自动降级、防篡改校验、`0o600` 原子写入）
  - `book/vault-book-adapter.ts` + `book/book-sandbox-fs.ts` + `book/book-config-schema.ts`：单书 `realpath` 沙盒、`正文/` 硬性只读拦截（`FORBIDDEN_MANUSCRIPT_WRITE`）、符号链接写入拦截，以及 `.novel-studio/{board,order,book}.json` 结构化校验读写与快照还原。
- **验证结果**：`check-licenses`（173 包 0 违规）、`typecheck`（0 errors）、`vitest`（6 套件全绿）、`electron-vite build` 全通过。

### Milestone 1（2026-11-30）
- **多书库/单书双模式管理**：实现 `workspace-scope.ts`、`workspace-fs.ts`、`workspace-order.ts`、`workspace-search.ts`、`file-watcher.ts` 与 `app-settings-store.ts`，自动兼容 Obsidian 多书库与单书文件夹，支持幂等建书（忽略 `未命名`/`Untitled`/`.`/`_`/`模板`）、`.novel-studio/order.json` 拖拽排章持久化（不篡改文件名）、`正文/` 章节前缀批量规范化以及按正文/大纲/设定分组的全文搜索。
- **四区弹性桌面外壳**：集成 `dockview-react`、`react-arborist`、`chokidar@4` 与 Zustand 状态管理，实现顶栏切书+锁定图钉、三主题同步、左侧虚拟化拖拽文件树与右键菜单、中央多标签分屏与独立 Electron 副窗口（`#popout`）、`Alt+B` 底部可调高抽屉与 `Ctrl+P` 模糊命令面板。
- **主控边界修复**：为 `DockviewReact` 增加按 `workspaceRoot` 隔离挂载与卸载清理（避免切换工作区残留旧标签页），修复 `PopoutWindow` 外部变更重载逻辑为 `dirtyRef` 避免 React state updater 副作用。
- **验证结果**：`check-licenses`（189 包 0 违规）、`typecheck`（0 errors）、`vitest`（8 套件 35 用例全绿）、`electron-vite build` 全通过。

### Milestone 2（2026-11-30）
- **CodeMirror 6 小说增强编辑器**：引入 MIT 协议 `@codemirror/*` 与 `@lezer/*`，落地单源码可控模块化的 8 个 CM6 扩展（`live-preview.ts`、`wikilink-completion.ts`、`entity-highlight.ts`、`novel-formatting.ts`、`expansion-highlight.ts`、`inline-preview-field.ts`、`expansion-targets.ts`、`editor-theme.ts`），支持 Live Preview 实时隐藏源码符号、中文首行两字缩进、打字机居中、单书 `[[双链]]` 自动补全与 `Ctrl/Cmd+Click`（`Shift` 右侧分栏）跳转、悬停设定卡片（`EntityHoverCard`）、底部反链面板（`BacklinksPanel`）以及仅限正文激活的防吃书词条淡色虚线下划线。
- **`Alt+E` 非破坏性原位括号扩写与 `Alt+L` 投递**：实现全半角 `()` / `(())` / `(AI:...)` 目标定位、`F2` 跳转下一扩写括号、悬浮确认条（`InlineReviewBar` 支持 `Enter` 采纳 / `Alt+R` 重写 / `←→` 多版本切换 / 二次 `Esc` 安全防误触丢弃）、`ExpansionModal`（设定关联勾选、补充指令与篇幅控制）、`Alt+L` 选区投递到右侧助手草稿槽（`assistant-draft-store.ts`）以及 `Ctrl/Cmd+Shift+C` 一键复制纯净正文。
- **单书索引与码字进度统计**：主进程新增 `book-index.ts`（Frontmatter `title`/`kind`/`aliases` + 人物/设定实体词典 + `resolveBookExpansionMaterials` 严禁扫入 `正文/`）、`writing-stats.ts`（全书净字数 + 跨天自动归零今日进度 + `dailyWordGoal`）、`expansion-contract.ts`（可注册 Provider 的流式/中止扩写契约）与 `editor-ipc.ts`。
- **主控边界修复**：为 `editor-ipc.ts` 补齐 `vault` 模式未选定作品时的 `NO_BOOK_SELECTED` 防御；统一底部状态栏字数统计遵循当前扩写语法/前缀设置；为 `NovelEditorPane` 外部磁盘同步 dispatch 添加 `externalSyncAnnotation` + `addToHistory: false`，避免外部重载误标脏状态或污染撤销栈。
- **验证结果**：`check-licenses`（212 包 0 违规）、`typecheck`（0 errors）、`vitest`（10 套件 43 用例全绿）、`electron-vite build` 全通过。

### Milestone 3（2026-11-30）
- **MIT 内置引擎拉取与隔离配置**：新增 `scripts/fetch-opencode.mjs` 支持三端 6 架构自动拉取/解压 `anomalyco/opencode`（MIT）与 SHA256 校验；`HarnessRegistry` 支持内置 `opencode` + 本机 `opencode`/`gemini`/`claude`/`codex`/`agy` 跨平台探测及 `<userData>/opencode-config/opencode.json` 隔离生成（密钥与 MCP Token 全程走 `{env:...}` 占位符，绝不明文落盘）。
- **十大平台配模向导与双模流式扩写**：落地 `provider-presets.ts`（DeepSeek/Kimi/硅基流动/通义千问/智谱/OpenRouter/OpenAI/Anthropic/Gemini/Ollama，API Key 加密存入 `SecretVault`），`DirectExpansionEngine`（OpenAI + Anthropic SSE 实时流式扩写、首尾重复裁剪、取消及无 Key 时自动回退本机 ACP CLI），前端 `useInlineExpansion` 已接入 `onExpansionChunk` 实时上屏。
- **16 工具受控 HTTP MCP Server、开放 Skills 与模块化右侧助手**：实现本地回环 Bearer 鉴权 MCP Server 暴露 16 工具（严守 `正文/` 禁写红线、`board_write`/`board_patch` 校验与快照）、滚动 60 条 Checkpoint + 严格逆序批量撤回、基于 `jszip` 的中立 `SKILL.md` 容器（文件夹/`.zip` 导入、按书启停、`realpathSync` 只读零弹窗放行）、以及模块化右侧助手（`/` 斜杠菜单、`@` 文件补全、`Alt+L` 胶囊、折叠工具轨迹、中文 `charDiff` 审阅卡、忙时切书冻结与设置中心弹窗）。
- **主控边界修复**：为隔离 `opencode.json` 的远程 HTTP MCP 补齐 `oauth: false`；`claude`/`codex` 优先探测 `claude-agent-acp`/`codex-acp` 适配器；放宽 `evaluateAcpPermission` MCP 工具名前缀匹配；支持 RFC1918 局域网 Ollama `http://` 地址；设置变更时自动重置空闲 ACP 会话并刷新前端快照；优化 `web_search` RSS CDATA/实体清洗。
- **验证结果**：`check-licenses`（225 包 0 违规）、`typecheck`（0 errors）、`vitest`（13 套件 51 用例全绿）、`electron-vite build` 全通过。

### Milestone 4（2026-11-30）
- **底部图形化故事看板（`Alt+B` 三视图 + 独立副窗口）**：引入 MIT 协议 `@xyflow/react` 与 `force-graph`，实现 `board-store.ts`、`BoardDrawerPanel.tsx`、`StorylineFlowTab.tsx`（多故事线泳道过滤、卡片自由拖拽/连线、文件树拖拽生成绑定卡片、点击卡片联动切正文）、`CurveChartTab.tsx`（最多 4 条自定义故事/情绪折线、平滑/直线切换、纵轴自定义、节点垂直拖拽实时改值与绑定章节联动）以及 `OutlineTreeTab.tsx`（按 `.novel-studio/order.json` 自动聚合 `大纲/` + `正文/` 与自定义树状编排双模式）；支持 `window:openBoardPopout` 拆出独立 Electron 副窗口并实时同步 `board:changed`（含 AI 调用 `board_write`/`board_patch` 后的即时热刷新）。
- **JSON Canvas 1.0 原生 `.canvas` 自由白板**：新增 `src/shared/canvas-graph-types.ts`（完整 JSON Canvas 1.0 解析/序列化往返契约与结构化错报）与 `CanvasBoardPane.tsx` / `CanvasNodes.tsx` / `CanvasInspectorBar.tsx`，直接打开编辑 `.canvas` 文件（无缝兼容 Obsidian Canvas），支持 `text`/`file`（Markdown 预览与 `file:readImageDataUrl` 安全本地图片预览）/`link`/`group` 四类节点、6 色系、双向箭头连线、大小拖拽与白板/JSON 源码切换。
- **轻量人物与设定关系图谱**：后端新增 `src/main/book/entity-graph.ts` 与 `outline-scanner.ts`，自动抽取 `人物/`、`设定/`（可选 `大纲/`）中的 `[[双链]]` 与 YAML `relations` 构建力导向图谱 `EntityGraphPane.tsx`，支持实时过滤、邻接高亮、悬停摘要卡与点击直达设定文件。
- **主控边界修复**：为全部 Electron `BrowserWindow` 补齐 `setWindowOpenHandler`（仅放行 `http/https` 外部浏览器打开并拦截其他协议/子窗弹出）；修复 `EntityGraphPane` 因 `adjacencyMap` 依赖重建 Canvas 实例与模拟冷却后搜索高亮/主题切换未重绘问题；抽离通用 `CommitInput`（支持中文 IME 组合输入与 Enter/失焦提交），修复检查器必填字段无法清空最后一字及逐键高频落盘问题。
- **验证结果**：`check-licenses`（268 包 0 违规）、`typecheck`（0 errors）、`vitest`（14 套件 55 用例全绿）、`electron-vite build` 全通过。

### Milestone 5（2026-11-30）
- **轻量本地参考书架（原生 `node:sqlite` + FTS5 + 繁简分词 & 外部只读库挂载）**：新增 MIT 协议 `docx` 与 `chardet` 依赖，复用 Node 22 / Electron 35 原生 `node:sqlite`（零 C++ 本地编译依赖）落地 `src/main/reference/`（`t2cn.mjs`、`text-index.ts`、`txt-epub-importer.ts`、`shelf-chunker.ts`、`shelf-store.ts`、`external-reference-reader.ts`），支持 GB18030/GBK/UTF-8 TXT 零乱码分卷分章导入、EPUB/MD 解析导入、繁简归一化 FTS5 毫秒级检索、可选挂载外部只读 `reference-v2.sqlite` 并接入右侧助手 `/search` 与 4 项参考 MCP 工具；前端提供设置中心「参考书架」标签页与支持双向分页滚动的 `EvidenceReaderModal`（一键引用片段到对话）。
- **正文本地时光机**：新增 `src/main/book/time-machine.ts`（单书独立 SQLite 快照存储、仅限 `正文/**/*.md`、SHA-256 去重、保留最近 200 版本、恢复前强制自动备份 `before_restore`）与 `TimeMachineDrawer.tsx`（基于 `charDiff` 红删绿增字符级对比、复制全文与一键安全恢复），并在 `NovelEditorPane.tsx` 挂载 5 分钟定时/失焦/保存自动快照。
- **顺序感知多格式导出**：新增 `src/main/book/book-exporter.ts` 与 `export-formatters.ts`，严格遵循 `.novel-studio/order.json` 自定义排章顺序并剥离 Markdown/双链/未采纳扩写提示，支持整书或分卷导出 UTF-8 `.txt`、合规 EPUB 3（首位无压缩 `mimetype` + `content.opf` + `nav.xhtml` + `toc.ncx`）与规范 `.docx`，并落地 `ExportBookModal.tsx`。
- **主控边界修复**：在 `src/preload/index.ts` 接入 Electron 35 `webUtils.getPathForFile` 以在 `sandbox: true` 下原生支持拖拽导入参考书；为 EPUB `href` 增加 `#`/`?` 清理与非法 `%` 安全解码；为 `ExternalReferenceReader.search` 补齐 `categories` 过滤；为 `EvidenceReaderModal` 增加初始滚动就绪锁避免打开瞬间多发前文分页请求；在 `BookTimeMachineService.restoreSnapshot` 读取磁盘前增加符号链接与 `realpath` 双重校验。
- **验证结果**：`check-licenses`（274 包 0 违规）、`typecheck`（0 errors）、`vitest`（16 套件 59 用例全绿）、`electron-vite build` 全通过。

### Milestone 6（2026-11-30）
- **许可证门禁加固与打包依赖引入**：安装 `electron-builder`（v26.18.0）为 `devDependency`，通过 `npm run check-licenses` 全量扫描 508 个包保持 0 违规；加固 `scripts/check-licenses.mjs` 拦截 `UNLICENSED` 与 `UNKNOWN` 闭源/未知包，并在 `tests/check-licenses.test.ts` 补齐对应边界断言。
- **温润纸墨应用图标资产**：设计 512×512 矢量图标 `build/icon.svg`，落地零重依赖纯 Node + `node:zlib` SDF 抗锯齿渲染脚本 `scripts/generate-icon.mjs`（`npm run generate:icon`），生成标准 32-bit RGBA 512×512 `build/icon.png`（透明圆角暖纸底 `#f8f6f1`、深墨框 `#1f2328` 与琥珀棕钢笔尖/书页）。
- **跨平台打包与 GitHub Actions CI/Release**：落地 `electron-builder.yml`（配置 `appId: com.novelstudio.app`、`extraResources` 将 `resources/bin` 映射到 `bin` 与 `HarnessRegistry` 对齐、Linux `AppImage`/`deb`、Windows x64 `nsis` 顶层配置、macOS `arm64`/`x64` `dmg`），补充 `package.json` 打包脚本与仓库元信息；新增 `.github/workflows/ci.yml`（三端 Node 22 全门禁 + `fetch-opencode --dry-run`）与 `.github/workflows/release.yml`（`v*` 标签及手动触发四目标拉取 OpenCode 并发布 GitHub Release）。
- **全仓工程卫生测试与文档闭环**：新增 `tests/repo-hygiene.test.ts` 自动化审计零私料/私有路径残留、零 Windows 独占硬编码、必备开源配置与 PNG 魔数/512×512 IHDR 校验；全面更新 `README.md`、`AGENTS.md` 与 `HANDOFF.md`。
- **验证结果**：`check-licenses`（508 包 0 违规）、`typecheck`（0 errors）、`vitest`（17 套件全绿）、`electron-vite build`、`npm run package:dir`（成功生成 `release/linux-unpacked/novel-studio-app` 与 `resources/app.asar`）、`ELECTRON_RUN_AS_NODE=1` 原生 `node:sqlite` 验证（Electron 35.7.5 / `DatabaseSync: function`）、unset `ELECTRON_RUN_AS_NODE` 后 GUI `--no-sandbox` 短时启动无崩溃退出、以及 `node scripts/fetch-opencode.mjs --dry-run` 均验证通过。

### 前端设计与交互体验专项打磨（Opus 5.5 审阅落地，2026-12-01）
- **P0 关键体验与可访问性修复**：
  - 彻底解除 `Ctrl+Shift+Z` 与 CodeMirror 重做冲突，专注模式快捷键更新为 `F11` / `Ctrl(⌘)+Shift+Enter`，全局快捷键处理器尊重 `e.defaultPrevented` 并新增 `src/shared/shortcut-label.ts` 平台感知展示。
  - 新增 `src/renderer/layout/useLayoutBudget.ts` 响应式布局预算：保障中央写作区保底 ≥ 560px（窄屏优先将右侧助手转为浮层，其次非破坏性自动收起左侧栏，编辑区 `< 720px` 时时光机转为浮层）。
  - 重组 `TopHeaderBar` 为三区响应式顶栏（`@container` 容器查询、居中命令框、单按钮主题浮层、删除助手栏重复锁定按钮），在 960px–1280px 宽度下零折行溢出。
  - ReactFlow（`StorylineFlowTab` / `CanvasBoardPane`）接入原生 `colorMode` 与 `--xy-*` 主题变量映射，小窗隐藏冗余 MiniMap；`MessageTimeline` 接入 MIT 协议 `react-markdown` + `remark-gfm`（零 `rehype-raw`，`useDeferredValue` 节流）渲染助手回复；新增基于原生 `<dialog>` + `showModal()` 的 `ModalShell.tsx` 统一弹窗栈与焦点归还（并由主控修复卸载时焦点归还竞态）；命令面板补齐 `scrollIntoView` 与 `listbox`/`option` ARIA；全面消除硬编码色值并将三套主题 `--text-muted` 与危险按钮提升至 WCAG AA 对比度。
- **P1/P2 文学质感与细节打磨**：
  - 稿纸排版参数化（`--editor-font-size/line-height/measure/letter-spacing`，紧凑/标准/宽松三档预设，衬线章节标题与 `40vh` 底部留白）；`EditorSubbar` 面包屑路径与四组清晰分区；`InlineReviewBar` 去除工程遗留文案并注入底部 `scrollMargins` 防遮挡；沉浸式专注模式（隐藏标签栏、淡隐退出胶囊、2.8s 入场提示、无弹层时 `Esc` 退出与右下角微弱浮动字数）；温暖欢迎页；助手智能粘底滚动 + 文档流样式 + 自动增高输入区；看板交互式空状态卡片与去术语化文案；`EntityHoverCard` 实测高度定位与 `TimeMachineDrawer` 衬线字 Diff + 按天分组；公共 CSS 去重收敛并补齐缺失状态样式与 `prefers-reduced-motion` 降级。

### GPT 6.2 Sol 第一轮全项目验收修复（2026-12-01）
- **Critical（C1–C3）**：
  - **C1**：依据 OpenCode v1.19.6 权限模型，在隔离 `opencode.json` 中显式锁定内置文件/Shell 工具（`"*": "deny"`，对话仅放行 `novel_studio_*`/`skill` 与会话技能只读目录，扩写模式全部 `"*": "deny"` 且禁用 MCP）；`auto` 模式在有 Key/免 Key 平台时固定解析为内置直连 16 工具沙盒，绝不自动拉起或静默回退第三方外部 CLI；设置页增加第三方 CLI 权限边界警告。
  - **C2**：在 `book-sandbox-fs.ts` 与 `vault-book-adapter.ts` 落地 `assertNoSymlinkInChain` 与 `resolveCanonicalBookRelPath`，逐段拒绝含悬空链接在内的书内符号链接并在规范化真实路径上复核 `正文/` 与隐藏目录禁写策略。
  - **C3**：主进程为弹出文件副窗口建立 `popoutFileBindings`（绑定原 `workspaceRoot` + `relPath`）并改用 `${canonicalRoot}::${relPath}` 去重键；`file:read`/`file:write` 全面引入 SHA-256 `contentHash` 与乐观并发 `expectedHash`（冲突返回 `CONFLICT`，切工作区返回 `STALE_WORKSPACE`）。
- **High（H1–H6）**：
  - **H1**：Checkpoint 逆序撤回前对涉及文件执行快照链连续性与磁盘现状冲突预检（`CHECKPOINT_CONFLICT`），避免误删或覆写作者后续手写内容。
  - **H2**：时光机恢复前同时留存磁盘原稿与编辑器未保存草稿的 `before_restore` 备份，恢复后同步主/副窗口 `content`/`savedContent`/`contentHash` 与脏态。
  - **H3**：全部 `BrowserWindow` 锁定 `will-navigate` 白名单；所有 IPC 接入 `assertTrustedIpcSender` 校验顶层主 Frame 与注册窗口；`export:run` 强制原生 `showSaveDialog`、`reference:setExternalDb` 仅允许 `null` 卸载、`settings:updateApp` 白名单剥离路径字段、`window:openBoardPopout` 强制 `resolveScopedBook` 校验、`AssistantService` 注入 `resolveAuthorizedBookScope`。
  - **H4**：`SecretVault` 识别 Linux 无密钥环 `basic_text` 后端为不可用，改用 CSPRNG 32 字节 `0o600` 密钥文件（v2 `aes-256-gcm-keyfile`）并支持旧 v1 透明迁移。
  - **H5**：主进程增加 1200ms `recentSelfWrites` 抑制自身保存回弹，前端新增 `syncExternalFileChange` 静默无闪烁同步外部变更（保留 CM6 实例与撤销栈）。
  - **H6**：`board-store.ts` 引入 `loadedBookRoot` 与请求序号防竞态，切书即清空旧数据、丢弃过期响应并拦截跨书误写。
- **Medium / Low（M1–M6、L1）**：
  - 保留时光机路径段空格并联动 `file:rename` 与 `workspace:normalizeChapters`（两阶段防交换碰撞）迁移历史快照；SSE 校验结束标记（截断抛出 `STREAM_TRUNCATED`）并严禁非法工具参数静默回退 `{}`；修复 ACP 半初始化残留、`SIGKILL` 升级失效与退出前 3s 有界清理；导出器跳过符号链接（含 `正文/` 本体检查）并轻量化分卷计数；参考书与技能包导入加设体积与解压预算上限；`fetch-opencode.mjs` 强制校验官方 `v1.19.6` 六平台 SHA-256，Release 流水线增设二进制 `--version` 冒烟与 `if-no-files-found: error`；支持大小写不敏感卷两步改大小写重命名。
- **主控增补审计修复**：补齐 `workspace-ipc.ts` 全量 `assertTrustedIpcSender`、封堵 `settings:updateApp` 注入 `externalReferenceDbPath` 旁路、清理未使用 `popoutBoardBindings` 并校验 `window:openBoardPopout`、为 `workspace:normalizeChapters` 接入两阶段时光机迁移、为 `book-exporter.ts`/`vault-book-adapter.ts` 补齐 `正文/` 本体符号链接检查。
- **验证结果**：`check-licenses`（603 包 0 违规）、`typecheck`（0 errors）、`vitest`（19 套件 76 用例全绿）、`electron-vite build` 全通过。

### GPT 6.2 Sol 第二轮全项目验收修复（2026-12-01）
- **Critical（F1）**：重构 OpenCode 子进程沙盒隔离：`buildAcpChildEnv` 剥离所有继承的 `OPENCODE_*` 环境变量，`writeIsolatedOpencodeConfig` 为 `chat`/`expansion` 创建独立 `<userData>/opencode-sandbox/<mode>/{home,config,data,state,cache}` 并显式注入 `HOME`/`USERPROFILE`/`XDG_*`/`APPDATA`/`LOCALAPPDATA`/`OPENCODE_PURE=1`/`OPENCODE_DISABLE_PROJECT_CONFIG=1`/`OPENCODE_CONFIG_CONTENT`/`OPENCODE_PERMISSION`（零明文密钥）；`auto` 模式与扩写回退仅自动选用已固定校验的 `opencode-bundled`，不再自动拉起未知版本的 `opencode-system`。
- **High（F2–F5）**：
  - **F2**：`workspace:normalizeChapters` 返回工作区相对路径映射 `renamedRelPaths` 并广播 `workspace:entriesRenamed`，两阶段原子同步主进程 `popoutFileBindings`/`popoutWindows`、前端 `shiftOpenBuffersBatch`、Dockview `syncRenamedWorkspaceTabsBatch` 与副窗口 `currentRelPath`，彻底消除互换章号后的错存风险。
  - **F3**：`file:write` 仅在落盘成功后登记 `{ expiresAt, contentHash }` 自写抑制并调用 `broadcastExcept` 实时通知其他窗口；`isSuppressedSelfWrite` 核对磁盘内容哈希防止吞掉外部修改；渲染端 `saveFile` 校验 `workspaceEpoch` 与 `bufferGenByPath` 丢弃过期跨工作区回执（并优化 `PopoutWindow` 静默外部重载与冲突提示不遮蔽未保存正文）。
  - **F4**：主进程统一维护 `popoutFileBindings` 与 `popoutBoardBindings` 及 `getWorkspaceRootForSender(senderId)`，全面接入 `workspace:open`/`refresh`、`editor-ipc`、`board-ipc`、`m5-ipc`；`window:focusMainAndOpenFile` 校验发送窗口与主窗口工作区一致（失配返回 `STALE_WORKSPACE`）。
  - **F5**：`SecretVault` 对 Linux `basic_text` 下旧版 v1 `safeStorage` 信封支持一次性兼容解密并立即原子迁移至 v2 CSPRNG `0o600` 密钥文件，新写入与 v2 仍严格拒绝 `basic_text`。
- **Medium / Low（F6–F12）**：
  - **F6**：Anthropic SSE 严格校验 `message_stop` 与内容块全部闭合（缺终止事件抛 `STREAM_TRUNCATED`），`parseToolArgsStrict` 拒绝空/空白参数 JSON。
  - **F7**：时光机前缀迁移改用 SQLite `length(?)` 支持 emoji 等补充平面字符，新增 `migrateBookRoot` 在 `vault` 顶层作品改名时无缝迁移 `.sqlite`。
  - **F8**：`WorkbenchShell` 收敛看板加载依赖为 `[activeBookIdResolved, activeBookRoot]`，`board-store.ts` 同书刷新不清空已加载看板与卸载编辑状态。
  - **F9**：新增 `src/main/book/zip-budget.ts` 实现基于 `nodeStream` 的流式上限解压，归档条目计数包含目录项，并对 `SkillsManager.importFolder` 增加递归符号链接/条目数/体积预检。
  - **F10**：补齐 `app:getInfo` `assertTrustedIpcSender` 守卫并在 `tests/repo-hygiene.test.ts` 增加全仓 `ipcMain.handle` 静态覆盖断言。
  - **F11**：`fetch-opencode.mjs` 固定版本摘要优先于 `--sha256` 覆盖，拒绝篡改已固定版本摘要。
  - **F12**：`workspace-fs.ts` 通过 `readdirSync` 检查目标精确拼写，避免在大小写敏感卷上误将同 inode 硬链接识别为纯改大小写重命名。
- **验证结果**：`check-licenses`（603 包 0 违规）、`typecheck`（0 errors）、`vitest`（20 套件 84 用例全绿）、`electron-vite build` 全通过。

### GPT 6.2 Sol 第三轮终审回归修复（2026-12-01）
- **High · F2 碰撞草稿保护与 F3 改名中防卡死**：`shiftOpenBuffersBatch` 对因外部删文件残留且与改名目标路径碰撞的脏缓冲区自动保留为独立恢复副本（`（未保存草稿）`），同时清除迁移缓冲区的 `saving` 标志；`renameEntry` 与 `normalizeChapters` 在目标存在进行中保存时温和拦截提示，防止保存回执丢弃后卡死 `saving: true`。
- **High · F7 并发读锁 WAL 零丢数迁移**：`BookTimeMachineService.migrateBookRoot` 严格校验 `PRAGMA wal_checkpoint(TRUNCATE)` 返回的 `busy`/`log`/`checkpointed`；当存在并发读事务导致 `busy !== 0` 或未完全刷回时，严禁删除 `-wal`，改用 SQLite `VACUUM INTO` 原子生成包含全部已提交快照的独立新库并替换，零数据丢失。
- **Medium 边界收口（F6 / F9）**：`parseAnthropicSse` 校验 `message_stop` 严格晚于所有 `content_block_stop` 且之后不再接收事件；`zip-budget.ts` 预检 ZIP 头 `uncompressedSize` 并改用 `internalStream` 先触发 `_worker.error(err)` 再 `pause()`，在首个超限块即向上游终止底层解压。
- **验证结果**：`check-licenses`（603 包 0 违规）、`typecheck`（0 errors）、`vitest`（20 套件 85 用例全绿）、`electron-vite build`、`npm run package:dir` 与原生 `node:sqlite` 打包冒烟全通过。

### 应用内自动更新与 v0.1.0 首发配置（2026-12-01）
- **开源自动更新集成（MIT）**：引入 `electron-updater@6.8.11`（611 依赖全数通过 `check-licenses`），在 `electron-builder.yml` 配置 GitHub Releases 发布源（`Huanzhi0526/NovelStudio`）、Windows 无签名更新开关（`verifyUpdateCodeSignature: false`，保留 SHA-512 完整性校验）、无空格制品命名与 `deleteAppDataOnUninstall: false`，并在 `.github/workflows/release.yml` 校验并上传 `release/latest.yml` 与 `release/latest-linux.yml`。
- **主进程更新服务与安全退出联动**：新增 `src/shared/updater-types.ts`、`src/main/updater/app-updater.ts`、`src/main/ipc/updater-ipc.ts`（全接口强制 `assertTrustedIpcSender`）。Windows NSIS 与 Linux AppImage 走原生应用内静默检查、进度下载与重启安装；安装重启前先执行统一资源释放并置位 `quitReady` 避免锁文件；macOS 无签名 DMG / Linux `.deb` / 开发态通过 GitHub Releases API 检查版本并仅允许打开白名单内的官方 Release 链接。
- **前端更新交互与草稿保护**：新增 `updater-store.ts`、`AboutUpdateTab.tsx`、顶栏更新胶囊与 `Ctrl+P` 快捷入口；点击「保存并重启安装」前自动保存全部未保存打开草稿，若有冲突或保存失败则中止重启防止丢失正文。
- **验证结果**：`check-licenses`（611 包 0 违规）、`typecheck`（0 errors）、`vitest`（21 套件 92 用例全绿）、`electron-vite build`、以及 `electron-builder --dir` 实测生成 `resources/app-update.yml` 全部通过。

## 后续路线图

### v0.1.0（已发布）
- [x] Milestone 1：Dockview 多窗格/副窗口外壳、`react-arborist` 拖拽排章树、双模式书库管理与全局搜索/`Ctrl+P` 命令面板
- [x] Milestone 2：CodeMirror 6 Live Preview、`[[双链]]`、防吃书词条下划线悬停与 `Alt+E` 非破坏性原位扩写
- [x] Milestone 3：内置 OpenCode ACP + 多 CLI 探测、十大平台一键填 Key 向导与右侧模块化创作助手（16 工具 MCP）
- [x] Milestone 4：`Alt+B` 底部图形化看板（卡片墙/折线图/树状卷纲）、`.canvas` 自由白板与轻量人物设定图谱
- [x] Milestone 5：轻量本地参考书架（FTS5 + 繁简分词）、正文本地时光机与 TXT/EPUB3/DOCX 导出
- [x] Milestone 6：三端打包配置、GitHub Actions Release 流水线与最终验收发布

### v0.2.0（已发布，详见 [`docs/releases/v0.2.0.md`](docs/releases/v0.2.0.md)）
- [x] Milestone 1：数据安全底座（三态退出确认、防崩草稿恢复、重启恢复现场）、导出预览与智能标题去重、章节改名联动看板及 P0–P3 / UX 修复
- [x] Milestone 2：内置默认 Harness 切换为纯 TS `Pi`（`@earendil-works/pi-agent-core` + `pi-ai`）并退役捆绑 OpenCode 二进制
- [x] Milestone 3：AI 扩写与创作助手双槽位彻底解耦 + 类 T3 Code 多协议外部 CLI 驱动与自定义 CLI 注册表 + 当前打开文档共创感知
- [x] Milestone 4：外部本地知识库零侵入多文件夹挂载、自适应文档粒度索引、创作助手「知识库优先输出」三层机制与左侧「知识库」工作台入口
- [x] Milestone 5 已完成四目标打包验证、GitHub Actions CI/Release 和 `v0.2.0` 正式发布。

### v0.3.0（矢车菊 Centaurea，M1–M5 已完成并正式发布，详见 [`docs/plans/v0.3.0.md`](docs/plans/v0.3.0.md) 与 [`docs/releases/v0.3.0.md`](docs/releases/v0.3.0.md)）
- [x] Milestone 1：品牌更名「矢车菊（Centaurea）」与新图标、6 套精选一体式主题色卡（默认矢车菊蓝）、默认开启自动保存、砍掉新建模板与 `.md` 后缀外露、左侧「书架手风琴卡片模式」
- [x] Milestone 2：编辑器插件化解耦边界、全程隐藏 `#`/`##` 与顶部 YAML、四档字号与按字号优先级点击折叠收纳、选中浮动操作栏（字数/6 色/字号/剪切复制/括号浮现 AI 扩写）与零 `.md` 污染伏笔标记
- [x] Milestone 3：修复 `Antigravity CLI (agy)` 扩写 `-p` 参数报错、渠道/模型/思考强度三控件独立拆分与防溢出、通用「API 连接管理」（实时拉取 `/v1/models` 取代十平台静态卡片）与创作助手气泡框
- [x] Milestone 4：全软件文案去 AI 味/去括号废话专项清扫、GPT Sol (`high`) + Neon (`xhigh`) 独立交叉审阅修复与自动化回归测试补齐（33 套件 / 148 项全绿）
- [x] Milestone 5：全平台构建、更新清单校验与 `v0.3.0` 正式发版验收

### v0.4.0（已发布）

- [x] Milestone 1–4：一体化顶栏与写作体验、CLI 模型探测与自动交接、递归故事线白板、只读外部知识库。
- [x] Milestone 5：三端 CI、四目标打包、更新清单校验与 10 项发布资产验收。 [版本方案](docs/plans/v0.4.0.md) · [发布记录](docs/releases/v0.4.0.md)

### v0.5.0（Stage 1–4 已完成，详见 [`docs/feedback/v0.4.0.md`](docs/feedback/v0.4.0.md) · [`docs/plans/v0.5.0.md`](docs/plans/v0.5.0.md) · [`ADR 0005`](docs/adr/0005-bookshelf-home-first-class-cards-and-right-utility-rail.md)）

- [x] Milestone 1：内嵌 SIL OFL 1.1 思源黑体与 Phosphor 图标底座、去「默认风」公共控件库（`FlatSelect`/`SwitchToggle`/`PathToken`/`DropZoneBox`）、参考书架瘦身与右上角按钮激活态修复
- [x] Milestone 2：启动「书架主页（Bookshelf Home）」、随书封面支持与顶栏 `[书架] | [当前作品 ×]` 单活动作品标签导航
- [x] Milestone 3：独立一等分类「卡片盒（`.novel-studio/cards.json`）」体系、段落/整文独立快照建卡与溯源跳转、置顶悬浮便签窗及 AI `card_*` MCP 工具
- [x] Milestone 4：故事线白板 v3（便签纸卡片样式、左键框选/拖动切换与 `Ctrl+滚轮` 缩放、自由缩放背景画框、框选折线段/整图导出为新卡片、`v2 → v3` 零丢数迁移）
- [x] Milestone 5：编辑顶栏即时「字体 / 背景横线」浮层、最右侧多功能垂直窄轨（助手/卡片盒/快捷双栏/知识库/伏笔 + 弹窗「收到侧栏」）、纵向右键菜单、API 思考强度开放与 `≥ 1` 轮切模型即时交接气泡 + 双维度交叉审阅收口
- [x] Milestone 6：全平台构建验证、更新清单校验与 `v0.5.0` 正式发版验收
