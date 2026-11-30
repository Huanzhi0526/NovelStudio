import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { WorkspaceRenamedPair } from "../../shared/types";
import { syncRenamedWorkspaceTabsBatch } from "../layout/dockview-bridge";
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

export function bumpWorkspaceEpoch(): number {
  workspaceEpoch += 1;
  bufferGenByPath.clear();
  openReqSeqByPath.clear();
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
    openFile: async (relPath: string, forceReload = false): Promise<boolean> => {
      const api = getApi();
      if (!api) return false;
      const existing = get().openFiles[relPath];
      if (existing && !forceReload && !existing.error) {
        set({ activeRelPath: relPath });
        get().syncActiveBookFromFile(relPath);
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
        activeRelPath: relPath,
        openFiles: {
          ...state.openFiles,
          [relPath]: existing
            ? { ...existing, loading: true, error: undefined }
            : {
                relPath,
                name,
                extension,
                content: "",
                savedContent: "",
                dirty: false,
                loading: true,
                saving: false
              }
        }
      }));
      get().syncActiveBookFromFile(relPath);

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

      set((state) => {
        if (isStale(state)) return state;
        const latest = state.openFiles[relPath];
        return {
          openFiles: {
            ...state.openFiles,
            [relPath]: {
              ...latest,
              savedContent: contentToSave,
              contentHash: res.data.contentHash,
              dirty: latest.content !== contentToSave,
              saving: false
            }
          }
        };
      });

      if (isStale(get())) {
        return false;
      }

      get().flashStatus(`已保存 ${buf.name}`);
      const snap = get().snapshot;
      const curBookId = get().activeBookId;
      const book = snap?.books.find((b) => b.id === curBookId) ?? snap?.books[0];
      if (book) {
        const editorPrefs = useEditorPrefsStore.getState();
        void editorPrefs.refreshBookIndex(book.id, book.bookRoot);
        void editorPrefs.refreshWritingStats(book.id, book.bookRoot);
      }
      return true;
    },

    createFile: async (relPath: string, content?: string): Promise<boolean> => {
      const api = getApi();
      if (!api) return false;
      const res = await api.file.create({ relPath, content });
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set((state) => ({
        snapshot: res.data.snapshot,
        activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
      }));
      return true;
    },

    createFolder: async (relPath: string): Promise<boolean> => {
      const api = getApi();
      if (!api) return false;
      const res = await api.file.createFolder(relPath);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set((state) => ({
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
      if (!api) return null;
      const res = await api.workspace.createBook(title);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return null;
      }
      set({ snapshot: res.data.snapshot, activeBookId: res.data.book.id });
      get().flashStatus(`已新建作品《${res.data.book.title}》`);
      return res.data.book;
    },

    renameEntry: async (relPath: string, newName: string): Promise<string | null> => {
      const api = getApi();
      if (!api) return null;
      const openFilesNow = get().openFiles;
      for (const [k, buf] of Object.entries(openFilesNow)) {
        if ((k === relPath || k.startsWith(`${relPath}/`)) && buf.saving) {
          set({ errorMessage: "请等待当前文件保存完成后再执行重命名" });
          return null;
        }
      }
      const res = await api.file.rename({ relPath, newName });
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
        return {
          snapshot,
          openFiles: shifted.openFiles,
          activeRelPath: shifted.activeRelPath,
          activeBookId: pickInitialBookId(snapshot, state.activeBookId)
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
      if (!api) return false;
      const res = await api.file.delete(relPath);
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
          snapshot: res.data.snapshot,
          openFiles: nextOpen,
          activeRelPath: deletedActive ? null : state.activeRelPath,
          activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
        };
      });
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
      set({ snapshot: res.data });
      get().flashStatus("章节排序已保存至 .novel-studio/order.json");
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
          return {
            snapshot: res.data.snapshot,
            openFiles: shifted.openFiles,
            activeRelPath: shifted.activeRelPath
          };
        });
        syncRenamedWorkspaceTabsBatch(pairs);
      } else {
        set({ snapshot: res.data.snapshot });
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
