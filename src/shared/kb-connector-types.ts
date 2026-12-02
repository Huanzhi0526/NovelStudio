export type KbConnectorKind = "local-data" | "mcp-stdio" | "mcp-http" | "http-api";

export type KbLocalRootType = "directory" | "sqlite-file";

export interface KbDiscoveredTool {
  name: string;
  description?: string;
}

export interface KbConnectorConfig {
  id: string;
  name: string;
  kind: KbConnectorKind;
  enabledByDefault: boolean;
  bookScopes: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;

  // local-data
  rootPath?: string;
  rootType?: KbLocalRootType;
  dirIdentity?: string;

  // mcp-stdio
  command?: string;
  args?: string[];
  cwd?: string;

  // mcp-http & http-api
  endpointUrl?: string;
  hasAuthToken?: boolean;
  authHeaderName?: string;

  // http-api
  method?: "GET" | "POST";
  queryParamName?: string;
  bodyTemplateJson?: string;

  // status metadata
  profileUpdatedAt?: string | null;
  lastProbedAt?: string | null;
  lastError?: string | null;
  discoveredTools?: KbDiscoveredTool[];
}

export interface KbConnectorStatus extends KbConnectorConfig {
  effectiveEnabled: boolean;
  currentBookOverride: boolean | null;
  hasProfile: boolean;
  profilePreview: string;
}

export interface KbConnectorOverview {
  connectors: KbConnectorStatus[];
  activeConnectorCount: number;
}

export interface KbDirEntry {
  relPath: string;
  name: string;
  kind: "dir" | "file";
  ext?: string;
  sizeBytes: number;
  isSqlite?: boolean;
}

export interface KbGrepMatch {
  relPath: string;
  line: number;
  text: string;
}

export interface KbSqliteColumnInfo {
  name: string;
  type: string;
  notnull?: boolean;
  pk?: boolean;
}

export interface KbSqliteTableInfo {
  name: string;
  type: "table" | "view" | "fts5";
  sql?: string;
  columns: KbSqliteColumnInfo[];
  rowCount?: number;
  sampleRows: Array<Record<string, unknown>>;
}

export interface KbSqliteSchemaSummary {
  connectorId: string;
  relPath: string;
  tables: KbSqliteTableInfo[];
  truncated?: boolean;
}

export interface KbSqliteQueryResult {
  connectorId: string;
  relPath: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  byteSize: number;
}

export interface KbOnboardingResult {
  connector: KbConnectorStatus;
  profileContent: string;
  mode: "agent" | "deterministic";
  probeSummary: string;
}

export interface KbConnectorAddPayload {
  name?: string;
  kind: KbConnectorKind;
  enabledByDefault?: boolean;
  bookKey?: string | null;
  // local-data
  rootPath?: string;
  // mcp-stdio
  command?: string;
  args?: string[];
  cwd?: string;
  // mcp-http & http-api
  endpointUrl?: string;
  authToken?: string;
  authHeaderName?: string;
  // http-api
  method?: "GET" | "POST";
  queryParamName?: string;
  bodyTemplateJson?: string;
}

export interface KbConnectorUpdatePayload {
  id: string;
  bookKey?: string | null;
  name?: string;
  enabledByDefault?: boolean;
  // local-data
  rootPath?: string;
  // mcp-stdio
  command?: string;
  args?: string[];
  cwd?: string;
  // mcp-http & http-api
  endpointUrl?: string;
  authToken?: string;
  clearAuthToken?: boolean;
  authHeaderName?: string;
  // http-api
  method?: "GET" | "POST";
  queryParamName?: string;
  bodyTemplateJson?: string;
}

export interface KbConnectorPickLocalResult {
  canceled: boolean;
  path?: string;
  rootType?: KbLocalRootType;
}
