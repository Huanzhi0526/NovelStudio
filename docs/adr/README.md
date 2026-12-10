# Architecture Decision Records (ADR)

本目录用于记录 Novel Studio 跨版本、影响深远的关键架构与技术选型决策，避免后续会话或协作者重复论证或误推翻既有约束。

## 何时需要新增 ADR

- 更换核心底座或关键第三方依赖（如切换内置 Agent Harness、编辑器内核、本地索引引擎）。
- 调整核心安全边界、数据存储格式或跨进程通信协议。
- 在多个可行方案间做出有长期维护成本影响的取舍。

> 局部 Bug 修复、普通 UI 交互调整或单版本临时方案不需要写 ADR。

## 命名与模板

文件名格式：`NNNN-short-kebab-title.md`（例如 `0001-node-sqlite-zero-native-deps.md`）。

```markdown
# NNNN. 决策标题

- **状态**：Proposed | Accepted | Superseded by NNNN
- **日期**：YYYY-MM-DD
- **关联版本 / 文档**：vX.Y.Z / `docs/plans/vX.Y.Z.md`

## 背景与问题
简述触发本次技术选型的业务痛点与约束条件。

## 候选方案对比
列出调研过的开源方案/技术路线及其优缺点（附一手来源链接）。

## 最终决策
明确采用什么方案、如何与现有架构衔接。

## 影响与权衡
说明正面收益、引入的新风险/限制以及后续演进边界。
```

## 已归档决策索引

| 编号 | 决策主题 | 状态 | 关联版本 |
| :--- | :--- | :---: | :---: |
| [`0001`](./0001-builtin-pi-harness-and-cli-driver-registry.md) | 内置默认 Harness 切换为 Pi、双模块通道解耦与多协议外部 CLI 注册表 | Accepted | `v0.2.0` |
| [`0002`](./0002-zero-intrusion-local-kb-and-kb-first-retrieval.md) | 外部本地知识库零侵入兼容与知识库优先输出机制 | Extended by [`0004`](./0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) | `v0.2.0` |
| [`0003`](./0003-writer-first-editor-and-decoupled-feature-modules.md) | 无源码感写作编辑器、通用 API 连接池与功能模块插件化解耦 | Accepted | `v0.3.0` |
| [`0004`](./0004-agent-driven-kb-connector-and-unified-storyline-canvas.md) | Agent 自适应外部知识库连接器、同画布递归故事线白板与一体化桌面壳层 | Partially superseded by [`0005`](./0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) | `v0.4.0` |
| [`0005`](./0005-bookshelf-home-first-class-cards-and-right-utility-rail.md) | 书架主页、一等公民「卡片盒」体系、故事线白板 v3 与右侧多功能侧栏架构 | Partially superseded by [`0006`](./0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) | `v0.5.0` |
| [`0006`](./0006-multi-book-tabs-unified-whiteboard-and-auto-bidirectional-links.md) | 顶栏多书标签单书隔离工作台、看板/白板合一、独立文档标题栏与无侵入首现自动双链 | Extended by [`0007`](./0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) | `v0.6.0` |
| [`0007`](./0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) | 三级多源安全更新底座、白板原位双层直编、单书显式挂载知识库与全覆盖设置中心 | Accepted | `v0.7.0` |
| [`0008`](./0008-modular-architecture-slim-runtime-and-popout-isolation.md) | 全仓防屎山模块化拆分、运行时依赖边界瘦身与三角色副窗口隔离模型 | Accepted | `v0.7.1` |
| [`0009`](./0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) | 创作助手多模式预设与可替换内置技能架构、受控可选正文改写权限及默认书库惰性初始化 | Extended by [`0010`](./0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md), [`0011`](./0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md) | `v0.8.0` |
| [`0010`](./0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md) | 区分文体无源码感结构块渲染、专职 CodeBuddy 驱动隔离与官网差分增量更新架构 | Extended by [`0011`](./0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md) | `v0.9.0` |
| [`0011`](./0011-tiered-acp-permission-policy-cjk-markdown-and-official-update-short-circuit.md) | 外部 ACP 三档工具权限核验模型、CJK 标点强调语法双端兼容与官网主源低延迟更新短路架构 | Accepted | `v1.0.0` |
