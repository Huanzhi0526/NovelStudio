import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  KbConnectorAddPayload,
  KbConnectorConfig,
  KbConnectorOverview,
  KbConnectorStatus,
  KbConnectorUpdatePayload,
  KbDiscoveredTool
} from "../../shared/types";
import type { SecretVault } from "../secret-vault";
import {
  assertValidConnectorId,
  buildValidatedConnectorFields,
  computeFileIdentity,
  CONNECTOR_ID_RE,
  deleteProfileFile,
  deriveDefaultConnectorName,
  getVaultToken,
  loadConnectorRecords,
  MAX_STORED_PROFILE_BYTES,
  readProfileFile,
  resolveLocalDataRoot,
  saveConnectorRecords,
  secretKeyForKbConnector,
  SQLITE_FILE_EXTS,
  toConnectorStatus,
  toPublicConnectorConfig,
  writeProfileFile
} from "./kb-connector-persistence";
import { redactKnownSecret } from "./kb-mcp-stdio";
import {
  applyBookScopeOverride,
  canonicalKbBookKey,
  collectCanonicalBookKeys,
  removeBookScopeEntry,
  resolveBookScopeOverride
} from "./kb-scope-utils";

export {
  assertValidConnectorId,
  computeFileIdentity,
  CONNECTOR_ID_RE,
  MAX_STORED_PROFILE_BYTES,
  resolveLocalDataRoot,
  secretKeyForKbConnector,
  SQLITE_FILE_EXTS
};

export interface KbConnectorStoreOptions {
  userDataDir: string;
  secretVault?: SecretVault | null;
  onChanged?: () => void;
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

  getAuthToken(id: string): string | null {
    return getVaultToken(this.secretVault, id);
  }

  readProfile(id: string): string {
    return readProfileFile(this.profilesDir, id);
  }

  writeProfile(
    id: string,
    content: string,
    options?: { expectedUpdatedAt?: string }
  ): string {
    const cleanId = assertValidConnectorId(id);
    const records = loadConnectorRecords(this.connectorsPath);
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) {
      throw new Error(`知识库连接器已不存在，取消写入调用指南: ${cleanId}`);
    }
    if (options?.expectedUpdatedAt && records[idx].updatedAt !== options.expectedUpdatedAt) {
      throw new Error("连接器配置已在探查期间被更新，已放弃写入过期的调用指南");
    }

    const normalized = writeProfileFile(
      this.profilesDir,
      cleanId,
      content,
      this.getAuthToken(cleanId)
    );
    const now = new Date().toISOString();
    records[idx] = { ...records[idx], profileUpdatedAt: now, updatedAt: now };
    saveConnectorRecords(this.connectorsPath, records);
    this.safeNotifyChanged();
    return normalized;
  }

  listConnectors(bookKey?: string | null): KbConnectorStatus[] {
    return loadConnectorRecords(this.connectorsPath).map((rec) =>
      toConnectorStatus(this.secretVault, this.profilesDir, rec, bookKey)
    );
  }

  getOverview(bookKey?: string | null): KbConnectorOverview {
    const connectors = this.listConnectors(bookKey);
    const activeConnectorCount = connectors.filter((c) => c.effectiveEnabled).length;
    return { connectors, activeConnectorCount };
  }

  getConnector(id: string): KbConnectorConfig | null {
    const cleanId = assertValidConnectorId(id);
    const found = loadConnectorRecords(this.connectorsPath).find((c) => c.id === cleanId);
    return found ? toPublicConnectorConfig(this.secretVault, found) : null;
  }

  getEnabledConnectorForBook(id: string, bookKey?: string | null): KbConnectorConfig | null {
    const cleanId = assertValidConnectorId(id);
    const found = loadConnectorRecords(this.connectorsPath).find((c) => c.id === cleanId);
    if (!found) return null;
    const override = resolveBookScopeOverride(found, bookKey);
    const enabled = override !== null ? override : found.enabledByDefault;
    return enabled ? toPublicConnectorConfig(this.secretVault, found) : null;
  }

  addConnector(
    input: KbConnectorAddPayload,
    options: { bookKey?: string | null; enableForBook?: boolean } = {}
  ): KbConnectorStatus {
    const kind = input.kind;
    if (kind !== "local-data" && kind !== "mcp-stdio" && kind !== "mcp-http" && kind !== "http-api") {
      throw new Error(`不支持的连接器类型: ${String(kind)}`);
    }

    const fields = buildValidatedConnectorFields(kind, input);
    const rawToken = typeof input.authToken === "string" ? input.authToken.trim() : "";
    if (rawToken && (kind === "mcp-http" || kind === "http-api")) {
      if (rawToken.includes("\0")) throw new Error("Token 格式无效");
      if (!this.secretVault) {
        throw new Error("密钥存储服务未就绪，无法安全保存鉴权 Token");
      }
    }

    const records = loadConnectorRecords(this.connectorsPath);
    const id = `kbc_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = new Date().toISOString();
    const name = input.name?.trim().slice(0, 80) || deriveDefaultConnectorName(kind, fields);
    const targetBookKey = options.bookKey ?? input.bookKey;
    const shouldEnableForBook =
      options.enableForBook === true ||
      (input as { enableForBook?: unknown }).enableForBook === true;
    const bookScopes = shouldEnableForBook
      ? applyBookScopeOverride({}, targetBookKey, true)
      : {};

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
    saveConnectorRecords(this.connectorsPath, records);
    this.safeNotifyChanged();
    return toConnectorStatus(this.secretVault, this.profilesDir, record, targetBookKey);
  }

  updateConnector(input: KbConnectorUpdatePayload): KbConnectorStatus {
    const cleanId = assertValidConnectorId(input.id);
    const records = loadConnectorRecords(this.connectorsPath);
    const idx = records.findIndex((c) => c.id === cleanId);
    if (idx < 0) {
      throw new Error(`找不到知识库连接器: ${cleanId}`);
    }
    const existing = records[idx];
    const fields = buildValidatedConnectorFields(existing.kind, input, existing);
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
    saveConnectorRecords(this.connectorsPath, records);
    this.safeNotifyChanged();
    return toConnectorStatus(this.secretVault, this.profilesDir, updated, input.bookKey);
  }

  removeConnector(id: string): boolean {
    const cleanId = assertValidConnectorId(id);
    const records = loadConnectorRecords(this.connectorsPath);
    const next = records.filter((c) => c.id !== cleanId);
    const removed = next.length !== records.length;

    if (this.secretVault) {
      try {
        this.secretVault.delete(secretKeyForKbConnector(cleanId));
      } catch {
        // ignore secret delete failure
      }
    }
    deleteProfileFile(this.profilesDir, cleanId);

    if (removed) {
      saveConnectorRecords(this.connectorsPath, next);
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
    const records = loadConnectorRecords(this.connectorsPath);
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
    const nextScopes = applyBookScopeOverride(
      existing.bookScopes,
      input.bookKey,
      input.bookEnabled
    );

    const updated: KbConnectorConfig = {
      ...existing,
      name: nextName,
      enabledByDefault: nextEnabledByDefault,
      bookScopes: nextScopes,
      updatedAt: new Date().toISOString()
    };
    records[idx] = updated;
    saveConnectorRecords(this.connectorsPath, records);
    this.safeNotifyChanged();
    return toConnectorStatus(this.secretVault, this.profilesDir, updated, input.bookKey);
  }

  migrateLegacyGlobalDefaultsToBooks(bookRoots: readonly string[]): number {
    const canonBooks = collectCanonicalBookKeys(bookRoots);
    const records = loadConnectorRecords(this.connectorsPath);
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
      return { ...rec, enabledByDefault: false, bookScopes: nextScopes, updatedAt: now };
    });

    if (migratedCount > 0) {
      saveConnectorRecords(this.connectorsPath, nextRecords);
      this.safeNotifyChanged();
    }
    return migratedCount;
  }

  cleanupBookScope(bookRoot: string): number {
    if (canonicalKbBookKey(bookRoot) === "__global__") return 0;
    const records = loadConnectorRecords(this.connectorsPath);
    let cleanedCount = 0;
    const now = new Date().toISOString();

    const nextRecords = records.map((rec) => {
      const { nextScopes, removed } = removeBookScopeEntry(rec.bookScopes, bookRoot);
      if (!removed) return rec;
      cleanedCount += 1;
      return { ...rec, bookScopes: nextScopes, updatedAt: now };
    });

    if (cleanedCount > 0) {
      saveConnectorRecords(this.connectorsPath, nextRecords);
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
    const records = loadConnectorRecords(this.connectorsPath);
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
    saveConnectorRecords(this.connectorsPath, records);
    this.safeNotifyChanged();
    return toPublicConnectorConfig(this.secretVault, updated);
  }
}
