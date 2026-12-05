import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { BookshelfCatalogState } from "../../shared/types";
import { seedStarterWhiteboardIfEmpty } from "../book/board-starter-template";
import { assertSafePathInput, isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import {
  detectWorkspaceMode,
  resolveExistingDir,
  scaffoldBookFolder,
  validateNewBookTitle
} from "../book/workspace-scope";
import { canonicalizePath, sameCanonicalPath } from "../utils/path-utils";
import type { AppSettingsStore } from "./app-settings-store";
import {
  assertNotInsideProtectedBookTree,
  commitDefaultPrimaryVaultBinding,
  prepareDefaultPrimaryVaultDir,
  type ResolveDefaultVaultPathOptions
} from "./default-vault-path";
import {
  clearBookCover,
  computeCoverColorIndex,
  detectCoverImageFormat,
  readAndValidateCoverImage,
  setBookCoverFromFile,
  setBookCoverPreset,
  validateCoverPresetId,
  writeBookCoverPreset,
  writeValidatedCoverToBook
} from "./bookshelf-cover-ops";
import {
  deleteBook,
  validateDeletableBookshelfBook,
  type DeleteBookValidationOptions
} from "./bookshelf-delete-guard";
import {
  collectBookStats,
  listBookshelfBookRoots,
  listBookshelfCatalog,
  resolvePrimaryVaultPath,
  type LightweightBookshelfBookRef
} from "./bookshelf-roots";

export {
  clearBookCover,
  collectBookStats,
  computeCoverColorIndex,
  deleteBook,
  detectCoverImageFormat,
  listBookshelfBookRoots,
  listBookshelfCatalog,
  setBookCoverFromFile,
  setBookCoverPreset,
  validateDeletableBookshelfBook,
  type DeleteBookValidationOptions,
  type LightweightBookshelfBookRef
};

export function setPrimaryVaultFolder(
  settingsStore: AppSettingsStore,
  vaultPath: string
): BookshelfCatalogState {
  const realVault = resolveExistingDir(vaultPath, "主书库目录");
  if (detectWorkspaceMode(realVault) === "single-book") {
    throw new SandboxError(
      "SINGLE_BOOK_MODE",
      "所选目录为单部作品目录，请使用「导入本地作品」或选择包含多部作品的总书库目录"
    );
  }
  settingsStore.update({ primaryVaultPath: realVault });
  settingsStore.recordRecentWorkspace({
    path: realVault,
    name: basename(realVault) || realVault,
    mode: "vault"
  });
  return listBookshelfCatalog(settingsStore);
}

export function createBookshelfBook(
  settingsStore: AppSettingsStore,
  payload: {
    title: string;
    parentDir?: string;
    coverImagePath?: string;
    coverPresetId?: string;
  },
  options?: { defaultVaultOptions?: ResolveDefaultVaultPathOptions }
): {
  bookRoot: string;
  workspaceRoot: string;
  bookId: string;
  catalog: BookshelfCatalogState;
} {
  const title = validateNewBookTitle(payload.title);
  const validatedCover = payload.coverImagePath?.trim()
    ? readAndValidateCoverImage(payload.coverImagePath.trim())
    : null;
  const validatedPresetId =
    payload.coverPresetId !== undefined && payload.coverPresetId.trim() !== ""
      ? validateCoverPresetId(payload.coverPresetId)
      : undefined;

  const settings = settingsStore.load();
  let primaryVaultPath = resolvePrimaryVaultPath(settings);
  let initializedDefaultVaultPath: string | null = null;

  let targetParent: string;
  if (payload.parentDir?.trim()) {
    targetParent = resolveExistingDir(payload.parentDir.trim(), "目标存放目录");
  } else {
    if (!primaryVaultPath) {
      initializedDefaultVaultPath = prepareDefaultPrimaryVaultDir(options?.defaultVaultOptions);
      primaryVaultPath = initializedDefaultVaultPath;
    }
    targetParent = primaryVaultPath;
  }
  assertNotInsideProtectedBookTree(targetParent);

  const bookDir = resolve(targetParent, title);
  if (existsSync(bookDir)) {
    throw new SandboxError("BOOK_ALREADY_EXISTS", `作品目录已存在: ${title}`);
  }

  mkdirSync(bookDir, { recursive: false });
  let realBook: string;
  try {
    realBook = realpathSync(bookDir);
    if (!isStrictlyInside(targetParent, realBook)) {
      throw new SandboxError("PATH_TRAVERSAL", "新建作品目录越界");
    }

    scaffoldBookFolder(realBook, title, { includePresetSubfolders: true });
    seedStarterWhiteboardIfEmpty(realBook);

    if (validatedPresetId) {
      writeBookCoverPreset(realBook, validatedPresetId);
    }
    if (validatedCover) {
      writeValidatedCoverToBook(realBook, validatedCover);
    }
  } catch (err) {
    try {
      rmSync(bookDir, { recursive: true, force: true });
    } catch {
      // ignore rollback cleanup failure
    }
    throw err;
  }

  if (initializedDefaultVaultPath) {
    commitDefaultPrimaryVaultBinding(settingsStore, initializedDefaultVaultPath);
  }

  const inPrimaryVault = Boolean(primaryVaultPath && sameCanonicalPath(targetParent, primaryVaultPath));
  if (!inPrimaryVault) {
    settingsStore.addStandaloneBookPath(realBook);
  }

  return {
    bookRoot: realBook,
    workspaceRoot: inPrimaryVault ? primaryVaultPath! : realBook,
    bookId: inPrimaryVault ? title : ".",
    catalog: listBookshelfCatalog(settingsStore)
  };
}

export function importLocalBookFolder(
  settingsStore: AppSettingsStore,
  folderPath: string
): BookshelfCatalogState {
  const realFolder = resolveExistingDir(folderPath, "本地作品目录");
  const mode = detectWorkspaceMode(realFolder);
  if (mode === "vault") {
    settingsStore.recordRecentWorkspace({
      path: realFolder,
      name: basename(realFolder) || realFolder,
      mode: "vault"
    });
  } else {
    settingsStore.addStandaloneBookPath(realFolder);
  }
  return listBookshelfCatalog(settingsStore);
}

export function removeBookFromBookshelf(
  settingsStore: AppSettingsStore,
  bookRoot: string
): BookshelfCatalogState {
  assertSafePathInput(bookRoot, "作品目录");
  const canonicalTarget = canonicalizePath(bookRoot);
  const current = settingsStore.load();

  const matchesTarget = (raw: string) => {
    const canon = canonicalizePath(raw);
    return sameCanonicalPath(canon, canonicalTarget) || sameCanonicalPath(raw, bookRoot);
  };

  const wasListed =
    (current.standaloneBookPaths ?? []).some(matchesTarget) ||
    current.recentWorkspaces.some((r) => matchesTarget(r.path)) ||
    Boolean(current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath));
  if (!wasListed) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在书架记录中，无法移除");
  }

  const nextStandalone = (current.standaloneBookPaths ?? []).filter((p) => !matchesTarget(p));
  const nextRecent = current.recentWorkspaces.filter((r) => !matchesTarget(r.path));
  const nextLast =
    current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath)
      ? null
      : current.lastWorkspacePath;

  settingsStore.save({
    ...current,
    lastWorkspacePath: nextLast,
    recentWorkspaces: nextRecent,
    standaloneBookPaths: nextStandalone
  });

  return listBookshelfCatalog(settingsStore);
}

export function assertRegisteredBookshelfBook(
  settingsStore: AppSettingsStore,
  bookRoot: string
): string {
  const realBook = resolveExistingDir(bookRoot, "作品目录");
  const light = listBookshelfBookRoots(settingsStore);
  const found = light.books.some((b) => sameCanonicalPath(b.bookRoot, realBook));
  if (!found) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在当前书架中注册");
  }
  return realBook;
}
