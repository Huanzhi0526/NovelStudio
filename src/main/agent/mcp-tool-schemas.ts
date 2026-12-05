import { BOOK_DOMAIN_MCP_TOOLS, type McpToolSpec } from "./mcp-book-tool-schemas";
import { KB_AND_WEB_MCP_TOOLS } from "./mcp-kb-tool-schemas";

export type { McpToolSpec };

export const BOOK_MCP_TOOLS: readonly McpToolSpec[] = [
  ...BOOK_DOMAIN_MCP_TOOLS,
  ...KB_AND_WEB_MCP_TOOLS
];

export const BOOK_MCP_TOOL_NAMES = new Set(BOOK_MCP_TOOLS.map((t) => t.name));

export function getToolDisplayMeta(
  name: string,
  args: Record<string, unknown> = {}
): { label: string; targetPath?: string } {
  const pathStr = typeof args.path === "string" ? args.path.replace(/\\/g, "/") : undefined;
  switch (name) {
    case "book_list_files":
      return { label: "浏览作品目录" };
    case "book_read_file":
      return { label: "读取作品文件", targetPath: pathStr };
    case "book_write_file":
      return {
        label: pathStr?.startsWith("正文/") ? "写入正文章节" : "写入设定文件",
        targetPath: pathStr
      };
    case "book_patch_file":
      return {
        label: pathStr?.startsWith("正文/") ? "修补正文章节" : "修补设定文件",
        targetPath: pathStr
      };
    case "skill_read":
      return {
        label: `查阅技能手册${typeof args.skillId === "string" && args.skillId ? `：${args.skillId}` : ""}`,
        targetPath:
          typeof args.skillId === "string" && args.skillId
            ? `${args.skillId}/${typeof args.filePath === "string" && args.filePath.trim() ? args.filePath.trim() : "SKILL.md"}`
            : undefined
      };
    case "memory_read":
      return { label: "读取 AGENTS.md", targetPath: "AGENTS.md" };
    case "memory_write":
      return { label: "更新 AGENTS.md", targetPath: "AGENTS.md" };
    case "log_read":
      return { label: "读取 创作日志.md", targetPath: "创作日志.md" };
    case "log_append":
      return {
        label: `追加创作日志${typeof args.title === "string" && args.title ? `：${args.title.slice(0, 18)}` : ""}`,
        targetPath: "创作日志.md"
      };
    case "board_read":
      return { label: "读取故事看板", targetPath: ".novel-studio/board.json" };
    case "board_write":
      return { label: "写入故事看板", targetPath: ".novel-studio/board.json" };
    case "board_patch":
      return { label: "更新故事看板", targetPath: ".novel-studio/board.json" };
    case "card_list":
      return { label: "浏览卡片盒", targetPath: ".novel-studio/cards.json" };
    case "card_read":
      return { label: "读取卡片详情", targetPath: ".novel-studio/cards.json" };
    case "card_create":
      return {
        label: `新建卡片${typeof args.title === "string" && args.title ? `：${args.title.slice(0, 16)}` : ""}`,
        targetPath: ".novel-studio/cards.json"
      };
    case "card_update":
      return { label: "更新卡片内容", targetPath: ".novel-studio/cards.json" };
    case "card_delete":
      return { label: "删除卡片", targetPath: ".novel-studio/cards.json" };
    case "reference_search":
      return { label: `检索参考书架：${String(args.query ?? "").slice(0, 20)}` };
    case "reference_result":
      return { label: "获取参考检索结果" };
    case "reference_card":
      return { label: `读取参考卡 ${String(args.cardId ?? "")}`.trim() };
    case "reference_read":
      return { label: "核读参考原文" };
    case "kb_list_tree":
      return { label: "浏览本地知识库目录" };
    case "kb_search":
      return { label: `检索本地知识库：${String(args.query ?? "").slice(0, 20)}` };
    case "kb_read_doc":
      return { label: `精读知识库文档 ${String(args.docId ?? "")}`.trim() };
    case "kb_read_range":
      return { label: `精读知识库段落 ${String(args.docId ?? "")}`.trim() };
    case "kb_explore_dir":
      return {
        label: "浏览外部知识库目录",
        targetPath: typeof args.subPath === "string" ? args.subPath.replace(/\\/g, "/") : undefined
      };
    case "kb_grep_files":
      return { label: `检索外部库文本：${String(args.query ?? "").slice(0, 18)}` };
    case "kb_read_file_slice":
      return {
        label: "读取外部库文件片段",
        targetPath: typeof args.relPath === "string" ? args.relPath.replace(/\\/g, "/") : undefined
      };
    case "kb_sqlite_inspect":
      return {
        label: "探查外部 SQLite 结构",
        targetPath: typeof args.relPath === "string" ? args.relPath.replace(/\\/g, "/") : undefined
      };
    case "kb_sqlite_query":
      return {
        label: "只读查询外部 SQLite",
        targetPath: typeof args.relPath === "string" ? args.relPath.replace(/\\/g, "/") : undefined
      };
    case "kb_external_query":
      return {
        label: `查询外部知识库${typeof args.toolName === "string" && args.toolName ? `：${args.toolName.slice(0, 20)}` : ""}`
      };
    case "web_search":
      return { label: `联网搜索：${String(args.query ?? "").slice(0, 20)}` };
    default:
      return { label: name };
  }
}

export function toOpenAiTools(): Array<{
  type: "function";
  function: { name: string; description: string; parameters: McpToolSpec["inputSchema"] };
}> {
  return BOOK_MCP_TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema
    }
  }));
}

export function toAnthropicTools(): Array<{
  name: string;
  description: string;
  input_schema: McpToolSpec["inputSchema"];
}> {
  return BOOK_MCP_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema
  }));
}
