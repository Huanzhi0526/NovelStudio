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
  KbConnectorOverview,
  KbConnectorStatus,
  KbConnectorUpdatePayload,
  KbDiscoveredTool,
  KbLocalRootType
} from "../../shared/types";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import type { SecretVault } from "../secret-vault";
import { redactKnownSecret, validateExternalKbUrl } from "./kb-external-mcp";
import { computeDirIdentity } from "./kb-folder-scanner";
import { canonicalKbBookKey, resolveBookScopeOverride } from "./kb-mount-manager";

export const CONNECTOR_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
export const SQLITE_FILE_EXTS = new Set([".sqlite", ".db", ".sqlite3"]);
export const MAX_STORED_PROFILE_BYTES = 32 * 1024;

export interface KbConnectorStoreOptions {
  userDataDir: string;
  secretVault?: SecretVault | null;
  onChanged?: () => void;
}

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

function atomicWriteUtf8(filePath: string, content: string): void {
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

export function computeFileIdentity(realFilePath: string): string {
  try {
    const st = statSync(realFilePath, { bigint: true });
    if (st.ino !== 0n) {
      return `${st.dev.toString()}:${st.ino.toString()}`;
    }
  } catch {
    // ignore on filesystems without stable inode
  }
  return "";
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

export class KbConnectorStore {
  readonly connectorsPath: string;
  readonly profilesDir: string;
  private readonly secretVault: SecretVault | null;
  private readonly onChanged?: () => void;

  constructor(options: KbConnectorStoreOptions) {
    const rootDir = resolve(options.userDataDir);
    this.connectorsPath = join(rootDir, "knowledge-base", "connectors.json");
    this.profilesDir = join(rootDir, "kb-profiles");
    this.secretVault = options.secretVault ?? null;
    this.onChanged = options.onChanged;
  }

  private safeNotifyChanged(): void {
    try {
      this.onChanged?.();
    } catch {
      // ignore listener errors
    }
  }

  private hasToken(id: string): boolean {
    if (!this.secretVault) return false;
    try {
      return this.secretVault.has(secretKeyForKbConnector(id));
    } catch {
      return false;
    }
  }

  getAuthToken(id: string): string | null {
    const cleanId = assertValidConnectorId(id);
    if (!this.secretVault) return null;
    try {
      return this.secretVault.get(secretKeyForKbConnector(cleanId));
    } catch {
      return null;
    }
  }

  private ensureSafeProfilesDir(createIfMissing: boolean): string | null {
    if (!existsSync(this.profilesDir)) {
      if (!createIfMissing) return null;
      mkdirSync(this.profilesDir, { recursive: true });
    }
    const lst = lstatSync(this.profilesDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error("知识库指南目录安全校验失败（不允许符号链接）");
    }
    return realpathSync(this.profilesDir);
  }

  readProfile(id: string): string {
    const cleanId = assertValidConnectorId(id);
    try {
      const safeDir = this.ensureSafeProfilesDir(false);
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

  writeProfile(
    id: string,
    content: string,
    options?: { expectedUpdatedAt?: string }
  ): string {
    const cleanId = assertValidConnectorId(id);
    const records = this.loadRawRecords();
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) {
      throw new Error(`知识库连接器已不存在，取消写入调用指南: ${cleanId}`);
    }
    if (options?.expectedUpdatedAt && records[idx].updatedAt !== options.expectedUpdatedAt) {
      throw new Error("连接器配置已在探查期间被更新，已放弃写入过期的调用指南");
    }

    const safeDir = this.ensureSafeProfilesDir(true)!;
    const rawNormalized = String(content ?? "").replace(/\r\n?/g, "\n").trim();
    const token = this.getAuthToken(cleanId);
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

    const now = new Date().toISOString();
    records[idx] = {
      ...records[idx],
      profileUpdatedAt: now,
      updatedAt: now
    };
    this.saveRawRecords(records);
    this.safeNotifyChanged();
    return normalized;
  }

  private loadRawRecords(): KbConnectorConfig[] {
    if (!existsSync(this.connectorsPath)) return [];
    try {
      const raw = readFileSync(this.connectorsPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedConnectorsFile>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.connectors)) {
        return [];
      }
      return parsed.connectors
        .filter((item): item is KbConnectorConfig => {
          if (!item || typeof item !== "object") return false;
          return CONNECTOR_ID_RE.test(String(item.id ?? ""));
        })
        .map((item) => this.sanitizeLoadedConfig(item));
    } catch {
      return [];
    }
  }

  private sanitizeLoadedConfig(raw: KbConnectorConfig): KbConnectorConfig {
    const cleanScopes: Record<string, boolean> = {};
    if (raw.bookScopes && typeof raw.bookScopes === "object" && !Array.isArray(raw.bookScopes)) {
      for (const [k, v] of Object.entries(raw.bookScopes)) {
        if (typeof v === "boolean" && k.trim()) {
          cleanScopes[k] = v;
        }
      }
    }
    // Strip any accidental plaintext secrets if an external edit placed one in JSON
    const base: KbConnectorConfig = {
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
    return base;
  }

  private saveRawRecords(connectors: KbConnectorConfig[]): void {
    const sanitized = connectors.map((c) => {
      const copy: Record<string, unknown> = { ...c };
      delete copy.hasAuthToken;
      delete copy.authToken;
      return copy;
    });
    const payload = { version: 1, connectors: sanitized };
    atomicWriteUtf8(this.connectorsPath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  private toPublicConfig(rec: KbConnectorConfig): KbConnectorConfig {
    if (rec.kind === "mcp-http" || rec.kind === "http-api") {
      return {
        ...rec,
        hasAuthToken: this.hasToken(rec.id)
      };
    }
    return { ...rec };
  }

  private toStatus(rec: KbConnectorConfig, bookKey?: string | null): KbConnectorStatus {
    const pub = this.toPublicConfig(rec);
    const currentBookOverride = resolveBookScopeOverride(pub, bookKey);
    const effectiveEnabled =
      currentBookOverride !== null ? currentBookOverride : pub.enabledByDefault;
    const profileContent = this.readProfile(pub.id);
    const trimmedProfile = profileContent.trim();
    return {
      ...pub,
      effectiveEnabled,
      currentBookOverride,
      hasProfile: trimmedProfile.length > 0,
      profilePreview: trimmedProfile.slice(0, 240)
    };
  }

  listConnectors(bookKey?: string | null): KbConnectorStatus[] {
    return this.loadRawRecords().map((rec) => this.toStatus(rec, bookKey));
  }

  getOverview(bookKey?: string | null): KbConnectorOverview {
    const connectors = this.listConnectors(bookKey);
    const activeConnectorCount = connectors.filter((c) => c.effectiveEnabled).length;
    return { connectors, activeConnectorCount };
  }

  getConnector(id: string): KbConnectorConfig | null {
    const cleanId = assertValidConnectorId(id);
    const found = this.loadRawRecords().find((c) => c.id === cleanId);
    return found ? this.toPublicConfig(found) : null;
  }

  getEnabledConnectorForBook(id: string, bookKey?: string | null): KbConnectorConfig | null {
    const cleanId = assertValidConnectorId(id);
    const found = this.loadRawRecords().find((c) => c.id === cleanId);
    if (!found) return null;
    const override = resolveBookScopeOverride(found, bookKey);
    const enabled = override !== null ? override : found.enabledByDefault;
    return enabled ? this.toPublicConfig(found) : null;
  }

  private validateAuthHeaderName(raw?: string): string | undefined {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return undefined;
    if (/[\r\n\0:]/.test(trimmed) || trimmed.length > 64) {
      throw new Error("鉴权请求头名称不合法");
    }
    return trimmed;
  }

  private buildValidatedFields(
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
    const authHeaderName = this.validateAuthHeaderName(
      input.authHeaderName !== undefined ? input.authHeaderName : existing?.authHeaderName
    );

    if (kind === "mcp-http") {
      return {
        endpointUrl: parsedUrl.toString(),
        ...(authHeaderName ? { authHeaderName } : {})
      };
    }

    // http-api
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

  private deriveDefaultName(kind: KbConnectorKind, fields: Partial<KbConnectorConfig>): string {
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

  addConnector(
    input: KbConnectorAddPayload,
    options: { bookKey?: string | null; enableForBook?: boolean } = {}
  ): KbConnectorStatus {
    const kind = input.kind;
    if (kind !== "local-data" && kind !== "mcp-stdio" && kind !== "mcp-http" && kind !== "http-api") {
      throw new Error(`不支持的连接器类型: ${String(kind)}`);
    }

    const fields = this.buildValidatedFields(kind, input);
    const rawToken = typeof input.authToken === "string" ? input.authToken.trim() : "";
    if (rawToken && (kind === "mcp-http" || kind === "http-api")) {
      if (rawToken.includes("\0")) throw new Error("Token 格式无效");
      if (!this.secretVault) {
        throw new Error("密钥存储服务未就绪，无法安全保存鉴权 Token");
      }
    }

    const records = this.loadRawRecords();
    const id = `kbc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = new Date().toISOString();
    const name = input.name?.trim().slice(0, 80) || this.deriveDefaultName(kind, fields);
    const targetBookKey = options.bookKey ?? input.bookKey;
    const shouldEnableForBook =
      options.enableForBook === true ||
      (input as { enableForBook?: unknown }).enableForBook === true;
    const bookScopes: Record<string, boolean> = {};
    if (shouldEnableForBook && targetBookKey) {
      const canon = canonicalKbBookKey(targetBookKey);
      if (canon !== "__global__") {
        bookScopes[canon] = true;
      }
    }

    const record: KbConnectorConfig = {
      id,
      name,
      kind,
      enabledByDefault: input.enabledByDefault === true,
      bookScopes,
      createdAt: now,
      updatedAt: now,
      ...fields,
      profileUpdatedAt: null,
      lastProbedAt: null,
      lastError: null
    };

    if (rawToken && (kind === "mcp-http" || kind === "http-api") && this.secretVault) {
      this.secretVault.set(secretKeyForKbConnector(id), rawToken);
    }

    records.push(record);
    this.saveRawRecords(records);
    this.safeNotifyChanged();
    return this.toStatus(record, targetBookKey);
  }

  updateConnector(input: KbConnectorUpdatePayload): KbConnectorStatus {
    const cleanId = assertValidConnectorId(input.id);
    const records = this.loadRawRecords();
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) {
      throw new Error(`找不到知识库连接器: ${cleanId}`);
    }
    const existing = records[idx];
    const fields = this.buildValidatedFields(existing.kind, input, existing);
    const nextName = input.name?.trim() ? input.name.trim().slice(0, 80) : existing.name;
    const nextEnabled =
      typeof input.enabledByDefault === "boolean"
        ? input.enabledByDefault
        : existing.enabledByDefault;

    const rawToken = typeof input.authToken === "string" ? input.authToken.trim() : "";
    const isHttpKind = existing.kind === "mcp-http" || existing.kind === "http-api";
    let originChanged = false;
    if (isHttpKind && existing.endpointUrl && fields.endpointUrl) {
      try {
        originChanged =
          new URL(existing.endpointUrl).origin !== new URL(fields.endpointUrl).origin;
      } catch {
        originChanged = existing.endpointUrl !== fields.endpointUrl;
      }
    }
    const headerChanged =
      isHttpKind &&
      (existing.authHeaderName ?? "Authorization").toLowerCase() !==
        (fields.authHeaderName ?? "Authorization").toLowerCase();

    if (rawToken && isHttpKind) {
      if (rawToken.includes("\0")) throw new Error("Token 格式无效");
      if (!this.secretVault) {
        throw new Error("密钥存储服务未就绪，无法安全保存鉴权 Token");
      }
      this.secretVault.set(secretKeyForKbConnector(cleanId), rawToken);
    } else if ((input.clearAuthToken || originChanged || headerChanged) && this.secretVault) {
      // Never silently forward previously stored credentials to a new origin or header
      this.secretVault.delete(secretKeyForKbConnector(cleanId));
    }

    const updated: KbConnectorConfig = {
      id: existing.id,
      name: nextName,
      kind: existing.kind,
      enabledByDefault: nextEnabled,
      bookScopes: existing.bookScopes,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
      ...fields,
      profileUpdatedAt: existing.profileUpdatedAt ?? null,
      lastProbedAt: existing.lastProbedAt ?? null,
      lastError: existing.lastError ?? null,
      ...(existing.discoveredTools ? { discoveredTools: existing.discoveredTools } : {})
    };

    records[idx] = updated;
    this.saveRawRecords(records);
    this.safeNotifyChanged();
    return this.toStatus(updated, input.bookKey);
  }

  removeConnector(id: string): boolean {
    const cleanId = assertValidConnectorId(id);
    const records = this.loadRawRecords();
    const next = records.filter((c) => c.id !== cleanId);
    const removed = next.length !== records.length;

    if (this.secretVault) {
      try {
        this.secretVault.delete(secretKeyForKbConnector(cleanId));
      } catch {
        // ignore secret delete failure
      }
    }
    try {
      const safeDir = this.ensureSafeProfilesDir(false);
      if (safeDir) {
        const target = join(safeDir, `${cleanId}.md`);
        if (existsSync(target) && !lstatSync(target).isSymbolicLink()) {
          rmSync(target, { force: true });
        }
      }
    } catch {
      // ignore profile delete failure
    }

    if (removed) {
      this.saveRawRecords(next);
      this.safeNotifyChanged();
    }
    return removed;
  }

  updateConnectorScope(input: {
    id: string;
    enabledByDefault?: boolean;
    bookKey?: string | null;
    bookEnabled?: boolean | null;
    name?: string;
  }): KbConnectorStatus {
    const cleanId = assertValidConnectorId(input.id);
    const records = this.loadRawRecords();
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) {
      throw new Error(`找不到知识库连接器: ${cleanId}`);
    }
    const existing = records[idx];
    const nextEnabledByDefault =
      typeof input.enabledByDefault === "boolean"
        ? input.enabledByDefault
        : existing.enabledByDefault;
    const nextName = input.name?.trim() ? input.name.trim().slice(0, 80) : existing.name;
    const nextScopes = { ...existing.bookScopes };

    if (input.bookKey !== undefined && input.bookEnabled !== undefined) {
      const canon = canonicalKbBookKey(input.bookKey);
      if (canon !== "__global__") {
        if (process.platform === "win32") {
          for (const k of Object.keys(nextScopes)) {
            if (k.toLowerCase() === canon) delete nextScopes[k];
          }
        }
        if (input.bookEnabled === null) {
          delete nextScopes[canon];
        } else {
          nextScopes[canon] = Boolean(input.bookEnabled);
        }
      }
    }

    const updated: KbConnectorConfig = {
      ...existing,
      name: nextName,
      enabledByDefault: nextEnabledByDefault,
      bookScopes: nextScopes,
      updatedAt: new Date().toISOString()
    };
    records[idx] = updated;
    this.saveRawRecords(records);
    this.safeNotifyChanged();
    return this.toStatus(updated, input.bookKey);
  }

  /**
   * Idempotently migrates legacy v0.6.x connectors that had enabledByDefault=true
   * into explicit per-book scopes for existing books, then resets enabledByDefault=false.
   */
  migrateLegacyGlobalDefaultsToBooks(bookRoots: readonly string[]): number {
    const canonBooks = Array.from(
      new Set(
        bookRoots
          .map((root) => canonicalKbBookKey(root))
          .filter((canon) => canon !== "__global__")
      )
    );
    const records = this.loadRawRecords();
    let migratedCount = 0;
    const now = new Date().toISOString();

    const nextRecords = records.map((rec) => {
      if (!rec.enabledByDefault) return rec;
      migratedCount += 1;
      const nextScopes = { ...rec.bookScopes };
      for (const canonBook of canonBooks) {
        if (resolveBookScopeOverride(rec, canonBook) === null) {
          nextScopes[canonBook] = true;
        }
      }
      return {
        ...rec,
        enabledByDefault: false,
        bookScopes: nextScopes,
        updatedAt: now
      };
    });

    if (migratedCount > 0) {
      this.saveRawRecords(nextRecords);
      this.safeNotifyChanged();
    }
    return migratedCount;
  }

  cleanupBookScope(bookRoot: string): number {
    const canon = canonicalKbBookKey(bookRoot);
    if (canon === "__global__") return 0;

    const records = this.loadRawRecords();
    let cleanedCount = 0;
    const now = new Date().toISOString();

    const nextRecords = records.map((rec) => {
      const nextScopes = { ...rec.bookScopes };
      let removed = false;
      if (Object.prototype.hasOwnProperty.call(nextScopes, canon)) {
        delete nextScopes[canon];
        removed = true;
      }
      if (process.platform === "win32") {
        for (const k of Object.keys(nextScopes)) {
          if (k.toLowerCase() === canon) {
            delete nextScopes[k];
            removed = true;
          }
        }
      }
      if (!removed) return rec;
      cleanedCount += 1;
      return {
        ...rec,
        bookScopes: nextScopes,
        updatedAt: now
      };
    });

    if (cleanedCount > 0) {
      this.saveRawRecords(nextRecords);
      this.safeNotifyChanged();
    }
    return cleanedCount;
  }

  updateProbeMetadata(
    id: string,
    patch: {
      profileUpdatedAt?: string | null;
      lastProbedAt?: string | null;
      lastError?: string | null;
      discoveredTools?: KbDiscoveredTool[];
    },
    options?: { expectedUpdatedAt?: string }
  ): KbConnectorConfig | null {
    const cleanId = assertValidConnectorId(id);
    const records = this.loadRawRecords();
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) return null;
    const existing = records[idx];
    if (options?.expectedUpdatedAt && existing.updatedAt !== options.expectedUpdatedAt) {
      return null;
    }
    const token = this.getAuthToken(cleanId);
    const safeLastError =
      patch.lastError === undefined
        ? undefined
        : patch.lastError === null
          ? null
          : redactKnownSecret(String(patch.lastError), token).slice(0, 200);
    const updated: KbConnectorConfig = {
      ...existing,
      updatedAt: new Date().toISOString(),
      ...(patch.profileUpdatedAt !== undefined ? { profileUpdatedAt: patch.profileUpdatedAt } : {}),
      ...(patch.lastProbedAt !== undefined ? { lastProbedAt: patch.lastProbedAt } : {}),
      ...(safeLastError !== undefined ? { lastError: safeLastError } : {}),
      ...(patch.discoveredTools !== undefined ? { discoveredTools: patch.discoveredTools } : {})
    };
    records[idx] = updated;
    this.saveRawRecords(records);
    this.safeNotifyChanged();
    return this.toPublicConfig(updated);
  }
}
