import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  BookshelfBookEntry,
  DraftRecoveryEntry,
  WorkspaceSnapshot,
  WorkspaceViewState
} from "../../shared/types";
import {
  clearPendingDockviewOpens,
  getDockviewApi,
  openWorkspaceTab
} from "../layout/dockview-bridge";
import { getWorkspaceEpoch } from "./workspace-file-ops";
import {
  flattenWorkspaceFiles,
  pickInitialBookId,
  type UnsavedChangesAction,
  type WorkspaceState
} from "./workspace-state-types";

type SetState = StoreApi<WorkspaceState>["setState"];
type GetState = StoreApi<WorkspaceState>["getState"];

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

const tabCloseHandlers = new Map<string, () => void>();

export function buildUnsavedFilesList(state: Pick<WorkspaceState, "openFiles">) {
  return Object.values(state.openFiles)
    .filter((buf) => buf.dirty)
    .map((buf) => ({ relPath: buf.relPath, name: buf.name }));
}

export function createSessionStoreActions(
  set: SetState,
  get: GetState,
  internals: {
    performOpenWorkspace: (targetPath?: string) => Promise<boolean | void>;
    performCreateDemoVault: () => Promise<boolean | void>;
    performCloseWorkspace: () => Promise<boolean | void>;
    performOpenBookshelfBook: (entry: BookshelfBookEntry) => Promise<boolean | void>;
    performSwitchBookTab: (bookRoot: string) => Promise<boolean | void>;
    performCloseBookTab: (bookRoot: string) => Promise<boolean | void>;
    performCloseBookToHome: () => Promise<boolean | void>;
  }
) {
  const openUnsavedPromptForAction = (
    action: UnsavedChangesAction,
    files: Array<{ relPath: string; name: string }>
  ) => {
    const isQuit = action.kind === "close-window" && action.reason === "quit";
    const isSwitch =
      action.kind === "open-workspace" ||
      action.kind === "create-demo" ||
      action.kind === "close-workspace" ||
      action.kind === "open-bookshelf-book" ||
      action.kind === "switch-book-tab" ||
      action.kind === "close-book-tab" ||
      action.kind === "close-book-to-home";

    const title = isQuit
      ? "退出前保存未保存修改"
      : action.kind === "close-window"
        ? "关闭窗口前保存未保存修改"
        : action.kind === "close-book-to-home" || action.kind === "close-book-tab"
          ? "关闭作品前保存未保存修改"
          : action.kind === "open-bookshelf-book" || action.kind === "switch-book-tab"
            ? "切换作品前保存未保存修改"
            : isSwitch
              ? "切换工作区前保存未保存修改"
              : "关闭标签页前保存未保存修改";

    const saveLabel = isQuit
      ? "保存全部并退出"
      : action.kind === "close-window"
        ? "保存全部并关闭"
        : isSwitch
          ? "保存全部并继续"
          : "保存并关闭";

    const discardLabel = isQuit
      ? "放弃修改并退出"
      : action.kind === "close-window"
        ? "放弃修改并关闭"
        : isSwitch
          ? "放弃修改并继续"
          : "放弃修改并关闭";

    const message =
      files.length === 1
        ? `「${files[0].name}」尚有未保存的修改。`
        : `以下 ${files.length} 个文档尚有未保存的修改：`;

    set({
      unsavedModal: {
        title,
        message,
        saveLabel,
        discardLabel,
        files,
        action,
        error: null
      }
    });
  };

  const restoreSessionAndDrafts = async (snapshot: WorkspaceSnapshot): Promise<void> => {
    const api = getApi();
    if (!api) return;
    const targetRoot = snapshot.workspaceRoot;
    clearPendingDockviewOpens();
    set({ restoringSession: true, recoverableDrafts: [], viewStates: {} });

    try {
      const [sessionRes, draftsRes] = await Promise.all([
        api.session ? api.session.load(targetRoot) : Promise.resolve({ ok: false as const, error: "" }),
        api.drafts
          ? api.drafts.listForWorkspace(targetRoot)
          : Promise.resolve({ ok: false as const, error: "" })
      ]);

      if (get().snapshot?.workspaceRoot !== targetRoot) {
        return;
      }

      const validFiles = new Set(flattenWorkspaceFiles(snapshot.tree).map((f) => f.relPath));

      if (sessionRes.ok && sessionRes.data) {
        const sess = sessionRes.data;
        const validViewStates: Record<string, WorkspaceViewState> = {};
        for (const [rel, vs] of Object.entries(sess.viewStates ?? {})) {
          if (validFiles.has(rel)) {
            validViewStates[rel] = vs;
          }
        }
        const restoredBookId =
          sess.activeBookId && snapshot.books.some((b) => b.id === sess.activeBookId)
            ? sess.activeBookId
            : pickInitialBookId(snapshot, null);

        set({
          activeBookId: restoredBookId,
          viewStates: validViewStates
        });

        const validOpenPaths = Array.from(
          new Set(sess.openRelPaths.filter((p) => validFiles.has(p)))
        );
        for (const relPath of validOpenPaths) {
          if (get().snapshot?.workspaceRoot !== targetRoot) return;
          await openWorkspaceTab(relPath);
        }
        const lastOpened = validOpenPaths[validOpenPaths.length - 1];
        if (
          sess.activeRelPath &&
          validOpenPaths.includes(sess.activeRelPath) &&
          sess.activeRelPath !== lastOpened &&
          get().snapshot?.workspaceRoot === targetRoot
        ) {
          await openWorkspaceTab(sess.activeRelPath);
        }
      }

      if (draftsRes.ok && draftsRes.data.length > 0 && get().snapshot?.workspaceRoot === targetRoot) {
        const relevantDrafts = draftsRes.data.filter((d) => {
          const openBuf = get().openFiles[d.relPath];
          if (openBuf && openBuf.savedContent === d.content) {
            void api.drafts?.clear({ workspaceRoot: targetRoot, relPath: d.relPath });
            return false;
          }
          return validFiles.has(d.relPath);
        });
        if (relevantDrafts.length > 0) {
          set({ recoverableDrafts: relevantDrafts });
        }
      }
    } finally {
      if (get().snapshot?.workspaceRoot === targetRoot) {
        set({ restoringSession: false });
      }
    }
  };

  return {
    restoreSessionAndDrafts,
    openUnsavedPromptForAction,

    registerTabCloseHandler: (relPath: string, handler: (() => void) | null) => {
      if (handler) tabCloseHandlers.set(relPath, handler);
      else tabCloseHandlers.delete(relPath);
    },

    requestCloseTab: (relPath: string) => {
      const buf = get().openFiles[relPath];
      if (!buf || !buf.dirty) {
        get().closeFileBuffer(relPath);
        tabCloseHandlers.get(relPath)?.();
        return;
      }
      openUnsavedPromptForAction(
        { kind: "close-tab", relPath },
        [{ relPath: buf.relPath, name: buf.name }]
      );
    },

    setUnsavedModal: (unsavedModal: WorkspaceState["unsavedModal"]) => set({ unsavedModal }),

    resolveUnsavedModal: async (choice: "save" | "discard" | "cancel") => {
      const api = getApi();
      const req = get().unsavedModal;
      if (!req) return;

      if (choice === "cancel") {
        set({ unsavedModal: null });
        if (req.action.kind === "close-window" && api) {
          await api.window.confirmClose({
            requestId: req.action.requestId,
            allow: false
          });
        }
        return;
      }

      if (choice === "save") {
        for (const item of req.files) {
          const buf = get().openFiles[item.relPath];
          if (buf?.dirty) {
            const ok = await get().saveFile(item.relPath);
            if (!ok || get().openFiles[item.relPath]?.dirty) {
              const remaining = req.files.filter((f) => get().openFiles[f.relPath]?.dirty);
              set({
                unsavedModal: {
                  ...req,
                  files: remaining.length > 0 ? remaining : [item],
                  error: get().errorMessage ?? `保存「${item.name}」失败，请先解决冲突或检查文件权限`
                }
              });
              return;
            }
          }
        }
      } else if (choice === "discard") {
        const wsRoot = get().snapshot?.workspaceRoot;
        const discardedSet = new Set(req.files.map((item) => item.relPath));
        set((state) => {
          const nextFiles = { ...state.openFiles };
          for (const rel of discardedSet) {
            const buf = nextFiles[rel];
            if (buf) {
              nextFiles[rel] = { ...buf, content: buf.savedContent, dirty: false };
            }
          }
          return { openFiles: nextFiles };
        });
        if (wsRoot && api?.drafts) {
          for (const item of req.files) {
            void api.drafts.clear({ workspaceRoot: wsRoot, relPath: item.relPath });
          }
        }
      }

      set({ unsavedModal: null });

      if (req.action.kind === "close-tab") {
        const relPath = req.action.relPath;
        get().closeFileBuffer(relPath);
        tabCloseHandlers.get(relPath)?.();
        return;
      }

      await get().saveWorkspaceSessionNow();

      if (req.action.kind === "open-workspace") {
        clearPendingDockviewOpens();
        await internals.performOpenWorkspace(req.action.targetPath);
        return;
      }
      if (req.action.kind === "create-demo") {
        clearPendingDockviewOpens();
        await internals.performCreateDemoVault();
        return;
      }
      if (req.action.kind === "close-workspace") {
        clearPendingDockviewOpens();
        await internals.performCloseWorkspace();
        return;
      }
      if (req.action.kind === "open-bookshelf-book") {
        clearPendingDockviewOpens();
        await internals.performOpenBookshelfBook(req.action.entry);
        return;
      }
      if (req.action.kind === "switch-book-tab") {
        clearPendingDockviewOpens();
        await internals.performSwitchBookTab(req.action.bookRoot);
        return;
      }
      if (req.action.kind === "close-book-tab") {
        clearPendingDockviewOpens();
        await internals.performCloseBookTab(req.action.bookRoot);
        return;
      }
      if (req.action.kind === "close-book-to-home") {
        clearPendingDockviewOpens();
        await internals.performCloseBookToHome();
        return;
      }
      if (req.action.kind === "close-window" && api) {
        if (req.action.reason === "quit") {
          set({ quittingLocked: true });
        }
        await api.window.confirmClose({
          requestId: req.action.requestId,
          allow: true
        });
      }
    },

    setViewState: (relPath: string, viewState: WorkspaceViewState) => {
      set((state) => ({
        viewStates: {
          ...state.viewStates,
          [relPath]: viewState
        }
      }));
    },

    saveWorkspaceSessionNow: async () => {
      const api = getApi();
      const state = get();
      if (!api?.session || state.restoringSession || !state.snapshot?.workspaceRoot) return;

      const dv = getDockviewApi();
      const nonBackgroundKeys = Object.entries(state.openFiles)
        .filter(([, buf]) => !buf.backgroundOnly)
        .map(([rel]) => rel);
      const openSet = new Set(Object.keys(state.openFiles));
      let orderedOpen = nonBackgroundKeys;
      if (dv) {
        orderedOpen = dv.panels
          .map((p) => (p.params as { relPath?: string } | undefined)?.relPath ?? p.id)
          .filter((rel) => openSet.has(rel));
      }

      await api.session.save({
        workspaceRoot: state.snapshot.workspaceRoot,
        activeBookId: state.activeBookId,
        openRelPaths: orderedOpen,
        activeRelPath: state.activeRelPath,
        viewStates: state.viewStates
      });
    },

    restoreAllRecoverableDrafts: async () => {
      const drafts: DraftRecoveryEntry[] = get().recoverableDrafts;
      if (drafts.length === 0) return;
      const reqEpoch = getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot;

      let restoredCount = 0;
      for (const draft of drafts) {
        if (getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
          return;
        }
        await openWorkspaceTab(draft.relPath);
        if (getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
          return;
        }
        set((state) => {
          const cur = state.openFiles[draft.relPath];
          if (!cur) return state;
          restoredCount += 1;
          return {
            openFiles: {
              ...state.openFiles,
              [draft.relPath]: {
                ...cur,
                content: draft.content,
                contentHash: draft.baseContentHash ?? cur.contentHash,
                dirty: draft.content !== cur.savedContent,
                recoveredFromDraft: true
              }
            }
          };
        });
      }
      if (getWorkspaceEpoch() !== reqEpoch) return;
      set({ recoverableDrafts: [] });
      get().flashStatus(
        `已恢复 ${restoredCount || drafts.length} 份未保存草稿至编辑器，请核对后按 Ctrl+S 保存`
      );
    },

    discardAllRecoverableDrafts: async () => {
      const api = getApi();
      const drafts = get().recoverableDrafts;
      const wsRoot = get().snapshot?.workspaceRoot;
      if (api?.drafts && wsRoot) {
        await Promise.all(
          drafts.map((d) => api.drafts.clear({ workspaceRoot: wsRoot, relPath: d.relPath }))
        );
      }
      set({ recoverableDrafts: [] });
      get().flashStatus("已清理残留未保存草稿");
    }
  };
}
