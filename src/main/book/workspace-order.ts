import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { BOOK_CONFIG_DIR, MANUSCRIPT_DIR_NAME, ORDER_CONFIG_FILENAME } from "../../shared/brand";
import { inferChapterDirectoryStyle } from "../../shared/doc-templates";
import { compareNaturalZhNames } from "../../shared/natural-zh-sort";
import type { BookOrderConfig, NormalizeChapterItem, NormalizeChaptersResult } from "../../shared/types";
import { createEmptyOrder, validateOrderConfig } from "./book-config-schema";
import {
  assertSafePathInput,
  isSameOrInside,
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

const CHAPTER_PREFIX_RE = /^第\d+章[\s_-]*/;

export const DEFAULT_BOOK_ROOT_FOLDER_PRIORITY: Record<string, number> = {
  [MANUSCRIPT_DIR_NAME]: 0,
  大纲: 1,
  人物: 2,
  设定: 3,
  资料: 4
};

export interface DirEntrySortable {
  name: string;
  isDir: boolean;
}

export function normalizeBookDirKey(dirRelPath: string): string {
  const trimmed = String(dirRelPath ?? "").trim();
  if (!trimmed || trimmed === "." || trimmed === "/") return ".";
  if (trimmed.includes("\0")) {
    throw new SandboxError("INVALID_PATH", "目录路径包含非法空字节");
  }
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.includes(".") || parts.includes("..") || parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("PATH_TRAVERSAL", `目录路径非法: ${dirRelPath}`);
  }
  return parts.length === 0 ? "." : parts.join("/");
}

export function resolveBookTargetDir(
  workspaceRoot: string,
  bookRoot: string,
  dirRelPath: string
): { realWorkspace: string; realBook: string; dirKey: string; realDir: string } {
  const realWorkspace = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBook = resolveExistingDir(bookRoot, "作品目录");
  if (!isSameOrInside(realWorkspace, realBook)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录必须位于当前工作区内");
  }
  const dirKey = normalizeBookDirKey(dirRelPath);
  const candidate = dirKey === "." ? realBook : resolve(realBook, ...dirKey.split("/"));
  if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
    throw new SandboxError("DIR_NOT_FOUND", `目标目录不存在: ${dirRelPath}`);
  }
  const realDir = realpathSync(candidate);
  if (!isSameOrInside(realBook, realDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标目录越界");
  }
  return { realWorkspace, realBook, dirKey, realDir };
}

export function readBookOrderSafe(realBook: string): BookOrderConfig {
  const orderAbs = resolveBookConfigFile(realBook, ORDER_CONFIG_FILENAME);
  if (!existsSync(orderAbs)) {
    return createEmptyOrder();
  }
  try {
    const realOrder = realpathSync(orderAbs);
    if (!isStrictlyInside(realBook, realOrder)) {
      return createEmptyOrder();
    }
    return validateOrderConfig(parseJsonConfigFile(realOrder, ORDER_CONFIG_FILENAME));
  } catch {
    return createEmptyOrder();
  }
}

export function writeBookOrder(realBook: string, config: BookOrderConfig): void {
  const validated = validateOrderConfig({
    ...config,
    version: 1,
    updatedAt: new Date().toISOString()
  });
  writeBookConfigJson(
    realBook,
    ORDER_CONFIG_FILENAME,
    `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`,
    validated
  );
}

export function sortEntriesWithOrder<T extends DirEntrySortable>(
  entries: T[],
  orderList: readonly string[] | undefined,
  options?: { dirKey?: string }
): T[] {
  const hasExplicitOrder = Boolean(orderList && orderList.length > 0);
  const rankMap = new Map<string, number>();
  if (hasExplicitOrder && orderList) {
    orderList.forEach((name, idx) => {
      if (!rankMap.has(name)) rankMap.set(name, idx);
    });
  }

  const useDefaultBookRootPriority =
    !hasExplicitOrder &&
    (options?.dirKey !== undefined
      ? options.dirKey === "."
      : false);

  return [...entries].sort((a, b) => {
    const rankA = rankMap.get(a.name);
    const rankB = rankMap.get(b.name);
    if (rankA !== undefined && rankB !== undefined) {
      return rankA - rankB;
    }
    if (rankA !== undefined) return -1;
    if (rankB !== undefined) return 1;
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (useDefaultBookRootPriority && a.isDir && b.isDir) {
      const prioA = DEFAULT_BOOK_ROOT_FOLDER_PRIORITY[a.name] ?? 50;
      const prioB = DEFAULT_BOOK_ROOT_FOLDER_PRIORITY[b.name] ?? 50;
      if (prioA !== prioB) return prioA - prioB;
    }
    return compareNaturalZhNames(a.name, b.name);
  });
}

function validateOrderEntryName(name: string): string {
  assertSafePathInput(name, "排序条目");
  const trimmed = name.trim();
  if (
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith(".")
  ) {
    throw new SandboxError("INVALID_PATH", `排序条目名称非法: ${name}`);
  }
  return trimmed;
}

/**
 * Persists custom directory ordering to <bookRoot>/.novel-studio/order.json
 * without renaming any files on disk.
 */
export function reorderBookDirectory(
  workspaceRoot: string,
  bookRoot: string,
  dirRelPath: string,
  orderedNames: readonly string[]
): BookOrderConfig {
  const { realBook, dirKey } = resolveBookTargetDir(workspaceRoot, bookRoot, dirRelPath);
  if (!Array.isArray(orderedNames)) {
    throw new SandboxError("INVALID_ORDER_LIST", "orderedNames 必须为数组");
  }
  const seen = new Set<string>();
  const cleanNames: string[] = [];
  for (const rawName of orderedNames) {
    const clean = validateOrderEntryName(rawName);
    if (!seen.has(clean)) {
      seen.add(clean);
      cleanNames.push(clean);
    }
  }

  const current = readBookOrderSafe(realBook);
  const next: BookOrderConfig = {
    version: 1,
    updatedAt: new Date().toISOString(),
    orderByDir: {
      ...current.orderByDir,
      [dirKey]: cleanNames
    }
  };
  writeBookOrder(realBook, next);
  return next;
}

export function syncOrderOnRename(
  realBook: string,
  dirRelPath: string,
  oldName: string,
  newName: string
): void {
  const orderAbs = resolveBookConfigFile(realBook, ORDER_CONFIG_FILENAME);
  if (!existsSync(orderAbs)) return;
  const dirKey = normalizeBookDirKey(dirRelPath);
  const current = readBookOrderSafe(realBook);
  let changed = false;
  const nextOrderByDir: Record<string, string[]> = {};

  const oldPrefix = dirKey === "." ? oldName : `${dirKey}/${oldName}`;
  const newPrefix = dirKey === "." ? newName : `${dirKey}/${newName}`;

  for (const [k, list] of Object.entries(current.orderByDir)) {
    let nextKey = k;
    if (k === oldPrefix) {
      nextKey = newPrefix;
      changed = true;
    } else if (k.startsWith(`${oldPrefix}/`)) {
      nextKey = `${newPrefix}${k.slice(oldPrefix.length)}`;
      changed = true;
    }

    if (k === dirKey) {
      const updatedList = list.map((item) => {
        if (item === oldName) {
          changed = true;
          return newName;
        }
        return item;
      });
      nextOrderByDir[nextKey] = Array.from(new Set(updatedList));
    } else {
      nextOrderByDir[nextKey] = list;
    }
  }

  if (changed) {
    writeBookOrder(realBook, {
      version: 1,
      updatedAt: new Date().toISOString(),
      orderByDir: nextOrderByDir
    });
  }
}

export function syncOrderOnDelete(
  realBook: string,
  dirRelPath: string,
  deletedName: string,
  isDir: boolean
): void {
  const orderAbs = resolveBookConfigFile(realBook, ORDER_CONFIG_FILENAME);
  if (!existsSync(orderAbs)) return;
  const dirKey = normalizeBookDirKey(dirRelPath);
  const current = readBookOrderSafe(realBook);
  let changed = false;
  const nextOrderByDir: Record<string, string[]> = {};
  const deletedPrefix = dirKey === "." ? deletedName : `${dirKey}/${deletedName}`;

  for (const [k, list] of Object.entries(current.orderByDir)) {
    if (isDir && (k === deletedPrefix || k.startsWith(`${deletedPrefix}/`))) {
      changed = true;
      continue;
    }
    if (k === dirKey) {
      const filtered = list.filter((item) => item !== deletedName);
      if (filtered.length !== list.length) changed = true;
      if (filtered.length > 0) {
        nextOrderByDir[k] = filtered;
      }
    } else {
      nextOrderByDir[k] = list;
    }
  }

  if (changed) {
    writeBookOrder(realBook, {
      version: 1,
      updatedAt: new Date().toISOString(),
      orderByDir: nextOrderByDir
    });
  }
}

/**
 * Normalizes chapter filename prefixes (第01章_<title>.md) inside 正文/ or its subfolders
 * following the current display order, using temporary filenames first to avoid collisions.
 */
export function normalizeChapterPrefixes(
  workspaceRoot: string,
  bookRoot: string,
  dirRelPath: string
): NormalizeChaptersResult {
  const { realBook, dirKey, realDir } = resolveBookTargetDir(workspaceRoot, bookRoot, dirRelPath);
  if (dirKey !== MANUSCRIPT_DIR_NAME && !dirKey.startsWith(`${MANUSCRIPT_DIR_NAME}/`)) {
    throw new SandboxError("INVALID_MANUSCRIPT_DIR", "仅支持对 正文/ 及其子目录执行章节前缀编号规范化");
  }

  const orderConfig = readBookOrderSafe(realBook);
  const rawEntries = readdirSync(realDir, { withFileTypes: true });
  const mdSortable: DirEntrySortable[] = [];
  const otherNames = new Set<string>();

  for (const entry of rawEntries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(realDir, entry.name);
    let realEntry: string;
    try {
      realEntry = realpathSync(fullPath);
    } catch {
      continue;
    }
    if (!isStrictlyInside(realBook, realEntry)) continue;
    const st = statSync(realEntry);
    if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      mdSortable.push({ name: entry.name, isDir: false });
    } else {
      otherNames.add(entry.name);
    }
  }

  const orderedMd = sortEntriesWithOrder(mdSortable, orderConfig.orderByDir[dirKey]);
  if (orderedMd.length === 0) {
    return { dirRelPath: dirKey, renamed: [] };
  }

  const style = inferChapterDirectoryStyle(
    orderedMd.map((item) => item.name),
    String(orderedMd.length).length
  );
  const padWidth = style.padWidth;
  const sepChar = style.separator;
  const plan: Array<{ oldName: string; newName: string; tmpName: string }> = [];
  const usedTargets = new Set<string>();

  for (let i = 0; i < orderedMd.length; i++) {
    const oldName = orderedMd[i].name;
    const stem = basename(oldName, ".md");
    const stripped = stem.replace(CHAPTER_PREFIX_RE, "").trim();
    const numStr = padWidth > 1 ? String(i + 1).padStart(padWidth, "0") : String(i + 1);
    let candidateName = stripped ? `第${numStr}章${sepChar}${stripped}.md` : `第${numStr}章.md`;

    if (usedTargets.has(candidateName)) {
      candidateName = stripped
        ? `第${numStr}章${sepChar}${stripped}${sepChar}${i + 1}.md`
        : `第${numStr}章${sepChar}${i + 1}.md`;
    }
    if (otherNames.has(candidateName)) {
      throw new SandboxError("RENAME_CONFLICT", `目标文件名已存在且非当前章节文件: ${candidateName}`);
    }
    usedTargets.add(candidateName);
    plan.push({
      oldName,
      newName: candidateName,
      tmpName: `.__ns_norm_${randomUUID()}_${i}.tmp`
    });
  }

  const toRename = plan.filter((p) => p.oldName !== p.newName);
  const renamed: NormalizeChapterItem[] = [];
  const renameMap = new Map<string, string>();

  for (const item of toRename) {
    renameSync(join(realDir, item.oldName), join(realDir, item.tmpName));
  }
  for (const item of toRename) {
    renameSync(join(realDir, item.tmpName), join(realDir, item.newName));
    renamed.push({ from: item.oldName, to: item.newName });
    renameMap.set(item.oldName, item.newName);
  }

  if (renameMap.size > 0 || !orderConfig.orderByDir[dirKey]) {
    const currentList = orderConfig.orderByDir[dirKey] ?? [];
    const seen = new Set<string>();
    const updatedOrder: string[] = [];

    for (const name of currentList) {
      const mapped = renameMap.get(name) ?? name;
      if (!seen.has(mapped)) {
        seen.add(mapped);
        updatedOrder.push(mapped);
      }
    }
    for (const item of plan) {
      if (!seen.has(item.newName)) {
        seen.add(item.newName);
        updatedOrder.push(item.newName);
      }
    }

    writeBookOrder(realBook, {
      version: 1,
      updatedAt: new Date().toISOString(),
      orderByDir: {
        ...orderConfig.orderByDir,
        [dirKey]: updatedOrder
      }
    });
  }

  return { dirRelPath: dirKey, renamed };
}
