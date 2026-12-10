import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import type { BookshelfBookEntry, DeleteBookshelfBookResult } from "../../shared/types";
import {
  assertSafePathInput,
  isSameOrInside,
  isStrictlyInside,
  SandboxError
} from "../book/book-sandbox-fs";
import { detectWorkspaceMode } from "../book/workspace-scope";
import { canonicalizePath, sameCanonicalPath } from "../utils/path-utils";
import type { AppSettingsStore } from "./app-settings-store";
import { computeCoverColorIndex } from "./bookshelf-cover-ops";
import {
  collectBookStats,
  listBookshelfBookRoots,
  listBookshelfCatalog,
  tryCanonicalizeExistingDir
} from "./bookshelf-roots";

export interface DeleteBookValidationOptions {
  expectedTitle?: string;
  requireTitleConfirmation?: boolean;
  protectedPaths?: readonly string[];
  /** Optional pre-queued canonical root & `(dev:ino)` identity to guard against TOCTOU replacement. */
  expectedRealBookRoot?: string;
  expectedDirIdentity?: string;
}

function assertNotProtectedDeleteTarget(
  realBookRoot: string,
  settingsStore: AppSettingsStore,
  primaryVaultPath: string | null,
  extraProtectedPaths?: readonly string[]
): void {
  if (dirname(realBookRoot) === realBookRoot) {
    throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除系统根目录");
  }

  const ancestorProtected: Array<{ path: string; label: string }> = [
    { path: homedir(), label: "用户主目录" },
    { path: tmpdir(), label: "系统临时根目录" },
    { path: dirname(settingsStore.settingsPath), label: "应用配置数据目录" }
  ];
  if (primaryVaultPath) {
    ancestorProtected.push({ path: primaryVaultPath, label: "主书库根目录" });
  }
  for (const extra of extraProtectedPaths ?? []) {
    if (typeof extra === "string" && extra.trim()) {
      ancestorProtected.push({ path: extra.trim(), label: "受保护应用目录" });
    }
  }
  for (const item of ancestorProtected) {
    const canon = tryCanonicalizeExistingDir(item.path) ?? canonicalizePath(item.path);
    if (canon && isSameOrInside(realBookRoot, canon)) {
      throw new SandboxError("FORBIDDEN_BOOK_DELETE", `严禁删除${item.label}或其父目录`);
    }
  }

  const strictOsRoots =
    process.platform === "win32"
      ? [
          process.env["SystemRoot"] || "C:\\Windows",
          process.env["ProgramFiles"] || "C:\\Program Files",
          process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
          process.env["ProgramData"] || "C:\\ProgramData"
        ]
      : [
          "/usr",
          "/etc",
          "/bin",
          "/sbin",
          "/lib",
          "/lib64",
          "/boot",
          "/dev",
          "/proc",
          "/sys",
          "/System",
          "/Library",
          "/Applications"
        ];
  for (const osRoot of strictOsRoots) {
    const canon = tryCanonicalizeExistingDir(osRoot) ?? resolve(osRoot);
    if (isSameOrInside(canon, realBookRoot) || isSameOrInside(realBookRoot, canon)) {
      throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除操作系统受保护目录");
    }
  }

  if (process.platform !== "win32") {
    const exactOnlySystemDirs = [
      "/var",
      "/opt",
      "/tmp",
      "/home",
      "/Users",
      "/Volumes",
      "/mnt",
      "/media"
    ];
    for (const sysDir of exactOnlySystemDirs) {
      const canon = tryCanonicalizeExistingDir(sysDir) ?? resolve(sysDir);
      if (sameCanonicalPath(realBookRoot, canon)) {
        throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除系统顶层目录");
      }
    }
  }
}

export function validateDeletableBookshelfBook(
  settingsStore: AppSettingsStore,
  bookRoot: string,
  options?: DeleteBookValidationOptions
): {
  realBookRoot: string;
  resolvedInputPath: string;
  dirIdentity: string;
  matchedEntry: BookshelfBookEntry;
} {
  assertSafePathInput(bookRoot, "作品目录");
  if (!isAbsolute(bookRoot)) {
    throw new SandboxError("INVALID_PATH", "作品目录必须是绝对路径");
  }
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved)) {
    throw new SandboxError("DIR_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  const lst = lstatSync(resolved);
  if (lst.isSymbolicLink()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "禁止通过符号链接删除作品目录");
  }
  if (!lst.isDirectory()) {
    throw new SandboxError("NOT_A_DIRECTORY", `作品路径不是目录: ${bookRoot}`);
  }

  const realBookRoot = realpathSync(resolved);
  const lightCatalog = listBookshelfBookRoots(settingsStore);
  assertNotProtectedDeleteTarget(
    realBookRoot,
    settingsStore,
    lightCatalog.primaryVaultPath,
    options?.protectedPaths
  );

  const matchedRef = lightCatalog.books.find((b) => sameCanonicalPath(b.bookRoot, realBookRoot));
  if (!matchedRef) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在当前书架中注册，已拒绝删除");
  }

  if (matchedRef.source === "primary-vault") {
    if (
      !lightCatalog.primaryVaultPath ||
      !isStrictlyInside(lightCatalog.primaryVaultPath, realBookRoot) ||
      !sameCanonicalPath(dirname(realBookRoot), lightCatalog.primaryVaultPath)
    ) {
      throw new SandboxError("PATH_TRAVERSAL", "目标作品路径超出主书库一级子目录边界");
    }
  } else if (detectWorkspaceMode(realBookRoot) !== "single-book") {
    throw new SandboxError("FORBIDDEN_BOOK_DELETE", "目标目录不是有效的独立作品目录");
  }

  const matchedStats = collectBookStats(realBookRoot);
  const matchedEntry: BookshelfBookEntry = {
    id: matchedRef.id,
    title: matchedRef.title,
    bookRoot: matchedRef.bookRoot,
    workspaceRoot: matchedRef.workspaceRoot,
    workspaceMode: matchedRef.workspaceMode,
    source: matchedRef.source,
    wordCount: matchedStats.wordCount,
    chapterCount: matchedStats.chapterCount,
    updatedAt: matchedStats.updatedAt,
    coverColorIndex: computeCoverColorIndex(matchedRef.title)
  };

  if (
    matchedEntry.wordCount > 0 &&
    (options?.requireTitleConfirmation || options?.expectedTitle !== undefined)
  ) {
    const provided = typeof options?.expectedTitle === "string" ? options.expectedTitle.trim() : "";
    if (!provided || provided !== matchedEntry.title) {
      throw new SandboxError(
        "TITLE_CONFIRMATION_MISMATCH",
        `作品包含 ${matchedEntry.wordCount} 字正文，必须输入完整书名「${matchedEntry.title}」确认后才能移入回收站`
      );
    }
  }

  return {
    realBookRoot,
    resolvedInputPath: resolved,
    dirIdentity: `${lst.dev}:${lst.ino}`,
    matchedEntry
  };
}

async function defaultTrashItem(targetPath: string): Promise<void> {
  const electron = await import("electron");
  if (!electron?.shell?.trashItem) {
    throw new SandboxError("TRASH_UNAVAILABLE", "系统回收站接口不可用");
  }
  await electron.shell.trashItem(targetPath);
}

export async function deleteBook(
  settingsStore: AppSettingsStore,
  bookRoot: string,
  trashItemImpl?: (targetPath: string) => Promise<void>,
  options?: DeleteBookValidationOptions
): Promise<DeleteBookshelfBookResult> {
  const { realBookRoot, resolvedInputPath, dirIdentity } = validateDeletableBookshelfBook(
    settingsStore,
    bookRoot,
    options
  );
  if (
    (options?.expectedRealBookRoot && !sameCanonicalPath(realBookRoot, options.expectedRealBookRoot)) ||
    (options?.expectedDirIdentity && dirIdentity !== options.expectedDirIdentity)
  ) {
    throw new SandboxError("DIR_IDENTITY_CHANGED", "目标目录身份在删除前发生变化，已中止操作");
  }
  const trashFn = trashItemImpl ?? defaultTrashItem;

  const reStat = lstatSync(resolvedInputPath);
  if (reStat.isSymbolicLink() || !reStat.isDirectory()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "目标目录在删除前发生变更，已中止操作");
  }
  const reReal = realpathSync(resolvedInputPath);
  if (!sameCanonicalPath(reReal, realBookRoot) || `${reStat.dev}:${reStat.ino}` !== dirIdentity) {
    throw new SandboxError("DIR_IDENTITY_CHANGED", "目标目录身份在删除前发生变化，已中止操作");
  }

  await trashFn(realBookRoot);

  const current = settingsStore.load();
  const matchesTarget = (raw: string) => {
    const canon = canonicalizePath(raw);
    return sameCanonicalPath(canon, realBookRoot) || sameCanonicalPath(raw, bookRoot);
  };

  const nextStandalone = (current.standaloneBookPaths ?? []).filter((p) => !matchesTarget(p));
  const nextRecent = current.recentWorkspaces.filter((r) => !matchesTarget(r.path));
  const nextLast =
    current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath)
      ? null
      : current.lastWorkspacePath;

  if (
    nextStandalone.length !== (current.standaloneBookPaths ?? []).length ||
    nextRecent.length !== current.recentWorkspaces.length ||
    nextLast !== current.lastWorkspacePath
  ) {
    settingsStore.save({
      ...current,
      lastWorkspacePath: nextLast,
      recentWorkspaces: nextRecent,
      standaloneBookPaths: nextStandalone
    });
  }

  return {
    deleted: true,
    trashedPath: realBookRoot,
    catalog: listBookshelfCatalog(settingsStore)
  };
}
