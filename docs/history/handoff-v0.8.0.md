# 历史阶段交接台账归档（v0.8.0）

> 本文件归档自根目录 [`HANDOFF.md`](../../HANDOFF.md)，完整保留 `v0.8.0`（2026-12-05）的交付记录。更早版本见 [`handoff-v0.7.1.md`](./handoff-v0.7.1.md)、[`handoff-v0.7.0.md`](./handoff-v0.7.0.md) 与 [`handoff-v0.1-v0.6.md`](./handoff-v0.1-v0.6.md)；当前活跃状态与最近两版记录见根目录 [`HANDOFF.md`](../../HANDOFF.md)。

## v0.8.0（2026-12-05，白板假死根治、创作模式/内置技能、可控正文改写与工作台打磨）

- **关联文档**：[使用反馈](../feedback/v0.7.1.md) · [开发方案](../plans/v0.8.0.md) · [ADR 0009](../adr/0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md) · [发布记录](../releases/v0.8.0.md) · [CI #47509541532](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509541532) · [Release #47509544114](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47509544114)
- **核心变更**：
  - **白板假死根治与重构回归收口**：稳定化 `StorylineCanvas` 选区浅比较与外部同步状态保留，修复懒加载 Dockview 串行队列、共享弹窗 `<Suspense>` 与副视图落盘。
  - **5 模式/4 套内置技能与可控正文改写**：落地模式与开放 `SKILL.md` 容器及 `skill_read`；建立 `SecretVault` HMAC + 防重放纪元密封的隔离授权存储、回合级 Bearer HTTP MCP、`ai_before_write` 时光机快照与隔离撤回账本；补齐零配置默认书库、侧栏贴边把手、扩写快捷浮层与手风琴目录树。
