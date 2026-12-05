import { BOOK_CARD_COLORS } from "../../shared/card-types";

export interface McpToolSpec {
  name: string;
  description: string;
  readOnlyHint: boolean;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
}

export const BOOK_DOMAIN_MCP_TOOLS: readonly McpToolSpec[] = [
  {
    name: "book_list_files",
    description: "列出本书所有设定/人物/大纲文件（含别名）及正文章节路径清单。",
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "book_read_file",
    description:
      "读取指定作品文件原始内容（支持设定/人物/大纲、AGENTS.md、创作日志.md，或显式指定的正文/*.md）。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "相对本书根目录的路径" } },
      required: ["path"],
      additionalProperties: false
    }
  },
  {
    name: "book_write_file",
    description:
      "新建或覆写本书设定/人物/大纲、AGENTS.md 或 创作日志.md（默认严禁写入 正文/；仅当作者显式开启「允许改正文」授权时方可通过此工具新建或局部修改 正文/**/*.md）。写设定时请保留 YAML aliases 并织入 [[双链]]。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        summary: { type: "string" }
      },
      required: ["path", "content"],
      additionalProperties: false
    }
  },
  {
    name: "book_patch_file",
    description:
      "局部精准替换本书设定/人物/大纲、AGENTS.md 或 创作日志.md 中的唯一片段（默认严禁写入 正文/；仅当作者显式开启「允许改正文」授权时方可局部修补 正文/**/*.md）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        target: { type: "string" },
        replacement: { type: "string" },
        summary: { type: "string" }
      },
      required: ["path", "target", "replacement"],
      additionalProperties: false
    }
  },
  {
    name: "book_rename_file",
    description:
      "重命名同一目录下的本书设定/人物/大纲文档（保持原所在文件夹与 .md 扩展名不变），并自动同步 order.json、故事看板引用及全书 [[双链]]（禁止重命名 AGENTS.md 与 创作日志.md；正文/ 仅在开启「允许改正文」授权时方可重命名）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "原文件相对本书根目录的路径（如 大纲/新提纲.md）" },
        newTitle: { type: "string", description: "新标题或新文件名（不含目录斜杠，自动保留 .md 后缀）" },
        summary: { type: "string", description: "可选：本次重命名摘要" }
      },
      required: ["path", "newTitle"],
      additionalProperties: false
    }
  },
  {
    name: "skill_read",
    description:
      "按需只读查阅当前已启用创作技能包内的 SKILL.md 主手册或 references/*.md 参考文档（用于渐进式获取创作方法论细则）。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        skillId: { type: "string", description: "已启用的技能包 ID（如 preset-story-outline）" },
        filePath: {
          type: "string",
          description: "可选：技能包内相对路径，默认 SKILL.md（如 references/hierarchy-and-three-act.md）"
        }
      },
      required: ["skillId"],
      additionalProperties: false
    }
  },
  {
    name: "memory_read",
    description: "读取本书 AGENTS.md 长期记忆（当前创作进度、主旨、风格偏好与已确认决定）。",
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "memory_write",
    description: "更新本书 AGENTS.md；保持精炼（建议 <= 1500 字），仅记录当前进度与作者确认的核心决定。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, summary: { type: "string" } },
      required: ["text"],
      additionalProperties: false
    }
  },
  {
    name: "log_read",
    description: "读取本书 创作日志.md（可传 limitEntries 仅看最近 N 条里程碑）。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: { limitEntries: { type: "integer" } },
      additionalProperties: false
    }
  },
  {
    name: "log_append",
    description: "向本书 创作日志.md 追加一条带时间戳的里程碑/设定变更记录。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, content: { type: "string" } },
      required: ["title", "content"],
      additionalProperties: false
    }
  },
  {
    name: "board_read",
    description: "读取本书底部图形化故事看板配置（.novel-studio/board.json）。",
    readOnlyHint: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "board_write",
    description:
      "全量写入本书故事线白板 v3（.novel-studio/board.json，含 pages[].frames / placements / edges），会自动校验结构并检查放置卡片引用。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: { board: { type: "object" }, summary: { type: "string" } },
      required: ["board"],
      additionalProperties: false
    }
  },
  {
    name: "board_patch",
    description:
      "按增量操作列表修改故事线白板 v3（支持画布页 upsertPage/deletePage/setActivePage、卡片放置 upsertPlacement/deletePlacement、背景画框 upsertFrame/deleteFrame、连线 upsertEdge/deleteEdge 与整页替换 replacePageContent）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        ops: { type: "array", items: { type: "object" } },
        summary: { type: "string" }
      },
      required: ["ops"],
      additionalProperties: false
    }
  },
  {
    name: "card_list",
    description:
      "列出本书卡片盒（.novel-studio/cards.json）中的灵感便签与摘录卡片（支持按关键词、标签与颜色筛选）。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "可选：按标题/正文/标签模糊匹配关键词" },
        tag: { type: "string", description: "可选：按标签精确过滤" },
        color: {
          type: "string",
          enum: [...BOOK_CARD_COLORS],
          description: "可选：按便签颜色过滤"
        },
        limit: { type: "integer", description: "可选：最多返回卡片数（1~200，默认 50）" }
      },
      additionalProperties: false
    }
  },
  {
    name: "card_read",
    description: "按卡片 id 读取本书卡片盒中的单张卡片完整内容与来源信息。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "卡片 ID" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "card_create",
    description:
      "在卡片盒（.novel-studio/cards.json）中新建一张独立便签卡片（纳入 Checkpoint 撤回链，绝不触碰 正文/）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "卡片标题" },
        content: { type: "string", description: "可选：卡片正文内容" },
        color: {
          type: "string",
          enum: [...BOOK_CARD_COLORS],
          description: "可选：便签底色（默认 yellow）"
        },
        tags: { type: "array", items: { type: "string" }, description: "可选：标签数组" },
        pinnedTop: { type: "boolean", description: "可选：是否置顶悬浮" },
        summary: { type: "string", description: "可选：本次修改摘要" }
      },
      required: ["title"],
      additionalProperties: false
    }
  },
  {
    name: "card_update",
    description:
      "更新卡片盒（.novel-studio/cards.json）中已有卡片的标题、正文、颜色、标签或置顶状态（纳入 Checkpoint 撤回链）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "目标卡片 ID" },
        title: { type: "string", description: "可选：新标题" },
        content: { type: "string", description: "可选：新正文" },
        color: { type: "string", enum: [...BOOK_CARD_COLORS], description: "可选：新颜色" },
        tags: { type: "array", items: { type: "string" }, description: "可选：新标签列表" },
        pinnedTop: { type: "boolean", description: "可选：是否置顶悬浮" },
        summary: { type: "string", description: "可选：本次修改摘要" }
      },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "card_delete",
    description:
      "从卡片盒（.novel-studio/cards.json）删除指定卡片（纳入 Checkpoint 撤回链）。",
    readOnlyHint: false,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "待删除卡片 ID" },
        summary: { type: "string", description: "可选：本次修改摘要" }
      },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "reference_search",
    description: "在本地参考书架中检索拆书资料与参考片段（若尚未导入参考书将返回空结果提示）。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        mode: { type: "string", enum: ["local", "fast", "deep"] },
        workIds: { type: "array", items: { type: "string" } },
        categories: { type: "array", items: { type: "string" } }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "reference_result",
    description: "按 jobId 读取参考书架检索任务的返回结果。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } },
      required: ["jobId"],
      additionalProperties: false
    }
  },
  {
    name: "reference_card",
    description: "按 workId 与 cardId 读取参考书架中的知识卡详情。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: { workId: { type: "string" }, cardId: { type: "string" } },
      required: ["cardId"],
      additionalProperties: false
    }
  },
  {
    name: "reference_read",
    description: "按 workId、volumeId、start/end 段落号核读本地参考书架原文。",
    readOnlyHint: true,
    inputSchema: {
      type: "object",
      properties: {
        workId: { type: "string" },
        volumeId: { type: "string" },
        revisionId: { type: "string" },
        start: { type: "string" },
        end: { type: "string" }
      },
      required: ["volumeId"],
      additionalProperties: false
    }
  }
];
