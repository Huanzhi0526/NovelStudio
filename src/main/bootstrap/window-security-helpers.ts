import { BrowserWindow, dialog, shell } from "electron";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkspaceRenamedPair } from "../../shared/types";
import {
  assertExistingAncestorsInside,
  isSameOrInside,
  isStrictlyInside,
  SandboxError
} from "../book/book-sandbox-fs";
import { assertValidWorkspaceRelParts } from "../book/workspace-file-io";
import { detectWorkspaceMode } from "../book/workspace-scope";
import { canonicalizePath, sameCanonicalPath, samePathString } from "../utils/path-utils";

export function applyRenamedPairsToPath(
  relPath: string,
  pairs: readonly WorkspaceRenamedPair[]
): string {
  for (const pair of pairs) {
    if (relPath === pair.from) return pair.to;
    if (relPath.startsWith(`${pair.from}/`)) {
      return `${pair.to}${relPath.slice(pair.from.length)}`;
    }
  }
  return relPath;
}

export function isAllowedAppNavigation(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const devUrl = process.env["ELECTRON_RENDERER_URL"];
    if (devUrl) {
      return parsed.origin === new URL(devUrl).origin;
    }
    if (parsed.protocol !== "file:") return false;
    const expectedHtml = resolve(join(__dirname, "../renderer/index.html"));
    const targetPath = resolve(fileURLToPath(parsed));
    return process.platform === "win32"
      ? targetPath.toLowerCase() === expectedHtml.toLowerCase()
      : targetPath === expectedHtml;
  } catch {
    return false;
  }
}

export function attachExternalLinkHandler(win: BrowserWindow): void {
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedAppNavigation(url)) {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore malformed URLs
    }
    return { action: "deny" };
  });
}

export function createSharedWebPreferences(): Electron.WebPreferences {
  return {
    preload: join(__dirname, "../preload/index.js"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true
  };
}

export function loadRendererTarget(win: BrowserWindow, hash?: string): void {
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    const cleanUrl = hash ? `${devUrl.replace(/#.*$/, "")}#${hash}` : devUrl;
    void win.loadURL(cleanUrl);
    return;
  }
  const htmlPath = join(__dirname, "../renderer/index.html");
  if (hash) {
    void win.loadFile(htmlPath, { hash });
  } else {
    void win.loadFile(htmlPath);
  }
}

export async function promptUnresponsiveWindowForceClose(win: unknown): Promise<boolean> {
  const bw = BrowserWindow.fromWebContents((win as BrowserWindow).webContents);
  const msgOpts = {
    type: "warning" as const,
    title: "窗口无响应",
    message:
      "当前窗口长时间未响应关闭检查，是否强制关闭？（未保存的改动将由草稿恢复机制尽力保留）",
    buttons: ["继续等待", "强制关闭"],
    defaultId: 0,
    cancelId: 0
  };
  const res = bw
    ? await dialog.showMessageBox(bw, msgOpts)
    : await dialog.showMessageBox(msgOpts);
  return res.response === 1;
}

export function verifyUnredirectedDir(dirPath: string): string | null {
  try {
    const resolved = resolve(dirPath);
    const lst = lstatSync(resolved);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
    const live = realpathSync(resolved);
    return samePathString(live, resolved) ? live : null;
  } catch {
    return null;
  }
}

export function makePopoutFileKey(
  workspaceRoot: string,
  relPath: string,
  bookRoot: string | null
): string {
  return `${workspaceRoot}::${bookRoot ?? ""}::${relPath}`;
}

export function resolveAuthorizedPopoutBookRoot(
  workspaceRoot: string,
  relPath: string,
  authorizedBookRoot?: string
): string | null {
  if (authorizedBookRoot === undefined) {
    return resolveCanonicalBookRootForFile(workspaceRoot, relPath);
  }
  const verifiedWorkspace = verifyUnredirectedDir(workspaceRoot);
  if (!verifiedWorkspace) {
    throw new SandboxError("STALE_BINDING", "绑定的工作区根目录已失效或被重定向");
  }
  const verifiedBook = verifyUnredirectedDir(authorizedBookRoot);
  if (!verifiedBook || !isSameOrInside(verifiedWorkspace, verifiedBook)) {
    throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "授权作品目录已失效或超出工作区边界");
  }
  const parts = assertValidWorkspaceRelParts(relPath);
  const destAbs = resolve(verifiedWorkspace, ...parts);
  if (!isStrictlyInside(verifiedBook, destAbs)) {
    throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "目标文档超出授权作品边界");
  }
  assertExistingAncestorsInside(verifiedBook, destAbs);
  if (existsSync(destAbs) && !isStrictlyInside(verifiedBook, realpathSync(destAbs))) {
    throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "目标文档符号链接逃逸授权作品边界");
  }
  return verifiedBook;
}

export function matchesFilePopoutBinding(
  binding: { workspaceRoot: string; relPath: string; bookRoot: string | null } | undefined,
  workspaceRoot: string,
  relPath: string,
  bookRoot: string | null
): boolean {
  if (!binding) return false;
  if (!samePathString(binding.workspaceRoot, workspaceRoot) || binding.relPath !== relPath) {
    return false;
  }
  if (!bookRoot) return binding.bookRoot === null;
  return Boolean(
    binding.bookRoot &&
      samePathString(binding.bookRoot, bookRoot) &&
      verifyUnredirectedDir(binding.bookRoot)
  );
}

export function matchesBoardPopoutBinding(
  binding: { workspaceRoot: string; bookRoot: string } | undefined,
  workspaceRoot: string | undefined,
  bookRoot: string | undefined
): boolean {
  if (!bookRoot) return true;
  if (!binding || !samePathString(binding.bookRoot, bookRoot)) return false;
  if (workspaceRoot && !samePathString(binding.workspaceRoot, workspaceRoot)) return false;
  return Boolean(verifyUnredirectedDir(binding.bookRoot));
}

export function computeRemappedPopoutFileBinding(
  binding: { workspaceRoot: string; relPath: string; bookRoot: string | null },
  liveRoot: string,
  pairs: readonly WorkspaceRenamedPair[]
): { nextRel: string; nextBookRoot: string } | null {
  if (!samePathString(binding.workspaceRoot, liveRoot) || !verifyUnredirectedDir(binding.workspaceRoot)) {
    return null;
  }
  if (!binding.bookRoot) return null;
  const nextRel = applyRenamedPairsToPath(binding.relPath, pairs);
  if (nextRel === binding.relPath) return null;

  // Derive nextBookRoot strictly from the stored book binding (never widen a child book to vault root).
  let nextBookRoot: string | null = null;
  if (samePathString(binding.bookRoot, binding.workspaceRoot)) {
    nextBookRoot = verifyUnredirectedDir(binding.bookRoot);
  } else if (isStrictlyInside(binding.workspaceRoot, binding.bookRoot)) {
    const oldBookName = basename(binding.bookRoot);
    const topRename = pairs.find(
      (p) => p.from === oldBookName && p.to && !p.to.includes("/") && !p.to.includes("\\")
    );
    const candidateBook = topRename ? join(binding.workspaceRoot, topRename.to) : binding.bookRoot;
    const verifiedBook = verifyUnredirectedDir(candidateBook);
    if (verifiedBook && isStrictlyInside(binding.workspaceRoot, verifiedBook)) {
      nextBookRoot = verifiedBook;
    }
  }
  if (!nextBookRoot) return null;
  try {
    const destAbs = resolve(binding.workspaceRoot, ...assertValidWorkspaceRelParts(nextRel));
    if (!isStrictlyInside(nextBookRoot, destAbs)) return null;
    assertExistingAncestorsInside(nextBookRoot, destAbs);
    if (existsSync(destAbs) && !isStrictlyInside(nextBookRoot, realpathSync(destAbs))) return null;
  } catch {
    return null;
  }
  return { nextRel, nextBookRoot };
}

export function resolveCanonicalBookRootForFile(
  workspaceRoot: string,
  relPath: string
): string | null {
  try {
    const wsRoot = canonicalizePath(workspaceRoot);
    if (!existsSync(wsRoot) || !statSync(wsRoot).isDirectory()) return null;
    if (detectWorkspaceMode(wsRoot) === "single-book") {
      return wsRoot;
    }
    const parts = assertValidWorkspaceRelParts(relPath);
    if (parts.length < 2) return null;
    const candidateBook = join(wsRoot, parts[0]);
    if (!existsSync(candidateBook) || lstatSync(candidateBook).isSymbolicLink()) return null;
    const realBook = realpathSync(candidateBook);
    if (!samePathString(realBook, candidateBook)) return null;
    if (!isStrictlyInside(wsRoot, realBook) || !statSync(realBook).isDirectory()) {
      return null;
    }
    return realBook;
  } catch {
    return null;
  }
}

export function broadcastEntriesRenamedToWindows(params: {
  workspaceRoot: string;
  pairs: readonly WorkspaceRenamedPair[];
  bookRoot?: string;
  isMainWindowSender: (wcId: number) => boolean;
  getActiveWorkspaceRoot: () => string | null;
  popoutFileBindings: ReadonlyMap<number, { workspaceRoot: string; relPath: string; bookRoot: string | null }>;
  popoutBoardBindings: ReadonlyMap<number, { workspaceRoot: string; bookRoot: string }>;
}): void {
  if (params.pairs.length === 0) return;
  const canonicalRoot = canonicalizePath(params.workspaceRoot);
  const pinnedBook = params.bookRoot ? resolve(params.bookRoot) : null;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const wcId = win.webContents.id;
    if (params.isMainWindowSender(wcId)) {
      const activeRoot = params.getActiveWorkspaceRoot();
      if (activeRoot && sameCanonicalPath(activeRoot, canonicalRoot)) {
        win.webContents.send("workspace:entriesRenamed", {
          workspaceRoot: canonicalRoot,
          pairs: params.pairs
        });
      }
      continue;
    }
    const fileBinding = params.popoutFileBindings.get(wcId);
    if (
      fileBinding &&
      samePathString(fileBinding.workspaceRoot, canonicalRoot) &&
      (!pinnedBook || (fileBinding.bookRoot && samePathString(fileBinding.bookRoot, pinnedBook) && verifyUnredirectedDir(fileBinding.bookRoot)))
    ) {
      const matched = params.pairs.filter(
        (p) =>
          fileBinding.relPath === p.to ||
          fileBinding.relPath.startsWith(`${p.to}/`) ||
          fileBinding.relPath === p.from ||
          fileBinding.relPath.startsWith(`${p.from}/`)
      );
      if (matched.length > 0) {
        win.webContents.send("workspace:entriesRenamed", {
          workspaceRoot: canonicalRoot,
          pairs: matched
        });
      }
      continue;
    }
    const boardBinding = params.popoutBoardBindings.get(wcId);
    if (
      boardBinding &&
      samePathString(boardBinding.workspaceRoot, canonicalRoot) &&
      (!pinnedBook || (samePathString(boardBinding.bookRoot, pinnedBook) && verifyUnredirectedDir(boardBinding.bookRoot)))
    ) {
      const bookName = basename(boardBinding.bookRoot);
      const bookPrefix = samePathString(boardBinding.bookRoot, canonicalRoot)
        ? ""
        : `${bookName}/`;
      const matched = bookPrefix
        ? params.pairs.filter(
            (p) =>
              p.from === bookName ||
              p.to === bookName ||
              p.from.startsWith(bookPrefix) ||
              p.to.startsWith(bookPrefix)
          )
        : [...params.pairs];
      if (matched.length > 0) {
        win.webContents.send("workspace:entriesRenamed", {
          workspaceRoot: canonicalRoot,
          pairs: matched
        });
      }
    }
  }
}
