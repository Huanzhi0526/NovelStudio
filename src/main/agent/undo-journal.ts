import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import type { AssistantCheckpoint } from "../../shared/types";
import { atomicWriteInsideRoot, isStrictlyInside } from "../book/book-sandbox-fs";
import {
  assertDirChainUnredirected,
  assertPinnedBookRootUnredirected,
  guardedUnlinkFile,
  renameNoReplaceSameDir
} from "../book/vault-rename-plan";
import { normalizePathKey } from "../utils/path-utils";
import { computeIntegrityMac, verifyIntegrityMac } from "./integrity-seal";

export type UndoJournalStep =
  | { kind: "restore"; relPath: string; beforeUndoExisted: boolean; beforeUndoContent: string; targetExisted: boolean; targetContent: string }
  | { kind: "rename"; fromRel: string; toRel: string; tempRenamePath?: string; content: string };

export interface UndoJournalPayload {
  version: 1;
  mode?: "undo" | "rollback";
  changeIds: string[];
  allowManuscriptWrite: boolean;
  steps: UndoJournalStep[];
}

export function invertUndoStepsForRollback(steps: readonly UndoJournalStep[]): UndoJournalStep[] {
  return [...steps].reverse().map((step) =>
    step.kind === "rename"
      ? {
          kind: "rename",
          fromRel: step.toRel,
          toRel: step.fromRel,
          ...(step.tempRenamePath ? { tempRenamePath: step.tempRenamePath } : {}),
          content: step.content
        }
      : {
          kind: "restore",
          relPath: step.relPath,
          beforeUndoExisted: step.targetExisted,
          beforeUndoContent: step.targetContent,
          targetExisted: step.beforeUndoExisted,
          targetContent: step.beforeUndoContent
        }
  );
}

interface GuardedTarget { relNorm: string; dirParts: string[]; leaf: string; parentDir: string; parentStat: Stats; absPath: string }
type VEntry = { exists: boolean; content: string };
const normRel = (relPath: string): string => relPath.split(/[\\/]+/).filter(Boolean).join("/");
const undoJournalMacDomain = (bookRoot: string | null | undefined): string =>
  `assistant-undo-journal:v1:${bookRoot ? normalizePathKey(bookRoot) : "_global"}`;

export function writeSealedUndoJournal(
  journalPath: string,
  payload: UndoJournalPayload,
  bookRoot: string | null | undefined,
  integrityKey: Buffer
): void {
  mkdirSync(dirname(journalPath), { recursive: true });
  const hmac = computeIntegrityMac(integrityKey, undoJournalMacDomain(bookRoot), payload);
  const tmp = `${journalPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ ...payload, hmac }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, journalPath);
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

export function clearSealedUndoJournal(journalPath: string): void {
  if (existsSync(journalPath) && !lstatSync(journalPath).isSymbolicLink()) rmSync(journalPath, { force: true });
}

function verifyPinnedRoot(bookRoot: string | null | undefined): string | null {
  if (!bookRoot) return null;
  try { return assertPinnedBookRootUnredirected(bookRoot); } catch { return null; }
}

function resolveGuardedTarget(realRoot: string, relPath: string): GuardedTarget | null {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) return null;
  const dirParts = parts.slice(0, -1);
  const leaf = parts[parts.length - 1];
  try {
    assertDirChainUnredirected(realRoot, dirParts);
    const parentDir = dirParts.length > 0 ? join(realRoot, ...dirParts) : realRoot;
    const parentStat = lstatSync(parentDir);
    const absPath = join(parentDir, leaf);
    if (!isStrictlyInside(realRoot, absPath)) return null;
    return { relNorm: parts.join("/"), dirParts, leaf, parentDir, parentStat, absPath };
  } catch { return null; }
}

export function readGuardedExactEntry(realRoot: string, relPath: string): { target: GuardedTarget; exists: boolean; content: string; stat: Stats | null } | null {
  const target = resolveGuardedTarget(realRoot, relPath);
  if (!target) return null;
  try {
    if (!readdirSync(target.parentDir).includes(target.leaf)) return { target, exists: false, content: "", stat: null };
    const lst = lstatSync(target.absPath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const real = realpathSync(target.absPath);
    if (!isStrictlyInside(realRoot, real)) return null;
    return { target, exists: true, content: readFileSync(real, "utf8"), stat: lst };
  } catch { return null; }
}

function guardedRemoveIfPresent(realRoot: string, relPath: string): void {
  const entry = readGuardedExactEntry(realRoot, relPath);
  if (!entry) throw new Error(`路径重定向或不可读: ${relPath}`);
  if (entry.exists && entry.stat) {
    guardedUnlinkFile(realRoot, entry.target.dirParts, entry.target.parentStat, entry.target.absPath, entry.stat);
  }
}

function computeFinalExpected(steps: readonly UndoJournalStep[]): Map<string, VEntry> {
  const expected = new Map<string, VEntry>();
  for (const step of steps) {
    if (step.kind === "restore") {
      expected.set(normRel(step.relPath), { exists: step.targetExisted, content: step.targetContent });
    } else {
      expected.set(normRel(step.fromRel), { exists: false, content: "" });
      expected.set(normRel(step.toRel), { exists: true, content: step.content });
    }
  }
  return expected;
}

type RenameResumeMode = "normal" | "from-temp" | "unlink-from" | "unlink-from-and-from-temp" | "unlink-temp";

const isSameInode = (a: Stats | null, b: Stats | null): boolean =>
  Boolean(a && b) && a!.dev === b!.dev && a!.ino !== 0 && a!.ino === b!.ino;

function simulateResumeFrom(
  realRoot: string,
  steps: readonly UndoJournalStep[],
  finalExpected: ReadonlyMap<string, VEntry>,
  startIdx: number
): { ok: true; firstStepMode?: RenameResumeMode } | { ok: false } {
  const vDisk = new Map<string, VEntry>();
  const readVirtual = (relPath: string): VEntry | null => {
    const key = normRel(relPath);
    const cached = vDisk.get(key);
    if (cached) return cached;
    const disk = readGuardedExactEntry(realRoot, key);
    if (!disk) return null;
    const entry: VEntry = { exists: disk.exists, content: disk.content };
    vDisk.set(key, entry);
    return entry;
  };

  let firstStepMode: RenameResumeMode | undefined;
  let consumedTempPath: string | null = null;
  for (let i = startIdx; i < steps.length; i++) {
    const step = steps[i];
    if (step.kind === "restore") {
      const cur = readVirtual(step.relPath);
      if (!cur) return { ok: false };
      const matchesBefore = step.beforeUndoExisted
        ? cur.exists && cur.content === step.beforeUndoContent
        : !cur.exists;
      if (!matchesBefore) return { ok: false };
      vDisk.set(normRel(step.relPath), { exists: step.targetExisted, content: step.targetContent });
    } else {
      const fromKey = normRel(step.fromRel);
      const toKey = normRel(step.toRel);
      if (i === startIdx && step.tempRenamePath) {
        const tempDisk = readGuardedExactEntry(realRoot, step.tempRenamePath);
        const fromDisk = readGuardedExactEntry(realRoot, fromKey);
        const toDisk = readGuardedExactEntry(realRoot, toKey);
        if (!tempDisk || !fromDisk || !toDisk) return { ok: false };
        if (tempDisk.exists) {
          if (!fromDisk.exists && !toDisk.exists && tempDisk.content === step.content) {
            firstStepMode = "from-temp";
          } else if (fromDisk.exists && !toDisk.exists && isSameInode(fromDisk.stat, tempDisk.stat) && tempDisk.content === step.content) {
            firstStepMode = "unlink-from-and-from-temp";
          } else if (!fromDisk.exists && toDisk.exists && isSameInode(tempDisk.stat, toDisk.stat) && toDisk.content === step.content) {
            firstStepMode = "unlink-temp";
          } else {
            return { ok: false };
          }
          consumedTempPath = normRel(step.tempRenamePath);
          vDisk.set(fromKey, { exists: false, content: "" });
          vDisk.set(toKey, { exists: true, content: step.content });
          continue;
        }
      }
      if (i === startIdx) {
        const fromDisk = readGuardedExactEntry(realRoot, fromKey);
        const toDisk = readGuardedExactEntry(realRoot, toKey);
        if (!fromDisk || !toDisk) return { ok: false };
        if (fromDisk.exists && toDisk.exists && fromKey !== toKey) {
          if (!isSameInode(fromDisk.stat, toDisk.stat) || toDisk.content !== step.content) return { ok: false };
          firstStepMode = "unlink-from";
          vDisk.set(fromKey, { exists: false, content: "" });
          vDisk.set(toKey, { exists: true, content: step.content });
          continue;
        }
      }
      const curFrom = readVirtual(fromKey);
      const curTo = readVirtual(toKey);
      if (!curFrom || !curTo) return { ok: false };
      if (!curFrom.exists || curFrom.content !== step.content || curTo.exists) return { ok: false };
      if (i === startIdx) firstStepMode = "normal";
      vDisk.set(fromKey, { exists: false, content: "" });
      vDisk.set(toKey, { exists: true, content: step.content });
    }
  }

  // Never treat recovery as complete while any unconsumed case-only temp link remains on disk
  for (const step of steps) {
    if (step.kind === "rename" && step.tempRenamePath && normRel(step.tempRenamePath) !== consumedTempPath) {
      const tmp = readGuardedExactEntry(realRoot, step.tempRenamePath);
      if (!tmp || tmp.exists) return { ok: false };
    }
  }
  for (const [key, exp] of finalExpected.entries()) {
    const cur = readVirtual(key);
    if (!cur || cur.exists !== exp.exists || (exp.exists && cur.content !== exp.content)) return { ok: false };
  }
  return { ok: true, firstStepMode };
}

/**
 * Recovers an interrupted `undoCheckpoint` crash on startup from the HMAC-sealed undo journal.
 * Validates multi-step dependent chains via simulated intermediate states before mutating disk,
 * uses guarded directory-chain syscalls, and NEVER deletes the journal before the caller commits
 * `checkpoints.json` durably (`clearJournal` signals when the caller may clear it).
 */
export function recoverInterruptedUndoJournal(params: {
  journalPath: string;
  bookRoot: string | null | undefined;
  integrityKey: Buffer;
  checkpoints: AssistantCheckpoint[];
}): { recoveredIds: string[]; changed: boolean; clearJournal: boolean } {
  const { journalPath, bookRoot, integrityKey, checkpoints } = params;
  if (!existsSync(journalPath)) return { recoveredIds: [], changed: false, clearJournal: false };
  try {
    const lst = lstatSync(journalPath);
    if (lst.isSymbolicLink() || !lst.isFile()) return { recoveredIds: [], changed: false, clearJournal: false };
    const parsed = JSON.parse(readFileSync(journalPath, "utf8")) as Partial<UndoJournalPayload> & { hmac?: unknown };
    const payload: UndoJournalPayload = {
      version: 1,
      ...(parsed.mode === "undo" || parsed.mode === "rollback" ? { mode: parsed.mode } : {}),
      changeIds: Array.isArray(parsed.changeIds) ? parsed.changeIds.filter((x): x is string => typeof x === "string") : [],
      allowManuscriptWrite: Boolean(parsed.allowManuscriptWrite),
      steps: Array.isArray(parsed.steps) ? (parsed.steps as UndoJournalStep[]) : []
    };
    const valid =
      parsed.version === 1 &&
      verifyIntegrityMac(integrityKey, undoJournalMacDomain(bookRoot), payload, parsed.hmac);
    if (!valid) return { recoveredIds: [], changed: false, clearJournal: true };
    const realRoot = verifyPinnedRoot(bookRoot);
    if (!realRoot || payload.changeIds.length === 0) return { recoveredIds: [], changed: false, clearJournal: false };

    const finalExpected = computeFinalExpected(payload.steps);
    let resumeIdx = -1;
    let firstMode: RenameResumeMode | undefined;
    for (let k = payload.steps.length; k >= 0; k--) {
      const sim = simulateResumeFrom(realRoot, payload.steps, finalExpected, k);
      if (sim.ok) { resumeIdx = k; firstMode = sim.firstStepMode; break; }
    }
    if (resumeIdx < 0) return { recoveredIds: [], changed: false, clearJournal: false };

    for (let i = resumeIdx; i < payload.steps.length; i++) {
      const step = payload.steps[i];
      if (step.kind === "rename") {
        const fromInfo = readGuardedExactEntry(realRoot, step.fromRel);
        const toInfo = readGuardedExactEntry(realRoot, step.toRel);
        if (!fromInfo || !toInfo) return { recoveredIds: [], changed: false, clearJournal: false };
        const { dirParts, parentStat } = fromInfo.target;
        if (i === resumeIdx && firstMode === "from-temp" && step.tempRenamePath) {
          const tempInfo = readGuardedExactEntry(realRoot, step.tempRenamePath);
          if (!tempInfo?.exists || !tempInfo.stat) return { recoveredIds: [], changed: false, clearJournal: false };
          renameNoReplaceSameDir(tempInfo.target.absPath, toInfo.target.absPath, undefined, (cur) =>
            assertDirChainUnredirected(realRoot, dirParts, parentStat, cur, tempInfo.stat!)
          );
        } else if (i === resumeIdx && firstMode === "unlink-from-and-from-temp" && step.tempRenamePath) {
          const tempInfo = readGuardedExactEntry(realRoot, step.tempRenamePath);
          if (!fromInfo.exists || !fromInfo.stat || !tempInfo?.exists || !tempInfo.stat) {
            return { recoveredIds: [], changed: false, clearJournal: false };
          }
          guardedUnlinkFile(realRoot, dirParts, parentStat, fromInfo.target.absPath, fromInfo.stat);
          renameNoReplaceSameDir(tempInfo.target.absPath, toInfo.target.absPath, undefined, (cur) =>
            assertDirChainUnredirected(realRoot, dirParts, parentStat, cur, tempInfo.stat!)
          );
        } else if (i === resumeIdx && firstMode === "unlink-temp" && step.tempRenamePath) {
          const tempInfo = readGuardedExactEntry(realRoot, step.tempRenamePath);
          if (!tempInfo?.exists || !tempInfo.stat) return { recoveredIds: [], changed: false, clearJournal: false };
          guardedUnlinkFile(realRoot, dirParts, parentStat, tempInfo.target.absPath, tempInfo.stat);
        } else if (i === resumeIdx && firstMode === "unlink-from") {
          if (!fromInfo.exists || !fromInfo.stat) return { recoveredIds: [], changed: false, clearJournal: false };
          guardedUnlinkFile(realRoot, dirParts, parentStat, fromInfo.target.absPath, fromInfo.stat);
        } else {
          if (!fromInfo.exists || !fromInfo.stat) return { recoveredIds: [], changed: false, clearJournal: false };
          const tempTarget = step.tempRenamePath ? resolveGuardedTarget(realRoot, step.tempRenamePath) : null;
          renameNoReplaceSameDir(fromInfo.target.absPath, toInfo.target.absPath, tempTarget?.absPath, (cur) =>
            assertDirChainUnredirected(realRoot, dirParts, parentStat, cur, fromInfo.stat!)
          );
        }
      } else {
        const cur = resolveGuardedTarget(realRoot, step.relPath);
        if (!cur) return { recoveredIds: [], changed: false, clearJournal: false };
        if (step.targetExisted) atomicWriteInsideRoot(realRoot, cur.absPath, step.targetContent);
        else guardedRemoveIfPresent(realRoot, step.relPath);
      }
    }

    if (payload.mode === "rollback") {
      return { recoveredIds: [], changed: false, clearJournal: true };
    }
    const recoveredSet = new Set(payload.changeIds);
    let changed = false;
    for (const cp of checkpoints) {
      if (recoveredSet.has(cp.changeId) && !cp.undone) { cp.undone = true; changed = true; }
    }
    return { recoveredIds: payload.changeIds, changed, clearJournal: true };
  } catch { return { recoveredIds: [], changed: false, clearJournal: false }; }
}

export function reconcilePendingCheckpointsOnDisk(
  checkpoints: AssistantCheckpoint[],
  bookRoot: string | null | undefined
): { items: AssistantCheckpoint[]; changed: boolean } {
  if (!checkpoints.some((c) => c.pending)) return { items: checkpoints, changed: false };
  const realRoot = verifyPinnedRoot(bookRoot);
  let changed = false;
  const out: AssistantCheckpoint[] = [];
  for (const cp of checkpoints) {
    if (!cp.pending || !realRoot) { out.push(cp); continue; }
    const targetInfo = readGuardedExactEntry(realRoot, cp.relPath);
    if (!targetInfo) { out.push(cp); continue; }
    if (cp.opKind === "rename" && cp.renamedFrom) {
      const oldInfo = readGuardedExactEntry(realRoot, cp.renamedFrom);
      const tempInfo = cp.tempRenamePath ? readGuardedExactEntry(realRoot, cp.tempRenamePath) : null;
      const related = cp.relatedFiles ?? [];
      if (!oldInfo || (cp.tempRenamePath && !tempInfo)) { out.push(cp); continue; }
      const dirParts = targetInfo.target.dirParts;
      const parentStat = targetInfo.target.parentStat;

      if (tempInfo?.exists && tempInfo.stat) {
        try {
          if (!oldInfo.exists && !targetInfo.exists) {
            renameNoReplaceSameDir(tempInfo.target.absPath, oldInfo.target.absPath, undefined, (cur) =>
              assertDirChainUnredirected(realRoot, dirParts, parentStat, cur, tempInfo.stat!)
            );
          } else if (oldInfo.exists && !targetInfo.exists && isSameInode(oldInfo.stat, tempInfo.stat)) {
            guardedUnlinkFile(realRoot, dirParts, parentStat, tempInfo.target.absPath, tempInfo.stat);
          } else if (!oldInfo.exists && targetInfo.exists && isSameInode(tempInfo.stat, targetInfo.stat)) {
            guardedUnlinkFile(realRoot, dirParts, parentStat, tempInfo.target.absPath, tempInfo.stat);
          } else {
            out.push(cp);
            continue;
          }
        } catch { out.push(cp); continue; }
      }

      let hasRelatedConflict = false;
      let anyRelatedAfter = false;
      let anyRelatedBefore = false;
      for (const rf of related) {
        const rfInfo = readGuardedExactEntry(realRoot, rf.relPath);
        if (!rfInfo) { hasRelatedConflict = true; break; }
        const isAfter = rfInfo.exists && rfInfo.content === rf.afterContent;
        const isBefore = rf.existedBefore ? (rfInfo.exists && rfInfo.content === rf.beforeContent) : !rfInfo.exists;
        if (!isAfter && !isBefore) { hasRelatedConflict = true; break; }
        if (isAfter) anyRelatedAfter = true;
        if (isBefore && !isAfter) anyRelatedBefore = true;
      }

      const freshOld = readGuardedExactEntry(realRoot, cp.renamedFrom);
      const freshNew = readGuardedExactEntry(realRoot, cp.relPath);
      if (!freshOld || !freshNew) { out.push(cp); continue; }

      if (freshOld.exists && freshNew.exists && freshOld.target.leaf !== freshNew.target.leaf) {
        try {
          if (isSameInode(freshOld.stat, freshNew.stat) && !hasRelatedConflict) {
            if (!anyRelatedAfter) {
              guardedUnlinkFile(realRoot, dirParts, parentStat, freshNew.target.absPath, freshNew.stat!);
              changed = true;
              continue;
            }
            guardedUnlinkFile(realRoot, dirParts, parentStat, freshOld.target.absPath, freshOld.stat!);
          } else { out.push(cp); continue; }
        } catch { out.push(cp); continue; }
      }

      const postOld = readGuardedExactEntry(realRoot, cp.renamedFrom);
      const postNew = readGuardedExactEntry(realRoot, cp.relPath);
      const postTemp = cp.tempRenamePath ? readGuardedExactEntry(realRoot, cp.tempRenamePath) : null;
      if (!postOld || !postNew || (cp.tempRenamePath && (!postTemp || postTemp.exists))) { out.push(cp); continue; }

      if (!postNew.exists && postOld.exists && postOld.content === cp.beforeContent && !hasRelatedConflict) {
        try {
          for (const rf of related) {
            const rfInfo = readGuardedExactEntry(realRoot, rf.relPath);
            if (!rfInfo) throw new Error("related file redirected");
            if (rf.existedBefore) {
              if (!rfInfo.exists || rfInfo.content !== rf.beforeContent) {
                atomicWriteInsideRoot(realRoot, rfInfo.target.absPath, rf.beforeContent);
              }
            } else if (rfInfo.exists && rfInfo.stat) {
              guardedUnlinkFile(realRoot, rfInfo.target.dirParts, rfInfo.target.parentStat, rfInfo.target.absPath, rfInfo.stat);
            }
          }
          changed = true;
          continue;
        } catch { out.push(cp); continue; }
      }

      if (postNew.exists && !postOld.exists && postNew.content === cp.afterContent && !hasRelatedConflict) {
        try {
          if (anyRelatedBefore) {
            for (const rf of related) {
              const rfInfo = readGuardedExactEntry(realRoot, rf.relPath);
              if (!rfInfo) throw new Error("related file redirected");
              if (!rfInfo.exists || rfInfo.content !== rf.afterContent) {
                atomicWriteInsideRoot(realRoot, rfInfo.target.absPath, rf.afterContent);
              }
            }
          }
          changed = true;
          const { pending: _p, tempRenamePath: _t, ...committed } = cp;
          out.push(committed);
          continue;
        } catch { out.push(cp); continue; }
      }

      out.push(cp);
      continue;
    }

    if (!targetInfo.exists) {
      if (!cp.existedBefore) { changed = true; continue; }
      out.push(cp);
      continue;
    }
    if (cp.existedBefore && targetInfo.content === cp.beforeContent) { changed = true; continue; }
    if (targetInfo.content === cp.afterContent) {
      changed = true;
      const { pending: _p, ...committed } = cp;
      out.push(committed);
      continue;
    }
    out.push(cp);
  }
  return { items: out, changed };
}
