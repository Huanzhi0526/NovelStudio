# 矢车菊（Centaurea）文档中心

本目录沉淀项目全生命周期的架构、安全、迭代规划与发布档案，帮助人类贡献者与 AI Agent 在跨会话迭代中以最低上下文成本保持一致认知。

## 1. 常驻工程参考文档

| 文档 | 定位与适用场景 |
| :--- | :--- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | **系统架构全景**：三进程拓扑图、模块分层职责、磁盘/SQLite 存储布局与核心数据流。 |
| [`SECURITY.md`](./SECURITY.md) | **安全模型手册**：`正文/` 只读沙盒、三角色副窗权限矩阵、防路径漂移、防 SSRF 与权威更新校验不变量。 |
| [`../AGENTS.md`](../AGENTS.md) | **开发与协作红线**：不可违背的工程底线、目录映射、文档瘦身规范与常用验证命令。 |
| [`../HANDOFF.md`](../HANDOFF.md) | **滚动交接台账**：当前版本快照、最近 2 个版本精炼记录、已知观察项与下一阶段入口。 |
| [`../README.md`](../README.md) | **对外产品主页**：核心特性、快捷键、构建与发版指南。 |

## 2. 分类归档目录

| 目录 | 定位与职责 | 文件命名规范 |
| :--- | :--- | :--- |
| [`plans/`](./plans/) | **版本开发方案**。存放每个版本的立项规格、架构设计与里程碑计划。 | 按目标版本命名：`v<major>.<minor>.<patch>.md` |
| [`feedback/`](./feedback/) | **版本反馈与工程体检**。汇总被测版本的缺陷、痛点与下版需求（**只写问题与需求，不写施工方案**）。 | 按被测版本命名：`v<major>.<minor>.<patch>.md` |
| [`adr/`](./adr/) | **架构决策记录（ADR）**。沉淀跨版本长期生效的关键技术选型与架构取舍。 | `NNNN-short-kebab-title.md`（索引见 [`adr/README.md`](./adr/README.md)） |
| [`releases/`](./releases/) | **版本发布记录**。用户向更新日志、跨平台验收摘要与资产 SHA-256 表（GitHub Release 单一事实来源）。 | 按发布版本命名：`v<major>.<minor>.<patch>.md` |
| [`history/`](./history/) | **历史交接归档**。承接从 `HANDOFF.md` 定期滚动迁出的早期里程碑流水账，避免根目录文档膨胀。 | `handoff-v<start>-v<end>.md` |

## 3. 文档维护与定期瘦身规则

为防止文档随迭代膨胀成“文档屎山”，所有常驻入口文档均实行**预算控制 + 定期滚动瘦身**，并由 [`../tests/repo-hygiene.test.ts`](../tests/repo-hygiene.test.ts) 自动化校验：

1. **`HANDOFF.md` 滚动窗口（`<= 160` 行 / `<= 18 KB`，门禁上限 `220` 行 / `24 KB`）**：每次发布新版本时，仅保留当前状态快照与**最近 2 个版本**的正文记录；更早版本迁入 `docs/history/` 并在底部索引表保留单行链接。
2. **`AGENTS.md` 长期精简（`<= 130` 行，门禁上限 `160` 行）**：只沉淀长期有效的红线、目录职责、文档规则与命令；绝不记录单次修复流水账，详细设计统一沉入 `ARCHITECTURE.md` / `SECURITY.md` / `adr/`。
3. **`README.md` 现态表达（`<= 150` 行，门禁上限 `180` 行）**：面向初次接触项目的读者描述当前版本能力，定期合并改写并清除“已移除旧版某条”类历史过渡措辞。
4. **文档安全卫生**：所有 `.md` 文档同样严守零私料、零个人绝对路径、零密钥红线。

## 4. 标准版本迭代文档流转

```text
发布 vX.Y.Z
   │
   ▼
更新发布与资产校验 ──▶ docs/releases/vX.Y.Z.md + 滚动瘦身 HANDOFF.md
   │
   ▼
真实试用 / 体检归档 ──▶ docs/feedback/vX.Y.Z.md （仅问题与需求）
   │
   ▼
【规划前置】通读 docs/feedback/vX.Y.Z.md + AGENTS.md + HANDOFF.md
   │
   ▼
制定新版工程方案   ──▶ docs/plans/vNext.md      （长期取舍补录 docs/adr/）
   │
   ▼
施工、审阅、同步常驻文档（ARCHITECTURE / SECURITY / README）──▶ 发布 vNext
```
