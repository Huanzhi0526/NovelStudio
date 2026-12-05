import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type { AppSettings, BookshelfBookEntry, BookshelfCatalogState } from "../../shared/types";
import { isStrictlyInside, walkMarkdownFiles } from "../book/book-sandbox-fs";
import {
  detectWorkspaceMode,
  listWorkspaceBooks,
  resolveExistingDir
} from "../book/workspace-scope";
import { normalizePathKey } from "../utils/path-utils";
import type { AppSettingsStore } from "./app-settings-store";
import { DEFAULT_VAULT_FOLDER_NAME, resolveDefaultVaultPath } from "./default-vault-path";
import {
  computeCoverColorIndex,
  readBookCoverDataUrl,
  readBookCoverPresetId
} from "./bookshelf-cover-ops";

export interface LightweightBookshelfBookRef {
  id: string;
  title: string;
  bookRoot: string;
  workspaceRoot: string;
  workspaceMode: "vault" | "single-book";
  source: "primary-vault" | "standalone";
}

export function tryCanonicalizeExistingDir(rawPath: string | null | undefined): string | null {
  if (!rawPath || !rawPath.trim()) return null;
  try {
    return resolveExistingDir(rawPath.trim(), "目录");
  } catch {
    return null;
  }
}

export function collectBookStats(realBookRoot: string): {
  wordCount: number;
  chapterCount: number;
  updatedAt: string;
} {
  let wordCount = 0;
  let chapterCount = 0;
  let maxMtimeMs = 0;
  try {
    maxMtimeMs = statSync(realBookRoot).mtimeMs;
  } catch {
    maxMtimeMs = Date.now();
  }

  const manuscriptDir = join(realBookRoot, MANUSCRIPT_DIR_NAME);
  if (existsSync(manuscriptDir) && !lstatSync(manuscriptDir).isSymbolicLink()) {
    try {
      const realManuscript = realpathSync(manuscriptDir);
      if (isStrictlyInside(realBookRoot, realManuscript) && statSync(realManuscript).isDirectory()) {
        walkMarkdownFiles(realBookRoot, realManuscript, MANUSCRIPT_DIR_NAME, new Set(), (realFile) => {
          chapterCount += 1;
          try {
            const raw = readFileSync(realFile, "utf8");
            wordCount += countNovelNetWords(raw);
            const st = statSync(realFile);
            if (st.mtimeMs > maxMtimeMs) {
              maxMtimeMs = st.mtimeMs;
            }
          } catch {
            // ignore unreadable chapter
          }
        });
      }
    } catch {
      // ignore invalid manuscript dir
    }
  }

  return {
    wordCount,
    chapterCount,
    updatedAt: new Date(maxMtimeMs || Date.now()).toISOString()
  };
}

export function resolvePrimaryVaultPath(settings: AppSettings): string | null {
  const explicitReal = tryCanonicalizeExistingDir(settings.primaryVaultPath);
  if (explicitReal && detectWorkspaceMode(explicitReal) === "vault") {
    return explicitReal;
  }
  const lastReal = tryCanonicalizeExistingDir(settings.lastWorkspacePath);
  if (lastReal && detectWorkspaceMode(lastReal) === "vault") {
    return lastReal;
  }
  for (const recent of settings.recentWorkspaces) {
    if (recent.mode !== "vault") continue;
    const realRecent = tryCanonicalizeExistingDir(recent.path);
    if (realRecent && detectWorkspaceMode(realRecent) === "vault") {
      return realRecent;
    }
  }
  return null;
}

function buildBookshelfEntry(params: {
  id: string;
  title: string;
  realBookRoot: string;
  workspaceRoot: string;
  workspaceMode: "vault" | "single-book";
  source: "primary-vault" | "standalone";
}): BookshelfBookEntry {
  const stats = collectBookStats(params.realBookRoot);
  const coverDataUrl = readBookCoverDataUrl(params.realBookRoot);
  const coverPresetId = readBookCoverPresetId(params.realBookRoot);
  return {
    id: params.id,
    title: params.title,
    bookRoot: params.realBookRoot,
    workspaceRoot: params.workspaceRoot,
    workspaceMode: params.workspaceMode,
    source: params.source,
    wordCount: stats.wordCount,
    chapterCount: stats.chapterCount,
    updatedAt: stats.updatedAt,
    ...(coverDataUrl ? { coverDataUrl } : {}),
    ...(coverPresetId ? { coverPresetId } : {}),
    coverColorIndex: computeCoverColorIndex(params.title)
  };
}

export function listBookshelfBookRoots(settingsStore: AppSettingsStore): {
  primaryVaultPath: string | null;
  primaryVaultName: string | null;
  books: LightweightBookshelfBookRef[];
} {
  const settings = settingsStore.load();
  const primaryVaultPath = resolvePrimaryVaultPath(settings);
  const primaryVaultName = primaryVaultPath ? basename(primaryVaultPath) || primaryVaultPath : null;
  const byKey = new Map<string, LightweightBookshelfBookRef>();

  if (primaryVaultPath) {
    const { books } = listWorkspaceBooks(primaryVaultPath);
    for (const book of books) {
      const key = normalizePathKey(book.bookRoot);
      if (byKey.has(key)) continue;
      byKey.set(key, {
        id: book.id,
        title: book.title,
        bookRoot: book.bookRoot,
        workspaceRoot: primaryVaultPath,
        workspaceMode: "vault",
        source: "primary-vault"
      });
    }
  }

  const standaloneCandidates = [
    ...(settings.standaloneBookPaths ?? []),
    ...settings.recentWorkspaces.filter((r) => r.mode === "single-book").map((r) => r.path)
  ];

  for (const rawPath of standaloneCandidates) {
    const realBook = tryCanonicalizeExistingDir(rawPath);
    if (!realBook) continue;
    if (detectWorkspaceMode(realBook) !== "single-book") continue;
    const key = normalizePathKey(realBook);
    if (byKey.has(key)) continue;
    const title = basename(realBook) || realBook;
    byKey.set(key, {
      id: ".",
      title,
      bookRoot: realBook,
      workspaceRoot: realBook,
      workspaceMode: "single-book",
      source: "standalone"
    });
  }

  return {
    primaryVaultPath,
    primaryVaultName,
    books: Array.from(byKey.values())
  };
}

export function listBookshelfCatalog(settingsStore: AppSettingsStore): BookshelfCatalogState {
  const light = listBookshelfBookRoots(settingsStore);
  const books = light.books
    .map((item) =>
      buildBookshelfEntry({
        id: item.id,
        title: item.title,
        realBookRoot: item.bookRoot,
        workspaceRoot: item.workspaceRoot,
        workspaceMode: item.workspaceMode,
        source: item.source
      })
    )
    .sort((a, b) => {
      const cmp = b.updatedAt.localeCompare(a.updatedAt);
      return cmp !== 0 ? cmp : a.title.localeCompare(b.title, "zh-CN");
    });

  const defaultVaultPath = light.primaryVaultPath === null ? resolveDefaultVaultPath() : undefined;

  return {
    primaryVaultPath: light.primaryVaultPath,
    primaryVaultName: light.primaryVaultName,
    ...(defaultVaultPath
      ? {
          defaultVaultPath,
          defaultVaultName: DEFAULT_VAULT_FOLDER_NAME
        }
      : {}),
    books
  };
}
