import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  KbDocKind,
  KbMountConfig,
  KbMountStatus,
  KbOverview,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchResult,
  KbSyncProgressEvent,
  KbTreeResult
} from "../../shared/types";
import { runMountSync, upsertMountRecordInDb } from "./kb-mount-sync";
import { MountWatcherCoordinator } from "./kb-mount-watcher";
import {
  applyBookScopeOverride,
  canonicalKbBookKey,
  isBookScopedEnabled,
  resolveBookScopeOverride
} from "./kb-scope-utils";
import { executeKbMountSearch, queryKbTree } from "./kb-sqlite-query";
import { readKbDocById, readKbRangeById } from "./kb-sqlite-read";
import {
  buildFallbackMountStatus,
  cleanupMountBookScopeTx,
  deleteMountFromDbTx,
  ensureKbSchemaMigrations,
  getMountRecordFromDb,
  KB_SCHEMA_SQL,
  type KbMountRecord,
  listMountStatusesFromDb,
  loadAllMountRecordsFromDb,
  migrateMountGlobalDefaultsTx
} from "./kb-sqlite-schema";

export { canonicalKbBookKey, resolveBookScopeOverride };

export interface KnowledgeBaseStoreOptions {
  dbPath: string;
  enableWatch?: boolean;
  onSyncProgress?: (event: KbSyncProgressEvent) => void;
  onChanged?: () => void;
}

export interface AddMountInput {
  rootPath: string;
  name?: string;
  enabledByDefault?: boolean;
}

export interface UpdateMountScopeInput {
  mountId: string;
  enabledByDefault?: boolean;
  bookKey?: string | null;
  bookEnabled?: boolean | null;
  name?: string;
}

export interface KbSearchOptions {
  bookKey?: string | null;
  mountId?: string;
  folderPrefix?: string;
  docKind?: KbDocKind;
  limit?: number;
}

export interface KbReadScopeOptions {
  bookKey?: string | null;
  enforceBookScope?: boolean;
  maxChars?: number;
  maxLongPreviewChars?: number;
}

export function isMountEnabledForBook(mount: KbMountConfig, bookKey?: string | null): boolean {
  return isBookScopedEnabled(mount, bookKey);
}

export class KnowledgeBaseStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly enableWatch: boolean;
  private readonly onSyncProgress?: (event: KbSyncProgressEvent) => void;
  private readonly onChanged?: () => void;
  private readonly syncingMounts = new Map<string, Promise<KbMountStatus>>();
  private readonly mountGenerations = new Map<string, number>();
  private readonly watcherCoordinator = new MountWatcherCoordinator();
  private closing = false;
  private closed = false;

  constructor(options: KnowledgeBaseStoreOptions) {
    this.dbPath = options.dbPath;
    this.enableWatch = options.enableWatch ?? this.dbPath !== ":memory:";
    this.onSyncProgress = options.onSyncProgress;
    this.onChanged = options.onChanged;

    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    }
    this.db.exec(KB_SCHEMA_SQL);
    ensureKbSchemaMigrations(this.db);

    if (this.enableWatch) {
      const mounts = this.loadAllMountRecords();
      for (const m of mounts) {
        this.ensureWatcherForMount(m);
      }
      if (mounts.length > 0) {
        this.watcherCoordinator.scheduleStartupReconcile(
          1500,
          () => !this.closing && !this.closed,
          () => void this.syncAll().catch(() => {})
        );
      }
    }
  }

  private safeNotifyChanged(): void {
    if (this.closing || this.closed) return;
    try {
      this.onChanged?.();
    } catch {
      // Never propagate observer callback errors back into storage mutations
    }
  }

  private assertOpen(): void {
    if (this.closed || this.closing) {
      throw new Error("本地知识库服务已关闭");
    }
  }

  private getMountGeneration(mountId: string): number {
    return this.mountGenerations.get(mountId) ?? 0;
  }

  private bumpMountGeneration(mountId: string): number {
    const next = this.getMountGeneration(mountId) + 1;
    this.mountGenerations.set(mountId, next);
    return next;
  }

  private mountExistsSafe(mountId: string): boolean {
    if (this.closing || this.closed) return false;
    try {
      return Boolean(this.db.prepare("SELECT 1 FROM kb_mounts WHERE mount_id = ?").get(mountId));
    } catch {
      return false;
    }
  }

  private ensureWatcherForMount(rec: KbMountRecord): void {
    this.watcherCoordinator.ensureWatcherForMount(
      rec,
      () => !this.closing && !this.closed,
      (mountId) => !this.closing && !this.closed && this.mountExistsSafe(mountId),
      (mountId) => void this.syncMount(mountId).catch(() => {})
    );
  }

  private loadAllMountRecords(): KbMountRecord[] {
    return this.closed ? [] : loadAllMountRecordsFromDb(this.db);
  }

  private getMountRecord(mountId: string): KbMountRecord | null {
    return this.closed ? null : getMountRecordFromDb(this.db, mountId);
  }

  close(): void {
    if (this.closed) return;
    this.closing = true;
    this.closed = true;
    for (const mountId of this.syncingMounts.keys()) {
      this.bumpMountGeneration(mountId);
    }
    this.watcherCoordinator.closeAllSync();
    try {
      this.db.close();
    } catch {
      // ignore close error
    }
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    for (const mountId of this.syncingMounts.keys()) {
      this.bumpMountGeneration(mountId);
    }
    const activeSyncs = Array.from(this.syncingMounts.values());
    await Promise.allSettled([this.watcherCoordinator.closeAllAsync(), ...activeSyncs]);

    if (!this.closed) {
      this.closed = true;
      try {
        this.db.close();
      } catch {
        // ignore close error
      }
    }
  }

  listMounts(bookKey?: string | null): KbMountStatus[] {
    if (this.closed) return [];
    return listMountStatusesFromDb(this.db, new Set(this.syncingMounts.keys()), bookKey);
  }

  getOverview(bookKey?: string | null): KbOverview {
    const mounts = this.listMounts(bookKey);
    let totalDocs = 0;
    let totalNotes = 0;
    let totalLongWorks = 0;
    let activeMountCount = 0;
    for (const m of mounts) {
      if (m.effectiveEnabled) activeMountCount += 1;
      totalDocs += m.docCount;
      totalNotes += m.noteCount;
      totalLongWorks += m.longWorkCount;
    }
    return { mounts, totalDocs, totalNotes, totalLongWorks, activeMountCount };
  }

  async addMount(
    input: AddMountInput,
    options: { syncNow?: boolean; bookKey?: string | null; enableForBookKey?: string | null } = {}
  ): Promise<KbMountStatus> {
    if (this.closing || this.closed) {
      throw new Error("知识库索引服务正在关闭");
    }
    const rec = upsertMountRecordInDb(this.db, input, options.enableForBookKey);
    const effectiveBookKey = options.bookKey ?? options.enableForBookKey;
    if (this.enableWatch) this.ensureWatcherForMount(rec);
    if (options.syncNow !== false) {
      await this.syncMount(rec.id, effectiveBookKey);
    } else {
      this.safeNotifyChanged();
    }
    return this.listMounts(effectiveBookKey).find((m) => m.id === rec.id)!;
  }

  async removeMount(mountId: string): Promise<boolean> {
    this.bumpMountGeneration(mountId);
    await this.watcherCoordinator.stopMountWatcher(mountId);

    const inflight = this.syncingMounts.get(mountId);
    if (inflight) {
      await inflight.catch(() => {});
    }
    if (this.closed) return false;

    const changed = deleteMountFromDbTx(this.db, mountId);
    if (changed > 0) this.safeNotifyChanged();
    return changed > 0;
  }

  updateMountScope(input: UpdateMountScopeInput): KbMountStatus {
    this.assertOpen();
    const rec = this.getMountRecord(input.mountId);
    if (!rec) {
      throw new Error(`找不到知识库挂载点: ${input.mountId}`);
    }
    const nextEnabledByDefault =
      typeof input.enabledByDefault === "boolean" ? input.enabledByDefault : rec.enabledByDefault;
    const nextName = input.name?.trim() ? input.name.trim().slice(0, 80) : rec.name;
    const nextScopes = applyBookScopeOverride(rec.bookScopes, input.bookKey, input.bookEnabled);

    this.db
      .prepare("UPDATE kb_mounts SET name = ?, enabled_by_default = ?, book_scopes_json = ? WHERE mount_id = ?")
      .run(nextName, nextEnabledByDefault ? 1 : 0, JSON.stringify(nextScopes), rec.id);

    this.safeNotifyChanged();
    return this.listMounts(input.bookKey).find((m) => m.id === rec.id)!;
  }

  migrateLegacyGlobalDefaultsToBooks(bookRoots: readonly string[]): number {
    if (this.closing || this.closed) return 0;
    const migrated = migrateMountGlobalDefaultsTx(this.db, bookRoots);
    if (migrated > 0) this.safeNotifyChanged();
    return migrated;
  }

  async stopWatchersUnder(bookRoot: string): Promise<number> {
    if (this.closing || this.closed) return 0;
    return this.watcherCoordinator.stopWatchersUnder(bookRoot, this.loadAllMountRecords());
  }

  cleanupBookScope(bookRoot: string): number {
    if (this.closing || this.closed) return 0;
    if (canonicalKbBookKey(bookRoot) === "__global__") return 0;
    const updated = cleanupMountBookScopeTx(this.db, bookRoot);
    if (updated > 0) this.safeNotifyChanged();
    return updated;
  }

  async syncMount(mountId: string, bookKey?: string | null): Promise<KbMountStatus> {
    if (this.closing || this.closed) return buildFallbackMountStatus(mountId, bookKey);

    const inflight = this.syncingMounts.get(mountId);
    if (inflight) {
      await inflight;
      if (this.closing || this.closed) return buildFallbackMountStatus(mountId, bookKey);
      if (this.watcherCoordinator.hasDirty(mountId) && this.mountExistsSafe(mountId)) {
        return this.syncMount(mountId, bookKey);
      }
      return this.listMounts(bookKey).find((m) => m.id === mountId) ?? buildFallbackMountStatus(mountId, bookKey);
    }

    const syncGen = this.getMountGeneration(mountId);
    const task = runMountSync({
      db: this.db,
      mountId,
      bookKey,
      isAborted: () =>
        this.closing ||
        this.closed ||
        this.getMountGeneration(mountId) !== syncGen ||
        !this.mountExistsSafe(mountId),
      isClosingOrClosed: () => this.closing || this.closed,
      getMountRecord: (id) => this.getMountRecord(id),
      clearDirty: (id) => this.watcherCoordinator.clearDirty(id),
      emitProgress: (rec, ev) => {
        if (this.closing || this.closed) return;
        try {
          this.onSyncProgress?.({ mountId: rec.id, mountName: rec.name, ...ev });
        } catch {
          // ignore listener failure
        }
      },
      safeNotifyChanged: () => this.safeNotifyChanged(),
      resolveStatus: (id, bk, rec) => {
        if (this.closing || this.closed) return buildFallbackMountStatus(id, bk, rec);
        return this.listMounts(bk).find((m) => m.id === id) ?? buildFallbackMountStatus(id, bk, rec);
      }
    }).finally(() => {
      this.syncingMounts.delete(mountId);
    });
    this.syncingMounts.set(mountId, task);
    const result = await task;

    if (!this.closing && !this.closed && this.watcherCoordinator.hasDirty(mountId) && this.mountExistsSafe(mountId)) {
      this.watcherCoordinator.clearDirty(mountId);
      return this.syncMount(mountId, bookKey);
    }
    return result;
  }

  async syncAll(bookKey?: string | null): Promise<KbOverview> {
    if (this.closing || this.closed) {
      return { mounts: [], totalDocs: 0, totalNotes: 0, totalLongWorks: 0, activeMountCount: 0 };
    }
    for (const rec of this.loadAllMountRecords()) {
      if (this.closing || this.closed) break;
      await this.syncMount(rec.id, bookKey);
    }
    return this.getOverview(bookKey);
  }

  listTree(
    options: {
      bookKey?: string | null;
      mountId?: string;
      folderPrefix?: string;
      docKind?: KbDocKind;
      limit?: number;
    } = {}
  ): KbTreeResult {
    this.assertOpen();
    return queryKbTree(this.db, this.listMounts(options.bookKey), options);
  }

  search(query: string, options: KbSearchOptions = {}): KbSearchResult {
    this.assertOpen();
    return executeKbMountSearch(this.db, this.listMounts(options.bookKey), query, options);
  }

  private resolveAllowedMountIds(options?: KbReadScopeOptions): Set<string> | undefined {
    if (!options) return undefined;
    if (!options.enforceBookScope && options.bookKey === undefined) return undefined;
    const mounts = this.listMounts(options.bookKey);
    return new Set(mounts.filter((m) => m.effectiveEnabled).map((m) => m.id));
  }

  readDoc(docId: string, options?: KbReadScopeOptions): KbReadDocResult {
    this.assertOpen();
    return readKbDocById(this.db, docId, {
      allowedMountIds: this.resolveAllowedMountIds(options),
      maxLongPreviewChars: options?.maxLongPreviewChars
    });
  }

  readRange(
    docId: string,
    startIdx?: number,
    endIdx?: number,
    beforeCount?: number,
    afterCount?: number,
    options?: KbReadScopeOptions
  ): KbReadRangeResult {
    this.assertOpen();
    return readKbRangeById(this.db, {
      docId,
      startIdx,
      endIdx,
      beforeCount,
      afterCount,
      allowedMountIds: this.resolveAllowedMountIds(options),
      maxChars: options?.maxChars
    });
  }
}
