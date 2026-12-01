import { create } from "zustand";
import type {
  ActiveHarnessConfig,
  AppSettings,
  HarnessId,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  SkillsOverviewState
} from "../../shared/types";
import { useWorkspaceStore } from "./workspace-store";

export type SettingsTabId = "providers" | "harnesses" | "skills" | "editor" | "reference" | "about";

export interface SettingsStoreState {
  modalOpen: boolean;
  activeTab: SettingsTabId;
  loading: boolean;
  appSettings: AppSettings | null;
  providers: ProviderProfileState[];
  harnesses: ActiveHarnessConfig | null;
  skillsOverview: SkillsOverviewState | null;
  testingProvider: boolean;
  savingProvider: boolean;
  lastTestResult: ProviderTestResult | null;
  errorMessage: string | null;

  openModal(tab?: SettingsTabId, bookKey?: string): Promise<void>;
  closeModal(): void;
  setActiveTab(tab: SettingsTabId): void;
  loadAll(bookKey?: string): Promise<void>;
  saveProvider(payload: ProviderSavePayload): Promise<boolean>;
  testAndSaveProvider(payload: ProviderSavePayload): Promise<ProviderTestResult>;
  refreshHarnesses(): Promise<void>;
  setActiveHarness(harnessId: HarnessId): Promise<void>;
  setWebSearchEnabled(enabled: boolean): Promise<void>;
  setAutoCheckUpdates(enabled: boolean): Promise<void>;
  setAutoSaveEnabled(enabled: boolean): Promise<void>;
  loadSkills(bookKey?: string): Promise<void>;
  importSkillFolder(bookKey?: string): Promise<void>;
  importSkillZip(bookKey?: string): Promise<void>;
  deleteSkill(skillId: string, bookKey?: string): Promise<void>;
  setSkillGlobalEnabled(skillId: string, enabled: boolean, bookKey?: string): Promise<void>;
  setSkillBookEnabled(bookKey: string, skillId: string, enabled: boolean | null): Promise<void>;
  openSkillsFolder(): Promise<void>;
  clearError(): void;
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  modalOpen: false,
  activeTab: "providers",
  loading: false,
  appSettings: null,
  providers: [],
  harnesses: null,
  skillsOverview: null,
  testingProvider: false,
  savingProvider: false,
  lastTestResult: null,
  errorMessage: null,

  openModal: async (tab, bookKey) => {
    set({
      modalOpen: true,
      ...(tab ? { activeTab: tab } : {}),
      lastTestResult: null,
      errorMessage: null
    });
    await get().loadAll(bookKey);
  },

  closeModal: () => set({ modalOpen: false, lastTestResult: null, errorMessage: null }),

  setActiveTab: (activeTab) => set({ activeTab, lastTestResult: null, errorMessage: null }),

  loadAll: async (bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    set({ loading: true });
    const [appRes, provRes, harnessRes, skillsRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getProviders(),
      api.settings.getHarnesses(),
      api.skills.list(bookKey)
    ]);
    set({
      loading: false,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(provRes.ok ? { providers: provRes.data } : {}),
      ...(harnessRes.ok ? { harnesses: harnessRes.data } : {}),
      ...(skillsRes.ok ? { skillsOverview: skillsRes.data } : {})
    });
  },

  saveProvider: async (payload) => {
    const api = window.novelApi;
    if (!api) return false;
    set({ savingProvider: true, errorMessage: null });
    const res = await api.settings.saveProvider(payload);
    if (!res.ok) {
      set({ savingProvider: false, errorMessage: res.error });
      return false;
    }
    const [appRes, harnessRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getHarnesses()
    ]);
    set({
      savingProvider: false,
      providers: res.data,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(harnessRes.ok ? { harnesses: harnessRes.data } : {})
    });
    return true;
  },

  testAndSaveProvider: async (payload) => {
    const api = window.novelApi;
    if (!api) {
      return {
        ok: false,
        providerId: payload.providerId,
        model: payload.model ?? "",
        latencyMs: 0,
        message: "当前不在桌面环境，无法连接测试。"
      };
    }
    set({ testingProvider: true, lastTestResult: null, errorMessage: null });
    const testRes = await api.settings.testProvider({
      providerId: payload.providerId,
      apiKey: payload.apiKey,
      baseUrl: payload.baseUrl,
      model: payload.model
    });
    if (!testRes.ok) {
      const failResult: ProviderTestResult = {
        ok: false,
        providerId: payload.providerId,
        model: payload.model ?? "",
        latencyMs: 0,
        message: testRes.error
      };
      set({ testingProvider: false, lastTestResult: failResult });
      return failResult;
    }
    set({ testingProvider: false, lastTestResult: testRes.data });
    if (testRes.data.ok) {
      await get().saveProvider({ ...payload, setActive: true });
    }
    return testRes.data;
  },

  refreshHarnesses: async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.refreshHarnesses();
    if (res.ok) set({ harnesses: res.data });
    else set({ errorMessage: res.error });
  },

  setActiveHarness: async (harnessId) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.setActiveHarness(harnessId);
    if (res.ok) {
      set({ harnesses: res.data });
      const appRes = await api.settings.getApp();
      if (appRes.ok) set({ appSettings: appRes.data });
    } else {
      set({ errorMessage: res.error });
    }
  },

  setWebSearchEnabled: async (enabled) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.updateApp({ webSearchEnabled: enabled });
    if (res.ok) set({ appSettings: res.data });
  },

  setAutoCheckUpdates: async (enabled) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.updateApp({ autoCheckUpdates: enabled });
    if (res.ok) set({ appSettings: res.data });
  },

  setAutoSaveEnabled: async (enabled) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.updateApp({ autoSaveEnabled: enabled });
    if (res.ok) {
      set({ appSettings: res.data });
      useWorkspaceStore.setState({ settings: res.data });
    }
  },

  loadSkills: async (bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.list(bookKey);
    if (res.ok) set({ skillsOverview: res.data });
  },

  importSkillFolder: async (bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.importFolder(bookKey);
    if (res.ok) set({ skillsOverview: res.data.overview, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  importSkillZip: async (bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.importZip(bookKey);
    if (res.ok) set({ skillsOverview: res.data.overview, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  deleteSkill: async (skillId, bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.delete({ skillId, bookKey });
    if (res.ok) set({ skillsOverview: res.data });
    else set({ errorMessage: res.error });
  },

  setSkillGlobalEnabled: async (skillId, enabled, bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.setGlobalEnabled({ skillId, enabled, bookKey });
    if (res.ok) set({ skillsOverview: res.data });
  },

  setSkillBookEnabled: async (bookKey, skillId, enabled) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.skills.setBookEnabled({ bookKey, skillId, enabled });
    if (res.ok) set({ skillsOverview: res.data });
  },

  openSkillsFolder: async () => {
    const api = window.novelApi;
    if (!api) return;
    await api.skills.openFolder();
  },

  clearError: () => set({ errorMessage: null })
}));

export function getProviderDisplayName(
  providers: readonly ProviderProfileState[],
  id: ProviderPresetId
): string {
  return providers.find((p) => p.id === id)?.name ?? id;
}
