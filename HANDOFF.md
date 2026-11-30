# HANDOFF.md — Novel Studio 阶段交接台账

> 记录各 Milestone 进展、核心技术决策、验证结果与下一步待办。

## 当前所处阶段
- **已完成**：Milestone 0（Linux 跨平台脚手架、设计系统基座与核心沙盒/纯算法构建）
- **下一步**：Milestone 1（类 Obsidian 工作台外壳、章节拖拽树与双模式书库管理）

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

## 后续路线图
- [ ] Milestone 1：Dockview 多窗格/副窗口外壳、`react-arborist` 拖拽排章树、双模式书库管理与全局搜索/`Ctrl+P` 命令面板
- [ ] Milestone 2：CodeMirror 6 Live Preview、`[[双链]]`、防吃书词条下划线悬停与 `Alt+E` 非破坏性原位扩写
- [ ] Milestone 3：内置 OpenCode ACP + 多 CLI 探测、十大平台一键填 Key 向导与右侧模块化创作助手（16 工具 MCP）
- [ ] Milestone 4：`Alt+B` 底部图形化看板（卡片墙/折线图/树状卷纲）、`.canvas` 自由白板与轻量人物设定图谱
- [ ] Milestone 5：轻量本地参考书架（FTS5 + 繁简分词）、正文本地时光机与 TXT/EPUB3/DOCX 导出
- [ ] Milestone 6：三端打包配置、GitHub Actions Release 流水线与最终验收发布
