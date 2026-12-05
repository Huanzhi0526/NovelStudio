import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { WorkspaceRenamedPair } from "../../shared/types";
import {
  syncDeletedWorkspaceTabs,
  syncRenamedWorkspaceTabs,
  syncRenamedWorkspaceTabsBatch
} from "../layout/dockview-bridge";
import {
  pickInitialBookId,
  shiftOpenBuffersBatch,
  shiftOpenBuffersOnRename,
  type OpenFileBuffer,
  type WorkspaceState
} from "./workspace-state-types";

type SetState = StoreApi<WorkspaceState>["setState"];
type GetState = StoreApi<WorkspaceState>["getState"];

export interface EntryMutationDeps {
  getApi: () => NovelBridgeApi | undefined;
  getWorkspaceEpoch: () => number;
  bumpBufferGen: (relPath: string) => number;
  bumpBuffersGenForPairs: (
    openFiles: Record<string, OpenFileBuffer>,
    pairs: ReadonlyArray<WorkspaceRenamedPair>
  ) => void;
}

export function createWorkspaceEntryMutations(
  set: SetState,
  get: GetState,
  deps: EntryMutationDeps
) {
  return {
    createFile: async (relPath: string, content?: string): Promise<boolean> => {
      const api = deps.getApi();
      const reqEpoch = deps.getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.create({ relPath, content, workspaceRoot: reqRoot });
      if (deps.getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
        return false;
      }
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
      const api = deps.getApi();
      const reqEpoch = deps.getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.createFolder(relPath, reqRoot);
      if (deps.getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
        return false;
      }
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
      const api = deps.getApi();
      const reqEpoch = deps.getWorkspaceEpoch();
      if (!api) return null;
      const res = await api.workspace.createBook(title);
      if (deps.getWorkspaceEpoch() !== reqEpoch) return null;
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
      const api = deps.getApi();
      const reqEpoch = deps.getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return null;
      for (const [k, buf] of Object.entries(get().openFiles)) {
        if ((k === relPath || k.startsWith(`${relPath}/`)) && buf.saving) {
          set({ errorMessage: "请等待当前文件保存完成后再执行重命名" });
          return null;
        }
      }
      const res = await api.file.rename({ relPath, newName, workspaceRoot: reqRoot });
      if (deps.getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
        return null;
      }
      if (!res.ok) {
        set({ errorMessage: res.error });
        return null;
      }
      const { oldRelPath, newRelPath, scaffolded, snapshot } = res.data;
      deps.bumpBuffersGenForPairs(get().openFiles, [{ from: oldRelPath, to: newRelPath }]);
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
        const remapPath = (p: string | null): string | null => {
          if (!p) return null;
          if (p === oldRelPath) return newRelPath;
          if (p.startsWith(`${oldRelPath}/`)) return `${newRelPath}${p.slice(oldRelPath.length)}`;
          return p;
        };
        const preferredBookId =
          state.activeBookId === oldRelPath ? newRelPath : state.activeBookId;
        return {
          errorMessage: null,
          snapshot,
          openFiles: shifted.openFiles,
          activeRelPath: shifted.activeRelPath,
          dockedDocRelPath: remapPath(state.dockedDocRelPath),
          entityModalRelPath: remapPath(state.entityModalRelPath),
          compareRelPath: remapPath(state.compareRelPath),
          viewStates: nextViewStates,
          activeBookId: pickInitialBookId(snapshot, preferredBookId)
        };
      });
      syncRenamedWorkspaceTabs(oldRelPath, newRelPath);
      if (preservedCount > 0) {
        get().flashStatus(`已保留 ${preservedCount} 份目标路径上的未保存草稿副本`);
      } else if (scaffolded) {
        get().flashStatus(`已自动初始化作品《${newName}》目录结构`);
      }
      return newRelPath;
    },

    deleteEntry: async (relPath: string): Promise<boolean> => {
      const api = deps.getApi();
      const reqEpoch = deps.getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot ?? undefined;
      if (!api || !reqRoot) return false;
      const res = await api.file.delete(relPath, reqRoot);
      if (deps.getWorkspaceEpoch() !== reqEpoch || get().snapshot?.workspaceRoot !== reqRoot) {
        return false;
      }
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      for (const k of Object.keys(get().openFiles)) {
        if (k === relPath || k.startsWith(`${relPath}/`)) {
          deps.bumpBufferGen(k);
        }
      }
      set((state) => {
        const nextOpen: Record<string, OpenFileBuffer> = {};
        for (const [k, buf] of Object.entries(state.openFiles)) {
          if (k !== relPath && !k.startsWith(`${relPath}/`)) nextOpen[k] = buf;
        }
        const matchesDeleted = (p: string | null): boolean =>
          Boolean(p && (p === relPath || p.startsWith(`${relPath}/`)));
        const deletedActive = matchesDeleted(state.activeRelPath);
        const deletedDocked = matchesDeleted(state.dockedDocRelPath);
        return {
          errorMessage: null,
          snapshot: res.data.snapshot,
          openFiles: nextOpen,
          activeRelPath: deletedActive ? null : state.activeRelPath,
          dockedDocRelPath: deletedDocked ? null : state.dockedDocRelPath,
          rightRailTab:
            deletedDocked && state.rightRailTab === "docked-doc" ? "assistant" : state.rightRailTab,
          entityModalRelPath: matchesDeleted(state.entityModalRelPath)
            ? null
            : state.entityModalRelPath,
          compareRelPath: matchesDeleted(state.compareRelPath) ? null : state.compareRelPath,
          activeBookId: pickInitialBookId(res.data.snapshot, state.activeBookId)
        };
      });
      syncDeletedWorkspaceTabs(relPath);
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
      const api = deps.getApi();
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
      const api = deps.getApi();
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
        deps.bumpBuffersGenForPairs(get().openFiles, pairs);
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
