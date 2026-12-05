import type { BrowserWindow } from "electron";
import type { KbConnectorOverview, KbOverview, KbTreeResult } from "../../shared/types";
import { isSameOrInside, SandboxError } from "../book/book-sandbox-fs";
import { resolveExistingDir } from "../book/workspace-scope";
import { samePathString } from "../utils/path-utils";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { assertRegisteredBookshelfBook } from "../workspace/bookshelf-catalog";
import { assertStoredDirUnredirected } from "./workspace-request-helpers";

export interface KbSenderAuthDeps {
  getMainWindow: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  settingsStore?: AppSettingsStore;
}

export function stripKbOverviewBookScopesForPopout(overview: KbOverview): KbOverview {
  return {
    ...overview,
    mounts: overview.mounts.map((m) => ({
      ...m,
      bookScopes: {}
    }))
  };
}

export function stripKbTreeBookScopesForPopout(tree: KbTreeResult): KbTreeResult {
  return {
    ...tree,
    mounts: tree.mounts.map((m) => ({
      ...m,
      bookScopes: {}
    }))
  };
}

export function stripConnectorOverviewBookScopesForPopout(
  overview: KbConnectorOverview
): KbConnectorOverview {
  return {
    ...overview,
    connectors: overview.connectors.map((c) => ({
      ...c,
      bookScopes: {}
    }))
  };
}

/**
 * Authorizes an optional bookKey supplied by renderer IPC against the sender's
 * bound popout book root, active workspace root, or (main-window only) registered
 * bookshelf catalog so a renderer cannot spoof or probe another book's KB scope.
 */
export function resolveAuthorizedKbBookKey(
  getWorkspaceRoot: () => string | null,
  raw: unknown,
  options?: {
    allowBookshelfCatalog?: AppSettingsStore | null;
    boundBookRoot?: string | null;
  }
): string | null {
  if (options?.boundBookRoot) {
    const boundRoot = assertStoredDirUnredirected(options.boundBookRoot, "作品根目录");
    if (typeof raw !== "string") return boundRoot;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "__global__") return boundRoot;
    if (trimmed.includes("\0")) {
      throw new SandboxError("INVALID_ARGUMENT", "作品路径无效");
    }
    const requestedBook = resolveExistingDir(trimmed, "作品根目录");
    if (!samePathString(requestedBook, boundRoot)) {
      throw new SandboxError("PATH_TRAVERSAL", "副窗口仅允许访问所属作品的知识库");
    }
    return boundRoot;
  }

  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "__global__") return null;
  if (trimmed.includes("\0")) {
    throw new SandboxError("INVALID_ARGUMENT", "作品路径无效");
  }
  const active = getWorkspaceRoot();
  if (active) {
    const workspaceRoot = resolveExistingDir(active, "工作区根目录");
    const bookRoot = resolveExistingDir(trimmed, "作品根目录");
    if (isSameOrInside(workspaceRoot, bookRoot)) {
      return bookRoot;
    }
    if (options?.allowBookshelfCatalog) {
      return assertRegisteredBookshelfBook(options.allowBookshelfCatalog, bookRoot);
    }
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }
  if (options?.allowBookshelfCatalog) {
    return assertRegisteredBookshelfBook(options.allowBookshelfCatalog, trimmed);
  }
  throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
}

export function createKbSenderAuth(deps: KbSenderAuthDeps) {
  const isMainSender = (senderId: number): boolean => {
    const mainWin = deps.getMainWindow();
    return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.webContents.id === senderId);
  };

  const resolveBookForSender = (senderId: number, rawBookKey: unknown): string | null => {
    const main = isMainSender(senderId);
    const boundBookRoot = main ? null : deps.getBoundBookRootForSender?.(senderId) ?? null;
    if (!main && !boundBookRoot) {
      throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "未绑定作品的副窗口禁止访问知识库作用域");
    }
    const verifiedBoundBook = boundBookRoot
      ? assertStoredDirUnredirected(boundBookRoot, "作品根目录")
      : null;
    return resolveAuthorizedKbBookKey(() => deps.getWorkspaceRootForSender(senderId), rawBookKey, {
      allowBookshelfCatalog: main ? deps.settingsStore ?? null : null,
      boundBookRoot: verifiedBoundBook
    });
  };

  return { isMainSender, resolveBookForSender };
}
