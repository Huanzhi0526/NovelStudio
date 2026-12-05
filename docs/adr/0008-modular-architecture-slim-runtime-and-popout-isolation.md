# 0008. 全仓防屎山模块化拆分、运行时依赖边界瘦身与三角色副窗口隔离模型

- **状态**：Accepted
- **日期**：2026-12-05
- **关联版本 / 文档**：`v0.7.1` / [`docs/plans/v0.7.1.md`](../plans/v0.7.1.md) · [`docs/feedback/v0.7.0.md`](../feedback/v0.7.0.md) · [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) · [`docs/SECURITY.md`](../SECURITY.md)

## 背景与问题

截至 `v0.7.0`，项目经过七个版本的快速演进，功能完整度显著提升，但工程健康度出现三类长期风险（详查见 [`docs/feedback/v0.7.0.md`](../feedback/v0.7.0.md)）：

1. **打包体积膨胀与首屏过重**：`package.json` 的 `dependencies` 混入了全部渲染端库与未使用的历史包（`lucide-react`、`@dnd-kit/core`、`@lezer/markdown`），导致 `electron-builder` 将大量已打包/未用模块重复打入 `app.asar`（达 `144 MB`）；Dockview 161 KB 样式表与多个重型视图在首屏同步加载，且 `vendor-xyflow` 错误牵连 `vendor-graph`。
2. **源码与样式巨石化**：主进程 `index.ts`、`app-updater.ts`、`assistant-service.ts`、`kb-mount-manager.ts` 及 7 份渲染端样式表超过 `1,000 ~ 2,200` 行，局部存在运行时循环导入，大幅抬高维护与跨会话协作成本。
3. **副窗口授权模型碎片化**：文件副窗、白板副窗与主窗口在多个 IPC 入口分别做局部判断，存在未登记窗口回退、祖先符号链接重定向漂移，以及多书库出现顶层 `正文/` 时副窗作用域意外扩大的风险。

## 最终决策

1. **确立 4 依赖运行时外部边界与按需懒加载**：
   - `package.json` 的 `dependencies` 严格仅保留主进程无法内联或需运行时加载的 4 个包（`chardet`、`chokidar`、`electron-updater`、`jszip`），其余渲染端库与 `docx` 全部移至 `devDependencies` 由 `electron-vite` 构建期打包收敛；
   - Dockview 及其样式表、白板、关系图谱、设置中心及各类弹窗与副窗口入口统一采用动态 `lazy()` 按需加载。
2. **确立全仓模块化行数上限与零循环依赖红线**：
   - 主进程装配拆至 `src/main/bootstrap/`，路径与原子写入工具收敛至 `src/main/utils/`，`src/preload/` 按 5 个领域拆分为独立桥接模块，渲染端 7 份巨石样式拆分为 8 组模块化目录；
   - 全部源码文件（`tokens.css` 与字体映射除外）目标 `<= 450` 行，并在 `tests/repo-hygiene.test.ts` 固化 `<= 460` 行、依赖白名单与全量 `ipcMain.handle` 递归 `assertTrustedIpcSender` 静态门禁；保持 `0` 条运行时循环依赖。
3. **确立主进程三角色副窗口 fail-closed 隔离模型**：
   - 由 `MainWindowManager` + `window-security-helpers.ts` + `workspace-request-helpers.ts` 统一区分主窗、文件副窗与白板副窗；
   - 副窗绑定采用已存储规范化路径 + `samePathString` 直接比对（禁止对已存侧二次 `realpathSync`）；重命名与 `window:openPopout` 创建/复用严格继承并复验授权 `bookRoot`，杜绝范围扩张；高权限管理与助手入口强制 `requireMainWindow: true`。

## 影响与权衡

- **正面收益**：Linux `app.asar` 由 `144 MB` 降至 `35 MB`（**-75.7%**），五端安装包缩小 **9.32% – 13.80%**，首屏入口 JS 压缩至 `6.54 KB`；代码结构与安全边界由自动化测试持续守护，后续迭代不再无序腐化。
- **权衡与约束**：模块文件数增加，新增或修改文件需遵守单文件行数上限与单向依赖边界；后续每次新增依赖前需明确区分「主进程运行时外置」与「构建期打包依赖」。
