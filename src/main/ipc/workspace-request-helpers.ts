import type { BrowserWindow } from "electron";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { BOOK_CONFIG_DIR, CARDS_CONFIG_FILENAME } from "../../shared/brand";
import type {
  AppSettings,
  WorkspaceChangeEvent,
  WorkspaceRenamedPair
} from "../../shared/types";
import {
  assertExistingAncestorsInside,
  isSameOrInside,
  isStrictlyInside,
  SandboxError
} from "../book/book-sandbox-fs";
import { assertValidWorkspaceRelParts, normalizeWorkspaceRelPath } from "../book/workspace-file-io";
import { readWorkspaceFile } from "../book/workspace-fs";
import { resolveExistingDir } from "../book/workspace-scope";
import { sameCanonicalPath, samePathString } from "../utils/path-utils";

export interface PopoutFileBinding {
  workspaceRoot: string;
  relPath: string;
  bookRoot?: string | null;
}

export interface PopoutBoardBinding {
  workspaceRoot: string;
  bookRoot: string;
}

export type FileAccessMode = "read" | "write" | "rename" | "open-popout";

export class WorkspaceSelfWriteTracker {
  private readonly recentSelfWrites = new Map<string, { expiresAt: number; contentHash: string }>();

  private normalizeKey(workspaceRoot: string, relPath: string): string {
    const candidate = resolve(workspaceRoot, ...relPath.split(/[\\/]+/).filter(Boolean));
    let canonical = candidate;
    try {
      canonical = realpathSync(candidate);
    } catch {
      canonical = candidate;
    }
    return process.platform === "win32" ? canonical.toLowerCase() : canonical;
  }

  record(workspaceRoot: string, relPath: string, contentHash: string): void {
    const now = Date.now();
    for (const [k, entry] of this.recentSelfWrites.entries()) {
      if (entry.expiresAt <= now) this.recentSelfWrites.delete(k);
    }
    this.recentSelfWrites.set(this.normalizeKey(workspaceRoot, relPath), {
      expiresAt: now + 1200,
      contentHash
    });
  }

  isSuppressed(workspaceRoot: string, ev: WorkspaceChangeEvent): boolean {
    if (ev.type !== "change") return false;
    const now = Date.now();
    const key = this.normalizeKey(workspaceRoot, ev.relPath);
    const entry = this.recentSelfWrites.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= now) {
      this.recentSelfWrites.delete(key);
      return false;
    }
    try {
      const disk = readWorkspaceFile(workspaceRoot, ev.relPath);
      if (disk.contentHash === entry.contentHash) {
        return true;
      }
      this.recentSelfWrites.delete(key);
      return false;
    } catch {
      return false;
    }
  }
}

export interface AuthorizedFileTarget {
  workspaceRoot: string;
  restrictToDir?: string;
}

export function assertStoredDirUnredirected(storedCanonicalDir: string, label = "目录"): string {
  let lst;
  try {
    lst = lstatSync(storedCanonicalDir);
  } catch {
    throw new SandboxError("STALE_BINDING", `绑定的${label}已失效或不存在`);
  }
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", `绑定的${label}已被重定向为符号链接或非目录`);
  }
  const liveReal = realpathSync(storedCanonicalDir);
  // Compare directly against the stored canonical string (NEVER re-realpath the stored side!).
  if (!samePathString(liveReal, storedCanonicalDir)) {
    throw new SandboxError("STALE_BINDING", `绑定的${label}路径身份已发生偏移`);
  }
  return storedCanonicalDir;
}

export function assertRelPathInsideBook(
  storedWorkspaceRoot: string,
  storedBookRoot: string,
  relPath: string,
  forbiddenMessage = "副窗口仅允许访问其绑定作品内的文件"
): string {
  // Share exact path validation/splitting with workspace-file-io (no .trim() mismatch).
  const parts = assertValidWorkspaceRelParts(relPath);
  const realWorkspace = assertStoredDirUnredirected(storedWorkspaceRoot, "工作区根目录");
  const realBook = assertStoredDirUnredirected(storedBookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspace, realBook)) {
    throw new SandboxError("STALE_BINDING", "绑定的作品目录不在绑定工作区内");
  }
  const candidateAbs = resolve(realWorkspace, ...parts);
  if (!isStrictlyInside(realBook, candidateAbs)) {
    throw new SandboxError("FORBIDDEN_BOOK_SCOPE", forbiddenMessage);
  }
  assertExistingAncestorsInside(realBook, candidateAbs);
  if (existsSync(candidateAbs)) {
    const realTarget = realpathSync(candidateAbs);
    if (!isStrictlyInside(realBook, realTarget)) {
      throw new SandboxError("FORBIDDEN_BOOK_SCOPE", forbiddenMessage);
    }
  }
  return parts.join("/");
}

export function resolveAuthorizedFileAccess(options: {
  relPath: string;
  mode?: FileAccessMode;
  requestedWorkspaceRoot?: string;
  isMainWindow: boolean;
  popoutBinding: PopoutFileBinding | null;
  popoutBoardBinding?: PopoutBoardBinding | null;
  boundBookRoot?: string | null;
  requireActiveRoot: () => string;
}): AuthorizedFileTarget {
  const mode: FileAccessMode = options.mode ?? "read";
  const normalizedRel = normalizeWorkspaceRelPath(options.relPath);

  if (options.isMainWindow) {
    const active = options.requireActiveRoot();
    if (options.requestedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(options.requestedWorkspaceRoot.trim(), "工作区根目录");
      if (!sameCanonicalPath(reqReal, active)) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
      }
    }
    return { workspaceRoot: active };
  }

  const fileBinding = options.popoutBinding;
  if (fileBinding) {
    const boundReal = assertStoredDirUnredirected(fileBinding.workspaceRoot, "工作区根目录");
    if (options.requestedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(options.requestedWorkspaceRoot.trim(), "工作区根目录");
      if (!sameCanonicalPath(reqReal, boundReal)) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
      }
    }
    const effectiveBookRoot = fileBinding.bookRoot ?? options.boundBookRoot ?? null;
    if (!effectiveBookRoot) {
      throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "副窗口缺少有效作品绑定，已拒绝访问");
    }
    if (mode !== "open-popout") {
      const boundRel = normalizeWorkspaceRelPath(fileBinding.relPath);
      if (normalizedRel !== boundRel) {
        throw new SandboxError("FORBIDDEN_PATH", "副窗口仅允许访问绑定的文件");
      }
    }
    assertRelPathInsideBook(
      boundReal,
      effectiveBookRoot,
      options.relPath,
      mode === "open-popout"
        ? "副窗口仅允许弹出其绑定作品内的文档"
        : "副窗口目标文件超出绑定作品边界"
    );
    return { workspaceRoot: boundReal, restrictToDir: effectiveBookRoot };
  }

  const boardBinding = options.popoutBoardBinding ?? null;
  if (boardBinding) {
    const boundReal = assertStoredDirUnredirected(boardBinding.workspaceRoot, "工作区根目录");
    if (options.requestedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(options.requestedWorkspaceRoot.trim(), "工作区根目录");
      if (!sameCanonicalPath(reqReal, boundReal)) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
      }
    }
    if (mode === "write" || mode === "rename") {
      throw new SandboxError("FORBIDDEN_WINDOW", "白板副窗口禁止修改或重命名工作区文件");
    }
    assertRelPathInsideBook(
      boundReal,
      boardBinding.bookRoot,
      options.relPath,
      mode === "open-popout"
        ? "白板副窗口仅允许弹出其绑定作品内的文档"
        : "白板副窗口仅允许读取其绑定作品内的文件"
    );
    return { workspaceRoot: boundReal, restrictToDir: boardBinding.bookRoot };
  }

  throw new SandboxError("FORBIDDEN_WINDOW", "未授权窗口禁止访问工作区文件");
}

export function resolveFileRequestWorkspaceRoot(
  options: Parameters<typeof resolveAuthorizedFileAccess>[0]
): string {
  return resolveAuthorizedFileAccess(options).workspaceRoot;
}

export function isPathInsideKnownVault(settings: AppSettings, realRoot: string): boolean {
  const candidateVaults: string[] = [];
  if (settings.primaryVaultPath) candidateVaults.push(settings.primaryVaultPath);
  if (settings.lastWorkspacePath) candidateVaults.push(settings.lastWorkspacePath);
  for (const recent of settings.recentWorkspaces) {
    if (recent.mode === "vault") candidateVaults.push(recent.path);
  }
  for (const vaultCandidate of candidateVaults) {
    try {
      const realVault = resolveExistingDir(vaultCandidate, "主书库目录");
      if (isStrictlyInside(realVault, realRoot)) {
        return true;
      }
    } catch {
      // ignore stale path
    }
  }
  return false;
}

export function buildNormalizedRelPathPairs(
  workspaceRoot: string,
  bookRoot: string,
  dirRelPath: string,
  renamed: ReadonlyArray<{ from: string; to: string }>
): { realBook: string; renamedRelPaths: WorkspaceRenamedPair[] } {
  const realBook = resolveExistingDir(bookRoot, "作品目录");
  const relBook = relative(workspaceRoot, realBook).replace(/\\/g, "/");
  const wsDirPrefix = [relBook, dirRelPath === "." ? "" : dirRelPath].filter(Boolean).join("/");
  const renamedRelPaths: WorkspaceRenamedPair[] = renamed.map((item) => ({
    from: wsDirPrefix ? `${wsDirPrefix}/${item.from}` : item.from,
    to: wsDirPrefix ? `${wsDirPrefix}/${item.to}` : item.to
  }));
  return { realBook, renamedRelPaths };
}

export function broadcastWorkspaceChangedToWindows(params: {
  windows: readonly BrowserWindow[];
  events: readonly WorkspaceChangeEvent[];
  excludeSenderId?: number;
  isMainSender: (senderId: number) => boolean;
  activeRoot: string | null;
  getPopoutFileBinding?: (senderId: number) => PopoutFileBinding | null;
  getPopoutBoardBinding?: (senderId: number) => PopoutBoardBinding | null;
}): void {
  if (params.events.length === 0) return;
  for (const win of params.windows) {
    if (win.isDestroyed()) continue;
    const wcId = win.webContents.id;
    if (params.excludeSenderId !== undefined && wcId === params.excludeSenderId) continue;

    if (params.isMainSender(wcId)) {
      const matched = params.activeRoot
        ? params.events.filter(
            (ev) => !ev.workspaceRoot || samePathString(ev.workspaceRoot, params.activeRoot!)
          )
        : [];
      if (matched.length > 0) win.webContents.send("workspace:changed", matched);
      continue;
    }

    const fileBinding = params.getPopoutFileBinding?.(wcId) ?? null;
    if (fileBinding) {
      try {
        const realWs = assertStoredDirUnredirected(fileBinding.workspaceRoot, "工作区根目录");
        if (!fileBinding.bookRoot) continue;
        const realBook = assertStoredDirUnredirected(fileBinding.bookRoot, "作品根目录");
        const boundRel = normalizeWorkspaceRelPath(fileBinding.relPath);
        const matched = params.events.filter((ev) => {
          if (!ev.workspaceRoot || !samePathString(ev.workspaceRoot, realWs)) return false;
          try {
            if (normalizeWorkspaceRelPath(ev.relPath) !== boundRel) return false;
            assertRelPathInsideBook(realWs, realBook, ev.relPath);
            return true;
          } catch {
            return false;
          }
        });
        if (matched.length > 0) win.webContents.send("workspace:changed", matched);
      } catch {
        // ignore stale or redirected popout binding
      }
      continue;
    }

    const boardBinding = params.getPopoutBoardBinding?.(wcId) ?? null;
    if (boardBinding) {
      try {
        const realWs = assertStoredDirUnredirected(boardBinding.workspaceRoot, "工作区根目录");
        const realBook = assertStoredDirUnredirected(boardBinding.bookRoot, "作品根目录");
        const expectedCardsAbs = resolve(realBook, BOOK_CONFIG_DIR, CARDS_CONFIG_FILENAME);
        const isBoundBookCardsConfig = (relPath: string): boolean => {
          if (!relPath || relPath.includes("\0")) return false;
          const parts = relPath.split(/[\\/]+/).filter(Boolean);
          if (parts.length === 0 || parts.includes(".") || parts.includes("..")) return false;
          const candidateAbs = resolve(realWs, ...parts);
          if (!samePathString(candidateAbs, expectedCardsAbs)) return false;
          assertExistingAncestorsInside(realBook, candidateAbs);
          if (existsSync(candidateAbs)) {
            const realTarget = realpathSync(candidateAbs);
            if (!isStrictlyInside(realBook, realTarget)) return false;
          }
          return true;
        };
        const matched = params.events.filter((ev) => {
          if (!ev.workspaceRoot || !samePathString(ev.workspaceRoot, realWs)) return false;
          try {
            if (isBoundBookCardsConfig(ev.relPath)) return true;
            assertRelPathInsideBook(realWs, realBook, ev.relPath);
            return true;
          } catch {
            return false;
          }
        });
        if (matched.length > 0) win.webContents.send("workspace:changed", matched);
      } catch {
        // ignore stale or redirected popout binding
      }
    }
  }
}
