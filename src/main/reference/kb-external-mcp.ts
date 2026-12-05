import type { KbConnectorConfig, KbDiscoveredTool } from "../../shared/types";
import { queryHttpApiConnector, validateExternalKbUrl } from "./kb-http-api-client";
import { listMcpHttpTools, queryMcpHttpTool } from "./kb-mcp-http";
import {
  EXTERNAL_KB_MAX_RESPONSE_BYTES,
  EXTERNAL_KB_MAX_TEXT_CHARS,
  EXTERNAL_KB_TIMEOUT_MS,
  type ExternalToolCandidate,
  isAllowedExternalKbTool,
  listMcpStdioTools,
  queryMcpStdioTool,
  redactKnownSecret,
  wrapKbExternalData
} from "./kb-mcp-stdio";

export {
  EXTERNAL_KB_MAX_RESPONSE_BYTES,
  EXTERNAL_KB_MAX_TEXT_CHARS,
  EXTERNAL_KB_TIMEOUT_MS,
  type ExternalToolCandidate,
  isAllowedExternalKbTool,
  redactKnownSecret,
  validateExternalKbUrl,
  wrapKbExternalData
};

export async function listExternalKbTools(
  connector: KbConnectorConfig,
  options: { authToken?: string | null; signal?: AbortSignal } = {}
): Promise<KbDiscoveredTool[]> {
  if (connector.kind === "mcp-stdio") {
    return listMcpStdioTools(connector, options.signal);
  }
  if (connector.kind === "mcp-http") {
    return listMcpHttpTools(connector, options);
  }
  return [];
}

export async function queryExternalKbConnector(
  connector: KbConnectorConfig,
  params: {
    toolName?: string;
    arguments?: Record<string, unknown>;
    query?: string;
    authToken?: string | null;
    signal?: AbortSignal;
  }
): Promise<{
  connectorId: string;
  connectorName: string;
  kind: KbConnectorConfig["kind"];
  toolName?: string;
  data: string;
}> {
  if (connector.kind === "local-data") {
    throw new Error("local-data 连接器请使用 kb_explore_dir / kb_sqlite_query 等本地只读原语");
  }

  if (connector.kind === "http-api") {
    const data = await queryHttpApiConnector(connector, params);
    return {
      connectorId: connector.id,
      connectorName: connector.name,
      kind: connector.kind,
      data
    };
  }

  // mcp-stdio or mcp-http
  const requestedTool = params.toolName?.trim() || "";
  if (!requestedTool) {
    throw new Error("调用外部 MCP 连接器时必须指定 toolName");
  }
  const toolArgs =
    params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? params.arguments
      : params.query
        ? { query: params.query }
        : {};

  const data =
    connector.kind === "mcp-stdio"
      ? await queryMcpStdioTool(connector, requestedTool, toolArgs, params)
      : await queryMcpHttpTool(connector, requestedTool, toolArgs, params);

  return {
    connectorId: connector.id,
    connectorName: connector.name,
    kind: connector.kind,
    toolName: requestedTool,
    data
  };
}
