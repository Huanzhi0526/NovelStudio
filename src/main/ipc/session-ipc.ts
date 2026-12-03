import { type BrowserWindow, ipcMain } from "electron";
import { basename, dirname } from "node:path";
import type {
  DraftRecoveryEntry,
  IpcResult,
  WorkspaceSessionState,
  WorkspaceTemplateItem,
  WorkspaceViewState
} from "../../shared/types";
import { isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import { listCustomTemplates } from "../book/template-scanner";
import { detectWorkspaceMode, resolveExistingDir } from "../book/workspace-scope";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { DraftRecoveryStore } from "../workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "../workspace/workspace-session-store";
import { resolveScopedBook, wrapIpc } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";
import type { PopoutFileBinding } from "./workspace-ipc";

export interface SessionIpcDeps {
  draftStore: DraftRecoveryStore;
  sessionStore: WorkspaceSessionStore;
  settingsStore?: AppSettingsStore;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getMainWindow: () => BrowserWindow | null;
  getPopoutFileBinding?: (senderId: number) => PopoutFileBinding | null;
}

function normalizeRel(raw: string): string {
  return String(raw ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .join("/");
}

export function registerSessionIpcHandlers(deps: SessionIpcDeps): void {
  const resolveAuthorizedRoot = (senderId: number, explicitRoot?: string): string => {
    const bound = deps.getWorkspaceRootForSender(senderId);
    if (!bound) {
      throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开小说工作区文件夹");
    }
    const realBound = resolveExistingDir(bound, "工作区根目录");
    if (explicitRoot?.trim()) {
      const realExplicit = resolveExistingDir(explicitRoot.trim(), "工作区根目录");
      if (realExplicit !== realBound) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
      }
    }
    return realBound;
  };

  const assertPopoutDraftScope = (senderId: number, relPath?: string): PopoutFileBinding | null => {
    const binding = deps.getPopoutFileBinding?.(senderId) ?? null;
    if (!binding) return null;
    if (relPath !== undefined && normalizeRel(relPath) !== normalizeRel(binding.relPath)) {
      throw new SandboxError("FORBIDDEN_PATH", "副窗口仅允许访问绑定文件的草稿");
    }
    return binding;
  };

  ipcMain.handle(
    "drafts:save",
    (
      event,
      payload: {
        workspaceRoot?: string;
        relPath: string;
        baseContentHash?: string;
        content: string;
      }
    ): Promise<IpcResult<DraftRecoveryEntry>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        assertPopoutDraftScope(event.sender.id, payload?.relPath);
        const root = resolveAuthorizedRoot(event.sender.id, payload?.workspaceRoot);
        return deps.draftStore.saveDraft({
          workspaceRoot: root,
          relPath: payload.relPath,
          baseContentHash: payload.baseContentHash,
          content: payload.content
        });
      })
  );

  ipcMain.handle(
    "drafts:clear",
    (
      event,
      payload: { workspaceRoot?: string; relPath: string }
    ): Promise<IpcResult<{ cleared: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        assertPopoutDraftScope(event.sender.id, payload?.relPath);
        const root = resolveAuthorizedRoot(event.sender.id, payload?.workspaceRoot);
        const cleared = deps.draftStore.clearDraft(root, payload.relPath);
        return { cleared };
      })
  );

  const resolveParentVaultForBook = (bookRoot: string): { vaultRoot: string; bookName: string } | null => {
    if (!deps.settingsStore) return null;
    const settings = deps.settingsStore.load();
    const candidates: string[] = [];
    if (settings.primaryVaultPath) candidates.push(settings.primaryVaultPath);
    if (settings.lastWorkspacePath) candidates.push(settings.lastWorkspacePath);
    for (const r of settings.recentWorkspaces) {
      if (r.mode === "vault") candidates.push(r.path);
    }
    const parentDir = dirname(bookRoot);
    for (const c of candidates) {
      try {
        const realVault = resolveExistingDir(c, "主书库目录");
        const sameParent =
          process.platform === "win32"
            ? realVault.toLowerCase() === parentDir.toLowerCase()
            : realVault === parentDir;
        if (sameParent && isStrictlyInside(realVault, bookRoot) && detectWorkspaceMode(realVault) === "vault") {
          return { vaultRoot: realVault, bookName: basename(bookRoot) };
        }
      } catch {
        // ignore stale vault entry
      }
    }
    return null;
  };

  ipcMain.handle(
    "drafts:listForWorkspace",
    (event, workspaceRoot?: string): Promise<IpcResult<DraftRecoveryEntry[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const root = resolveAuthorizedRoot(event.sender.id, workspaceRoot);
        const parentVault = resolveParentVaultForBook(root);
        if (parentVault) {
          deps.draftStore.migrateVaultBookDraftsToBookRoot(
            parentVault.vaultRoot,
            parentVault.bookName,
            root
          );
        }
        const all = deps.draftStore.listForWorkspace(root, { pruneMatchingDisk: true });
        const binding = deps.getPopoutFileBinding?.(event.sender.id) ?? null;
        if (binding) {
          const boundRel = normalizeRel(binding.relPath);
          return all.filter((d) => normalizeRel(d.relPath) === boundRel);
        }
        return all;
      })
  );

  ipcMain.handle(
    "session:load",
    (event, workspaceRoot?: string): Promise<IpcResult<WorkspaceSessionState | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const root = resolveAuthorizedRoot(event.sender.id, workspaceRoot);
        const direct = deps.sessionStore.loadSession(root);
        if (direct) return direct;
        const parentVault = resolveParentVaultForBook(root);
        if (parentVault) {
          return deps.sessionStore.migrateVaultBookSessionToBookRoot(
            parentVault.vaultRoot,
            parentVault.bookName,
            root
          );
        }
        return null;
      })
  );

  ipcMain.handle(
    "session:save",
    (
      event,
      payload: {
        workspaceRoot?: string;
        activeBookId: string | null;
        openRelPaths: string[];
        activeRelPath: string | null;
        viewStates: Record<string, WorkspaceViewState>;
      }
    ): Promise<IpcResult<WorkspaceSessionState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const root = resolveAuthorizedRoot(event.sender.id, payload?.workspaceRoot);
        return deps.sessionStore.saveSession({
          workspaceRoot: root,
          activeBookId: payload.activeBookId ?? null,
          openRelPaths: Array.isArray(payload.openRelPaths) ? payload.openRelPaths : [],
          activeRelPath: payload.activeRelPath ?? null,
          viewStates: payload.viewStates ?? {}
        });
      })
  );

  ipcMain.handle(
    "workspace:listTemplates",
    (
      event,
      payload?: { bookRoot?: string; bookId?: string }
    ): Promise<IpcResult<WorkspaceTemplateItem[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const root = resolveAuthorizedRoot(event.sender.id);
        let scopedBookRoot: string | null = null;
        if (payload?.bookRoot?.trim() || payload?.bookId?.trim()) {
          const scoped = resolveScopedBook(() => root, {
            bookRoot: payload?.bookRoot,
            bookId: payload?.bookId
          });
          scopedBookRoot = scoped.bookRoot;
        }
        return listCustomTemplates(root, scopedBookRoot);
      })
  );
}
