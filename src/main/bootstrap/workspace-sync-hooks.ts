import { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { WorkspaceRenamedPair } from "../../shared/types";
import type { AssistantService } from "../agent/assistant-service";
import { syncBookBoardLinks } from "../book/board-link-sync";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import { syncBookCardLinks } from "../book/card-store";
import { readBookForeshadows, syncBookForeshadowLinks } from "../book/foreshadow-store";
import type { BookTimeMachineService } from "../book/time-machine";
import { detectWorkspaceMode } from "../book/workspace-scope";
import type { WorkspaceIpcControllerDeps } from "../ipc/workspace-ipc";
import { broadcastWorkspaceChangedToWindows } from "../ipc/workspace-request-helpers";
import type { KbConnectorStore } from "../reference/kb-connector-store";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import { canonicalizePath, sameCanonicalPath, toPosixRel } from "../utils/path-utils";
import type { DraftRecoveryStore } from "../workspace/draft-recovery-store";
import type { MainWindowManager } from "./window-manager";

export interface WorkspaceSyncHooksDeps {
  windowManager: MainWindowManager;
  getActiveWorkspaceRoot?: () => string | null;
  getAssistantService: () => AssistantService | null;
  getTimeMachineService: () => BookTimeMachineService | null;
  getDraftStore: () => DraftRecoveryStore | null;
  getKbStore: () => KnowledgeBaseStore | null;
  getKbConnectorStore: () => KbConnectorStore | null;
}

type WorkspaceSyncCallbacks = Pick<
  WorkspaceIpcControllerDeps,
  | "onEntryRenamed"
  | "onEntriesBatchRenamed"
  | "onChaptersNormalized"
  | "onWorkspaceClosed"
  | "beforeDeleteBook"
  | "afterDeleteBook"
  | "onBookCreatedBindKbs"
> & {
  onAssistantFileRenamed: (event: {
    bookId: string;
    bookRoot: string;
    oldRelPath: string;
    newRelPath: string;
  }) => void;
};

export function createWorkspaceSyncHooks(deps: WorkspaceSyncHooksDeps): WorkspaceSyncCallbacks {
  const { windowManager } = deps;

  const syncBookArtifactsAfterRename = (
    bookRoot: string,
    bookId: string,
    pairs: readonly WorkspaceRenamedPair[],
    logContext: string
  ) => {
    const canonicalBook = canonicalizePath(bookRoot);
    try {
      const synced = syncBookBoardLinks(bookRoot, pairs, { syncCards: false });
      if (synced.changed && synced.board) {
        windowManager.broadcastToBookWindows(canonicalBook, "board:changed", {
          bookId,
          bookRoot: canonicalBook,
          board: synced.board
        });
      }
    } catch (err) {
      console.error(`[NovelStudio] ${logContext} board sync failed:`, err);
    }

    try {
      const syncedForeshadows = syncBookForeshadowLinks(bookRoot, pairs);
      if (syncedForeshadows.changed && syncedForeshadows.store) {
        windowManager.broadcastToBookWindows(canonicalBook, "foreshadow:changed", {
          bookId,
          bookRoot: canonicalBook,
          store: syncedForeshadows.store
        });
      }
    } catch (err) {
      console.error(`[NovelStudio] ${logContext} foreshadow sync failed:`, err);
    }

    try {
      const syncedCards = syncBookCardLinks(bookRoot, pairs);
      if (syncedCards.changed && syncedCards.collection) {
        windowManager.broadcastToBookWindows(canonicalBook, "cards:changed", {
          bookId,
          bookRoot: canonicalBook,
          collection: syncedCards.collection
        });
      }
    } catch (err) {
      console.error(`[NovelStudio] ${logContext} card sync failed:`, err);
    }
  };

  return {
    onEntryRenamed: ({ workspaceRoot, oldRelPath, newRelPath }) => {
      try {
        const mode = detectWorkspaceMode(workspaceRoot);
        const oldParts = oldRelPath.split("/").filter(Boolean);
        const newParts = newRelPath.split("/").filter(Boolean);
        const timeMachine = deps.getTimeMachineService();

        if (mode === "single-book") {
          syncBookArtifactsAfterRename(
            workspaceRoot,
            ".",
            [{ from: oldRelPath, to: newRelPath }],
            "onEntryRenamed"
          );
          if (timeMachine && oldParts[0] === MANUSCRIPT_DIR_NAME && oldParts.length >= 2) {
            timeMachine.migratePathPrefix(workspaceRoot, oldRelPath, newRelPath);
          }
        } else if (oldParts.length === 1) {
          const oldBookRoot = join(workspaceRoot, oldRelPath);
          const newBookRoot = join(workspaceRoot, newRelPath);
          windowManager.remapPopoutBoardBinding(oldBookRoot, newBookRoot, newRelPath);
          timeMachine?.migrateBookRoot(oldBookRoot, newBookRoot);
        } else if (oldParts.length >= 2 && oldParts[0] === newParts[0]) {
          const bookRoot = join(workspaceRoot, oldParts[0]);
          if (existsSync(bookRoot)) {
            const bookFrom = oldParts.slice(1).join("/");
            const bookTo = newParts.slice(1).join("/");
            syncBookArtifactsAfterRename(
              bookRoot,
              oldParts[0],
              [{ from: bookFrom, to: bookTo }],
              "onEntryRenamed"
            );
            if (timeMachine && oldParts.length >= 3 && oldParts[1] === MANUSCRIPT_DIR_NAME) {
              timeMachine.migratePathPrefix(bookRoot, oldRelPath, newRelPath);
            }
          }
        }
      } catch (err) {
        console.error("[NovelStudio] onEntryRenamed sync failed:", err);
      }
    },

    onEntriesBatchRenamed: ({ workspaceRoot, pairs }) => {
      if (pairs.length === 0) return;
      const canonicalRoot = canonicalizePath(workspaceRoot);
      windowManager.remapPopoutFileBindings(canonicalRoot, pairs);
      try {
        deps.getDraftStore()?.migrateRelPaths(canonicalRoot, pairs);
      } catch (err) {
        console.error("[NovelStudio] onEntriesBatchRenamed draft migration failed:", err);
      }
      windowManager.broadcastEntriesRenamed(canonicalRoot, pairs);
    },

    onChaptersNormalized: ({ workspaceRoot, bookRoot, dirRelPath, renamed }) => {
      if (renamed.length === 0) return;
      const boardPairs: WorkspaceRenamedPair[] = renamed.map((item) => ({
        from: dirRelPath === "." ? item.from : `${dirRelPath}/${item.from}`,
        to: dirRelPath === "." ? item.to : `${dirRelPath}/${item.to}`
      }));
      const canonicalBook = canonicalizePath(bookRoot);
      const mode = detectWorkspaceMode(workspaceRoot);
      const bookId = mode === "single-book" ? "." : basename(canonicalBook);

      syncBookArtifactsAfterRename(
        bookRoot,
        bookId,
        boardPairs,
        "onChaptersNormalized"
      );

      const timeMachine = deps.getTimeMachineService();
      if (!timeMachine) return;
      const token = randomUUID();
      const staged: Array<{ tmp: string; to: string }> = [];
      for (let i = 0; i < renamed.length; i++) {
        const item = renamed[i];
        const tmp = `${dirRelPath}/__ns_tm_${token}_${i}.md`;
        try {
          const moved = timeMachine.migratePathPrefix(bookRoot, `${dirRelPath}/${item.from}`, tmp);
          if (moved > 0) staged.push({ tmp, to: `${dirRelPath}/${item.to}` });
        } catch {
          // ignore snapshot migration failure on individual chapter
        }
      }
      for (const item of staged) {
        try {
          timeMachine.migratePathPrefix(bookRoot, item.tmp, item.to);
        } catch {
          // ignore snapshot migration failure on individual chapter
        }
      }
    },

    onWorkspaceClosed: async () => {
      try {
        await deps.getAssistantService()?.resetSessionPermissions();
      } catch {
        // ignore assistant cleanup error on workspace close
      }
    },

    beforeDeleteBook: async (bookRoot) => {
      const canonicalBook = canonicalizePath(bookRoot);
      windowManager.destroyPopoutsForBook(canonicalBook);
      const asst = deps.getAssistantService();
      if (asst) {
        try { asst.stop({ bookRoot: canonicalBook }); } catch { /* ignore */ }
        // Revoke both session & persistent manuscript edit permission BEFORE deletion proceeds
        await asst.clearBookManuscriptPermission(canonicalBook);
      }
      try {
        deps.getTimeMachineService()?.closeBook(canonicalBook);
      } catch {
        // ignore time-machine close error
      }
      try {
        await deps.getKbStore()?.stopWatchersUnder(canonicalBook);
      } catch {
        // ignore kb watcher stop error during deletion
      }
    },

    afterDeleteBook: async (bookRoot) => {
      const canonicalBook = canonicalizePath(bookRoot);
      try {
        deps.getDraftStore()?.clearWorkspaceDrafts(canonicalBook);
      } catch {
        // ignore draft cleanup error
      }
      try {
        deps.getKbStore()?.cleanupBookScope(canonicalBook);
      } catch {
        // ignore kb mount cleanup error
      }
      try {
        deps.getKbConnectorStore()?.cleanupBookScope(canonicalBook);
      } catch {
        // ignore kb connector cleanup error
      }
      try {
        await deps.getAssistantService()?.clearBookManuscriptPermission(canonicalBook);
      } catch (err) {
        console.warn("[workspace-sync] 清理已删作品正文编辑权限失败:", err);
      }
      void deps.getAssistantService()?.notifyConfigChanged();
    },

    onBookCreatedBindKbs: async (bookRoot, kbMountIds, kbConnectorIds) => {
      const canonicalBook = canonicalizePath(bookRoot);
      const kbStore = deps.getKbStore();
      const kbConnectorStore = deps.getKbConnectorStore();
      let boundAny = false;
      if (kbStore && Array.isArray(kbMountIds)) {
        for (const mountId of kbMountIds) {
          if (typeof mountId !== "string" || !mountId.trim()) continue;
          try {
            kbStore.updateMountScope({
              mountId: mountId.trim(),
              bookKey: canonicalBook,
              bookEnabled: true
            });
            boundAny = true;
          } catch {
            // ignore missing mount id
          }
        }
      }
      if (kbConnectorStore && Array.isArray(kbConnectorIds)) {
        for (const connectorId of kbConnectorIds) {
          if (typeof connectorId !== "string" || !connectorId.trim()) continue;
          try {
            kbConnectorStore.updateConnectorScope({
              id: connectorId.trim(),
              bookKey: canonicalBook,
              bookEnabled: true
            });
            boundAny = true;
          } catch {
            // ignore missing connector id
          }
        }
      }
      if (boundAny) {
        void deps.getAssistantService()?.notifyConfigChanged();
      }
    },

    onAssistantFileRenamed: ({ bookId, bookRoot, oldRelPath, newRelPath }) => {
      try {
        const canonicalBook = canonicalizePath(bookRoot);
        const oldParts = oldRelPath.split("/").filter(Boolean);
        if (oldParts[0] === MANUSCRIPT_DIR_NAME && oldParts.length >= 2) {
          deps.getTimeMachineService()?.migratePathPrefix(canonicalBook, oldRelPath, newRelPath);
        }
        const fsPath = join(canonicalBook, ".novel-studio", "foreshadows.json");
        if (existsSync(fsPath)) {
          windowManager.broadcastToBookWindows(canonicalBook, "foreshadow:changed", {
            bookId,
            bookRoot: canonicalBook,
            store: readBookForeshadows(canonicalBook)
          });
        }
        const activeRoot = deps.getActiveWorkspaceRoot?.();
        if (!activeRoot) return;
        const canonicalWs = canonicalizePath(activeRoot);
        let wsFrom = "";
        let wsTo = "";
        if (sameCanonicalPath(canonicalWs, canonicalBook)) {
          wsFrom = oldRelPath;
          wsTo = newRelPath;
        } else if (isStrictlyInside(canonicalWs, canonicalBook)) {
          const prefix = toPosixRel(canonicalWs, canonicalBook);
          wsFrom = `${prefix}/${oldRelPath}`;
          wsTo = `${prefix}/${newRelPath}`;
        }
        if (!wsFrom || !wsTo || wsFrom === wsTo) return;
        const pairs: WorkspaceRenamedPair[] = [{ from: wsFrom, to: wsTo }];
        windowManager.remapPopoutFileBindings(canonicalWs, pairs);
        deps.getDraftStore()?.migrateRelPaths(canonicalWs, pairs);
        windowManager.broadcastEntriesRenamed(canonicalWs, pairs, canonicalBook);
        broadcastWorkspaceChangedToWindows({
          windows: BrowserWindow.getAllWindows(),
          events: [
            { type: "unlink", relPath: wsFrom, workspaceRoot: canonicalWs },
            { type: "add", relPath: wsTo, workspaceRoot: canonicalWs }
          ],
          isMainSender: windowManager.isMainWindowSender,
          activeRoot: canonicalWs,
          getPopoutFileBinding: (wcId) => windowManager.popoutFileBindings.get(wcId) ?? null,
          getPopoutBoardBinding: (wcId) => windowManager.popoutBoardBindings.get(wcId) ?? null
        });
      } catch (err) {
        console.error("[NovelStudio] onAssistantFileRenamed sync failed:", err);
      }
    }
  };
}
