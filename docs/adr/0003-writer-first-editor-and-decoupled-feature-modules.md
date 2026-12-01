# 0003. 无源码感写作编辑器、通用 API 连接池与功能模块插件化解耦

- **状态**：Accepted
- **日期**：2026-12-01
- **关联版本 / 文档**：`v0.3.0` / [`docs/plans/v0.3.0.md`](../plans/v0.3.0.md)

## 背景与问题

在 `v0.2.0` 实际写作试用（详见 [`docs/feedback/v0.2.0.md`](../feedback/v0.2.0.md)）中暴露出三类影响长远演进的核心架构问题：

1. **编辑器「程序员向 Markdown 源码感」与大众写作者直觉冲突**：
   - 旧版 `live-preview.ts` 采用类 Obsidian 的「光标移入即展开源码符号」机制，导致作者点击大字号标题时突然跳出 `## `，打开人物卡看到英文 YAML 头（`kind: character`），且无法直接通过框选浮动菜单调字号、标颜色、标伏笔或点击大字号标题折叠下属内容。
2. **静态 API 平台预设列表过时僵化，且外部 CLI 模型与思考档位耦合**：
   - `v0.1.0`–`v0.2.0` 硬编码了十个 API 平台卡片与推荐模型名（如旧版 `DeepSeek-R1`），随大模型快速迭代迅速过时；同时部分外部 CLI（如 `agy`）在协议层返回「模型 × 思考强度」的笛卡尔积列表，塞在单一双列下拉框中既易溢出视口又难以操作。
3. **编辑器与外围创作功能耦合隐患**：
   - 原位扩写、设定词条高亮、伏笔标记等特性若直接堆砌在 `NovelEditorPane` 或共享 Store 中，后续迭代增删极易演变为相互牵连的巨石组件（「代码屎山」）。

## 候选方案对比

### 1. 无源码感编辑器与排版存储路线
- **方案 A：推倒 CodeMirror 6，整体替换为富文本内核（ProseMirror / TipTap / Milkdown）**
  - 参考项目：`ueberdosis/tiptap` (MIT, `https://github.com/ueberdosis/tiptap`)、`Milkdown/milkdown` (MIT, `https://github.com/Milkdown/milkdown`)。
  - 优点：天然富文本 DOM 模型。
  - 缺点：需重写现有全部小说专属能力（`[[双链]]`、原位流式扩写审阅场、打字机居中、中文首行两字缩进、历史快照光标对齐）；且 AST 往返序列化会改写作者原有纯文本 `.md` 空行与段落格式，破坏本地优先纯文本原则。
- **方案 B：保留 CodeMirror 6 底座，升级「永久隐藏控制符 + `atomicRanges` + 原生 `codeFolding` + 随书旁路元数据」**
  - 参考项目与标准：CodeMirror 6 `@codemirror/view` (`Decoration.replace` + `EditorView.atomicRanges`)、`@codemirror/language` (`foldService` / `codeFolding`，MIT，`https://codemirror.net`)，以及 `codemirror-rich-markdoc` (`https://github.com/segphault/codemirror-rich-markdoc`) 的混合隐藏思路。
  - 优点：零新增第三方重依赖；点击标题行也绝不裸露 `##`；整行四档字号直接映射标准 `# / ## / ### / 普通行`，天然兼容 `@codemirror/language` 标题层级折叠与多格式导出；行内 6 色标记采用受控 `<span data-ns-color="...">`（编辑态隐藏标签、导出/复制纯净正文自动剥离）；伏笔标记完全存于随书 `.novel-studio/foreshadows.json` 旁路文件，对 `.md` 原稿零污染。

### 2. 外部 API 接入与模型管理机制
- **方案 A：继续维护静态平台预设表与手工更新 `suggestedModels`**
  - 缺点：模型迭代频繁，硬编码必然滞后且限制用户接入任意聚合/中转接口。
- **方案 B：通用「API 连接池」+ 远端 `/v1/models` 动态拉取 + 内置 `@earendil-works/pi-ai` 协议流与独立思考档位映射**
  - 优点：对齐现代主流 Agent 接入流（协议类型 + Base URL + SecretVault 加密 Key + 实时拉取可用模型勾选启用 + 手动补充模型 ID）；同时在 CLI 与 API 两侧统一将通道选择拆分为「渠道 → 基础模型 → 思考强度」三项独立控件（自动对 `agy` 等 CLI 的组合模型 ID 做基础模型与思考强度聚合还原）。

## 最终决策

1. **采用 CodeMirror 6「无源码感写作层 + 旁路伏笔存储」**：
   - 全程隐藏 `#` 标题控制符与顶部 YAML 块，配合 `atomicRanges` 与退格降级事务保证光标顺滑；落地整行四档字号（大标题/中标题/小标题/正文）与按字号优先级的标题折叠收纳；落地选中浮动操作栏（字数、6 色标记、四档字号、剪切/复制/全选、括号选区条件浮现「AI 扩写」及零 `.md` 污染的轻量伏笔标记）。
2. **重构为通用 API 连接管理 + 三段独立模型/思考选择器**：
   - 退役十平台静态卡片（平滑迁移 `v0.2.0` 已存凭据为自定义 API 连接），支持 `/v1/models` 实时拉取模型；将渠道、模型与思考强度彻底拆分为三个独立控件（取代旧版双列级联大浮层，部分修订 ADR `0001` 中的前端选择器形态）。
3. **确立核心编辑器与外围特性模块的单向插件化边界**：
   - 编辑器核心仅负责纯文本编辑、基础排版（四档字号/折叠/颜色）与选区工具栏插槽；`expansion`（AI 扩写）、`foreshadow`（伏笔台账与锚点装饰）、`entity-highlight`（词条下划线悬停）均以独立 Feature Module 注入，互不持有对方内部状态，确保任意模块后续增删零牵连。

## 影响与权衡

- **正面收益**：彻底消除面向普通小说作者的 Markdown/YAML/CLI 技术噪音；保留 100% 本地 `.md` 纯净度与导出一致性；API 模型列表永不过时；功能模块边界清晰、杜绝巨石组件。
- **约束与注意事项**：永久隐藏标题 `#` 与行内颜色 `<span data-ns-color>` 后，必须为 `Backspace`、`Delete`、`Enter` 及跨边界选区编写完备的 CM6 单元测试，确保不会产生残缺标签或幽灵字符；章节重命名与规范化时须同步更新 `.novel-studio/foreshadows.json` 中的 `relPath` 引用。
