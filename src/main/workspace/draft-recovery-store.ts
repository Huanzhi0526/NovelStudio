import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import type { DraftRecoveryEntry, WorkspaceRenamedPair } from "../../shared/types";
import { assertNoSymlinkInChain, isStrictlyInside } from "../book/book-sandbox-fs";

export interface DraftRecoveryStoreOptions {
  storageDir: string;
}

export interface SaveDraftInput {
  workspaceRoot: string;
  relPath: string;
  baseContentHash?: string;
  content: string;
}

function canonicalizeRoot(workspaceRoot: string): string {
  const abs = resolve(workspaceRoot);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function normalizeRootKey(canonicalRoot: string): string {
  return process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
}

function normalizeRelPath(relPath: string): string {
  const parts = String(relPath ?? "")
    .replace(/\0/g, "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new Error(`Invalid draft relPath: ${relPath}`);
  }
  return parts.join("/");
}

function writeAtomicJson(filePath: string, data: unknown): void {
  const abs = resolve(filePath);
  mkdirSync(resolve(abs, ".."), { recursive: true });
  const tmpPath = `${abs}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx"
    });
    renameSync(tmpPath, abs);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Persists unsaved editor drafts under `<userData>/draft-recovery/` using atomic JSON writes
 * indexed by canonical `(workspaceRoot, relPath)` pairs for crash recovery.
 */
export class DraftRecoveryStore {
  readonly storageDir: string;

  constructor(options: DraftRecoveryStoreOptions) {
    this.storageDir = resolve(options.storageDir);
  }

  private getDraftFilePath(workspaceRoot: string, relPath: string): {
    canonicalRoot: string;
    normalizedRel: string;
    filePath: string;
  } {
    const canonicalRoot = canonicalizeRoot(workspaceRoot);
    const normalizedRel = normalizeRelPath(relPath);
    const digest = createHash("sha256")
      .update(`${normalizeRootKey(canonicalRoot)}\0${normalizedRel}`, "utf8")
      .digest("hex");
    return {
      canonicalRoot,
      normalizedRel,
      filePath: join(this.storageDir, `${digest}.json`)
    };
  }

  saveDraft(input: SaveDraftInput): DraftRecoveryEntry {
    const { canonicalRoot, normalizedRel, filePath } = this.getDraftFilePath(
      input.workspaceRoot,
      input.relPath
    );
    const entry: DraftRecoveryEntry = {
      workspaceRoot: canonicalRoot,
      relPath: normalizedRel,
      ...(input.baseContentHash ? { baseContentHash: input.baseContentHash } : {}),
      content: input.content,
      updatedAt: new Date().toISOString()
    };
    writeAtomicJson(filePath, entry);
    return entry;
  }

  clearDraft(workspaceRoot: string, relPath: string): boolean {
    const { filePath } = this.getDraftFilePath(workspaceRoot, relPath);
    if (!existsSync(filePath)) return false;
    rmSync(filePath, { force: true });
    return true;
  }

  clearWorkspaceDrafts(workspaceRoot: string): number {
    const targetKey = normalizeRootKey(canonicalizeRoot(workspaceRoot));
    if (!existsSync(this.storageDir)) return 0;
    let removed = 0;
    for (const file of readdirSync(this.storageDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const fullPath = join(this.storageDir, file.name);
      const parsed = this.readEntrySafe(fullPath);
      if (!parsed) continue;
      if (normalizeRootKey(canonicalizeRoot(parsed.workspaceRoot)) === targetKey) {
        rmSync(fullPath, { force: true });
        removed += 1;
      }
    }
    return removed;
  }

  private pruneIfMatchesDisk(canonicalRoot: string, fullPath: string, entry: DraftRecoveryEntry): boolean {
    const diskPath = join(canonicalRoot, ...entry.relPath.split("/"));
    try {
      assertNoSymlinkInChain(canonicalRoot, diskPath);
      if (existsSync(diskPath) && !lstatSync(diskPath).isSymbolicLink() && statSync(diskPath).isFile()) {
        const realDiskPath = realpathSync(diskPath);
        if (isStrictlyInside(canonicalRoot, realDiskPath)) {
          const diskText = readFileSync(realDiskPath, "utf8");
          if (diskText === entry.content) {
            rmSync(fullPath, { force: true });
            return true;
          }
        }
      }
    } catch {
      // keep recoverable draft if disk read fails or path is unsafe
    }
    return false;
  }

  listForWorkspace(
    workspaceRoot: string,
    options?: { pruneMatchingDisk?: boolean; onlyRelPath?: string }
  ): DraftRecoveryEntry[] {
    if (!existsSync(this.storageDir)) return [];
    const pruneMatchingDisk = options?.pruneMatchingDisk ?? true;

    // When scoped to a single file (e.g. file popout), read ONLY its hashed draft record directly.
    if (options?.onlyRelPath) {
      const { canonicalRoot, normalizedRel, filePath } = this.getDraftFilePath(
        workspaceRoot,
        options.onlyRelPath
      );
      if (!existsSync(filePath)) return [];
      const entry = this.readEntrySafe(filePath);
      if (!entry) return [];
      if (
        normalizeRootKey(canonicalizeRoot(entry.workspaceRoot)) !== normalizeRootKey(canonicalRoot) ||
        normalizeRelPath(entry.relPath) !== normalizedRel
      ) {
        return [];
      }
      if (pruneMatchingDisk && this.pruneIfMatchesDisk(canonicalRoot, filePath, entry)) {
        return [];
      }
      return [entry];
    }

    const canonicalRoot = canonicalizeRoot(workspaceRoot);
    const targetKey = normalizeRootKey(canonicalRoot);
    const results: DraftRecoveryEntry[] = [];

    for (const file of readdirSync(this.storageDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const fullPath = join(this.storageDir, file.name);
      const entry = this.readEntrySafe(fullPath);
      if (!entry) continue;
      if (normalizeRootKey(canonicalizeRoot(entry.workspaceRoot)) !== targetKey) continue;
      if (pruneMatchingDisk && this.pruneIfMatchesDisk(canonicalRoot, fullPath, entry)) {
        continue;
      }
      results.push(entry);
    }

    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  }

  /**
   * Migrates legacy v0.5 vault-scoped crash-recovery drafts for a single book
   * (`vaultRoot` + `<bookFolder>/<relPath>`) into `bookRoot`-scoped records.
   * Persists each rebased draft durably BEFORE removing the legacy vault record.
   */
  migrateVaultBookDraftsToBookRoot(
    vaultRoot: string,
    bookFolderName: string,
    bookRoot: string
  ): number {
    if (!existsSync(this.storageDir) || !bookFolderName.trim()) return 0;
    const prefix = `${bookFolderName.replace(/\\/g, "/")}/`;
    const legacyDrafts = this.listForWorkspace(vaultRoot, { pruneMatchingDisk: false });
    if (legacyDrafts.length === 0) return 0;

    const existingBookDrafts = new Map(
      this.listForWorkspace(bookRoot, { pruneMatchingDisk: false }).map((d) => [d.relPath, d])
    );

    let migrated = 0;
    for (const draft of legacyDrafts) {
      if (!draft.relPath.startsWith(prefix)) continue;
      const bookRelPath = draft.relPath.slice(prefix.length);
      if (!bookRelPath) continue;

      const existingTarget = existingBookDrafts.get(bookRelPath);
      if (existingTarget && existingTarget.updatedAt >= draft.updatedAt) {
        continue;
      }

      try {
        const { filePath: newPath } = this.getDraftFilePath(bookRoot, bookRelPath);
        writeAtomicJson(newPath, {
          workspaceRoot: canonicalizeRoot(bookRoot),
          relPath: normalizeRelPath(bookRelPath),
          ...(draft.baseContentHash ? { baseContentHash: draft.baseContentHash } : {}),
          content: draft.content,
          updatedAt: draft.updatedAt
        } satisfies DraftRecoveryEntry);
        if (existsSync(newPath)) {
          this.clearDraft(vaultRoot, draft.relPath);
          migrated += 1;
        }
      } catch {
        // Keep legacy draft untouched if rebase fails
      }
    }
    return migrated;
  }

  migrateRelPaths(workspaceRoot: string, pairs: readonly WorkspaceRenamedPair[]): number {
    if (pairs.length === 0 || !existsSync(this.storageDir)) return 0;
    const existing = this.listForWorkspace(workspaceRoot, { pruneMatchingDisk: false });
    const normalizedPairs = pairs
      .map((p) => ({
        from: normalizeRelPath(p.from),
        to: normalizeRelPath(p.to)
      }))
      .filter((p) => p.from !== p.to)
      .sort((a, b) => b.from.length - a.from.length);

    if (normalizedPairs.length === 0) return 0;

    const toClear: string[] = [];
    const toWrite: Array<{
      relPath: string;
      baseContentHash?: string;
      content: string;
    }> = [];

    for (const entry of existing) {
      let nextRel = entry.relPath;
      for (const pair of normalizedPairs) {
        if (entry.relPath === pair.from) {
          nextRel = pair.to;
          break;
        }
        if (entry.relPath.startsWith(`${pair.from}/`)) {
          nextRel = `${pair.to}${entry.relPath.slice(pair.from.length)}`;
          break;
        }
      }
      if (nextRel !== entry.relPath) {
        toClear.push(entry.relPath);
        toWrite.push({
          relPath: nextRel,
          baseContentHash: entry.baseContentHash,
          content: entry.content
        });
      }
    }

    if (toWrite.length === 0) return 0;

    // Crash-safe atomic migration: write staged tmp files first, rename into targets,
    // and only remove obsolete old files that are NOT among the new target paths.
    const staged: Array<{ tmpPath: string; targetPath: string }> = [];
    const targetPaths = new Set<string>();
    const nowIso = new Date().toISOString();
    mkdirSync(this.storageDir, { recursive: true });
    try {
      for (const item of toWrite) {
        const { canonicalRoot, normalizedRel, filePath } = this.getDraftFilePath(
          workspaceRoot,
          item.relPath
        );
        const entry: DraftRecoveryEntry = {
          workspaceRoot: canonicalRoot,
          relPath: normalizedRel,
          ...(item.baseContentHash ? { baseContentHash: item.baseContentHash } : {}),
          content: item.content,
          updatedAt: nowIso
        };
        const tmpPath = `${filePath}.${randomUUID()}.tmp`;
        writeFileSync(tmpPath, `${JSON.stringify(entry, null, 2)}\n`, {
          encoding: "utf8",
          flag: "wx"
        });
        staged.push({ tmpPath, targetPath: filePath });
        targetPaths.add(filePath);
      }

      for (const s of staged) {
        renameSync(s.tmpPath, s.targetPath);
      }
    } catch (err) {
      for (const s of staged) {
        try {
          rmSync(s.tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      throw err;
    }

    for (const oldRel of toClear) {
      const { filePath } = this.getDraftFilePath(workspaceRoot, oldRel);
      if (!targetPaths.has(filePath) && existsSync(filePath)) {
        rmSync(filePath, { force: true });
      }
    }

    return toWrite.length;
  }

  private readEntrySafe(filePath: string): DraftRecoveryEntry | null {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<DraftRecoveryEntry>;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.workspaceRoot !== "string" ||
        typeof parsed.relPath !== "string" ||
        typeof parsed.content !== "string" ||
        typeof parsed.updatedAt !== "string"
      ) {
        return null;
      }
      return {
        workspaceRoot: parsed.workspaceRoot,
        relPath: normalizeRelPath(parsed.relPath),
        ...(typeof parsed.baseContentHash === "string" ? { baseContentHash: parsed.baseContentHash } : {}),
        content: parsed.content,
        updatedAt: parsed.updatedAt
      };
    } catch {
      return null;
    }
  }
}
