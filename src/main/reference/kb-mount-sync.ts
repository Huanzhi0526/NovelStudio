import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { KbMountStatus, KbSyncProgressEvent } from "../../shared/types";
import { computeBufferSha256, parseKbFile, type ParsedKbDocument } from "./kb-file-parsers";
import { computeDirIdentity, readKbFileSafelyBounded, resolveMountRootReadOnly } from "./kb-fs-guard";
import { scanKbFolderFilesAsync } from "./kb-folder-scanner";
import { applyBookScopeOverride, canonicalKbBookKey } from "./kb-scope-utils";
import {
  getMountRecordFromDb,
  type KbMountRecord,
  loadDocFingerprintsByMount
} from "./kb-sqlite-schema";
import { deleteKbDocsByIds, upsertParsedKbDocsBatch } from "./kb-sqlite-write";
import { MAX_REFERENCE_FILE_BYTES } from "./txt-epub-importer";

export function upsertMountRecordInDb(
  db: DatabaseSync,
  input: { rootPath: string; name?: string; enabledByDefault?: boolean },
  enableForBookKey?: string | null
): KbMountRecord {
  const realRoot = resolveMountRootReadOnly(input.rootPath);
  const rootIdentity = computeDirIdentity(realRoot);
  const name = input.name?.trim() || basename(realRoot) || "本地知识库";
  const enabledByDefault = input.enabledByDefault === true;
  const enableForBookCanon = enableForBookKey
    ? canonicalKbBookKey(enableForBookKey)
    : "__global__";

  const existing = db
    .prepare("SELECT mount_id FROM kb_mounts WHERE root_path = ?")
    .get(realRoot) as { mount_id: string } | undefined;

  if (existing) {
    const prevRec = getMountRecordFromDb(db, existing.mount_id);
    const nextName = input.name?.trim() ? name : prevRec?.name ?? name;
    if (enableForBookCanon !== "__global__" && prevRec) {
      const nextScopes = applyBookScopeOverride(prevRec.bookScopes, enableForBookKey, true);
      db.prepare("UPDATE kb_mounts SET name = ?, root_identity = ?, book_scopes_json = ? WHERE mount_id = ?").run(
        nextName,
        rootIdentity,
        JSON.stringify(nextScopes),
        existing.mount_id
      );
    } else {
      db.prepare("UPDATE kb_mounts SET name = ?, root_identity = ? WHERE mount_id = ?").run(
        nextName,
        rootIdentity,
        existing.mount_id
      );
    }
    return getMountRecordFromDb(db, existing.mount_id)!;
  }

  const mountId = `kbm_${randomUUID().slice(0, 12)}`;
  const initialScopes: Record<string, boolean> =
    enableForBookCanon !== "__global__" ? { [enableForBookCanon]: true } : {};
  db.prepare(
    `INSERT INTO kb_mounts(mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?)`
  ).run(
    mountId,
    name,
    realRoot,
    rootIdentity,
    enabledByDefault ? 1 : 0,
    JSON.stringify(initialScopes),
    new Date().toISOString()
  );
  return getMountRecordFromDb(db, mountId)!;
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

export interface MountSyncContext {
  db: DatabaseSync;
  mountId: string;
  bookKey?: string | null;
  isAborted: () => boolean;
  isClosingOrClosed: () => boolean;
  getMountRecord: (mountId: string) => KbMountRecord | null;
  clearDirty: (mountId: string) => void;
  emitProgress: (rec: KbMountRecord, ev: Omit<KbSyncProgressEvent, "mountId" | "mountName">) => void;
  safeNotifyChanged: () => void;
  resolveStatus: (mountId: string, bookKey: string | null | undefined, rec: KbMountRecord) => KbMountStatus;
}

export async function runMountSync(ctx: MountSyncContext): Promise<KbMountStatus> {
  const { db, mountId, bookKey, isAborted } = ctx;
  const rec = ctx.getMountRecord(mountId);
  if (!rec) {
    throw new Error(`找不到知识库挂载点: ${mountId}`);
  }

  ctx.clearDirty(mountId);

  try {
    ctx.emitProgress(rec, {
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
      return ctx.resolveStatus(mountId, bookKey, rec);
    }

    const existingMap = loadDocFingerprintsByMount(db, rec.id);
    const seenRelPaths = new Set<string>();
    const failedRelPaths = new Set<string>();
    const failedNotes: string[] = [];
    const totalFiles = scanRes.files.length;
    const pendingUpserts: ParsedKbDocument[] = [];
    const pendingDeletes: string[] = [];

    const flushPendingMutations = () => {
      if (isAborted()) {
        pendingUpserts.length = 0;
        pendingDeletes.length = 0;
        return;
      }
      if (pendingUpserts.length > 0) {
        upsertParsedKbDocsBatch(db, rec.id, pendingUpserts);
        pendingUpserts.length = 0;
      }
      if (pendingDeletes.length > 0) {
        deleteKbDocsByIds(db, pendingDeletes);
        pendingDeletes.length = 0;
      }
    };

    for (let i = 0; i < scanRes.files.length; i++) {
      if (isAborted()) break;
      const file = scanRes.files[i];
      seenRelPaths.add(file.relPath);
      const prev = existingMap.get(file.relPath);

      if (prev && prev.size === file.size && Math.abs(prev.mtimeMs - file.mtimeMs) < 0.001) {
        if ((i + 1) % 25 === 0) await yieldMainThread();
        continue;
      }

      ctx.emitProgress(rec, {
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
            db.prepare("UPDATE kb_docs SET mtime_ms = ? WHERE doc_id = ?").run(safeRead.mtimeMs, prev.docId);
          }
        } else {
          const parsed = await parseKbFile(
            { ...file, size: safeRead.size, mtimeMs: safeRead.mtimeMs },
            safeRead.buf
          );
          if (isAborted()) break;
          if (parsed) {
            pendingUpserts.push(parsed);
          } else if (prev) {
            pendingDeletes.push(prev.docId);
          }
        }
      } catch (fileErr) {
        failedRelPaths.add(file.relPath);
        const reason = fileErr instanceof Error ? fileErr.message : String(fileErr);
        if (failedNotes.length < 3) {
          failedNotes.push(`${file.relPath}: ${reason}`);
        }
      }

      if (pendingUpserts.length >= 16 || pendingDeletes.length >= 32) {
        flushPendingMutations();
      }
      if ((i + 1) % 4 === 0 || file.size > 100_000) {
        await yieldMainThread();
      }
    }
    flushPendingMutations();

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
        ctx.emitProgress(rec, {
          phase: "cleaning",
          processedFiles: totalFiles,
          totalFiles,
          message: `正在清理 ${staleDocIds.length} 份已移除文档索引…`
        });
        deleteKbDocsByIds(db, staleDocIds);
      }

      const errParts: string[] = [];
      if (scanRes.truncatedByLimit) {
        errParts.push(`文件数超过单库上限，仅索引前 ${totalFiles} 份`);
      }
      if (scanRes.skippedErrors.length > 0) {
        errParts.push(`${scanRes.skippedErrors.length} 处目录/文件扫描受限`);
      }
      if (failedRelPaths.size > 0) {
        errParts.push(`${failedRelPaths.size} 份文件解析失败（旧索引未更新）：${failedNotes.join("；")}`);
      }
      const finalError = errParts.length > 0 ? errParts.join("；").slice(0, 500) : null;

      if (!isAborted()) {
        db.prepare("UPDATE kb_mounts SET last_synced_at = ?, last_error = ? WHERE mount_id = ?").run(
          new Date().toISOString(),
          finalError,
          rec.id
        );

        ctx.emitProgress(rec, {
          phase: "done",
          processedFiles: totalFiles,
          totalFiles,
          message: finalError ? `同步完成但存在提醒：${finalError}` : `同步完成（共 ${totalFiles} 份文档）`
        });
        ctx.safeNotifyChanged();
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isAborted()) {
      try {
        db.prepare("UPDATE kb_mounts SET last_error = ? WHERE mount_id = ?").run(msg, rec.id);
      } catch {
        // ignore if closed concurrently
      }
      ctx.emitProgress(rec, {
        phase: "error",
        processedFiles: 0,
        totalFiles: 0,
        message: msg
      });
    }
  }

  return ctx.resolveStatus(mountId, bookKey, rec);
}
