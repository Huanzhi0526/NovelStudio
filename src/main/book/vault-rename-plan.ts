import { existsSync, linkSync, lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync, type Stats } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  BOARD_CONFIG_FILENAME,
  BOOK_CONFIG_DIR,
  CARDS_CONFIG_FILENAME,
  FORESHADOWS_CONFIG_FILENAME,
  MANUSCRIPT_DIR_NAME,
  ORDER_CONFIG_FILENAME
} from "../../shared/brand";
import { samePathString } from "../utils/path-utils";
import { validateBoardV1, validateBoardV2, validateBoardV3, validateOrderConfig } from "./book-config-schema";
import {
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  walkMarkdownFiles
} from "./book-sandbox-fs";
import { CARDS_REL_PATH, remapCardOriginPaths, validateCardCollection } from "./card-store";
import { remapForeshadowPaths, validateForeshadowStore } from "./foreshadow-store";
import { BOARD_REL_PATH } from "./vault-board-ops";
import { resolveVaultWritableTarget } from "./vault-path-ops";
import { normalizeBookDirKey } from "./workspace-order";

export const ORDER_REL_PATH = `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`;
export const FORESHADOWS_REL_PATH = `${BOOK_CONFIG_DIR}/${FORESHADOWS_CONFIG_FILENAME}`;
const EMPTY_SKIP = new Set<string>();
const SKIP_MANUSCRIPT = new Set([MANUSCRIPT_DIR_NAME]);
const NO_LINK_FALLBACK_CODES = new Set(["EXDEV", "EPERM", "ENOSYS", "ENOTSUP", "EROFS"]);

export interface PlannedFileWrite {
  relPath: string;
  absPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
  isManuscript: boolean;
}

/**
 * Verifies the pinned canonical `bookRoot` has not been replaced with a symlink/junction.
 */
export function assertPinnedBookRootUnredirected(pinnedBookRoot: string): string {
  const expected = resolve(pinnedBookRoot);
  if (!existsSync(expected)) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${pinnedBookRoot}`);
  }
  const lst = lstatSync(expected);
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "作品根目录被重定向或不是目录，已拒绝操作");
  }
  const liveReal = realpathSync(expected);
  if (!samePathString(liveReal, expected)) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "作品根目录祖先路径发生符号链接重定向，已拒绝操作");
  }
  return expected;
}

export function isSameInodeFile(srcLst: Stats, dstAbs: string): boolean {
  if (!existsSync(dstAbs)) return false;
  try {
    const dstLst = lstatSync(dstAbs);
    if (dstLst.isSymbolicLink() || !dstLst.isFile()) return false;
    return srcLst.dev === dstLst.dev && srcLst.ino !== 0 && srcLst.ino === dstLst.ino;
  } catch {
    return false;
  }
}

export function resolveActualSiblingName(parentDir: string, requestedName: string, srcLst: Stats): {
  actualName: string;
  rawSiblings: string[];
} {
  const rawSiblings = readdirSync(parentDir);
  if (rawSiblings.includes(requestedName)) {
    return { actualName: requestedName, rawSiblings };
  }
  for (const name of rawSiblings) {
    if (isSameInodeFile(srcLst, join(parentDir, name))) {
      return { actualName: name, rawSiblings };
    }
  }
  return { actualName: requestedName, rawSiblings };
}

export function rewriteWikilinksInMarkdown(
  raw: string,
  oldRelPath: string,
  newRelPath: string
): { content: string; changed: boolean } {
  const oldStem = basename(oldRelPath, ".md");
  const newStem = basename(newRelPath, ".md");
  const oldRelNoExt = oldRelPath.replace(/\.md$/i, "");
  const newRelNoExt = newRelPath.replace(/\.md$/i, "");
  if (oldRelNoExt === newRelNoExt && oldStem === newStem) return { content: raw, changed: false };

  let changed = false;
  const next = raw.replace(/(!?)\[\[([^\[\]\r\n]+)\]\]/g, (full, bang: string, inner: string) => {
    if (bang === "!") return full;
    const pipeIdx = inner.indexOf("|");
    const targetWithAnchor = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner;
    const aliasSuffix = pipeIdx >= 0 ? inner.slice(pipeIdx) : "";
    const hashIdx = targetWithAnchor.indexOf("#");
    const rawTarget = hashIdx >= 0 ? targetWithAnchor.slice(0, hashIdx) : targetWithAnchor;
    const anchorSuffix = hashIdx >= 0 ? targetWithAnchor.slice(hashIdx) : "";

    const leadingWs = /^\s*/.exec(rawTarget)?.[0] ?? "";
    const trailingWs = /\s*$/.exec(rawTarget)?.[0] ?? "";
    const trimmed = rawTarget.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    if (!trimmed) return full;

    const hasMd = /\.md$/i.test(trimmed);
    const targetNoExt = trimmed.replace(/\.md$/i, "");
    const nextBase =
      targetNoExt === oldRelNoExt
        ? newRelNoExt
        : !targetNoExt.includes("/") && targetNoExt === oldStem
          ? newStem
          : null;
    if (!nextBase) return full;

    const rebuilt = `[[${leadingWs}${nextBase}${hasMd ? ".md" : ""}${trailingWs}${anchorSuffix}${aliasSuffix}]]`;
    if (rebuilt !== full) changed = true;
    return rebuilt;
  });

  return { content: next, changed };
}

function readExistingConfigStrict(pinnedRoot: string, filename: string): { absPath: string; rawText: string } | null {
  const absPath = resolveBookConfigFile(pinnedRoot, filename);
  if (!existsSync(absPath)) return null;
  const lst = lstatSync(absPath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", `随书配置文件路径异常: ${filename}`);
  }
  const realAbs = realpathSync(absPath);
  if (!isStrictlyInside(pinnedRoot, realAbs)) {
    throw new SandboxError("PATH_TRAVERSAL", `随书配置文件越界: ${filename}`);
  }
  return { absPath: realAbs, rawText: readFileSync(realAbs, "utf8") };
}

/**
 * Purely precomputes and validates all `.novel-studio/*.json` reference updates in memory
 * before touching any file on disk. Never triggers legacy v1/v2 board migration side effects.
 */
export function precomputeConfigRenameUpdates(
  pinnedRoot: string,
  dirRelPath: string,
  oldName: string,
  newName: string,
  oldRelPath: string,
  newRelPath: string
): PlannedFileWrite[] {
  const planned: PlannedFileWrite[] = [];
  const pairs = [{ from: oldRelPath, to: newRelPath }];

  const orderFile = readExistingConfigStrict(pinnedRoot, ORDER_CONFIG_FILENAME);
  if (orderFile) {
    const dirKey = normalizeBookDirKey(dirRelPath);
    const current = validateOrderConfig(parseJsonConfigFile(orderFile.absPath, ORDER_CONFIG_FILENAME));
    let changed = false;
    const nextOrderByDir: Record<string, string[]> = {};
    const oldPrefix = dirKey === "." ? oldName : `${dirKey}/${oldName}`;
    const newPrefix = dirKey === "." ? newName : `${dirKey}/${newName}`;
    for (const [k, list] of Object.entries(current.orderByDir)) {
      let nextKey = k;
      if (k === oldPrefix) { nextKey = newPrefix; changed = true; }
      else if (k.startsWith(`${oldPrefix}/`)) { nextKey = `${newPrefix}${k.slice(oldPrefix.length)}`; changed = true; }
      if (k === dirKey) {
        const updatedList = list.map((item) => {
          if (item === oldName) { changed = true; return newName; }
          return item;
        });
        nextOrderByDir[nextKey] = Array.from(new Set(updatedList));
      } else {
        nextOrderByDir[nextKey] = list;
      }
    }
    if (changed) {
      const nextCfg = validateOrderConfig({ version: 1, updatedAt: new Date().toISOString(), orderByDir: nextOrderByDir });
      planned.push({
        relPath: ORDER_REL_PATH,
        absPath: orderFile.absPath,
        existedBefore: true,
        beforeContent: orderFile.rawText,
        afterContent: `${JSON.stringify(nextCfg, null, 2)}\n`,
        isManuscript: false
      });
    }
  }

  const boardFile = readExistingConfigStrict(pinnedRoot, BOARD_CONFIG_FILENAME);
  if (boardFile) {
    const parsed = parseJsonConfigFile(boardFile.absPath, BOARD_REL_PATH) as { version?: unknown };
    // Keep legacy v1/v2 board migration strictly outside rename transactions;
    // validate existing board schema upfront so corrupt board.json fails before primary rename.
    if (parsed && typeof parsed === "object" && parsed.version === 1) {
      validateBoardV1(parsed);
    } else if (parsed && typeof parsed === "object" && parsed.version === 2) {
      validateBoardV2(parsed);
    } else {
      validateBoardV3(parsed);
    }
  }

  const cardsFile = readExistingConfigStrict(pinnedRoot, CARDS_CONFIG_FILENAME);
  if (cardsFile) {
    const current = validateCardCollection(parseJsonConfigFile(cardsFile.absPath, CARDS_CONFIG_FILENAME));
    const remapped = remapCardOriginPaths(current, pairs);
    if (remapped.changed) {
      planned.push({
        relPath: CARDS_REL_PATH,
        absPath: cardsFile.absPath,
        existedBefore: true,
        beforeContent: cardsFile.rawText,
        afterContent: `${JSON.stringify(remapped.collection, null, 2)}\n`,
        isManuscript: false
      });
    }
  }

  const foreshadowsFile = readExistingConfigStrict(pinnedRoot, FORESHADOWS_CONFIG_FILENAME);
  if (foreshadowsFile) {
    const current = validateForeshadowStore(parseJsonConfigFile(foreshadowsFile.absPath, FORESHADOWS_CONFIG_FILENAME));
    const remapped = remapForeshadowPaths(current, pairs);
    if (remapped.changed) {
      planned.push({
        relPath: FORESHADOWS_REL_PATH,
        absPath: foreshadowsFile.absPath,
        existedBefore: true,
        beforeContent: foreshadowsFile.rawText,
        afterContent: `${JSON.stringify(remapped.store, null, 2)}\n`,
        isManuscript: false
      });
    }
  }

  return planned;
}

/**
 * Walks candidate material (and opt-in manuscript) markdown files and validates EVERY target
 * through `resolveVaultWritableTarget` so a directory redirected into `正文/` between checks
 * can never bypass the canonical manuscript write policy.
 */
export function collectValidatedWikilinkUpdates(
  pinnedRoot: string,
  materialFolders: ReadonlySet<string>,
  oldRelPath: string,
  newRelPath: string,
  allowManuscriptWrite: boolean
): PlannedFileWrite[] {
  const updates: PlannedFileWrite[] = [];
  const topEntries = readdirSync(pinnedRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );
  for (const entry of topEntries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const isMaterial = materialFolders.has(entry.name);
    const isManuscriptDir = allowManuscriptWrite && entry.name === MANUSCRIPT_DIR_NAME;
    if (!isMaterial && !isManuscriptDir) continue;
    const dirAbs = join(pinnedRoot, entry.name);
    if (lstatSync(dirAbs).isSymbolicLink()) continue;
    const realDir = realpathSync(dirAbs);
    if (!isStrictlyInside(pinnedRoot, realDir)) continue;
    walkMarkdownFiles(pinnedRoot, realDir, entry.name, isManuscriptDir ? EMPTY_SKIP : SKIP_MANUSCRIPT, (_realFile, relPosix) => {
      if (relPosix === oldRelPath || relPosix === newRelPath) return;
      const checked = resolveVaultWritableTarget(pinnedRoot, materialFolders, relPosix, {
        allowManuscriptWrite: isManuscriptDir
      });
      const targetIsManuscript = checked.normalizedRel.startsWith(`${MANUSCRIPT_DIR_NAME}/`);
      if (targetIsManuscript && !allowManuscriptWrite) {
        throw new SandboxError("FORBIDDEN_MANUSCRIPT_WRITE", "禁止在未授权情况下改写正文双链引用");
      }
      const lst = lstatSync(checked.targetAbs);
      if (lst.isSymbolicLink() || !lst.isFile()) return;
      const raw = readFileSync(checked.targetAbs, "utf8");
      const rewritten = rewriteWikilinksInMarkdown(raw, oldRelPath, newRelPath);
      if (rewritten.changed) {
        updates.push({
          relPath: checked.normalizedRel,
          absPath: checked.targetAbs,
          existedBefore: true,
          beforeContent: raw,
          afterContent: rewritten.content,
          isManuscript: targetIsManuscript
        });
      }
    });
  }
  return updates;
}

export function assertDirChainUnredirected(
  pinnedRoot: string,
  dirParts: readonly string[],
  expectedParentStat?: Stats,
  srcPath?: string,
  expectedSrcStat?: Stats
): void {
  assertPinnedBookRootUnredirected(pinnedRoot);
  let cursor = pinnedRoot;
  for (const seg of dirParts) {
    cursor = join(cursor, seg);
    const lst = lstatSync(cursor);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new SandboxError("SYMLINK_FORBIDDEN", "父目录在重命名期间发生符号链接重定向，已中止操作");
    }
  }
  const curParent = lstatSync(cursor);
  if (
    expectedParentStat &&
    (curParent.dev !== expectedParentStat.dev ||
      (expectedParentStat.ino !== 0 && curParent.ino !== expectedParentStat.ino))
  ) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "父目录在重命名期间被替换，已中止操作");
  }
  if (srcPath && expectedSrcStat) {
    const curSrc = lstatSync(srcPath);
    if (
      curSrc.isSymbolicLink() ||
      !curSrc.isFile() ||
      curSrc.dev !== expectedSrcStat.dev ||
      (expectedSrcStat.ino !== 0 && curSrc.ino !== expectedSrcStat.ino)
    ) {
      throw new SandboxError("CHECKPOINT_CONFLICT", "源文件在重命名期间发生变化，已中止操作");
    }
  }
}

export function guardedUnlinkFile(
  pinnedRoot: string,
  dirParts: readonly string[],
  expectedParentStat: Stats,
  targetAbs: string,
  expectedFileStat: Stats
): void {
  assertDirChainUnredirected(pinnedRoot, dirParts, expectedParentStat, targetAbs, expectedFileStat);
  unlinkSync(targetAbs);
}

/**
 * Kernel-atomic no-replace same-directory link+unlink with per-syscall directory-chain and
 * inode verification before `linkSync`, `unlinkSync`, and any error cleanup.
 * Fails closed BEFORE mutating disk on filesystems without hard-link support.
 */
export function linkThenUnlinkNoReplace(
  srcAbs: string,
  dstAbs: string,
  beforeStep?: (targetAbs: string) => void
): void {
  beforeStep?.(srcAbs);
  try {
    linkSync(srcAbs, dstAbs);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    if (code === "EEXIST") throw new SandboxError("TARGET_EXISTS", "目标文件已存在，已中止重命名以防止覆盖");
    if (NO_LINK_FALLBACK_CODES.has(code)) {
      throw new SandboxError("RENAME_UNSUPPORTED_FS", "当前文件系统不支持安全无覆盖硬链重命名，已中止操作");
    }
    throw err;
  }
  try {
    beforeStep?.(srcAbs);
    unlinkSync(srcAbs);
  } catch (err) {
    let cleanupOk = false;
    try {
      beforeStep?.(dstAbs);
      unlinkSync(dstAbs);
      cleanupOk = true;
    } catch {
      // Leave hard-link pair for guarded startup recovery rather than unlinking an unverified path
    }
    if (!cleanupOk && err && typeof err === "object") {
      (err as { partialMutation?: boolean }).partialMutation = true;
    }
    throw err;
  }
}

export function renameNoReplaceSameDir(
  srcAbs: string,
  dstAbs: string,
  caseOnlyTempAbs?: string,
  beforeStep?: (targetAbs: string) => void
): void {
  if (caseOnlyTempAbs) {
    linkThenUnlinkNoReplace(srcAbs, caseOnlyTempAbs, beforeStep);
    try {
      linkThenUnlinkNoReplace(caseOnlyTempAbs, dstAbs, beforeStep);
    } catch (err) {
      const alreadyPartial = Boolean(
        err && typeof err === "object" && (err as { partialMutation?: unknown }).partialMutation === true
      );
      let restoredToSrc = false;
      if (!alreadyPartial) {
        try {
          if (existsSync(caseOnlyTempAbs) && !existsSync(srcAbs)) {
            linkThenUnlinkNoReplace(caseOnlyTempAbs, srcAbs, beforeStep);
            restoredToSrc = true;
          }
        } catch {
          // leave temp path for recovery journal
        }
      }
      if ((!restoredToSrc || alreadyPartial) && err && typeof err === "object") {
        (err as { partialMutation?: boolean }).partialMutation = true;
      }
      throw err;
    }
    return;
  }
  linkThenUnlinkNoReplace(srcAbs, dstAbs, beforeStep);
}
