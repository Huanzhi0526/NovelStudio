# 0011. 外部 ACP 三档工具权限核验模型、CJK 标点强调语法双端兼容与官网主源低延迟更新短路架构

- **状态**：Accepted
- **日期**：2026-12-09
- **关联版本 / 文档**：`v1.0.0` / [`docs/plans/v1.0.0.md`](../plans/v1.0.0.md) · 延伸 [`ADR 0003`](./0003-writer-first-editor-and-decoupled-feature-modules.md)、[`ADR 0007`](./0007-tiered-update-acceleration-inline-card-editing-and-book-scoped-kb.md)、[`ADR 0009`](./0009-assistant-creation-modes-preset-skills-and-opt-in-manuscript-edit.md)、[`ADR 0010`](./0010-genre-split-live-preview-codebuddy-driver-and-differential-update.md)

## 背景与问题

在 `v0.9.0` 桌面端实测与迈向 `v1.0.0` 正式版的全链路复盘中，识别出三项影响写作心流一致性与国内更新体验的架构级问题：

1. **外部 ACP 通道工具调用权限“一刀切”弹窗严重打断构思心流**：
   - 当作者使用外部 ACP 通道（如 Antigravity `agy`）调用本地 SQLite 知识库构思选题时，外部 CLI 对每一次本软件自身的 HTTP MCP 工具调用（如 `kb_sqlite_inspect`、`kb_sqlite_query`、`kb_explore_dir`、`skill_read`）及只读检索均会发起一次 ACP `session/request_permission` 请求。
   - `evaluateAcpPermission` 此前因防范“仅凭工具名字符串伪造放行”，除 `.agents/skills/` 本地文件读取外对其余请求一律挂起弹窗，且 `PermissionPromptCard` 仅提供 `allow_once`（无会话级记忆），导致单轮 30 步检索连续弹出二三十次技术权限确认框；同时输入框上方已有 4～5 类上下文胶囊，若再新增独立工具权限胶囊将造成界面拥挤。
2. **CommonMark 侧翼分隔符规则导致中文引号/括号紧邻 `**` 裸露星号乃至跨处反相错配加粗**：
   - CommonMark 规范规定：紧跟标点符号（如 `“`、`「`、`《`、`（`）的 `**` 仅在其前导字符为空白或标点时才被视为左翼开启符（left-flanking）。在中文连续排版中，`这类**“学贷/搞钱”**的` 前导字符为汉字（非空白、非标点），导致 `react-markdown`（`micromark`）直接渲染出裸露的 `**`；更严重的是，同一段落出现两处 `**“A”**的文字**「B」**` 时，不仅助手渲染失效，CodeMirror 6 的 `@codemirror/lang-markdown` 还会将第一处闭合 `**` 与第二处开启 `**` 反向配对，错误加粗中间普通正文 `**的文字**`。
3. **官网主源命中最新版后仍串行等待 GitHub 超时，导致国内检查更新卡顿 20+ 秒**：
   - `runTieredMetadataCheck` 为防止“主源同步滞后掩盖 GitHub 新版”，在 `https://huanzhi.me/releases/latest/release-meta.json` 毫秒级返回 `cmp <= 0`（已是最新版）后未做模式隔离与快速探测上限，继续串行请求 `latest.yml` 与 3 个 GitHub 端点（连 `official-custom` 模式亦包含 GitHub 候选），导致国内无代理网络下每次点击「检查更新」均需白等 `3 × 8s ≈ 24s` 超时；且 `customUpdateBaseUrl` 未接入差分更新源解析。

## 候选方案对比

| 领域 | 候选路线 | 优缺点评估 |
| :--- | :--- | :--- |
| **1. 外部 ACP 工具权限模型与 UI** | **路线 A**：给 `agy acp` 传 `--dangerously-skip-permissions` 全放开。<br>**路线 B**：保持逐次弹窗，仅增加「始终允许」按钮。<br>**路线 C（采纳）**：**主进程载荷级三档权限策略（默认 `balanced` 创作省心模式）+ 二合一权限胶囊浮层（0 新增胶囊）**。 | 路线 A 绕过 `checkAcpManuscriptGuard`，违背 `AGENTS.md` Rule #1 `正文/` 只读沙盒红线；路线 B 首轮仍需多次点击技术弹窗；路线 C 保持 ACP 回调走主进程守卫：`正文/` 越界原生写/Shell 永久硬拦截，通过「工具名映射 + Schema 键白名单 + `hasMutatingOrShellRawInput` 零危险载荷核验」安全自动放行受控 `novel_studio` MCP 与纯只读检索，仅对外部原生终端/未知写操作按 `balanced`（询问且支持会话记忆）/ `autonomous` / `strict` 分流，并将快捷切换整合进现有「正文只读」胶囊下拉浮层。 |
| **2. CJK 标点加粗双端兼容** | **路线 A**：渲染前用正则强行在 `**` 外侧插空格。<br>**路线 B（采纳）**：**助手端集成 MIT 开源库 [`remark-cjk-friendly`](https://github.com/tats-u/markdown-cjk-friendly)（仅 `devDependencies`）+ 编辑器端注入零新依赖 CM6 CJK 内联强调解析与表格单元格行内修复**。 | 路线 A 正则改写源码会在中英文混排处注入真实多余空格、破坏行内代码/数学表达式与复制文本；路线 B 在助手端直接复用 unified 生态专为 CommonMark CJK 侧翼缺陷打造的 MIT 插件 `remark-cjk-friendly@2.3.4`（及 `remark-cjk-friendly-gfm-strikethrough@2.3.3`，仅由 Vite 打包进渲染端，主进程运行时 `dependencies` 严格维持 4 项），并在 CM6 `markdown()` 扩展与 `live-preview-tables` 中同步补齐 CJK 标点强调识别，彻底消除裸露 `**` 与反相错配加粗。 |
| **3. 官网主源更新检查延迟与自定义源一致性** | **路线 A**：命中官网主源 `cmp <= 0` 一律无条件终止。<br>**路线 B（采纳）**：**`official-custom` 模式严格限定官网源即刻返回 + `auto` 模式官网命中最新版后对 GitHub 施加短超时快速探测（`<= 2.5s` 并发/单次封顶）+ 差分更新统一走 `resolveEffectiveOfficialBaseUrl`**。 | 路线 A 在 GitHub 刚发版而 ECS 10 分钟定时任务尚未同步的窗口期内无法及时发现新版；路线 B 在 `official-custom` 下 100% 不触碰 GitHub（毫秒级完成），在 `auto` 下当官网已返回有效权威清单且 `cmp <= 0` 时，仅以 `2.5s` 短预算探测 GitHub `release-meta.json`，超时静默采信官网结果，将国内最坏等待从 `~24s` 降至 `<= 2.5s`（`official-custom` `< 100ms`），同时打通自定义官网源的权威差分更新。 |

## 最终决策

1. **三档外部 ACP 工具权限模型与二合一权限胶囊（延伸 `ADR 0009` / `ADR 0010`）**：
   - 在 `AppSettings` 中新增 `acpToolPermissionMode: "balanced" | "autonomous" | "strict"`（默认 `"balanced"`）：
     - **第一层不可逾越防线（全档位强制）**：`checkAcpManuscriptGuard` 与敏感路径写拦截始终最先执行，任何外部 CLI 原生文件写、改名、删除或 Shell 命令一旦触碰或包含 `正文/` 或系统凭据/敏感目录（含父容器目录与符号链接祖先解析）无条件自动拒绝；本机 `novel_studio` HTTP MCP Server 继续独立执行 Bearer 鉴权、单书 `realpath` 沙盒、SQLite `readOnly: true` 与 `allowManuscriptWrite` 校验。
     - **`balanced`（创作省心模式，默认）**：在不触碰 `正文/` 与系统敏感目录的前提下，自动放行 ① 活跃 HTTP MCP 服务已绑定、无冲突 `serverName`、无原生 `locations`/写 `kind`、经严格命名空间匹配 `BOOK_MCP_TOOLS` 且通过完整递归 JSON Schema 与开放对象禁 Shell 键核验的**只读** `novel_studio` MCP 调用；② `!hasMutatingOrShellRawInput` 且限定在允许根目录内的只读查阅、`.agents/skills/` 或受开关允许的公开联网搜索。其余写入或原生终端弹出 `PermissionPromptCard`（可验证的非终端非破坏性工具支持「本会话始终允许」，作用域严格绑定策略纪元与规范目标路径，恒仅向驱动下发 `allow_once` 绝不回落 `allow_always`）。
     - **`autonomous`（全自动免打扰）**：在严守 `正文/` 只读与敏感目录硬拦截前提下，仅按白名单自动放行已分类的受控 MCP、只读/联网查阅与书内非正文结构化写入（不透明/标题式终端与未分类调用仍询问）。
     - **`strict`（严格逐次确认）**：除已验证的 `.agents/skills/` 只读读取外均弹窗确认，可验证非终端工具同样支持「本会话始终允许」，切模式/切线/换通道同步即时失效纪元、取消挂起弹窗并清空记忆。
   - **零胶囊膨胀交互**：输入框上方保持胶囊总数不变，将原单开关式的「正文只读 / 允许改正文」胶囊升级为 `AssistantPermissionPopover` 二合一轻量浮层（上半区管理正文只读/本会话可改/本书可改；下半区仅当当前助手通道为 `external-cli` 且走 ACP 协议时展示三档工具权限快捷切换，并与「设置 → AI 引擎」双向同步）。
2. **双端 CJK 标点强调语法兼容（延伸 `ADR 0003` / `ADR 0010`）**：
   - 渲染端 `devDependencies` 引入 MIT 许可的 `remark-cjk-friendly` 与 `remark-cjk-friendly-gfm-strikethrough` 接入 `AssistantMarkdown.tsx`（通过 `npm run check-licenses` 门禁，主进程 `dependencies` 保持 4 项不变），并对流式输出末尾尚未闭合的孤立 `**` 做安全渲染保护；
   - 编辑器端在 `cm6-setup.ts` 的 `markdown()` 语言配置中注入零新依赖的 CJK 标点强调 `MarkdownConfig` 内联解析器，并同步校准 `live-preview-tables.ts` 单元格行内 `**...**` 渲染，根治中文引号/括号紧邻处的反相错配加粗。
3. **官网主源低延迟更新状态机与中文卷/章自然序全局收敛（延伸 `ADR 0007` / `ADR 0010`）**：
   - `buildMetadataCheckPlan` 在 `official-custom` 模式下仅保留官网权威候选（剔除 GitHub 元数据请求），且同一官网源 `release-meta.json` 成功解析后跳过同源冗余 `latest*.yml`；`auto` 模式下官网已成功返回 `cmp <= 0` 时，后续 GitHub 新版复核合并为单次 `2500ms` 短超时探测；`updater-state-helpers.ts` 与 `differential-updater.ts` 统一使用 `resolveEffectiveOfficialBaseUrl(prefs)`。
   - 在 `src/shared/` 沉淀零依赖中文卷/章序号自然比较器（解析 `第[零〇一二两三四五六七八九十百千万0-9]+[卷章回节集部篇]` 前缀数值），统一接入目录树、`order.json` 默认回退排序、全书搜索、白板大纲扫描及 TXT/DOCX/EPUB 导出器，确保 `第一卷 → 第二卷 → 第十卷` 在全链路顺序一致。

## 影响与权衡

- **正面收益**：彻底消除外部 Harness 配合知识库创作时的权限弹窗轰炸且不增加一颗多余胶囊；根治中文引号/直角引号加粗裸露 `**` 与编辑器反相错配加粗；国内点击「检查更新」从最坏 24 秒转圈缩短至毫秒～2 秒级响应；守住主进程 4 项运行时依赖与 `正文/` 只读沙盒全部工程红线。
- **边界与约束**：`balanced` 模式下的「本会话始终允许」作用域严格绑定当前作品当前会话（切换作品、新建/切换会话或切换至 `strict` 档位时自动清空会话授权缓存），防止跨书权限外溢。
