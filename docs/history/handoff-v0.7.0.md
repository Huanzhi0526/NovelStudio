# 历史阶段交接台账归档（v0.7.0）

> 本文件归档自根目录 [`HANDOFF.md`](../../HANDOFF.md)，完整保留 `v0.7.0`（2026-12-04）的交付记录。更早版本（`v0.1.0 – v0.6.0`）见 [`handoff-v0.1-v0.6.md`](./handoff-v0.1-v0.6.md)；当前活跃状态与最近两版记录见根目录 [`HANDOFF.md`](../../HANDOFF.md)。

## v0.7.0（2026-12-04，三级多源更新、白板原位直编与按书知识库）

- **关联文档**：[使用反馈](../feedback/v0.6.0.md) · [开发方案](../plans/v0.7.0.md) · [ADR 0007](../adr/0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md) · [发布记录](../releases/v0.7.0.md) · [CI #47175771880](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175771880) · [Release #47175779582](https://github.com/Huanzhi0526/NovelStudio/actions/runs/47175779582)
- **核心变更**：
  - **三级多源安全自动更新**：落地官网主源（预留）→ 国内加速镜像 → GitHub 官方源自动切源、权威 SHA-512 锚定校验、逐跳防 SSRF 重定向校验、`generate-release-meta.mjs --strict` 及书架主页顶部折叠更新横幅。
  - **白板原位直编与多目录导出**：卡片双击原位直编 + 展开大弹窗精修，退役底部窄编辑条；支持单卡/多卡自由选目录导出 `.md` 并回绑来源；根治画框拖拽热区失效。
  - **回收站分级删书与单书知识库挂载**：书架删书强制走系统回收站（非空作品由主进程核验完整书名）；设置中心确立为全局知识库/参考书架资源池（新库默认不自动全局挂载），四处入口复用 `BookKbMountPopover` 按书勾选；新建作品人物目录正名为 `主要人物` / `次要人物`。
  - **编辑器打磨与国产 CLI 内置**：修复首行缩进空行光标对齐与行内高亮内边距；原生内置腾讯云 `CodeBuddy CLI` 与 `Qoder CLI`（ACP + `正文/` 只读守卫）；补齐 7 标签完整设置中心。
