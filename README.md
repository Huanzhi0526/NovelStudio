# Novel Studio

一款面向大众、采用 **MIT 开源协议** 的本地优先跨平台小说创作桌面工作台。

## 核心特性（开发中，按 M0 → M6 持续推进）
- **纯本地 `.md` 底座**：标准 Markdown 文件夹存储，原生兼容 Obsidian 书库（支持多书总书库与单书模式自动识别）。
- **左文右脑 AI 协同**：内置开源 OpenCode ACP 引擎并自动探测本机 CLI，严格执行 `正文/` 只读保护，仅受控修改大纲/人物/设定、`AGENTS.md` 与 `创作日志.md` 并支持一键撤回。
- **小说专属编辑器**：基于 CodeMirror 6，支持实时预览、`[[双链]]`、防吃书设定词条悬停、段首两格排版、精准净字数统计与 `Alt+E` 原位括号扩写。
- **底部图形化看板 & 白板图谱**：故事线卡片连线墙、可拖拽起伏折线图、树状卷纲、标准 `.canvas` 自由白板与人物设定轻量关系图谱。
- **参考书架、时光机与导出**：本地 TXT/EPUB/MD 参考书架（SQLite FTS5 全文检索）、正文本地时光机快照、一键纯净正文复制及 TXT / EPUB3 / DOCX 导出。

## 开发与测试
需要 Node.js >= 22。

```bash
npm install
npm run check-licenses
npm run typecheck
npm test
npm run build
npm run dev
```

## 开源协议
本项目基于 [MIT License](./LICENSE) 开源发布。
