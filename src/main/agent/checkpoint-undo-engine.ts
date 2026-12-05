import { randomUUID } from "node:crypto";
import type { AssistantCheckpoint } from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import {
  invertUndoStepsForRollback,
  readGuardedExactEntry,
  reconcilePendingCheckpointsOnDisk,
  type UndoJournalPayload,
  type UndoJournalStep
} from "./undo-journal";

export { reconcilePendingCheckpointsOnDisk };

const normRelKey = (relPath: string): string => relPath.split(/[\\/]+/).filter(Boolean).join("/");

function collectCheckpointTouchedPaths(cp: AssistantCheckpoint): string[] {
  const paths = [normRelKey(cp.relPath)];
  if (cp.renamedFrom) paths.push(normRelKey(cp.renamedFrom));
  for (const rf of cp.relatedFiles ?? []) {
    paths.push(normRelKey(rf.relPath));
  }
  return paths;
}

/**
 * Collects all subsequent active checkpoints that share ANY primary, renamedFrom,
 * or relatedFiles path (transitively) with the target checkpoint.
 */
export function collectLaterActiveCheckpoints(
  checkpoints: readonly AssistantCheckpoint[],
  targetIdx: number
): AssistantCheckpoint[] {
  const target = checkpoints[targetIdx];
  if (!target) return [];
  const tracked = new Set<string>(collectCheckpointTouchedPaths(target));
  const later: AssistantCheckpoint[] = [];
  for (let i = targetIdx + 1; i < checkpoints.length; i++) {
    const cp = checkpoints[i];
    if (cp.undone) continue;
    const touched = collectCheckpointTouchedPaths(cp);
    if (touched.some((p) => tracked.has(p))) {
      later.push(cp);
      for (const p of touched) tracked.add(p);
    }
  }
  return later;
}

type AppliedRollbackOp =
  | { kind: "rename"; currentPath: string; originalPath: string; content: string; tempRenamePath?: string }
  | { kind: "restore"; relPath: string; prevExisted: boolean; prevContent: string };

/**
 * Preflight-validates every file & config restore across `toUndo` (including volume-aware
 * rename collision checks and schema validation), executes restores in reverse order,
 * rolls back automatically on any mid-chain disk error, and returns a `rollbackDisk` handle
 * so the caller can also revert disk if ledger persistence fails.
 */
export function executeCheckpointUndoChain(
  toUndo: readonly AssistantCheckpoint[],
  adapter: VaultBookAdapter,
  options: {
    allowManuscriptWrite?: boolean;
    onJournalReady?: (journal: UndoJournalPayload) => void;
    onBeforeRollback?: (rollbackJournal: UndoJournalPayload) => void;
  } = {}
): {
  renamedPairs: Array<{ from: string; to: string }>;
  touchedRelatedPaths: string[];
  rollbackDisk: () => boolean;
} {
  const allowManuscriptWrite = Boolean(options.allowManuscriptWrite);
  const virtual = new Map<string, { exists: boolean; content: string; simulated: boolean }>();
  const initialDiskState = new Map<string, { exists: boolean; content: string }>();
  const plannedSteps: UndoJournalStep[] = [];
  const plannedTempByChangeId = new Map<string, string>();

  const captureInitialDisk = (relPath: string): { exists: boolean; content: string } => {
    const key = normRelKey(relPath);
    const prev = initialDiskState.get(key);
    if (prev) return prev;
    const disk = readGuardedExactEntry(adapter.bookRoot, key);
    const snap = disk
      ? { exists: disk.exists, content: disk.content }
      : { exists: false, content: "" };
    initialDiskState.set(key, snap);
    return snap;
  };

  const getVirtual = (relPath: string): { exists: boolean; content: string; simulated: boolean } => {
    const key = normRelKey(relPath);
    const cached = virtual.get(key);
    if (cached) return cached;
    const disk = adapter.readCurrentFileForConflictCheck(key, { allowManuscriptWrite });
    const entry = { exists: disk.exists, content: disk.content ?? "", simulated: false };
    virtual.set(key, entry);
    captureInitialDisk(key);
    return entry;
  };

  // Phase 1: full preflight conflict, collision, schema validation & durable undo journal assembly
  for (const cp of toUndo) {
    const cur = getVirtual(cp.relPath);
    if (!cur.exists || cur.content !== cp.afterContent) {
      throw new SandboxError(
        "CHECKPOINT_CONFLICT",
        `文件 ${cp.relPath} 在 AI 修改后已被手动修改或删除，已中止撤回以保护后续手写内容`
      );
    }
    if (cp.opKind === "rename") {
      if (!cp.renamedFrom) {
        throw new SandboxError(
          "CHECKPOINT_CONFLICT",
          `重命名快照 ${cp.relPath} 缺少原路径信息，已中止撤回`
        );
      }
      adapter.validateSnapshotRestore(
        { relPath: cp.relPath, existedBefore: true, beforeContent: cp.beforeContent },
        { allowManuscriptWrite }
      );
      adapter.validateSnapshotRestore(
        { relPath: cp.renamedFrom, existedBefore: true, beforeContent: cp.beforeContent },
        { allowManuscriptWrite }
      );

      let isCaseOnly = false;
      const dstKey = normRelKey(cp.renamedFrom);
      captureInitialDisk(dstKey);
      const dstCached = virtual.get(dstKey);
      if (dstCached?.simulated) {
        if (dstCached.exists) {
          throw new SandboxError("CHECKPOINT_CONFLICT", `原路径 ${cp.renamedFrom} 已存在其他文件，已中止撤回`);
        }
      } else {
        const collisionCheck = adapter.checkRenameUndoCollision(cp.relPath, cp.renamedFrom, {
          allowManuscriptWrite
        });
        if (collisionCheck.collision) {
          throw new SandboxError("CHECKPOINT_CONFLICT", `原路径 ${cp.renamedFrom} 已存在其他文件，已中止撤回`);
        }
        isCaseOnly = collisionCheck.caseOnlySameFile;
      }

      for (const rf of cp.relatedFiles ?? []) {
        const rfDisk = getVirtual(rf.relPath);
        if (!rfDisk.exists || rfDisk.content !== rf.afterContent) {
          throw new SandboxError(
            "CHECKPOINT_CONFLICT",
            `关联文件 ${rf.relPath} 在重命名后已被手动修改或删除，已中止撤回`
          );
        }
        adapter.validateSnapshotRestore(
          { relPath: rf.relPath, existedBefore: rf.existedBefore, beforeContent: rf.beforeContent },
          { allowManuscriptWrite }
        );
        plannedSteps.push({
          kind: "restore",
          relPath: rf.relPath,
          beforeUndoExisted: rfDisk.exists,
          beforeUndoContent: rfDisk.content,
          targetExisted: rf.existedBefore,
          targetContent: rf.beforeContent
        });
      }

      const dirParts = normRelKey(cp.relPath).split("/").slice(0, -1);
      const isCaseVariant =
        normRelKey(cp.relPath).toLowerCase() === dstKey.toLowerCase() && normRelKey(cp.relPath) !== dstKey;
      const tempRenamePath =
        isCaseOnly || isCaseVariant
          ? [...dirParts, `.__ns_undo_case_${randomUUID()}.tmp`].join("/")
          : undefined;
      if (tempRenamePath) plannedTempByChangeId.set(cp.changeId, tempRenamePath);
      plannedSteps.push({
        kind: "rename",
        fromRel: cp.relPath,
        toRel: cp.renamedFrom,
        ...(tempRenamePath ? { tempRenamePath } : {}),
        content: cp.beforeContent
      });

      virtual.set(normRelKey(cp.relPath), { exists: false, content: "", simulated: true });
      virtual.set(dstKey, { exists: true, content: cp.beforeContent, simulated: true });
      for (const rf of cp.relatedFiles ?? []) {
        virtual.set(normRelKey(rf.relPath), {
          exists: rf.existedBefore,
          content: rf.beforeContent,
          simulated: true
        });
      }
    } else {
      adapter.validateSnapshotRestore(
        { relPath: cp.relPath, existedBefore: cp.existedBefore, beforeContent: cp.beforeContent },
        { allowManuscriptWrite }
      );
      plannedSteps.push({
        kind: "restore",
        relPath: cp.relPath,
        beforeUndoExisted: cur.exists,
        beforeUndoContent: cur.content,
        targetExisted: cp.existedBefore,
        targetContent: cp.beforeContent
      });
      virtual.set(normRelKey(cp.relPath), {
        exists: cp.existedBefore,
        content: cp.beforeContent,
        simulated: true
      });
    }
  }

  // Persist sealed durable undo journal BEFORE touching any file on disk
  options.onJournalReady?.({
    version: 1,
    mode: "undo",
    changeIds: toUndo.map((cp) => cp.changeId),
    allowManuscriptWrite,
    steps: plannedSteps
  });

  // Phase 2: execute disk mutations with reverse rollback log on partial failure
  const renamedPairs: Array<{ from: string; to: string }> = [];
  const touchedRelatedPaths: string[] = [];
  const applied: AppliedRollbackOp[] = [];

  const verifyPreUndoStateClean = (): boolean => {
    for (const [relPath, expected] of initialDiskState.entries()) {
      const cur = readGuardedExactEntry(adapter.bookRoot, relPath);
      if (!cur || cur.exists !== expected.exists || (expected.exists && cur.content !== expected.content)) {
        return false;
      }
    }
    for (const tempRel of plannedTempByChangeId.values()) {
      const tmp = readGuardedExactEntry(adapter.bookRoot, tempRel);
      if (!tmp || tmp.exists) return false;
    }
    return true;
  };

  let rollbackSealed = false;
  const sealRollbackIntent = (): boolean => {
    if (rollbackSealed || !options.onBeforeRollback) return true;
    try {
      options.onBeforeRollback({
        version: 1,
        mode: "rollback",
        changeIds: toUndo.map((cp) => cp.changeId),
        allowManuscriptWrite,
        steps: invertUndoStepsForRollback(plannedSteps)
      });
      rollbackSealed = true;
      return true;
    } catch {
      return false;
    }
  };

  const rollbackDisk = (): boolean => {
    if (!sealRollbackIntent()) {
      // Never reverse disk behind an older "undo" journal if rollback direction could not be persisted
      return false;
    }
    let allClean = true;
    for (const op of [...applied].reverse()) {
      try {
        if (op.kind === "rename") {
          adapter.restoreRenameSnapshot(
            {
              relPath: op.currentPath,
              renamedFrom: op.originalPath,
              beforeContent: op.content,
              ...(op.tempRenamePath ? { tempRenamePath: op.tempRenamePath } : {})
            },
            { allowManuscriptWrite }
          );
        } else {
          adapter.restoreSnapshot(
            { relPath: op.relPath, existedBefore: op.prevExisted, beforeContent: op.prevContent },
            { allowManuscriptWrite }
          );
        }
      } catch {
        allClean = false;
      }
    }
    return allClean && verifyPreUndoStateClean();
  };

  try {
    for (const cp of toUndo) {
      if (cp.opKind === "rename" && cp.renamedFrom) {
        for (const rf of cp.relatedFiles ?? []) {
          const prev = adapter.readCurrentFileForConflictCheck(rf.relPath, { allowManuscriptWrite });
          adapter.restoreSnapshot(
            { relPath: rf.relPath, existedBefore: rf.existedBefore, beforeContent: rf.beforeContent },
            { allowManuscriptWrite }
          );
          applied.push({
            kind: "restore",
            relPath: rf.relPath,
            prevExisted: prev.exists,
            prevContent: prev.content ?? ""
          });
          touchedRelatedPaths.push(rf.relPath);
        }
        const tempRenamePath = plannedTempByChangeId.get(cp.changeId);
        adapter.restoreRenameSnapshot(
          {
            relPath: cp.relPath,
            renamedFrom: cp.renamedFrom,
            beforeContent: cp.beforeContent,
            ...(tempRenamePath ? { tempRenamePath } : {})
          },
          { allowManuscriptWrite }
        );
        applied.push({
          kind: "rename",
          currentPath: cp.renamedFrom,
          originalPath: cp.relPath,
          content: cp.afterContent,
          ...(tempRenamePath ? { tempRenamePath } : {})
        });
        renamedPairs.push({ from: cp.relPath, to: cp.renamedFrom });
      } else {
        const prev = adapter.readCurrentFileForConflictCheck(cp.relPath, { allowManuscriptWrite });
        adapter.restoreSnapshot(
          { relPath: cp.relPath, existedBefore: cp.existedBefore, beforeContent: cp.beforeContent },
          { allowManuscriptWrite }
        );
        applied.push({
          kind: "restore",
          relPath: cp.relPath,
          prevExisted: prev.exists,
          prevContent: prev.content ?? ""
        });
      }
    }
  } catch (err) {
    const partialMutation = Boolean(
      err && typeof err === "object" && (err as { partialMutation?: unknown }).partialMutation === true
    );
    // Always persist rollback intent FIRST even on partialMutation so restart rolls back instead of finishing the failed undo
    const sealed = sealRollbackIntent();
    const rollbackClean = sealed && !partialMutation && rollbackDisk();
    if (err && typeof err === "object") {
      (err as { rollbackClean?: boolean }).rollbackClean = rollbackClean;
    }
    throw err;
  }

  return { renamedPairs, touchedRelatedPaths, rollbackDisk };
}
