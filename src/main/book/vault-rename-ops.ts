import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import type { AssistantCheckpointRelatedFile } from "../../shared/agent-types";
import { validateDocFilename } from "../../shared/doc-templates";
import type { FileWriteSnapshot } from "../../shared/types";
import { assertSafePathInput, atomicWriteInsideRoot, isStrictlyInside, SandboxError } from "./book-sandbox-fs";
import { resolveVaultWritableTarget, type VaultWriteOptions } from "./vault-path-ops";
import {
  assertDirChainUnredirected,
  assertPinnedBookRootUnredirected,
  collectValidatedWikilinkUpdates,
  guardedUnlinkFile,
  isSameInodeFile,
  linkThenUnlinkNoReplace,
  precomputeConfigRenameUpdates,
  renameNoReplaceSameDir,
  resolveActualSiblingName,
  rewriteWikilinksInMarkdown,
  type PlannedFileWrite
} from "./vault-rename-plan";

export { renameNoReplaceSameDir, rewriteWikilinksInMarkdown };

export interface VaultRenameOptions extends VaultWriteOptions {
  onBeforeRename?: (info: {
    oldRelPath: string;
    newRelPath: string;
    beforeContent: string;
    afterContent: string;
    relatedFiles: AssistantCheckpointRelatedFile[];
    tempRenamePath?: string;
  }) => void;
}

export function checkVaultRenameUndoCollision(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  relPath: string,
  renamedFrom: string,
  options: VaultWriteOptions = {}
): { collision: boolean; caseOnlySameFile: boolean } {
  const pinnedRoot = assertPinnedBookRootUnredirected(bookRoot);
  const srcTarget = resolveVaultWritableTarget(pinnedRoot, materialFolders, relPath, options);
  const dstTarget = resolveVaultWritableTarget(pinnedRoot, materialFolders, renamedFrom, options);
  if (!existsSync(srcTarget.targetAbs)) {
    return { collision: false, caseOnlySameFile: false };
  }
  const srcLst = lstatSync(srcTarget.targetAbs);
  if (srcLst.isSymbolicLink() || !srcLst.isFile()) {
    return { collision: true, caseOnlySameFile: false };
  }
  if (!existsSync(dstTarget.targetAbs)) {
    return { collision: false, caseOnlySameFile: false };
  }
  if (isSameInodeFile(srcLst, dstTarget.targetAbs)) {
    return { collision: false, caseOnlySameFile: true };
  }
  return { collision: true, caseOnlySameFile: false };
}

export function renameVaultBookFile(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  relPath: string,
  newTitle: string,
  options: VaultRenameOptions = {}
): FileWriteSnapshot {
  const pinnedRoot = assertPinnedBookRootUnredirected(bookRoot);
  const resolvedSrc = resolveVaultWritableTarget(pinnedRoot, materialFolders, relPath, options);
  const requestedRel = resolvedSrc.normalizedRel;
  const targetAbs = resolvedSrc.targetAbs;
  if (requestedRel === AGENTS_FILENAME || requestedRel === CREATION_LOG_FILENAME) {
    throw new SandboxError("FORBIDDEN_RENAME_PATH", `禁止重命名系统文档: ${requestedRel}`);
  }
  if (!existsSync(targetAbs)) throw new SandboxError("FILE_NOT_FOUND", `找不到待重命名文件: ${requestedRel}`);
  const srcLst = lstatSync(targetAbs);
  if (srcLst.isSymbolicLink() || !srcLst.isFile()) {
    throw new SandboxError("NOT_A_FILE", `目标路径不是普通文件: ${requestedRel}`);
  }
  const realTarget = realpathSync(targetAbs);
  if (!isStrictlyInside(pinnedRoot, realTarget)) throw new SandboxError("PATH_TRAVERSAL", "源文件路径越界");

  assertSafePathInput(newTitle, "新标题");
  const parentDir = dirname(realTarget);
  const parentStat = lstatSync(parentDir);
  const requestedParts = requestedRel.split("/").filter(Boolean);
  const dirParts = requestedParts.slice(0, -1);
  assertDirChainUnredirected(pinnedRoot, dirParts, parentStat, realTarget, srcLst);
  const { actualName: actualOldName, rawSiblings } = resolveActualSiblingName(
    parentDir,
    requestedParts[requestedParts.length - 1],
    srcLst
  );
  const actualOldRel = [...dirParts, actualOldName].join("/");
  const siblingsExcludingSelf = rawSiblings.filter((n) => n !== actualOldName);
  const validation = validateDocFilename(newTitle, ".md", siblingsExcludingSelf);
  if (!validation.valid) {
    const isCollision =
      Boolean(validation.finalName) &&
      siblingsExcludingSelf.some((n) => n.toLowerCase() === validation.finalName.toLowerCase());
    throw new SandboxError(isCollision ? "TARGET_EXISTS" : "INVALID_NAME", validation.error || "新文件名不合法");
  }

  const finalName = validation.finalName;
  const newRelPath = [...dirParts, finalName].join("/");
  const beforeContent = readFileSync(realTarget, "utf8");
  if (newRelPath === actualOldRel) {
    return {
      opKind: "rename",
      renamedFrom: actualOldRel,
      relPath: newRelPath,
      existedBefore: true,
      beforeContent,
      afterContent: beforeContent,
      relatedFiles: [],
      addedLines: 0,
      removedLines: 0,
      diffLines: []
    };
  }

  const { targetAbs: newAbs } = resolveVaultWritableTarget(pinnedRoot, materialFolders, newRelPath, options);
  let caseOnlyTempName: string | undefined;
  let caseOnlyTempAbs: string | undefined;
  if (existsSync(newAbs)) {
    if (rawSiblings.includes(finalName) || !isSameInodeFile(srcLst, newAbs)) {
      throw new SandboxError("TARGET_EXISTS", `目标文件已存在: ${newRelPath}`);
    }
    caseOnlyTempName = `.__ns_case_${randomUUID()}.tmp`;
    caseOnlyTempAbs = join(parentDir, caseOnlyTempName);
  }

  // Phase 1: precompute & validate ALL config + wikilink mutations BEFORE writing a single byte
  const allowManuscript = Boolean(options.allowManuscriptWrite);
  const configUpdates = precomputeConfigRenameUpdates(
    pinnedRoot,
    dirParts.join("/") || ".",
    actualOldName,
    finalName,
    actualOldRel,
    newRelPath
  );
  const mdUpdates = collectValidatedWikilinkUpdates(
    pinnedRoot,
    materialFolders,
    actualOldRel,
    newRelPath,
    allowManuscript
  );
  const allPlanned: PlannedFileWrite[] = [...configUpdates, ...mdUpdates];
  const relatedFiles: AssistantCheckpointRelatedFile[] = allPlanned.map((item) => ({
    relPath: item.relPath,
    existedBefore: item.existedBefore,
    beforeContent: item.beforeContent,
    afterContent: item.afterContent
  }));

  // Phase 2: record Time Machine snapshots + persist FULL sealed pending checkpoint
  for (const item of mdUpdates) {
    if (item.isManuscript) {
      options.onBeforeWrite?.({
        relPath: item.relPath,
        existedBefore: true,
        beforeContent: item.beforeContent,
        afterContent: item.afterContent
      });
    }
  }
  const tempRenamePath = caseOnlyTempName ? [...dirParts, caseOnlyTempName].join("/") : undefined;
  if (options.onBeforeRename) {
    options.onBeforeRename({
      oldRelPath: actualOldRel,
      newRelPath,
      beforeContent,
      afterContent: beforeContent,
      relatedFiles,
      ...(tempRenamePath ? { tempRenamePath } : {})
    });
  } else {
    options.onBeforeWrite?.({
      relPath: actualOldRel,
      existedBefore: true,
      beforeContent,
      afterContent: beforeContent
    });
  }

  // Phase 3: re-verify pinned root + parent dir + source inode immediately before each mutation step, then apply with rollback
  let primaryRenamed = false;
  const writtenRelated: PlannedFileWrite[] = [];
  const guardDirAndSource = (curSrcAbs: string) =>
    assertDirChainUnredirected(pinnedRoot, dirParts, parentStat, curSrcAbs, srcLst);
  try {
    renameNoReplaceSameDir(realTarget, newAbs, caseOnlyTempAbs, guardDirAndSource);
    primaryRenamed = true;
    for (const item of allPlanned) {
      assertPinnedBookRootUnredirected(pinnedRoot);
      atomicWriteInsideRoot(pinnedRoot, item.absPath, item.afterContent);
      writtenRelated.push(item);
    }
  } catch (err) {
    const partialMutation = Boolean(
      err && typeof err === "object" && (err as { partialMutation?: unknown }).partialMutation === true
    );
    let rollbackClean = !partialMutation;
    for (const item of [...writtenRelated].reverse()) {
      try {
        if (item.existedBefore) {
          atomicWriteInsideRoot(pinnedRoot, item.absPath, item.beforeContent);
        } else if (existsSync(item.absPath)) {
          const itemParts = item.relPath.split("/").filter(Boolean).slice(0, -1);
          const itemParentStat = lstatSync(dirname(item.absPath));
          const itemStat = lstatSync(item.absPath);
          guardedUnlinkFile(pinnedRoot, itemParts, itemParentStat, item.absPath, itemStat);
        }
      } catch {
        rollbackClean = false;
      }
    }
    if (primaryRenamed) {
      try {
        // Reuse the already-sealed `caseOnlyTempAbs` (`cp.tempRenamePath`) so any rollback crash is covered by recovery
        renameNoReplaceSameDir(newAbs, realTarget, caseOnlyTempAbs, guardDirAndSource);
      } catch {
        rollbackClean = false;
      }
    } else if (caseOnlyTempAbs && existsSync(caseOnlyTempAbs) && !existsSync(realTarget)) {
      try {
        linkThenUnlinkNoReplace(caseOnlyTempAbs, realTarget, guardDirAndSource);
      } catch {
        rollbackClean = false;
      }
    }
    if (err && typeof err === "object") {
      (err as { rollbackClean?: boolean }).rollbackClean = rollbackClean;
    }
    throw err;
  }

  return {
    opKind: "rename",
    renamedFrom: actualOldRel,
    relPath: newRelPath,
    existedBefore: true,
    beforeContent,
    afterContent: beforeContent,
    relatedFiles,
    addedLines: 1,
    removedLines: 1,
    diffLines: [
      { type: "del", text: `- 标题: ${actualOldRel}` },
      { type: "add", text: `+ 标题: ${newRelPath}` }
    ]
  };
}

export function restoreVaultRenameSnapshot(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  input: { relPath: string; renamedFrom: string; beforeContent: string; tempRenamePath?: string },
  options: VaultWriteOptions = {}
): { relPath: string; restoredTo: string } {
  const pinnedRoot = assertPinnedBookRootUnredirected(bookRoot);
  const srcTarget = resolveVaultWritableTarget(pinnedRoot, materialFolders, input.relPath, options);
  const dstTarget = resolveVaultWritableTarget(pinnedRoot, materialFolders, input.renamedFrom, options);
  const isMeta = (p: string) => p === AGENTS_FILENAME || p === CREATION_LOG_FILENAME;
  if (isMeta(srcTarget.normalizedRel) || isMeta(dstTarget.normalizedRel)) {
    throw new SandboxError("FORBIDDEN_RENAME_PATH", "禁止撤回系统文档重命名");
  }
  if (!existsSync(srcTarget.targetAbs)) {
    throw new SandboxError("CHECKPOINT_CONFLICT", `重命名后的文件不存在，无法撤回: ${srcTarget.normalizedRel}`);
  }
  const srcLst = lstatSync(srcTarget.targetAbs);
  if (srcLst.isSymbolicLink() || !srcLst.isFile()) {
    throw new SandboxError("NOT_A_FILE", `待恢复文件不是普通文件: ${srcTarget.normalizedRel}`);
  }
  const realSrc = realpathSync(srcTarget.targetAbs);
  if (!isStrictlyInside(pinnedRoot, realSrc)) throw new SandboxError("PATH_TRAVERSAL", "待恢复文件路径越界");

  const dirParts = srcTarget.normalizedRel.split("/").filter(Boolean).slice(0, -1);
  const parentStat = lstatSync(dirname(realSrc));
  assertDirChainUnredirected(pinnedRoot, dirParts, parentStat, realSrc, srcLst);

  let caseOnlyTempAbs: string | undefined;
  if (existsSync(dstTarget.targetAbs)) {
    if (!isSameInodeFile(srcLst, dstTarget.targetAbs)) {
      throw new SandboxError("CHECKPOINT_CONFLICT", `原路径 ${dstTarget.normalizedRel} 已存在其他文件，已中止撤回`);
    }
    const tempLeaf = input.tempRenamePath ? basename(input.tempRenamePath) : `.__ns_case_${randomUUID()}.tmp`;
    caseOnlyTempAbs = join(dirname(realSrc), tempLeaf);
  }

  renameNoReplaceSameDir(realSrc, dstTarget.targetAbs, caseOnlyTempAbs, (curSrcAbs) =>
    assertDirChainUnredirected(pinnedRoot, dirParts, parentStat, curSrcAbs, srcLst)
  );
  return { relPath: srcTarget.normalizedRel, restoredTo: dstTarget.normalizedRel };
}
