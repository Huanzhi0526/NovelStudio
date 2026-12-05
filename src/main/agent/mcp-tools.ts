import {
  executeBookDomainTool,
  type BookToolExecutionContext,
  type ReferenceProvider
} from "./mcp-book-tools";
import {
  executeKbAndWebTool,
  type KbToolExecutionContext,
  type KnowledgeBaseProvider
} from "./mcp-kb-tools";
import {
  BOOK_MCP_TOOL_NAMES,
  BOOK_MCP_TOOLS,
  getToolDisplayMeta,
  toAnthropicTools,
  toOpenAiTools,
  type McpToolSpec
} from "./mcp-tool-schemas";

export {
  BOOK_MCP_TOOL_NAMES,
  BOOK_MCP_TOOLS,
  getToolDisplayMeta,
  toAnthropicTools,
  toOpenAiTools,
  type KnowledgeBaseProvider,
  type McpToolSpec,
  type ReferenceProvider
};

export interface ToolExecutionContext
  extends BookToolExecutionContext,
    KbToolExecutionContext {}

export async function executeBookMcpTool(
  ctx: ToolExecutionContext,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<unknown> {
  signal?.throwIfAborted();

  const bookRes = await executeBookDomainTool(ctx, name, args);
  if (bookRes.handled) {
    return bookRes.result;
  }

  const kbRes = await executeKbAndWebTool(ctx, name, args, signal);
  if (kbRes.handled) {
    return kbRes.result;
  }

  throw new Error(`未知工具: ${name}`);
}
