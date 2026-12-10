import { create } from "zustand";
import type { AppInfo, UpdateStateSnapshot } from "../../shared/types";
import { useWorkspaceStore } from "./workspace-store";

export interface UpdaterStoreState {
  state: UpdateStateSnapshot | null;
  appInfo: AppInfo | null;
  savingBeforeInstall: boolean;
  actionError: string | null;
  dismissedVersion: string | null;

  initSubscription(): () => void;
  refreshState(): Promise<void>;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  installUpdate(): Promise<void>;
  openReleasePage(): Promise<void>;
  openOfficialWebsite(): Promise<void>;
  openDownloadUrl(): Promise<void>;
  dismissUpdateBanner(version: string): void;
  clearActionError(): void;
}

export const useUpdaterStore = create<UpdaterStoreState>((set) => ({
  state: null,
  appInfo: null,
  savingBeforeInstall: false,
  actionError: null,
  dismissedVersion: null,

  initSubscription: () => {
    const api = window.novelApi;
    if (!api) return () => {};

    void Promise.all([api.updater.getState(), api.getAppInfo()]).then(([updRes, infoRes]) => {
      set((prev) => ({
        state: updRes.ok ? updRes.data : prev.state,
        appInfo: infoRes.ok ? infoRes.data : prev.appInfo
      }));
    });

    return api.onUpdateStateChanged((nextState) => {
      set({ state: nextState });
    });
  },

  refreshState: async () => {
    const api = window.novelApi;
    if (!api) return;
    const [updRes, infoRes] = await Promise.all([api.updater.getState(), api.getAppInfo()]);
    set((prev) => ({
      state: updRes.ok ? updRes.data : prev.state,
      appInfo: infoRes.ok ? infoRes.data : prev.appInfo
    }));
  },

  checkForUpdates: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ actionError: null, dismissedVersion: null });
    const res = await api.updater.check({ silent: false });
    if (res.ok) {
      set({ state: res.data });
    } else {
      set({ actionError: res.error });
    }
  },

  downloadUpdate: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ actionError: null, dismissedVersion: null });
    const res = await api.updater.download();
    if (res.ok) {
      set({ state: res.data });
    } else {
      set({ actionError: res.error });
    }
  },

  installUpdate: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ savingBeforeInstall: true, actionError: null });
    try {
      const ws = useWorkspaceStore.getState();
      const dirtyPaths = Object.values(ws.openFiles)
        .filter((buf) => buf.dirty)
        .map((buf) => buf.relPath);

      for (const relPath of dirtyPaths) {
        await useWorkspaceStore.getState().saveFile(relPath);
      }

      const remainingDirty = Object.values(useWorkspaceStore.getState().openFiles).filter(
        (buf) => buf.dirty
      );
      if (remainingDirty.length > 0) {
        set({
          savingBeforeInstall: false,
          actionError: `仍有 ${remainingDirty.length} 份文件未保存成功，请先保存或解决冲突后再重启安装更新。`
        });
        return;
      }

      const res = await api.updater.install();
      if (!res.ok) {
        set({ savingBeforeInstall: false, actionError: res.error });
        return;
      }
      set({ savingBeforeInstall: false });
    } catch (err) {
      set({
        savingBeforeInstall: false,
        actionError: err instanceof Error ? err.message : String(err)
      });
    }
  },

  openReleasePage: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ actionError: null });
    const res = await api.updater.openReleasePage();
    if (!res.ok) {
      set({ actionError: res.error });
    }
  },

  openOfficialWebsite: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ actionError: null });
    const res = await api.updater.openWebsite();
    if (!res.ok) {
      set({ actionError: res.error });
    }
  },

  openDownloadUrl: async () => {
    const api = window.novelApi;
    if (!api) return;
    set({ actionError: null });
    const res = await api.updater.openDownloadUrl();
    if (!res.ok) {
      set({ actionError: res.error });
    }
  },

  dismissUpdateBanner: (version: string) => {
    const clean = version.trim().replace(/^v/i, "");
    set({ dismissedVersion: clean || null });
  },

  clearActionError: () => set({ actionError: null })
}));
