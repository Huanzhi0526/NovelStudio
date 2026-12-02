# 0004. 三层通用混合向量知识库、同画布递归故事线白板与一体化桌面壳层

- **状态**：Accepted（扩展并部分修订 [`0002`](./0002-zero-intrusion-local-kb-and-kb-first-retrieval.md)）
- **日期**：2026-12-02
- **关联版本 / 文档**：`v0.4.0` / [`docs/plans/v0.4.0.md`](../plans/v0.4.0.md)

## 背景与问题

基于 `v0.3.0` 桌面端真实创作试用反馈（详见 [`docs/feedback/v0.3.0.md`](../feedback/v0.3.0.md)），当前架构在知识库兼容与召回、底部故事看板编排、非 ACP 外部 CLI 模型发现及桌面软件正式质感四个核心层面上暴露出结构性局限：

1. **知识库单靠 FTS5 字面匹配且无法兼容多样化作者知识库生态**：
   - 不同小说作者的个人知识库形态高度分化：既有散装文档目录（含 `.md/.txt/.docx/.epub/.pdf/.json`），也有预先构建好的 `.sqlite / .db` 拆书向量数据库（不同工具的表结构、列名与向量维度各异），还有托管在 Cherry Studio、AnythingLLM、Dify、思源笔记等第三方软件中的私有向量库。
   - `v0.2.0`（ADR `0002`）仅支持固定后缀文本扫描与纯字面 FTS5 匹配：当提问词与原文描写措辞不一致（如搜“压抑闷热”而原文写“乌云压城、柏油发软”）时无法召回，且挂载目录时忽略 `.sqlite` 与 `.pdf` 文件，导致体感上仿佛只能读取标题撞词的 `.md` 文档。
2. **底部栏三标签割裂，不符合「白板节点串联 + 起伏走势 + 跨卷/章/细纲多层编排」直觉**：
   - 旧版将「故事线卡片墙」「节奏折线图」「树状卷纲」硬拆为三个视图：统计折线图无法自由摆放大纲卡片与多分支连线，树状卷纲与左侧目录栏高度同质化，且缺乏把一整卷折线原地折叠为卡片再与其他卷连线的多层级编排能力。
3. **非 ACP 外部 CLI 硬编码模型列表失真 & 同线程跨模型切换缺少轻量上下文交接**：
   - `CODEX_CURATED_MODELS` / `CLAUDE_CURATED_MODELS` 静态列表无法反映本机账号真实可用模型与思考强度档位；创作助手在同一会话内跨渠道/跨模型切换且历史较长时，缺乏结构化现场交接机制。
4. **桌面壳层与跨平台字体回退存在明显模板感**：
   - Electron 默认原生英文菜单栏（`File Edit View...`）、Windows 缺少衬线字体时回退 `Microsoft YaHei + Georgia` 的廉价混排感，以及 CodeMirror `drawSelection()` 将首行缩进空白绘成大矩形色块，削弱了正式桌面写作软件的品质感。

## 候选方案对比

### 1. 多形态知识库兼容与零 `node-gyp` 向量混合检索引擎
- **方案 A：引入 `sqlite-vec` / `lance` / `onnxruntime-node` 原生 C++ 扩展，并针对各第三方软件私有向量目录逐一编写二进制解析器**
  - 缺点：引入 `node-gyp` 与跨平台 C++ 预编译二进制，极易在 Electron 版本升级与 Linux/Windows/macOS 多架构打包时崩溃（违背 `AGENTS.md` 红线 #6）；且第三方软件内部二进制格式随时变动，强写解析器必演变为高耦合维护灾难。
- **方案 B（采用）：`node:sqlite`（FTS5 BM25 + `Float32Array` BLOB + Worker 线程纯 JS 余弦 RRF）+ 双模 Embedding（`@huggingface/transformers` 纯 WASM 按需下载 & 标准 `/v1/embeddings`）+ SQLite Schema 自省器 + 外部知识库只读 MCP**
  - 参考开源项目与标准：
    - [`unjs/unpdf`](https://github.com/unjs/unpdf)（MIT）：零 Worker 路径负担的跨运行时 PDF 纯 JS 文本提取；
    - [`huggingface/transformers.js`](https://github.com/huggingface/transformers.js)（`@huggingface/transformers`，Apache-2.0）：显式锁定纯 WebAssembly（`wasm`）后端运行量化 ONNX Embedding 模型（不安装原生 `onnxruntime-node`），按需下载至 `userData` 保持安装包零膨胀；
    - [`modelcontextprotocol/typescript-sdk`](https://github.com/modelcontextprotocol/typescript-sdk) / JSON-RPC 2.0 MCP Client 标准（MIT）：以标准协议无侵入对接 Cherry Studio、AnythingLLM、思源笔记等外部知识库服务；
    - Node 22 / Electron 35 内置 `node:sqlite` + Worker Thread 纯 `Float32Array` 向量点积与 RRF（Reciprocal Rank Fusion）融合。
  - 优点：100% 零 `node-gyp` 原生编译依赖；普通文档夹可零配置离线建向量或连 API 高速建向量；任意第三方/历史 `.sqlite` 数据库通过 `sqlite_master` 自省只读映射表列并直接激活同模型存量预计算向量；黑盒外部库通过标准 MCP 解耦接入。

### 2. 底部故事线看板多层级编排模型
- **方案 A：多级子页面跳转（双击卡片切换到新页面）**
  - 缺点：频繁切页打断全书宏观视野，难以在同屏直观查看某卷内部起伏与前后卷衔接关系。
- **方案 B（采用）：基于 `@xyflow/react` 父子分组（Subflows）的「同画布内嵌可折叠分组框 + 侧边可收起暂存便签槽」（`BookVisualBoard` v2）**
  - 参考开源项目：[`xyflow/xyflow`](https://github.com/xyflow/xyflow)（`@xyflow/react`，MIT）原生 `parentId` 嵌套节点能力。
  - 优点：在同一张自由白板上同时满足「可选高低起伏参考带」「紧凑双层大纲卡片」「最多 3 层（总纲→卷→章/细纲）原地展开看内部折线 / 收起变微缩折线卡片跨卷连线」以及「一键应用/撤销大纲目录自动串联预设」，彻底裁撤冗余的「树状卷纲」。

### 3. 跨平台桌面顶栏与开源出版级字体交付
- **方案 A：仅依赖操作系统预装字体与隐藏菜单栏**
  - 缺点：普通 Windows 设备默认未安装思源宋体或霞鹜文楷，仍会回退至微软雅黑与西文字体生硬混排；双层顶栏依然割裂。
- **方案 B（采用）：Electron 一体化单层顶栏（Windows `titleBarOverlay` / macOS `hiddenInset` / Linux 无边框自绘控制区）+ 随包内嵌 SIL OFL 1.1 精简 WOFF2 字体（`Inter` + `Noto Serif SC` + `LXGW WenKai`）**
  - 参考开源字体项目：[`rsms/inter`](https://github.com/rsms/inter)（SIL OFL 1.1）、[`notofonts/noto-cjk`](https://github.com/notofonts/noto-cjk)（SIL OFL 1.1）、[`lxgw/LxgwWenKai`](https://github.com/lxgw/LxgwWenKai)（SIL OFL 1.1）。
  - 优点：SIL OFL 1.1 完全兼容 MIT 软件随包分发；三端任何裸机首次打开即呈现统一的现代 UI 与典雅小说印刷质感。

## 最终决策

1. **升级知识库为「三层通用兼容 + 切片向量/关键词混合检索」架构**：
   - 层一（文档夹）：补齐 `.pdf`（`unpdf`）与 `.json/.jsonl`，统一对笔记与长篇执行结构感知滑动窗口切片（保留方法论整篇读取能力）；
   - 层二（任意本地 `.sqlite/.db`）：实现只读 Schema 自省映射器，原生识别多层拆书向量库并兼容任意自定义文本/向量列 SQLite 库，对齐模型时零重算复用存量预计算向量；
   - 层三（外部知识库）：支持挂载只读外部知识库 MCP Server，桥接至内置 Pi 与外部 CLI 助手；
   - 检索引擎采用 `node:sqlite` FTS5 + Worker `Float32Array` 余弦检索 + RRF 融合，Embedding 双模支持「按需下载离线 WASM 模型」与「标准 `/v1/embeddings` 接口」。
2. **升级底部栏为 `BookVisualBoard` v2「故事线画布 + 轻量暂存便签槽」**：
   - 移除「树状卷纲」与旧版割裂折线图，落地可开关高低起伏参考带、紧凑双层故事卡、最多 3 层同画布内嵌折叠分组框及可逆的目录自动串联预设，自动无损迁移 v1 `board.json`。
3. **全动态外部 CLI 模型探测与 `<handoff_context>` 零延迟规则交接**：
   - 移除 `CODEX_CURATED_MODELS` / `CLAUDE_CURATED_MODELS`，`Codex` 接入 `codex app-server` `model/list` JSON-RPC 实时读取模型与思考档位；`Antigravity` 原位扩写统一收敛至零工具隔离 ACP 单轮调用；同线程跨渠道/模型切换且历史超长时由本地规则零延迟注入 `<handoff_context>`。
4. **落地单层一体化顶栏、内嵌开源双正文字体、原生字形选区与纯极简矢车菊图标**。

## 影响与权衡

- **正面收益**：无论作者使用散装文档、既有 `.sqlite` 向量库还是第三方 RAG 软件均可零改造成本接入并获得精准语义召回；故事线大纲编排实现宏观与微观同屏合一；软件外观彻底跨入成熟桌面产品水准。
- **约束与注意事项**：
  - 引入 `@huggingface/transformers` 时必须严格锁定纯 JS/WASM 执行路径并验证 `electron-builder` 打包不含原生 C++ `.node` 绑定或冗余重包；
  - 外部 `.sqlite` 自省器必须坚持 `readOnly: true`、`PRAGMA trusted_schema = OFF`（防恶意 SQLite 触发器/虚拟表代码执行）及列投影字节上限；
  - 外部知识库 MCP 连接仅向助手暴露受控检索/读取工具，返回文本一律按不可信外部数据包裹防注入围栏。
