import { create } from "zustand";
import type {
  ActiveHarnessConfig,
  AiChannelSlot,
  AiChannelTarget,
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  AppSettings,
  CliInstanceInfo,
  CliProbeResult,
  CustomCliConfig,
  HarnessId,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  SkillsOverviewState
} from "../../shared/types";
import { useWorkspaceStore } from "./workspace-store";

export type SettingsTabId =
  | "appearance"
  | "providers"
  | "harnesses"
  | "skills"
  | "editor"
  | "reference"
  | "about";

export interface SettingsStoreState {
  modalOpen: boolean;
  activeTab: SettingsTabId;
  loading: boolean;
  channelsLoaded: boolean;
  appSettings: AppSettings | null;
  providers: ProviderProfileState[];
  apiConnections: ApiConnectionState[];
  harnesses: ActiveHarnessConfig | null;
  clis: CliInstanceInfo[];
  probingCliIds: Record<string, boolean>;
  skillsOverview: SkillsOverviewState | null;
  testingProvider: boolean;
  savingProvider: boolean;
  fetchingApiModels: boolean;
  testingApiConnection: boolean;
  savingApiConnection: boolean;
  lastTestResult: ProviderTestResult | null;
  lastApiTestResult: ApiConnectionTestResult | null;
  errorMessage: string | null;

  openModal(tab?: SettingsTabId, bookKey?: string): Promise<void>;
  closeModal(): void;
  setActiveTab(tab: SettingsTabId): void;
  loadAll(bookKey?: string): Promise<void>;
  ensureChannelsLoaded(): Promise<void>;
  saveProvider(payload: ProviderSavePayload): Promise<boolean>;
  testAndSaveProvider(payload: ProviderSavePayload): Promise<ProviderTestResult>;
  saveApiConnection(payload: ApiConnectionSavePayload): Promise<boolean>;
  deleteApiConnection(id: string): Promise<boolean>;
  fetchApiModels(payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
    apiKeyOptional?: boolean;
  }): Promise<{ ok: true; data: ApiFetchModelsResult } | { ok: false; error: string }>;
  testAndSaveApiConnection(payload: ApiConnectionSavePayload): Promise<ApiConnectionTestResult>;
  refreshHarnesses(): Promise<void>;
  setActiveHarness(harnessId: HarnessId): Promise<void>;
  setChannelTarget(slot: AiChannelSlot, target: AiChannelTarget): Promise<void>;
  refreshClis(forceRefresh?: boolean): Promise<void>;
  probeCli(cliId: string): Promise<CliProbeResult | null>;
  saveCustomCli(config: CustomCliConfig): Promise<boolean>;
  deleteCustomCli(cliId: string): Promise<boolean>;
  setWebSearchEnabled(enabled: boolean): Promise<void>;
  setAutoCheckUpdates(enabled: boolean): Promise<void>;
  setAutoSaveEnabled(enabled: boolean): Promise<void>;
  setKbPriorityEnabled(enabled: boolean): Promise<void>;
  loadSkills(bookKey?: string): Promise<void>;
  importSkillFolder(bookKey?: string): Promise<void>;
  importSkillZip(bookKey?: string): Promise<void>;
  deleteSkill(skillId: string, bookKey?: string): Promise<void>;
  setSkillGlobalEnabled(skillId: string, enabled: boolean, bookKey?: string): Promise<void>;
  setSkillBookEnabled(bookKey: string, skillId: string, enabled: boolean | null): Promise<void>;
  openSkillsFolder(): Promise<void>;
  clearError(): void;
}

const probeSeqByCli = new Map<string, number>();

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  modalOpen: false,
  activeTab: "appearance",
  loading: false,
  channelsLoaded: false,
  appSettings: null,
  providers: [],
  apiConnections: [],
  harnesses: null,
  clis: [],
  probingCliIds: {},
  skillsOverview: null,
  testingProvider: false,
  savingProvider: false,
  fetchingApiModels: false,
  testingApiConnection: false,
  savingApiConnection: false,
  lastTestResult: null,
  lastApiTestResult: null,
  errorMessage: null,

  openModal: async (tab, bookKey) => {
    set({
      modalOpen: true,
      ...(tab ? { activeTab: tab } : {}),
      lastTestResult: null,
      lastApiTestResult: null,
      errorMessage: null
    });
    await get().loadAll(bookKey);
  },

  closeModal: () =>
    set({
      modalOpen: false,
      lastTestResult: null,
      lastApiTestResult: null,
      errorMessage: null
    }),

  setActiveTab: (activeTab) =>
    set({ activeTab, lastTestResult: null, lastApiTestResult: null, errorMessage: null }),

  loadAll: async (bookKey) => {
    const api = window.novelApi;
    if (!api) return;
    set({ loading: true });
    const [appRes, provRes, connRes, harnessRes, clisRes, skillsRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getProviders(),
      api.settings.listApiConnections(),
      api.settings.getHarnesses(),
      api.settings.listClis(false),
      api.skills.list(bookKey)
    ]);
    set({
      loading: false,
      channelsLoaded: true,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(provRes.ok ? { providers: provRes.data } : {}),
      ...(connRes.ok ? { apiConnections: connRes.data } : {}),
      ...(harnessRes.ok ? { harnesses: harnessRes.data } : {}),
      ...(clisRes.ok ? { clis: clisRes.data } : {}),
      ...(skillsRes.ok ? { skillsOverview: skillsRes.data } : {})
    });
  },

  ensureChannelsLoaded: async () => {
    const api = window.novelApi;
    if (!api) return;
    const state = get();
    if (state.channelsLoaded && state.appSettings && state.clis.length > 0) return;
    const [appRes, provRes, connRes, clisRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getProviders(),
      api.settings.listApiConnections(),
      api.settings.listClis(false)
    ]);
    set({
      channelsLoaded: true,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(provRes.ok ? { providers: provRes.data } : {}),
      ...(connRes.ok ? { apiConnections: connRes.data } : {}),
      ...(clisRes.ok ? { clis: clisRes.data } : {})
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
      await get().saveProvider({ ...payload, setActive: payload.setActive ?? false });
    }
    return testRes.data;
  },

  saveApiConnection: async (payload) => {
    const api = window.novelApi;
    if (!api) return false;
    set({ savingApiConnection: true, errorMessage: null });
    const res = await api.settings.saveApiConnection(payload);
    if (!res.ok) {
      set({ savingApiConnection: false, errorMessage: res.error });
      return false;
    }
    const [appRes, harnessRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getHarnesses()
    ]);
    set({
      savingApiConnection: false,
      apiConnections: res.data,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(harnessRes.ok ? { harnesses: harnessRes.data } : {})
    });
    if (appRes.ok) {
      useWorkspaceStore.setState({ settings: appRes.data });
    }
    return true;
  },

  deleteApiConnection: async (id) => {
    const api = window.novelApi;
    if (!api) return false;
    set({ savingApiConnection: true, errorMessage: null });
    const res = await api.settings.deleteApiConnection(id);
    if (!res.ok) {
      set({ savingApiConnection: false, errorMessage: res.error });
      return false;
    }
    const [appRes, harnessRes] = await Promise.all([
      api.settings.getApp(),
      api.settings.getHarnesses()
    ]);
    set({
      savingApiConnection: false,
      apiConnections: res.data,
      ...(appRes.ok ? { appSettings: appRes.data } : {}),
      ...(harnessRes.ok ? { harnesses: harnessRes.data } : {})
    });
    if (appRes.ok) {
      useWorkspaceStore.setState({ settings: appRes.data });
    }
    return true;
  },

  fetchApiModels: async (payload) => {
    const api = window.novelApi;
    if (!api) {
      return { ok: false, error: "当前不在桌面环境，无法获取模型列表。" };
    }
    set({ fetchingApiModels: true, errorMessage: null });
    const res = await api.settings.fetchApiModels(payload);
    set({ fetchingApiModels: false });
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    return { ok: true, data: res.data };
  },

  testAndSaveApiConnection: async (payload) => {
    const api = window.novelApi;
    if (!api) {
      return {
        ok: false,
        connectionId: payload.id,
        model: payload.defaultModel ?? "",
        latencyMs: 0,
        message: "当前不在桌面环境，无法测试连接。"
      };
    }
    set({ testingApiConnection: true, lastApiTestResult: null, errorMessage: null });
    const testRes = await api.settings.testApiConnection({
      id: payload.id,
      name: payload.name,
      protocol: payload.protocol,
      baseUrl: payload.baseUrl,
      apiKey: payload.apiKey,
      model: payload.defaultModel || payload.enabledModels[0] || "",
      apiKeyOptional: payload.apiKeyOptional
    });
    if (!testRes.ok) {
      const fail: ApiConnectionTestResult = {
        ok: false,
        connectionId: payload.id,
        model: payload.defaultModel ?? "",
        latencyMs: 0,
        message: testRes.error
      };
      set({ testingApiConnection: false, lastApiTestResult: fail });
      return fail;
    }
    set({ testingApiConnection: false, lastApiTestResult: testRes.data });
    if (testRes.data.ok) {
      await get().saveApiConnection(payload);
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

  setChannelTarget: async (slot, target) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.setChannelTarget({ slot, target });
    if (res.ok) {
      const nextServer = res.data;
      set((state) => {
        const merged = state.appSettings
          ? {
              ...state.appSettings,
              ...(slot === "assistant"
                ? {
                    assistantTarget: nextServer.assistantTarget,
                    assistantModelByChannel: nextServer.assistantModelByChannel,
                    activeHarnessId: nextServer.activeHarnessId,
                    activeProviderId: nextServer.activeProviderId
                  }
                : {
                    expansionTarget: nextServer.expansionTarget,
                    expansionModelByChannel: nextServer.expansionModelByChannel
                  })
            }
          : nextServer;
        useWorkspaceStore.setState({ settings: merged });
        return { appSettings: merged, errorMessage: null };
      });
    } else {
      set({ errorMessage: res.error });
    }
  },

  refreshClis: async (forceRefresh = true) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.listClis(forceRefresh);
    if (res.ok) set({ clis: res.data });
    else set({ errorMessage: res.error });
  },

  probeCli: async (cliId) => {
    const api = window.novelApi;
    if (!api) return null;
    const seq = (probeSeqByCli.get(cliId) ?? 0) + 1;
    probeSeqByCli.set(cliId, seq);
    set((state) => ({
      probingCliIds: { ...state.probingCliIds, [cliId]: true },
      errorMessage: null
    }));
    const res = await api.settings.probeCli(cliId);
    const isLatest = probeSeqByCli.get(cliId) === seq;
    if (!res.ok) {
      if (isLatest) {
        set((state) => {
          const nextProbing = { ...state.probingCliIds };
          delete nextProbing[cliId];
          return { probingCliIds: nextProbing, errorMessage: res.error };
        });
      }
      return null;
    }
    const clisRes = await api.settings.listClis(false);
    if (isLatest) {
      set((state) => {
        const nextProbing = { ...state.probingCliIds };
        delete nextProbing[cliId];
        return {
          probingCliIds: nextProbing,
          ...(clisRes.ok ? { clis: clisRes.data } : {})
        };
      });
    }
    return res.data;
  },

  saveCustomCli: async (config) => {
    const api = window.novelApi;
    if (!api) return false;
    const res = await api.settings.saveCustomCli(config);
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ clis: res.data.clis, appSettings: res.data.settings, errorMessage: null });
    useWorkspaceStore.setState({ settings: res.data.settings });
    return true;
  },

  deleteCustomCli: async (cliId) => {
    const api = window.novelApi;
    if (!api) return false;
    const res = await api.settings.deleteCustomCli(cliId);
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ clis: res.data.clis, appSettings: res.data.settings, errorMessage: null });
    useWorkspaceStore.setState({ settings: res.data.settings });
    return true;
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
    if (res.ok) {
      set({ appSettings: res.data });
      useWorkspaceStore.setState({ settings: res.data });
    }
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

  setKbPriorityEnabled: async (enabled) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.settings.updateApp({ kbPriorityEnabled: enabled });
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
