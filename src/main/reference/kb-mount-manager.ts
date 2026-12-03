import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import chokidar, { type FSWatcher } from "chokidar";
import { isSameOrInside } from "../book/book-sandbox-fs";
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
import {
  computeBufferSha256,
  computeDirIdentity,
  parseKbFile,
  readKbFileSafelyBounded,
  resolveMountRootReadOnly,
  scanKbFolderFilesAsync
} from "./kb-folder-scanner";
import {
  deleteKbDocsByIds,
  ensureKbSchemaMigrations,
  KB_SCHEMA_SQL,
  type KbMountRecord,
  loadDocFingerprintsByMount,
  queryKbFtsSearch,
  queryKbTree,
  readKbDocById,
  readKbRangeById,
  rowToMountRecord,
  toPublicMountConfig,
  upsertParsedKbDoc
} from "./kb-sqlite-index";
import { MAX_REFERENCE_FILE_BYTES } from "./txt-epub-importer";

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

export function canonicalKbBookKey(bookKey?: string | null): string {
  const raw = typeof bookKey === "string" ? bookKey.trim() : "";
  if (!raw || raw === "__global__") return "__global__";
  let resolvedPath: string;
  try {
    resolvedPath = realpathSync(resolve(raw));
  } catch {
    resolvedPath = resolve(raw);
  }
  return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

export function resolveBookScopeOverride(
  mount: Pick<KbMountConfig, "bookScopes">,
  bookKey?: string | null
): boolean | null {
  const canon = canonicalKbBookKey(bookKey);
  if (canon === "__global__") return null;
  if (Object.prototype.hasOwnProperty.call(mount.bookScopes, canon)) {
    return Boolean(mount.bookScopes[canon]);
  }
  if (process.platform === "win32") {
    for (const [k, v] of Object.entries(mount.bookScopes)) {
      if (k.toLowerCase() === canon) return Boolean(v);
    }
  }
  return null;
}

export function isMountEnabledForBook(mount: KbMountConfig, bookKey?: string | null): boolean {
  const override = resolveBookScopeOverride(mount, bookKey);
  return override !== null ? override : mount.enabledByDefault;
}

function yieldMainThread(): Promise<void> {
  return new Promise((resolveTick) => setImmediate(resolveTick));
}

function isRelPathUnderAnyDir(relPath: string, dirs: readonly string[]): boolean {
  for (const dir of dirs) {
    if (dir === "") return true;
    if (relPath === dir || relPath.startsWith(`${dir}/`)) return true;
  }
  return false;
}

export class KnowledgeBaseStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly enableWatch: boolean;
  private readonly onSyncProgress?: (event: KbSyncProgressEvent) => void;
  private readonly onChanged?: () => void;
  private readonly syncingMounts = new Map<string, Promise<KbMountStatus>>();
  private readonly mountGenerations = new Map<string, number>();
  private readonly dirtyMounts = new Set<string>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private startupReconcileTimer: ReturnType<typeof setTimeout> | null = null;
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
        this.startupReconcileTimer = setTimeout(() => {
          this.startupReconcileTimer = null;
          if (!this.closing && !this.closed) {
            void this.syncAll().catch(() => {});
          }
        }, 1500);
        this.startupReconcileTimer.unref?.();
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

  private clearAllTimers(): void {
    if (this.startupReconcileTimer) {
      clearTimeout(this.startupReconcileTimer);
      this.startupReconcileTimer = null;
    }
    for (const timer of this.watchTimers.values()) {
      clearTimeout(timer);
    }
    this.watchTimers.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closing = true;
    this.closed = true;
    for (const mountId of this.syncingMounts.keys()) {
      this.bumpMountGeneration(mountId);
    }
    this.dirtyMounts.clear();
    this.clearAllTimers();
    for (const watcher of this.watchers.values()) {
      void watcher.close().catch(() => {});
    }
    this.watchers.clear();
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
    this.dirtyMounts.clear();
    this.clearAllTimers();

    const watcherCloses = Array.from(this.watchers.values()).map((w) => w.close().catch(() => {}));
    this.watchers.clear();
    const activeSyncs = Array.from(this.syncingMounts.values());

    await Promise.allSettled([...watcherCloses, ...activeSyncs]);

    if (!this.closed) {
      this.closed = true;
      try {
        this.db.close();
      } catch {
        // ignore close error
      }
    }
  }

  private loadAllMountRecords(): KbMountRecord[] {
    if (this.closed) return [];
    const rows = this.db
      .prepare(
        `SELECT mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json,
                created_at, last_synced_at, last_error
         FROM kb_mounts ORDER BY created_at ASC, name ASC`
      )
      .all() as Array<{
      mount_id: string;
      name: string;
      root_path: string;
      root_identity: string | null;
      enabled_by_default: number;
      book_scopes_json: string;
      created_at: string;
      last_synced_at: string | null;
      last_error: string | null;
    }>;
    return rows.map(rowToMountRecord);
  }

  private getMountRecord(mountId: string): KbMountRecord | null {
    if (this.closed) return null;
    const row = this.db
      .prepare(
        `SELECT mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json,
                created_at, last_synced_at, last_error
         FROM kb_mounts WHERE mount_id = ?`
      )
      .get(mountId) as
      | {
          mount_id: string;
          name: string;
          root_path: string;
          root_identity: string | null;
          enabled_by_default: number;
          book_scopes_json: string;
          created_at: string;
          last_synced_at: string | null;
          last_error: string | null;
        }
      | undefined;
    return row ? rowToMountRecord(row) : null;
  }

  listMounts(bookKey?: string | null): KbMountStatus[] {
    if (this.closed) return [];
    const records = this.loadAllMountRecords();
    const docStats = this.db
      .prepare(
        `SELECT mount_id,
                count(*) AS doc_count,
                sum(CASE WHEN doc_kind = 'note' THEN 1 ELSE 0 END) AS note_count,
                sum(CASE WHEN doc_kind = 'long_work' THEN 1 ELSE 0 END) AS long_count
         FROM kb_docs GROUP BY mount_id`
      )
      .all() as Array<{
      mount_id: string;
      doc_count: number;
      note_count: number;
      long_count: number;
    }>;
    const chunkStats = this.db
      .prepare("SELECT mount_id, count(*) AS chunk_count FROM kb_chunks GROUP BY mount_id")
      .all() as Array<{ mount_id: string; chunk_count: number }>;

    const docMap = new Map(docStats.map((r) => [r.mount_id, r]));
    const chunkMap = new Map(chunkStats.map((r) => [r.mount_id, r.chunk_count]));

    return records.map((rec) => {
      const cfg = toPublicMountConfig(rec);
      const ds = docMap.get(cfg.id);
      const currentBookOverride = resolveBookScopeOverride(cfg, bookKey);
      return {
        ...cfg,
        effectiveEnabled: currentBookOverride !== null ? currentBookOverride : cfg.enabledByDefault,
        currentBookOverride,
        docCount: ds?.doc_count ?? 0,
        noteCount: ds?.note_count ?? 0,
        longWorkCount: ds?.long_count ?? 0,
        chunkCount: chunkMap.get(cfg.id) ?? 0,
        syncing: this.syncingMounts.has(cfg.id)
      };
    });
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
    const realRoot = resolveMountRootReadOnly(input.rootPath);
    const rootIdentity = computeDirIdentity(realRoot);
    const name = input.name?.trim() || basename(realRoot) || "本地知识库";
    const enabledByDefault = input.enabledByDefault === true;
    const enableForBookCanon = options.enableForBookKey
      ? canonicalKbBookKey(options.enableForBookKey)
      : "__global__";
    const effectiveBookKey = options.bookKey ?? options.enableForBookKey;

    const existing = this.db
      .prepare("SELECT mount_id FROM kb_mounts WHERE root_path = ?")
      .get(realRoot) as { mount_id: string } | undefined;

    if (existing) {
      const prevRec = this.getMountRecord(existing.mount_id);
      const nextName = input.name?.trim() ? name : prevRec?.name ?? name;
      if (enableForBookCanon !== "__global__" && prevRec) {
        const nextScopes = { ...prevRec.bookScopes };
        if (process.platform === "win32") {
          for (const k of Object.keys(nextScopes)) {
            if (k.toLowerCase() === enableForBookCanon) delete nextScopes[k];
          }
        }
        nextScopes[enableForBookCanon] = true;
        this.db
          .prepare("UPDATE kb_mounts SET name = ?, root_identity = ?, book_scopes_json = ? WHERE mount_id = ?")
          .run(nextName, rootIdentity, JSON.stringify(nextScopes), existing.mount_id);
      } else {
        this.db
          .prepare("UPDATE kb_mounts SET name = ?, root_identity = ? WHERE mount_id = ?")
          .run(nextName, rootIdentity, existing.mount_id);
      }
      const rec = this.getMountRecord(existing.mount_id)!;
      if (this.enableWatch) this.ensureWatcherForMount(rec);
      if (options.syncNow !== false) {
        await this.syncMount(existing.mount_id, effectiveBookKey);
      } else {
        this.safeNotifyChanged();
      }
      return this.listMounts(effectiveBookKey).find((m) => m.id === existing.mount_id)!;
    }

    const mountId = `kbm_${randomUUID().slice(0, 12)}`;
    const createdAt = new Date().toISOString();
    const initialScopes: Record<string, boolean> =
      enableForBookCanon !== "__global__" ? { [enableForBookCanon]: true } : {};
    this.db
      .prepare(
        `INSERT INTO kb_mounts(mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mountId,
        name,
        realRoot,
        rootIdentity,
        enabledByDefault ? 1 : 0,
        JSON.stringify(initialScopes),
        createdAt
      );

    const rec = this.getMountRecord(mountId)!;
    if (this.enableWatch) this.ensureWatcherForMount(rec);

    if (options.syncNow !== false) {
      await this.syncMount(mountId, effectiveBookKey);
    } else {
      this.safeNotifyChanged();
    }
    return this.listMounts(effectiveBookKey).find((m) => m.id === mountId)!;
  }

  async removeMount(mountId: string): Promise<boolean> {
    // Cancel any active or pending sync for this mount before touching rows
    this.bumpMountGeneration(mountId);
    this.dirtyMounts.delete(mountId);

    const timer = this.watchTimers.get(mountId);
    if (timer) {
      clearTimeout(timer);
      this.watchTimers.delete(mountId);
    }
    const watcher = this.watchers.get(mountId);
    if (watcher) {
      this.watchers.delete(mountId);
      await watcher.close().catch(() => {});
    }

    const inflight = this.syncingMounts.get(mountId);
    if (inflight) {
      await inflight.catch(() => {});
    }

    if (this.closed) return false;

    let changed = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM kb_fts WHERE mount_id = ?").run(mountId);
      this.db.prepare("DELETE FROM kb_chunks WHERE mount_id = ?").run(mountId);
      this.db
        .prepare("DELETE FROM kb_paragraphs WHERE doc_id IN (SELECT doc_id FROM kb_docs WHERE mount_id = ?)")
        .run(mountId);
      this.db.prepare("DELETE FROM kb_docs WHERE mount_id = ?").run(mountId);
      changed = Number(this.db.prepare("DELETE FROM kb_mounts WHERE mount_id = ?").run(mountId).changes);
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    if (changed > 0) {
      this.safeNotifyChanged();
    }
    return changed > 0;
  }

  updateMountScope(input: UpdateMountScopeInput): KbMountStatus {
    const rec = this.getMountRecord(input.mountId);
    if (!rec) {
      throw new Error(`找不到知识库挂载点: ${input.mountId}`);
    }
    const nextEnabledByDefault =
      typeof input.enabledByDefault === "boolean" ? input.enabledByDefault : rec.enabledByDefault;
    const nextName = input.name?.trim() ? input.name.trim().slice(0, 80) : rec.name;
    const nextScopes = { ...rec.bookScopes };

    if (input.bookKey !== undefined && input.bookEnabled !== undefined) {
      const canon = canonicalKbBookKey(input.bookKey);
      if (canon !== "__global__") {
        // Clean up any legacy case-variant key on Windows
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

    this.db
      .prepare(
        `UPDATE kb_mounts
         SET name = ?, enabled_by_default = ?, book_scopes_json = ?
         WHERE mount_id = ?`
      )
      .run(nextName, nextEnabledByDefault ? 1 : 0, JSON.stringify(nextScopes), rec.id);

    this.safeNotifyChanged();
    return this.listMounts(input.bookKey).find((m) => m.id === rec.id)!;
  }

  /**
   * Idempotently migrates legacy v0.6.x mounts that had enabledByDefault=true
   * into explicit per-book scopes for existing books, then resets enabledByDefault=false.
   */
  migrateLegacyGlobalDefaultsToBooks(bookRoots: readonly string[]): number {
    if (this.closing || this.closed) return 0;
    const canonBooks = Array.from(
      new Set(
        bookRoots
          .map((root) => canonicalKbBookKey(root))
          .filter((canon) => canon !== "__global__")
      )
    );
    const records = this.loadAllMountRecords();
    const legacyMounts = records.filter((r) => r.enabledByDefault);
    if (legacyMounts.length === 0) return 0;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare(
        "UPDATE kb_mounts SET enabled_by_default = 0, book_scopes_json = ? WHERE mount_id = ?"
      );
      for (const rec of legacyMounts) {
        const nextScopes = { ...rec.bookScopes };
        for (const canonBook of canonBooks) {
          if (resolveBookScopeOverride(rec, canonBook) === null) {
            nextScopes[canonBook] = true;
          }
        }
        stmt.run(JSON.stringify(nextScopes), rec.id);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    this.safeNotifyChanged();
    return legacyMounts.length;
  }

  async stopWatchersUnder(bookRoot: string): Promise<number> {
    if (this.closing || this.closed) return 0;
    let canonBook: string;
    try {
      canonBook = realpathSync(resolve(bookRoot));
    } catch {
      canonBook = resolve(bookRoot);
    }
    const records = this.loadAllMountRecords();
    const closes: Array<Promise<void>> = [];
    for (const rec of records) {
      let canonMount: string;
      try {
        canonMount = realpathSync(resolve(rec.rootPath));
      } catch {
        canonMount = resolve(rec.rootPath);
      }
      if (!isSameOrInside(canonBook, canonMount)) continue;
      const watcher = this.watchers.get(rec.id);
      if (watcher) {
        this.watchers.delete(rec.id);
        closes.push(watcher.close().catch(() => {}));
      }
    }
    if (closes.length > 0) {
      await Promise.allSettled(closes);
    }
    return closes.length;
  }

  cleanupBookScope(bookRoot: string): number {
    if (this.closing || this.closed) return 0;
    const canon = canonicalKbBookKey(bookRoot);
    if (canon === "__global__") return 0;

    const records = this.loadAllMountRecords();
    const updates: Array<{ id: string; nextScopes: Record<string, boolean> }> = [];
    for (const rec of records) {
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
      if (removed) {
        updates.push({ id: rec.id, nextScopes });
      }
    }

    if (updates.length === 0) return 0;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare("UPDATE kb_mounts SET book_scopes_json = ? WHERE mount_id = ?");
      for (const u of updates) {
        stmt.run(JSON.stringify(u.nextScopes), u.id);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    this.safeNotifyChanged();
    return updates.length;
  }

  async syncMount(mountId: string, bookKey?: string | null): Promise<KbMountStatus> {
    if (this.closing || this.closed) {
      return this.buildFallbackStatus(mountId, bookKey);
    }

    const inflight = this.syncingMounts.get(mountId);
    if (inflight) {
      await inflight;
      if (this.closing || this.closed) {
        return this.buildFallbackStatus(mountId, bookKey);
      }
      if (this.dirtyMounts.has(mountId) && this.mountExistsSafe(mountId)) {
        return this.syncMount(mountId, bookKey);
      }
      return this.listMounts(bookKey).find((m) => m.id === mountId) ?? this.buildFallbackStatus(mountId, bookKey);
    }

    const syncGen = this.getMountGeneration(mountId);
    const task = this.runSyncMountInternal(mountId, syncGen, bookKey).finally(() => {
      this.syncingMounts.delete(mountId);
    });
    this.syncingMounts.set(mountId, task);
    const result = await task;

    // If watch events arrived while this sync was in progress, run one follow-up reconciliation pass
    if (!this.closing && !this.closed && this.dirtyMounts.has(mountId) && this.mountExistsSafe(mountId)) {
      this.dirtyMounts.delete(mountId);
      return this.syncMount(mountId, bookKey);
    }
    return result;
  }

  async syncAll(bookKey?: string | null): Promise<KbOverview> {
    if (this.closing || this.closed) {
      return { mounts: [], totalDocs: 0, totalNotes: 0, totalLongWorks: 0, activeMountCount: 0 };
    }
    const records = this.loadAllMountRecords();
    for (const rec of records) {
      if (this.closing || this.closed) break;
      await this.syncMount(rec.id, bookKey);
    }
    return this.getOverview(bookKey);
  }

  private buildFallbackStatus(mountId: string, bookKey?: string | null, rec?: KbMountRecord): KbMountStatus {
    if (rec) {
      const cfg = toPublicMountConfig(rec);
      const ov = resolveBookScopeOverride(cfg, bookKey);
      return {
        ...cfg,
        effectiveEnabled: ov !== null ? ov : cfg.enabledByDefault,
        currentBookOverride: ov,
        docCount: 0,
        noteCount: 0,
        longWorkCount: 0,
        chunkCount: 0,
        syncing: false
      };
    }
    return {
      id: mountId,
      name: "",
      rootPath: "",
      enabledByDefault: false,
      bookScopes: {},
      createdAt: "",
      effectiveEnabled: false,
      currentBookOverride: null,
      docCount: 0,
      noteCount: 0,
      longWorkCount: 0,
      chunkCount: 0,
      syncing: false
    };
  }

  private async runSyncMountInternal(
    mountId: string,
    syncGen: number,
    bookKey?: string | null
  ): Promise<KbMountStatus> {
    const isAborted = (): boolean =>
      this.closing ||
      this.closed ||
      this.getMountGeneration(mountId) !== syncGen ||
      !this.mountExistsSafe(mountId);

    const rec = this.getMountRecord(mountId);
    if (!rec) {
      throw new Error(`找不到知识库挂载点: ${mountId}`);
    }

    const emitProgress = (ev: Omit<KbSyncProgressEvent, "mountId" | "mountName">) => {
      if (this.closing || this.closed) return;
      try {
        this.onSyncProgress?.({ mountId: rec.id, mountName: rec.name, ...ev });
      } catch {
        // ignore listener failure
      }
    };

    this.dirtyMounts.delete(mountId);

    try {
      emitProgress({
        phase: "scanning",
        processedFiles: 0,
        totalFiles: 0,
        message: "正在只读扫描文件夹…"
      });

      const scanRes = await scanKbFolderFilesAsync(rec.rootPath, {
        expectedIdentity: rec.rootIdentity || null,
        isAborted
      });
      if (isAborted()) {
        return this.buildFallbackStatus(mountId, bookKey, rec);
      }

      const existingMap = loadDocFingerprintsByMount(this.db, rec.id);
      const seenRelPaths = new Set<string>();
      const failedRelPaths = new Set<string>();
      const failedNotes: string[] = [];
      const totalFiles = scanRes.files.length;

      for (let i = 0; i < scanRes.files.length; i++) {
        if (isAborted()) break;
        const file = scanRes.files[i];
        seenRelPaths.add(file.relPath);
        const prev = existingMap.get(file.relPath);

        if (prev && prev.size === file.size && Math.abs(prev.mtimeMs - file.mtimeMs) < 0.001) {
          if ((i + 1) % 25 === 0) await yieldMainThread();
          continue;
        }

        emitProgress({
          phase: "indexing",
          processedFiles: i,
          totalFiles,
          currentFile: file.relPath
        });

        try {
          const safeRead = readKbFileSafelyBounded(
            rec.rootPath,
            rec.rootIdentity || null,
            file.relPath,
            MAX_REFERENCE_FILE_BYTES
          );
          if (isAborted()) break;
          const sha256 = computeBufferSha256(safeRead.buf);
          if (prev && prev.size === safeRead.size && prev.sha256 === sha256) {
            if (!isAborted()) {
              this.db
                .prepare("UPDATE kb_docs SET mtime_ms = ? WHERE doc_id = ?")
                .run(safeRead.mtimeMs, prev.docId);
            }
          } else {
            const parsed = await parseKbFile(
              { ...file, size: safeRead.size, mtimeMs: safeRead.mtimeMs },
              safeRead.buf
            );
            if (isAborted()) break;
            if (parsed) {
              upsertParsedKbDoc(this.db, rec.id, parsed);
            } else if (prev) {
              deleteKbDocsByIds(this.db, [prev.docId]);
            }
          }
        } catch (fileErr) {
          failedRelPaths.add(file.relPath);
          const reason = fileErr instanceof Error ? fileErr.message : String(fileErr);
          if (failedNotes.length < 3) {
            failedNotes.push(`${file.relPath}: ${reason}`);
          }
        }

        if ((i + 1) % 4 === 0 || file.size > 100_000) {
          await yieldMainThread();
        }
      }

      if (!isAborted()) {
        // Only prune docs confirmed absent and outside incomplete/errored subtrees
        const staleDocIds: string[] = [];
        if (!scanRes.truncatedByLimit) {
          for (const [relPath, fp] of existingMap.entries()) {
            if (seenRelPaths.has(relPath) || failedRelPaths.has(relPath)) continue;
            if (isRelPathUnderAnyDir(relPath, scanRes.incompleteDirs)) continue;
            try {
              lstatSync(resolve(rec.rootPath, ...relPath.split("/")));
              // File still exists (e.g. became empty/oversized/unsupported or symlink escaped): safe to prune
              staleDocIds.push(fp.docId);
            } catch (statErr) {
              const code = (statErr as NodeJS.ErrnoException)?.code;
              if (code === "ENOENT" || code === "ENOTDIR") {
                staleDocIds.push(fp.docId);
              }
            }
          }
        }

        if (staleDocIds.length > 0 && !isAborted()) {
          emitProgress({
            phase: "cleaning",
            processedFiles: totalFiles,
            totalFiles,
            message: `正在清理 ${staleDocIds.length} 份已移除文档索引…`
          });
          deleteKbDocsByIds(this.db, staleDocIds);
        }

        const errParts: string[] = [];
        if (scanRes.truncatedByLimit) {
          errParts.push(`文件数超过单库上限，仅索引前 ${totalFiles} 份`);
        }
        if (scanRes.skippedErrors.length > 0) {
          errParts.push(`${scanRes.skippedErrors.length} 处目录/文件扫描受限`);
        }
        if (failedRelPaths.size > 0) {
          errParts.push(
            `${failedRelPaths.size} 份文件解析失败（旧索引未更新）：${failedNotes.join("；")}`
          );
        }
        const finalError = errParts.length > 0 ? errParts.join("；").slice(0, 500) : null;

        if (!isAborted()) {
          this.db
            .prepare("UPDATE kb_mounts SET last_synced_at = ?, last_error = ? WHERE mount_id = ?")
            .run(new Date().toISOString(), finalError, rec.id);

          emitProgress({
            phase: "done",
            processedFiles: totalFiles,
            totalFiles,
            message: finalError
              ? `同步完成但存在提醒：${finalError}`
              : `同步完成（共 ${totalFiles} 份文档）`
          });
          this.safeNotifyChanged();
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isAborted()) {
        try {
          this.db
            .prepare("UPDATE kb_mounts SET last_error = ? WHERE mount_id = ?")
            .run(msg, rec.id);
        } catch {
          // ignore if closed concurrently
        }
        emitProgress({
          phase: "error",
          processedFiles: 0,
          totalFiles: 0,
          message: msg
        });
      }
    }

    if (this.closing || this.closed) {
      return this.buildFallbackStatus(mountId, bookKey, rec);
    }
    return this.listMounts(bookKey).find((m) => m.id === mountId) ?? this.buildFallbackStatus(mountId, bookKey, rec);
  }

  private ensureWatcherForMount(rec: KbMountRecord): void {
    if (this.closing || this.closed || this.watchers.has(rec.id)) return;
    try {
      const watcher = chokidar.watch(rec.rootPath, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: /(?:^|[\\/])(?:\.[^\\/]+|node_modules|__MACOSX)(?:[\\/]|$)/,
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 150 }
      });
      const scheduleSync = () => {
        if (this.closing || this.closed) return;
        // Mark dirty so events arriving during an active sync trigger a follow-up reconciliation pass
        this.dirtyMounts.add(rec.id);
        const existingTimer = this.watchTimers.get(rec.id);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          this.watchTimers.delete(rec.id);
          if (!this.closing && !this.closed && this.mountExistsSafe(rec.id)) {
            void this.syncMount(rec.id).catch(() => {});
          }
        }, 1200);
        this.watchTimers.set(rec.id, timer);
      };
      watcher.on("add", scheduleSync);
      watcher.on("change", scheduleSync);
      watcher.on("unlink", scheduleSync);
      watcher.on("error", () => {
        // Ignore watch errors on external folders (e.g. unmounted drives)
      });
      this.watchers.set(rec.id, watcher);
    } catch {
      // Ignore watch setup failure
    }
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
    const mounts = this.listMounts(options.bookKey);
    return queryKbTree(this.db, mounts, options);
  }

  search(query: string, options: KbSearchOptions = {}): KbSearchResult {
    const cleanQuery = String(query ?? "").trim();
    const mounts = this.listMounts(options.bookKey);
    const activeMounts = mounts.filter((m) => m.effectiveEnabled);
    // Never allow explicit mountId to bypass per-book effectiveEnabled scope
    const targetMounts = options.mountId
      ? activeMounts.filter((m) => m.id === options.mountId)
      : activeMounts;

    if (activeMounts.length === 0) {
      return {
        available: false,
        query: cleanQuery,
        hits: [],
        totalCount: 0,
        activeMountCount: 0,
        message: "当前未启用任何本地知识库文件夹，请在「设置中心 → 参考书架与知识库」挂载文件夹。"
      };
    }

    if (!cleanQuery) {
      return {
        available: true,
        query: "",
        hits: [],
        totalCount: 0,
        activeMountCount: activeMounts.length,
        message: "请输入检索关键词。"
      };
    }

    if (targetMounts.length === 0) {
      return {
        available: true,
        query: cleanQuery,
        hits: [],
        totalCount: 0,
        activeMountCount: activeMounts.length,
        message: "指定的知识库挂载在当前作品未启用或不存在。"
      };
    }

    const hits = queryKbFtsSearch(
      this.db,
      cleanQuery,
      targetMounts.map((m) => m.id),
      {
        folderPrefix: options.folderPrefix,
        docKind: options.docKind,
        limit: options.limit
      }
    );

    return {
      available: true,
      query: cleanQuery,
      hits,
      totalCount: hits.length,
      activeMountCount: activeMounts.length,
      message:
        hits.length > 0
          ? `共在 ${activeMounts.length} 个知识库中命中 ${hits.length} 条结果（技巧/卡片优先排序）。`
          : `在当前启用的知识库中未检索到与“${cleanQuery}”直接匹配的内容。`
    };
  }

  private resolveAllowedMountIds(options?: KbReadScopeOptions): Set<string> | undefined {
    if (!options) return undefined;
    if (!options.enforceBookScope && options.bookKey === undefined) return undefined;
    const mounts = this.listMounts(options.bookKey);
    return new Set(mounts.filter((m) => m.effectiveEnabled).map((m) => m.id));
  }

  readDoc(docId: string, options?: KbReadScopeOptions): KbReadDocResult {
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
