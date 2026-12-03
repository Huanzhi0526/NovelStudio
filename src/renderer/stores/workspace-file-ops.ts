import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { WorkspaceRenamedPair } from "../../shared/types";
import { syncRenamedWorkspaceTabsBatch } from "../layout/dockview-bridge";
import { useBoardStore } from "./board-store";
import { useEditorPrefsStore } from "./editor-prefs-store";
import {
  pickInitialBookId,
  shiftOpenBuffersBatch,
  shiftOpenBuffersOnRename,
  type OpenFileBuffer,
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

const openReqSeqByPath = new Map<string, number>();
let workspaceEpoch = 0;
const bufferGenByPath = new Map<string, number>();
const inFlightSaves = new Map<string, Promise<boolean>>();

export function getWorkspaceEpoch(): number {
  return workspaceEpoch;
}

export function bumpWorkspaceEpoch(): number {
  workspaceEpoch += 1;
  bufferGenByPath.clear();
  openReqSeqByPath.clear();
  inFlightSaves.clear();
  return workspaceEpoch;
}

export function bumpBufferGen(relPath: string): number {
  const next = (bufferGenByPath.get(relPath) ?? 0) + 1;
  bufferGenByPath.set(relPath, next);
  return next;
}

export function getBufferGen(relPath: string): number {
  return bufferGenByPath.get(relPath) ?? 0;
}

function bumpBuffersGenForPairs(
  openFiles: Record<string, OpenFileBuffer>,
  pairs: ReadonlyArray<WorkspaceRenamedPair>
): void {
  for (const pair of pairs) {
    bumpBufferGen(pair.from);
    bumpBufferGen(pair.to);
  }
  for (const k of Object.keys(openFiles)) {
    for (const pair of pairs) {
      if (k.startsWith(`${pair.from}/`)) {
        bumpBufferGen(k);
        bumpBufferGen(`${pair.to}${k.slice(pair.from.length)}`);
      }
    }
  }
}

export function createFileStoreActions(set: SetState, get: GetState) {
  return {
    openFile: async (
      relPath: string,
      forceReload = false,
      options?: { activate?: boolean }
    ): Promise<boolean> => {
      const api = getApi();
      if (!api) return false;
      const activate = options?.activate !== false;
      const existing = get().openFiles[relPath];
      if (existing && !forceReload && !existing.error) {
        if (activate) {
          set((state) => ({
            activeRelPath: relPath,
            openFiles: existing.backgroundOnly
              ? {
                  ...state.openFiles,
                  [relPath]: { ...existing, backgroundOnly: false }
                }
              : state.openFiles
          }));
          get().syncActiveBookFromFile(relPath);
        }
        return true;
      }

      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? null;
      const seq = (openReqSeqByPath.get(relPath) ?? 0) + 1;
      openReqSeqByPath.set(relPath, seq);
      const reqBufGen = bumpBufferGen(relPath);

      const name = relPath.split("/").pop() ?? relPath;
      const dotIdx = name.lastIndexOf(".");
      const extension = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : "";
      set((state) => ({
        ...(activate ? { activeRelPath: relPath } : {}),
        openFiles: {
          ...state.openFiles,
          [relPath]: existing
            ? {
                ...existing,
                loading: true,
                error: undefined,
                ...(activate ? { backgroundOnly: false } : {})
              }
            : {
                relPath,
                name,
                extension,
                content: "",
                savedContent: "",
                dirty: false,
                loading: true,
                saving: false,
                ...(activate ? {} : { backgroundOnly: true })
              }
        }
      }));
      if (activate) {
        get().syncActiveBookFromFile(relPath);
      }

      const res = await api.file.read(relPath, reqRoot ?? undefined);
      const currentState = get();
      if (
        workspaceEpoch !== reqEpoch ||
        (currentState.snapshot?.workspaceRoot ?? null) !== reqRoot ||
        openReqSeqByPath.get(relPath) !== seq ||
        getBufferGen(relPath) !== reqBufGen ||
        !currentState.openFiles[relPath]
      ) {
        return false;
      }

      if (!res.ok) {
        set((state) => {
          if (
            workspaceEpoch !== reqEpoch ||
            (state.snapshot?.workspaceRoot ?? null) !== reqRoot ||
            getBufferGen(relPath) !== reqBufGen
          ) {
            return state;
          }
          const cur = state.openFiles[relPath];
          if (!cur) return state;
          return {
            errorMessage: res.error,
            openFiles: { ...state.openFiles, [relPath]: { ...cur, loading: false, error: res.error } }
          };
        });
        return false;
      }

      set((state) => {
        if (
          workspaceEpoch !== reqEpoch ||
          (state.snapshot?.workspaceRoot ?? null) !== reqRoot ||
          openReqSeqByPath.get(relPath) !== seq ||
          getBufferGen(relPath) !== reqBufGen ||
          !state.openFiles[relPath]
        ) {
          return state;
        }
        return {
          openFiles: {
            ...state.openFiles,
            [relPath]: {
              relPath: res.data.relPath,
              name: res.data.name,
              extension: res.data.extension,
              content: res.data.content,
              savedContent: res.data.content,
              contentHash: res.data.contentHash,
              dirty: false,
              loading: false,
              saving: false
            }
          }
        };
      });
      return true;
    },

    syncExternalFileChange: async (relPath: string): Promise<void> => {
      const api = getApi();
      const state = get();
      const reqEpoch = workspaceEpoch;
      const reqRoot = state.snapshot?.workspaceRoot ?? null;
      const reqBufGen = getBufferGen(relPath);
      const buf = state.openFiles[relPath];
      if (!api || !reqRoot || !buf || buf.dirty || buf.saving || buf.loading) return;

      const res = await api.file.read(relPath, reqRoot);
      if (!res.ok) return;

      set((latestState) => {
        if (
          workspaceEpoch !== reqEpoch ||
          (latestState.snapshot?.workspaceRoot ?? null) !== reqRoot ||
          getBufferGen(relPath) !== reqBufGen
        ) {
          return latestState;
        }
        const latestBuf = latestState.openFiles[relPath];
        if (!latestBuf || latestBuf.dirty || latestBuf.saving || latestBuf.loading) {
          return latestState;
        }
        if (res.data.content === latestBuf.content) {
          if (res.data.contentHash === latestBuf.contentHash) return latestState;
          return {
            openFiles: {
              ...latestState.openFiles,
              [relPath]: { ...latestBuf, contentHash: res.data.contentHash }
            }
          };
        }
        return {
          openFiles: {
            ...latestState.openFiles,
            [relPath]: {
              ...latestBuf,
              content: res.data.content,
              savedContent: res.data.content,
              contentHash: res.data.contentHash,
              dirty: false
            }
          }
        };
      });
    },

    saveFile: async (relPath: string): Promise<boolean> => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? null;
      const saveKey = `${reqEpoch}:${reqRoot ?? ""}:${relPath}`;
      const existingPromise = inFlightSaves.get(saveKey);
      if (existingPromise) {
        return existingPromise;
      }

      const runSave = async (): Promise<boolean> => {
        const reqBufGen = getBufferGen(relPath);
        const buf = get().openFiles[relPath];
        if (!api || !buf || buf.loading) return false;

        set((state) => {
          if (!state.openFiles[relPath]) return state;
          return {
            openFiles: { ...state.openFiles, [relPath]: { ...state.openFiles[relPath], saving: true } }
          };
        });

        const contentToSave = buf.content;
        const res = await api.file.write({
          relPath,
          content: contentToSave,
          expectedHash: buf.contentHash,
          workspaceRoot: reqRoot ?? undefined
        });

        const isStale = (s: WorkspaceState): boolean =>
          workspaceEpoch !== reqEpoch ||
          (s.snapshot?.workspaceRoot ?? null) !== reqRoot ||
          getBufferGen(relPath) !== reqBufGen ||
          !s.openFiles[relPath];

        if (isStale(get())) {
          return false;
        }

        if (!res.ok) {
          set((state) => {
            if (isStale(state)) return state;
            return {
              errorMessage: res.error,
              openFiles: { ...state.openFiles, [relPath]: { ...state.openFiles[relPath], saving: false } }
            };
          });
          return false;
        }

        let stillDirty = false;
        set((state) => {
          if (isStale(state)) return state;
          const latest = state.openFiles[relPath];
          stillDirty = latest.content !== contentToSave;
          return {
            errorMessage: null,
            openFiles: {
              ...state.openFiles,
              [relPath]: {
                ...latest,
                savedContent: contentToSave,
                contentHash: res.data.contentHash,
                lastSavedAt: new Date().toISOString(),
                dirty: stillDirty,
                recoveredFromDraft: false,
                saving: false
              }
            }
          };
        });

        if (isStale(get())) {
          return false;
        }

        if (reqRoot && api.drafts && !stillDirty) {
          void api.drafts.clear({ workspaceRoot: reqRoot, relPath });
        }

        get().flashStatus(`已保存 ${buf.name}`);
        const snap = get().snapshot;
        const curBookId = get().activeBookId;
        const book = snap?.books.find((b) => b.id === curBookId) ?? snap?.books[0];
        if (book) {
          const editorPrefs = useEditorPrefsStore.getState();
          void editorPrefs.refreshBookIndex(book.id, book.bookRoot);
          void editorPrefs.refreshWritingStats(book.id, book.bookRoot);
          void useBoardStore.getState().loadOutlinePresetData(book.id, book.bookRoot);
        }
        return true;
      };

      const promise = runSave().finally(() => {
        if (inFlightSaves.get(saveKey) === promise) {
          inFlightSaves.delete(saveKey);
        }
      });
      inFlightSaves.set(saveKey, promise);
      return promise;
    },

    createFile: async (relPath: string, content?: string): Promise<boolean> => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.create({ relPath, content, workspaceRoot: reqRoot });
      if (workspaceEpoch !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) return false;
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set((state) => ({
        errorMessage: null,
        snapshot: res.data.snapshot,
        activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
      }));
      return true;
    },

    createFolder: async (relPath: string): Promise<boolean> => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.createFolder(relPath, reqRoot);
      if (workspaceEpoch !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) return false;
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set((state) => ({
        errorMessage: null,
        snapshot: res.data.snapshot,
        activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
      }));
      if (res.data.scaffolded) {
        get().flashStatus(`已初始化新作品结构：${relPath}`);
      }
      return true;
    },

    createBook: async (title: string) => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      if (!api) return null;
      const res = await api.workspace.createBook(title);
      if (workspaceEpoch !== reqEpoch) return null;
      if (!res.ok) {
        set({ errorMessage: res.error });
        return null;
      }
      set({
        errorMessage: null,
        snapshot: res.data.snapshot,
        activeBookId: res.data.book.id,
        lastCreatedBookId: res.data.book.id
      });
      get().flashStatus(`已新建作品《${res.data.book.title}》`);
      return res.data.book;
    },

    renameEntry: async (relPath: string, newName: string): Promise<string | null> => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return null;
      const openFilesNow = get().openFiles;
      for (const [k, buf] of Object.entries(openFilesNow)) {
        if ((k === relPath || k.startsWith(`${relPath}/`)) && buf.saving) {
          set({ errorMessage: "请等待当前文件保存完成后再执行重命名" });
          return null;
        }
      }
      const res = await api.file.rename({ relPath, newName, workspaceRoot: reqRoot });
      if (workspaceEpoch !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
        return null;
      }
      if (!res.ok) {
        set({ errorMessage: res.error });
        return null;
      }
      const { oldRelPath, newRelPath, scaffolded, snapshot } = res.data;
      bumpBuffersGenForPairs(get().openFiles, [{ from: oldRelPath, to: newRelPath }]);
      let preservedCount = 0;
      set((state) => {
        const shifted = shiftOpenBuffersOnRename(
          state.openFiles,
          state.activeRelPath,
          oldRelPath,
          newRelPath
        );
        preservedCount = shifted.preservedDraftPaths.length;
        const nextViewStates: typeof state.viewStates = {};
        for (const [k, vs] of Object.entries(state.viewStates)) {
          if (k === oldRelPath) {
            nextViewStates[newRelPath] = vs;
          } else if (k.startsWith(`${oldRelPath}/`)) {
            nextViewStates[`${newRelPath}${k.slice(oldRelPath.length)}`] = vs;
          } else {
            nextViewStates[k] = vs;
          }
        }
        const preferredBookId =
          state.activeBookId === oldRelPath ? newRelPath : state.activeBookId;
        return {
          errorMessage: null,
          snapshot,
          openFiles: shifted.openFiles,
          activeRelPath: shifted.activeRelPath,
          viewStates: nextViewStates,
          activeBookId: pickInitialBookId(snapshot, preferredBookId)
        };
      });
      if (preservedCount > 0) {
        get().flashStatus(`已保留 ${preservedCount} 份目标路径上的未保存草稿副本`);
      } else if (scaffolded) {
        get().flashStatus(`已自动初始化作品《${newName}》目录结构`);
      }
      return newRelPath;
    },

    deleteEntry: async (relPath: string): Promise<boolean> => {
      const api = getApi();
      const reqEpoch = workspaceEpoch;
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.delete(relPath, reqRoot);
      if (workspaceEpoch !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) return false;
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      for (const k of Object.keys(get().openFiles)) {
        if (k === relPath || k.startsWith(`${relPath}/`)) {
          bumpBufferGen(k);
        }
      }
      set((state) => {
        const nextOpen: Record<string, OpenFileBuffer> = {};
        for (const [k, buf] of Object.entries(state.openFiles)) {
          if (k !== relPath && !k.startsWith(`${relPath}/`)) nextOpen[k] = buf;
        }
        const deletedActive =
          state.activeRelPath === relPath || state.activeRelPath?.startsWith(`${relPath}/`);
        return {
          errorMessage: null,
          snapshot: res.data.snapshot,
          openFiles: nextOpen,
          activeRelPath: deletedActive ? null : state.activeRelPath,
          activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
        };
      });
      const wsRoot = get().snapshot?.workspaceRoot;
      if (wsRoot && api.drafts) {
        void api.drafts.clear({ workspaceRoot: wsRoot, relPath });
      }
      get().flashStatus(`已删除 ${relPath}`);
      return true;
    },

    reorderDirectory: async (
      bookRoot: string,
      dirRelPath: string,
      orderedNames: string[]
    ): Promise<void> => {
      const api = getApi();
      if (!api) return;
      const res = await api.workspace.reorderDirectory({ bookRoot, dirRelPath, orderedNames });
      if (!res.ok) {
        set({ errorMessage: res.error });
        return;
      }
      set({ errorMessage: null, snapshot: res.data });
      get().flashStatus("章节排序已保存");
    },

    normalizeChapters: async (bookRoot: string, dirRelPath: string): Promise<void> => {
      const api = getApi();
      if (!api) return;
      if (Object.values(get().openFiles).some((buf) => buf.saving)) {
        set({ errorMessage: "请等待当前章节保存完成后再规范化章节编号" });
        return;
      }
      const res = await api.workspace.normalizeChapters({ bookRoot, dirRelPath });
      if (!res.ok) {
        set({ errorMessage: res.error });
        return;
      }
      const pairs = res.data.renamedRelPaths ?? [];
      let preservedCount = 0;
      if (pairs.length > 0) {
        bumpBuffersGenForPairs(get().openFiles, pairs);
        set((state) => {
          const shifted = shiftOpenBuffersBatch(state.openFiles, state.activeRelPath, pairs);
          preservedCount = shifted.preservedDraftPaths.length;
          const pairMap = new Map(pairs.map((p) => [p.from, p.to]));
          const nextViewStates: typeof state.viewStates = {};
          for (const [k, vs] of Object.entries(state.viewStates)) {
            nextViewStates[pairMap.get(k) ?? k] = vs;
          }
          return {
            errorMessage: null,
            snapshot: res.data.snapshot,
            openFiles: shifted.openFiles,
            activeRelPath: shifted.activeRelPath,
            viewStates: nextViewStates
          };
        });
        syncRenamedWorkspaceTabsBatch(pairs);
      } else {
        set({ errorMessage: null, snapshot: res.data.snapshot });
      }
      const count = res.data.result.renamed.length;
      if (preservedCount > 0) {
        get().flashStatus(
          `已规范化 ${count} 个章节前缀编号，并保留 ${preservedCount} 份未保存草稿副本`
        );
      } else {
        get().flashStatus(count > 0 ? `已规范化 ${count} 个章节前缀编号` : "当前章节编号已规范");
      }
    }
  };
}
