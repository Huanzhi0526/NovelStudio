# 历史阶段交接台账归档（v0.7.1）

> 本文件归档自根目录 [`HANDOFF.md`](../../HANDOFF.md)，完整保留 `v0.7.1`（2026-12-05）的交付记录。更早版本见 [`handoff-v0.7.0.md`](./handoff-v0.7.0.md) 与 [`handoff-v0.1-v0.6.md`](./handoff-v0.1-v0.6.md)；当前活跃状态与最近两版记录见根目录 [`HANDOFF.md`](../../HANDOFF.md)。

## v0.7.1（2026-12-05，防屎山模块化重构、瘦身与安全加固）

- **关联文档**：[工程体检清单](../feedback/v0.7.0.md) · [重构方案](../plans/v0.7.1.md) · [ADR 0008](../adr/0008-modular-architecture-slim-runtime-and-popout-isolation.md) · [发布记录](../releases/v0.7.1.md) · [CI #47492696907](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696907) · [Release #47492696922](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47492696922)
- **核心变更**：
  - **体积与启动优化**：主进程运行时 `dependencies` 收敛为 4 项，Dockview 及重型面板全面按需懒加载，Linux `app.asar` 降至 `35 MB`（-75.7%），五端安装包缩小 9.32% – 13.80%。
  - **全仓防屎山重构与副窗隔离**：拆分全部超长源码与样式至 `<= 450` 行、清零运行时循环依赖；建立主窗/文件副窗/白板副窗三角色单书锚定隔离模型，通过 GPT Sol 独立验收 `PASS` 与三端跨平台发版核验。
