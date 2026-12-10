import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { AcpPermissionParams } from "./acp-client";
import type { BookEntry } from "./assistant-types";
import {
  collectStrings,
  hasMutatingOrShellRawInput,
  hasSymlinkSegment,
  isInsideCanonicalRoot,
  isOpaqueShellOrTerminalCall,
  normalizeFileUriCandidate,
  pathTouchesSensitiveAppData,
  resolveRealWithAncestors
} from "./cli-drivers/acp-permission-guard";
import { BOOK_MCP_TOOL_NAMES, BOOK_MCP_TOOLS, type McpToolSpec } from "./mcp-tools";
import { isSkillToolCallAutoApproved } from "./skills-manager";

const BOOK_MCP_SPEC_MAP = new Map<string, McpToolSpec>(BOOK_MCP_TOOLS.map((t) => [t.name, t]));

const FORBIDDEN_MCP_SHELL_KEYS = new Set(["command", "cmd", "script", "commandline", "shell"]);
const DISALLOWED_MCP_KINDS_RE =
  /^(?:bash|sh|shell|terminal|exec|execute|run_command|powershell|cmd|delete|remove|unlink|move|mv|edit|write|patch|create|modify|multiedit|multi_edit)$/i;
const RELATIVE_PATH_FIELDS = new Set(["path", "oldPath", "newPath", "relPath", "subPath"]);

export interface VerifiedMcpCallResult {
  verified: boolean;
  toolName?: string;
  readOnly?: boolean;
  parsedInput?: Record<string, unknown>;
}

function parseRawInputObject(rawInput: unknown): Record<string, unknown> | null | "invalid" {
  if (rawInput === undefined || rawInput === null) return null;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid";
      return parsed as Record<string, unknown>;
    } catch {
      return "invalid";
    }
  }
  if (typeof rawInput === "object" && !Array.isArray(rawInput)) {
    return rawInput as Record<string, unknown>;
  }
  return "invalid";
}

function matchExplicitMcpPrefix(val: string): string | null {
  const m =
    /^(?:mcp__novel[-_]studio__|mcp_novel[-_]studio_|novel[-_]studio__|novel[-_]studio_|novel[-_]studio[/:])([a-z0-9_]+)$/i.exec(
      val
    );
  return m ? m[1] : null;
}

function extractStrictNovelStudioMcpToolName(
  toolCall: AcpPermissionParams["toolCall"]
): string | null {
  if (!toolCall || typeof toolCall !== "object") return null;
  const tc = toolCall as Record<string, unknown>;
  const rawName = typeof toolCall.name === "string" ? toolCall.name.trim() : "";
  if (!rawName) return null;

  const serverFields = [tc.serverName, tc.server, tc.mcpServer, tc.mcpServerName];
  let hasAnyServerMeta = false;
  for (const field of serverFields) {
    if (field === undefined || field === null) continue;
    if (typeof field !== "string") return null;
    const norm = field.trim().toLowerCase();
    if (!norm) continue;
    hasAnyServerMeta = true;
    if (norm !== "novel_studio" && norm !== "novel-studio") return null;
  }

  const prefixed = matchExplicitMcpPrefix(rawName);
  if (prefixed && BOOK_MCP_TOOL_NAMES.has(prefixed)) return prefixed;

  if (hasAnyServerMeta && BOOK_MCP_TOOL_NAMES.has(rawName)) {
    return rawName;
  }
  return null;
}

function hasForbiddenKeysOrNullDeep(val: unknown, depth: number): boolean {
  if (depth > 8) return true;
  if (val === null || val === undefined) return false;
  if (typeof val === "string") return val.includes("\0");
  if (Array.isArray(val)) {
    if (val.length > 200) return true;
    return val.some((item) => hasForbiddenKeysOrNullDeep(item, depth + 1));
  }
  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_MCP_SHELL_KEYS.has(k.toLowerCase())) return true;
      if (hasForbiddenKeysOrNullDeep(v, depth + 1)) return true;
    }
  }
  return false;
}

function isSafeRelativeBookPath(value: string): boolean {
  if (value.includes("\0")) return false;
  const normalized = value.replace(/\\/g, "/").trim();
  if (!normalized) return true;
  if (isAbsolute(value) || isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized)) return false;
  const segments = normalized.split("/");
  return !segments.some((seg) => seg === "..");
}

function validateSchemaNode(
  value: unknown,
  schema: Record<string, unknown>,
  depth: number,
  fieldName?: string
): boolean {
  if (depth > 8) return false;
  if (value === undefined || value === null) return false;

  const expectedType = schema.type;
  if (expectedType === "string") {
    if (typeof value !== "string" || value.includes("\0")) return false;
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
    if (fieldName && RELATIVE_PATH_FIELDS.has(fieldName) && !isSafeRelativeBookPath(value)) {
      return false;
    }
  } else if (expectedType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
  } else if (expectedType === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) return false;
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
  } else if (expectedType === "boolean") {
    if (typeof value !== "boolean") return false;
  } else if (expectedType === "array") {
    if (!Array.isArray(value) || value.length > 200) return false;
    const itemSchema =
      schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)
        ? (schema.items as Record<string, unknown>)
        : null;
    if (itemSchema) {
      for (const item of value) {
        if (!validateSchemaNode(item, itemSchema, depth + 1)) return false;
      }
    }
  } else if (expectedType === "object") {
    if (typeof value !== "object" || Array.isArray(value)) return false;
    const rec = value as Record<string, unknown>;
    const props =
      schema.properties && typeof schema.properties === "object"
        ? (schema.properties as Record<string, unknown>)
        : null;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    for (const reqKey of required) {
      if (!(reqKey in rec) || rec[reqKey] === undefined || rec[reqKey] === null) return false;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (FORBIDDEN_MCP_SHELL_KEYS.has(k.toLowerCase())) return false;
      if (props) {
        if (!(k in props)) {
          if (schema.additionalProperties === false) return false;
          if (hasForbiddenKeysOrNullDeep(v, depth + 1)) return false;
          continue;
        }
        const propSchema = props[k];
        if (propSchema && typeof propSchema === "object" && !Array.isArray(propSchema)) {
          if (!validateSchemaNode(v, propSchema as Record<string, unknown>, depth + 1, k)) {
            return false;
          }
        } else if (hasForbiddenKeysOrNullDeep(v, depth + 1)) {
          return false;
        }
      } else if (hasForbiddenKeysOrNullDeep(v, depth + 1)) {
        return false;
      }
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return false;
  }
  return true;
}

export function verifyNovelStudioMcpToolCall(
  toolCall: AcpPermissionParams["toolCall"],
  opts?: { mcpServerActive?: boolean }
): VerifiedMcpCallResult {
  if (!toolCall || typeof toolCall !== "object") return { verified: false };
  if (opts?.mcpServerActive === false) return { verified: false };
  if (isOpaqueShellOrTerminalCall(toolCall)) return { verified: false };
  if (Array.isArray(toolCall.locations) && toolCall.locations.length > 0) {
    return { verified: false };
  }

  const kind = (toolCall.kind ?? "").trim();
  if (kind && DISALLOWED_MCP_KINDS_RE.test(kind)) return { verified: false };

  const toolName = extractStrictNovelStudioMcpToolName(toolCall);
  if (!toolName) return { verified: false };

  const spec = BOOK_MCP_SPEC_MAP.get(toolName);
  if (!spec) return { verified: false };

  const parsed = parseRawInputObject(toolCall.rawInput);
  if (parsed === "invalid") return { verified: false };
  const inputObj = parsed ?? {};
  const required = spec.inputSchema.required ?? [];
  if (!parsed && required.length > 0) return { verified: false };

  const valid = validateSchemaNode(
    inputObj,
    spec.inputSchema as unknown as Record<string, unknown>,
    0
  );
  if (!valid) return { verified: false };

  return { verified: true, toolName, readOnly: spec.readOnlyHint, parsedInput: inputObj };
}

export function isVerifiedNovelStudioMcpToolCall(
  toolCall: AcpPermissionParams["toolCall"],
  opts?: { mcpServerActive?: boolean }
): boolean {
  return verifyNovelStudioMcpToolCall(toolCall, opts).verified;
}

const MUTATING_OR_SHELL_WORD_RE =
  /(?:write|edit|multiedit|multi_edit|patch|delete|remove|unlink|rm|mv|move|rename|cp|copy|create|mkdir|truncate|chmod|chown|bash|sh|shell|terminal|exec|execute|run_command|spawn)/i;
const READ_ONLY_TOOL_RE =
  /^(?:read|read_?file|read_?many_?files|view_?file|view_file_outline|view_code_item|list_?dir|list_?directory|find_by_name|glob|grep|grep_?search|ripgrep|cat|head|tail|stat|tree|ls|get_file)$/i;
const WEB_SEARCH_TOOL_RE =
  /^(?:web_?search|search_?web|google_?search|bing_?search|internet_?search|fetch_?web|web_?fetch|search_?internet)$/i;
const PATH_KEYS = [
  "Path", "path", "AbsolutePath", "absolutePath", "TargetFile", "targetFile",
  "file_path", "filePath", "DirectoryPath", "directoryPath", "SearchPath", "searchPath",
  "SearchDirectory", "searchDirectory", "dir", "directory", "folder", "cwd", "root", "uri",
  "source", "src", "dest", "destination", "oldPath", "newPath", "from", "to"
];
const PATH_ARRAY_KEYS = ["Paths", "paths", "SearchPaths", "searchPaths", "files"];

export function collectCandidatePaths(toolCall: AcpPermissionParams["toolCall"]): string[] | null {
  if (!toolCall) return null;
  const paths: string[] = [];
  if (toolCall.locations !== undefined) {
    if (!Array.isArray(toolCall.locations)) return null;
    for (const loc of toolCall.locations) {
      if (!loc || typeof loc.path !== "string" || !loc.path.trim()) return null;
      paths.push(loc.path.trim());
    }
  }
  let rawInput = toolCall.rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{")) {
      try {
        rawInput = JSON.parse(trimmed);
      } catch {
        return null;
      }
    } else if (trimmed) {
      paths.push(trimmed);
    }
  }
  if (rawInput && typeof rawInput === "object") {
    if (Array.isArray(rawInput)) return null;
    const rec = rawInput as Record<string, unknown>;
    for (const key of PATH_KEYS) {
      if (rec[key] === undefined || rec[key] === null) continue;
      if (typeof rec[key] !== "string" || !(rec[key] as string).trim()) return null;
      paths.push((rec[key] as string).trim());
    }
    for (const key of PATH_ARRAY_KEYS) {
      if (rec[key] === undefined || rec[key] === null) continue;
      if (!Array.isArray(rec[key]) || (rec[key] as unknown[]).length === 0) return null;
      for (const item of rec[key] as unknown[]) {
        if (typeof item !== "string" || !item.trim()) return null;
        paths.push(item.trim());
      }
    }
  }
  return paths;
}

export function resolveMatchedAllowedRoot(
  rawPath: string,
  allowedRoots: readonly string[],
  sessionDir: string,
  bookRoot?: string | null
): string | null {
  if (!rawPath.trim() || rawPath.includes("\0")) return null;
  const normalized = normalizeFileUriCandidate(rawPath);
  const candidates: string[] = [];
  if (isAbsolute(normalized)) {
    candidates.push(resolve(normalized));
  } else {
    candidates.push(resolve(sessionDir, normalized));
    if (bookRoot && !normalized.startsWith("..")) {
      candidates.push(resolve(bookRoot, normalized));
    }
  }
  for (const cand of candidates) {
    const realCand = resolveRealWithAncestors(cand);
    for (const root of allowedRoots) {
      if (!root || !root.trim()) continue;
      const absRoot = resolve(root);
      if (existsSync(absRoot) && lstatSync(absRoot).isSymbolicLink()) continue;
      const realRoot = resolveRealWithAncestors(absRoot);
      const lexIn = isInsideCanonicalRoot(absRoot, cand) || isInsideCanonicalRoot(realRoot, cand);
      if (!lexIn || !isInsideCanonicalRoot(realRoot, realCand)) continue;
      const lexBase = isInsideCanonicalRoot(absRoot, cand) ? absRoot : realRoot;
      if (hasSymlinkSegment(lexBase, cand) || hasSymlinkSegment(realRoot, realCand)) continue;
      return realRoot;
    }
  }
  return null;
}

export function canonicalizeSingleTarget(
  rawPath: string,
  sessionDir: string,
  bookRoot?: string | null
): string | null {
  if (!rawPath.trim() || rawPath.includes("\0")) return null;
  const norm = normalizeFileUriCandidate(rawPath);
  const abs = isAbsolute(norm) ? resolve(norm) : resolve(bookRoot || sessionDir, norm);
  return resolveRealWithAncestors(abs);
}

export function isVerifiedReadOnlyOrSearchCall(
  entry: BookEntry,
  toolCall: AcpPermissionParams["toolCall"],
  webSearchEnabled: boolean,
  allowedReadRoots: readonly string[] = [],
  userDataDir?: string | null
): boolean {
  if (!toolCall || typeof toolCall !== "object") return false;
  if (hasMutatingOrShellRawInput(toolCall.rawInput)) return false;
  if (isSkillToolCallAutoApproved(entry.store.sessionDir, toolCall)) return true;

  const name = (toolCall.name ?? "").trim();
  const kind = (toolCall.kind ?? "").trim().toLowerCase();
  const title = (toolCall.title ?? "").trim();
  const combined = `${kind} ${name} ${title}`;
  if (MUTATING_OR_SHELL_WORD_RE.test(combined)) return false;

  const isWebTool =
    WEB_SEARCH_TOOL_RE.test(name) ||
    ((kind === "search" || kind === "fetch") &&
      /web|internet|google|bing|search/i.test(name) &&
      !/local|file|grep|ripgrep|glob|find/i.test(name));

  if (isWebTool) {
    if (!webSearchEnabled) return false;
    const pathCandidates = collectCandidatePaths(toolCall);
    if (pathCandidates === null || pathCandidates.length > 0) return false;
    const strings: string[] = [];
    collectStrings(toolCall.rawInput, strings);
    return !strings.some(
      (s) =>
        /^file:\/\//i.test(s.trim()) ||
        /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(s.trim()) ||
        pathTouchesSensitiveAppData(s, userDataDir, [entry.store.sessionDir, entry.bookRoot])
    );
  }

  if (/\b(?:curl|wget|powershell)\b/i.test(combined)) return false;
  if (kind && kind !== "read" && kind !== "search" && kind !== "other") return false;
  if (!(kind === "read" || kind === "search" || READ_ONLY_TOOL_RE.test(name))) return false;

  const pathCandidates = collectCandidatePaths(toolCall);
  if (!pathCandidates || pathCandidates.length === 0) return false;

  const roots = [
    entry.store.sessionDir,
    ...(entry.bookRoot ? [entry.bookRoot] : []),
    ...allowedReadRoots
  ].filter(Boolean);

  return pathCandidates.every(
    (p) =>
      !pathTouchesSensitiveAppData(p, userDataDir, [entry.store.sessionDir, entry.bookRoot]) &&
      resolveMatchedAllowedRoot(p, roots, entry.store.sessionDir, entry.bookRoot) !== null
  );
}
