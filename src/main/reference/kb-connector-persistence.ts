import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import type {
  KbConnectorAddPayload,
  KbConnectorConfig,
  KbConnectorKind,
  KbConnectorStatus,
  KbLocalRootType
} from "../../shared/types";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import type { SecretVault } from "../secret-vault";
import { computeDirIdentity, computeFileIdentity, SQLITE_FILE_EXTS } from "./kb-fs-guard";
import { validateExternalKbUrl } from "./kb-http-api-client";
import { redactKnownSecret } from "./kb-mcp-stdio";
import { resolveBookScopeOverride } from "./kb-scope-utils";

export const CONNECTOR_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
export const MAX_STORED_PROFILE_BYTES = 32 * 1024;

export { computeFileIdentity, SQLITE_FILE_EXTS };

interface PersistedConnectorsFile {
  version: 1;
  connectors: KbConnectorConfig[];
}

export function secretKeyForKbConnector(connectorId: string): string {
  return `kb-connector:${connectorId}:token`;
}

export function assertValidConnectorId(id: unknown): string {
  if (typeof id !== "string" || !CONNECTOR_ID_RE.test(id)) {
    throw new Error("连接器 ID 格式无效（仅允许 4~64 位字母、数字、下划线或连字符）");
  }
  return id;
}

export function atomicWriteUtf8(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8" });
    renameSync(tmpPath, filePath);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export function resolveLocalDataRoot(rawPath: string): {
  realPath: string;
  rootType: KbLocalRootType;
  dirIdentity: string;
} {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
    throw new Error("本地知识库路径无效");
  }
  const abs = resolve(rawPath.trim());
  const lst = lstatSync(abs);
  if (!lst.isDirectory() && !lst.isFile() && !lst.isSymbolicLink()) {
    throw new Error(`目标路径既不是有效目录也不是文件: ${abs}`);
  }
  const real = realpathSync(abs);
  const st = statSync(real, { bigint: true });
  if (st.isDirectory()) {
    return {
      realPath: real,
      rootType: "directory",
      dirIdentity: computeDirIdentity(real)
    };
  }
  if (st.isFile()) {
    const ext = extname(real).toLowerCase();
    if (!SQLITE_FILE_EXTS.has(ext)) {
      throw new Error("单文件挂载仅支持 .sqlite / .db / .sqlite3 数据库文件");
    }
    return {
      realPath: real,
      rootType: "sqlite-file",
      dirIdentity: computeFileIdentity(real)
    };
  }
  throw new Error(`不支持的目标路径类型: ${abs}`);
}

export function hasVaultToken(secretVault: SecretVault | null, id: string): boolean {
  if (!secretVault) return false;
  try {
    return secretVault.has(secretKeyForKbConnector(id));
  } catch {
    return false;
  }
}

export function getVaultToken(secretVault: SecretVault | null, id: string): string | null {
  const cleanId = assertValidConnectorId(id);
  if (!secretVault) return null;
  try {
    return secretVault.get(secretKeyForKbConnector(cleanId));
  } catch {
    return null;
  }
}

export function ensureSafeProfilesDir(profilesDir: string, createIfMissing: boolean): string | null {
  if (!existsSync(profilesDir)) {
    if (!createIfMissing) return null;
    mkdirSync(profilesDir, { recursive: true });
  }
  const lst = lstatSync(profilesDir);
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new Error("知识库指南目录安全校验失败（不允许符号链接）");
  }
  return realpathSync(profilesDir);
}

export function readProfileFile(profilesDir: string, id: string): string {
  const cleanId = assertValidConnectorId(id);
  try {
    const safeDir = ensureSafeProfilesDir(profilesDir, false);
    if (!safeDir) return "";
    const filePath = join(safeDir, `${cleanId}.md`);
    if (!existsSync(filePath)) return "";
    if (lstatSync(filePath).isSymbolicLink()) return "";
    const realFile = realpathSync(filePath);
    if (!isStrictlyInside(safeDir, realFile)) return "";
    const fd = openSync(realFile, "r");
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size <= 0) return "";
      const toRead = Math.min(st.size, MAX_STORED_PROFILE_BYTES);
      const buf = Buffer.alloc(toRead);
      const bytesRead = readSync(fd, buf, 0, toRead, 0);
      return buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

export function writeProfileFile(
  profilesDir: string,
  cleanId: string,
  content: string,
  token: string | null
): string {
  const safeDir = ensureSafeProfilesDir(profilesDir, true)!;
  const rawNormalized = String(content ?? "").replace(/\r\n?/g, "\n").trim();
  const redacted = redactKnownSecret(rawNormalized, token);
  const normalized =
    Buffer.byteLength(redacted, "utf8") > MAX_STORED_PROFILE_BYTES
      ? Buffer.from(redacted, "utf8").subarray(0, MAX_STORED_PROFILE_BYTES).toString("utf8").trimEnd()
      : redacted;

  const filePath = join(safeDir, `${cleanId}.md`);
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    throw new Error("目标调用指南文件为符号链接，已拒绝写入");
  }
  atomicWriteUtf8(filePath, normalized ? `${normalized}\n` : "");
  return normalized;
}

export function deleteProfileFile(profilesDir: string, cleanId: string): void {
  try {
    const safeDir = ensureSafeProfilesDir(profilesDir, false);
    if (safeDir) {
      const target = join(safeDir, `${cleanId}.md`);
      if (existsSync(target) && !lstatSync(target).isSymbolicLink()) {
        rmSync(target, { force: true });
      }
    }
  } catch {
    // ignore profile delete failure
  }
}

function sanitizeLoadedConfig(raw: KbConnectorConfig): KbConnectorConfig {
  const cleanScopes: Record<string, boolean> = {};
  if (raw.bookScopes && typeof raw.bookScopes === "object" && !Array.isArray(raw.bookScopes)) {
    for (const [k, v] of Object.entries(raw.bookScopes)) {
      if (typeof v === "boolean" && k.trim()) {
        cleanScopes[k] = v;
      }
    }
  }
  // Strip any accidental plaintext secrets if an external edit placed one in JSON
  return {
    id: raw.id,
    name: String(raw.name ?? "外部知识库").slice(0, 80),
    kind: raw.kind,
    enabledByDefault: raw.enabledByDefault === true,
    bookScopes: cleanScopes,
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
    ...(raw.rootPath ? { rootPath: raw.rootPath } : {}),
    ...(raw.rootType ? { rootType: raw.rootType } : {}),
    ...(raw.dirIdentity ? { dirIdentity: raw.dirIdentity } : {}),
    ...(raw.command ? { command: raw.command } : {}),
    ...(Array.isArray(raw.args) ? { args: raw.args.map(String) } : {}),
    ...(raw.cwd ? { cwd: raw.cwd } : {}),
    ...(raw.endpointUrl ? { endpointUrl: raw.endpointUrl } : {}),
    ...(raw.authHeaderName ? { authHeaderName: raw.authHeaderName } : {}),
    ...(raw.method ? { method: raw.method } : {}),
    ...(raw.queryParamName ? { queryParamName: raw.queryParamName } : {}),
    ...(raw.bodyTemplateJson ? { bodyTemplateJson: raw.bodyTemplateJson } : {}),
    ...(raw.profileUpdatedAt !== undefined ? { profileUpdatedAt: raw.profileUpdatedAt } : {}),
    ...(raw.lastProbedAt !== undefined ? { lastProbedAt: raw.lastProbedAt } : {}),
    ...(raw.lastError !== undefined ? { lastError: raw.lastError } : {}),
    ...(Array.isArray(raw.discoveredTools) ? { discoveredTools: raw.discoveredTools } : {})
  };
}

export function loadConnectorRecords(connectorsPath: string): KbConnectorConfig[] {
  if (!existsSync(connectorsPath)) return [];
  try {
    const raw = readFileSync(connectorsPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedConnectorsFile>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.connectors)) {
      return [];
    }
    return parsed.connectors
      .filter((item): item is KbConnectorConfig => {
        if (!item || typeof item !== "object") return false;
        return CONNECTOR_ID_RE.test(String(item.id ?? ""));
      })
      .map(sanitizeLoadedConfig);
  } catch {
    return [];
  }
}

export function saveConnectorRecords(connectorsPath: string, connectors: KbConnectorConfig[]): void {
  const sanitized = connectors.map((c) => {
    const copy: Record<string, unknown> = { ...c };
    delete copy.hasAuthToken;
    delete copy.authToken;
    return copy;
  });
  const payload = { version: 1, connectors: sanitized };
  atomicWriteUtf8(connectorsPath, `${JSON.stringify(payload, null, 2)}\n`);
}

function validateAuthHeaderName(raw?: string): string | undefined {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return undefined;
  if (/[\r\n\0:]/.test(trimmed) || trimmed.length > 64) {
    throw new Error("鉴权请求头名称不合法");
  }
  return trimmed;
}

export function buildValidatedConnectorFields(
  kind: KbConnectorKind,
  input: Partial<KbConnectorAddPayload>,
  existing?: KbConnectorConfig
): Partial<KbConnectorConfig> {
  if (kind === "local-data") {
    const rawPath = input.rootPath ?? existing?.rootPath ?? "";
    const resolved = resolveLocalDataRoot(rawPath);
    return {
      rootPath: resolved.realPath,
      rootType: resolved.rootType,
      dirIdentity: resolved.dirIdentity
    };
  }
  if (kind === "mcp-stdio") {
    const command = (input.command ?? existing?.command ?? "").trim();
    if (!command || command.includes("\0")) {
      throw new Error("请填写 MCP stdio 启动命令");
    }
    const args = Array.isArray(input.args)
      ? input.args.map(String)
      : Array.isArray(existing?.args)
        ? [...existing.args]
        : [];
    if (args.some((a) => a.includes("\0"))) {
      throw new Error("MCP stdio 参数不能包含空字节");
    }
    const rawCwd = input.cwd !== undefined ? input.cwd : existing?.cwd;
    let cwd: string | undefined;
    if (typeof rawCwd === "string" && rawCwd.trim()) {
      if (rawCwd.includes("\0")) throw new Error("工作目录路径无效");
      const absCwd = resolve(rawCwd.trim());
      if (!existsSync(absCwd) || !statSync(absCwd).isDirectory()) {
        throw new Error(`MCP stdio 工作目录不存在: ${absCwd}`);
      }
      cwd = realpathSync(absCwd);
    }
    return { command, args, ...(cwd ? { cwd } : {}) };
  }

  const endpointRaw = (input.endpointUrl ?? existing?.endpointUrl ?? "").trim();
  const parsedUrl = validateExternalKbUrl(endpointRaw);
  const authHeaderName = validateAuthHeaderName(
    input.authHeaderName !== undefined ? input.authHeaderName : existing?.authHeaderName
  );

  if (kind === "mcp-http") {
    return {
      endpointUrl: parsedUrl.toString(),
      ...(authHeaderName ? { authHeaderName } : {})
    };
  }

  const method = (input.method ?? existing?.method ?? "GET") === "POST" ? "POST" : "GET";
  const queryParamName =
    (input.queryParamName !== undefined ? input.queryParamName : existing?.queryParamName)?.trim() ||
    "query";
  if (queryParamName.includes("\0") || queryParamName.length > 64) {
    throw new Error("查询参数名无效");
  }
  const bodyTemplateJson =
    (input.bodyTemplateJson !== undefined
      ? input.bodyTemplateJson
      : existing?.bodyTemplateJson)?.trim() || undefined;
  if (bodyTemplateJson && bodyTemplateJson.includes("\0")) {
    throw new Error("请求体模板不能包含空字节");
  }
  return {
    endpointUrl: parsedUrl.toString(),
    method,
    queryParamName,
    ...(bodyTemplateJson ? { bodyTemplateJson } : {}),
    ...(authHeaderName ? { authHeaderName } : {})
  };
}

export function deriveDefaultConnectorName(
  kind: KbConnectorKind,
  fields: Partial<KbConnectorConfig>
): string {
  if (kind === "local-data" && fields.rootPath) {
    return basename(fields.rootPath) || "本地知识库";
  }
  if ((kind === "mcp-http" || kind === "http-api") && fields.endpointUrl) {
    try {
      return new URL(fields.endpointUrl).host || "外部服务知识库";
    } catch {
      return "外部服务知识库";
    }
  }
  if (kind === "mcp-stdio" && fields.command) {
    return basename(fields.command) || "MCP 知识库";
  }
  return "外部知识库";
}

export function toPublicConnectorConfig(
  secretVault: SecretVault | null,
  rec: KbConnectorConfig
): KbConnectorConfig {
  if (rec.kind === "mcp-http" || rec.kind === "http-api") {
    return {
      ...rec,
      hasAuthToken: hasVaultToken(secretVault, rec.id)
    };
  }
  return { ...rec };
}

export function toConnectorStatus(
  secretVault: SecretVault | null,
  profilesDir: string,
  rec: KbConnectorConfig,
  bookKey?: string | null
): KbConnectorStatus {
  const pub = toPublicConnectorConfig(secretVault, rec);
  const currentBookOverride = resolveBookScopeOverride(pub, bookKey);
  const effectiveEnabled =
    currentBookOverride !== null ? currentBookOverride : pub.enabledByDefault;
  const trimmedProfile = readProfileFile(profilesDir, pub.id).trim();
  return {
    ...pub,
    effectiveEnabled,
    currentBookOverride,
    hasProfile: trimmedProfile.length > 0,
    profilePreview: trimmedProfile.slice(0, 240)
  };
}
