import { create } from "zustand";
import type {
  AcpToolPermissionMode,
  ActiveHarnessConfig,
  AiChannelSlot,
  AiChannelTarget,
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  AppSettings,
  AssistantModeSavePayload,
  AssistantModeSpec,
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
import { useAssistantStore } from "./assistant-store";
import { registerAppSettingsSyncListener } from "./editor-prefs-store";
import { createSettingsChannelActions } from "./settings-channel-actions";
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
  assistantModes: AssistantModeSpec[];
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
  setWebSearchEnabled(enabled: boolean): Promise<boolean>;
  setAcpToolPermissionMode(mode: AcpToolPermissionMode): Promise<boolean>;
  setAutoCheckUpdates(enabled: boolean): Promise<boolean>;
  setAutoSaveEnabled(enabled: boolean): Promise<boolean>;
  setKbPriorityEnabled(enabled: boolean): Promise<boolean>;
  loadSkills(bookKey?: string): Promise<void>;
  importSkillFolder(bookKey?: string): Promise<void>;
  importSkillZip(bookKey?: string): Promise<void>;
  deleteSkill(skillId: string, bookKey?: string): Promise<void>;
  setSkillGlobalEnabled(skillId: string, enabled: boolean, bookKey?: string): Promise<void>;
  setSkillBookEnabled(bookKey: string, skillId: string, enabled: boolean | null): Promise<void>;
  resetBuiltinSkill(skillId?: string, bookKey?: string): Promise<boolean>;
  openSkillsFolder(): Promise<void>;
  loadAssistantModes(): Promise<void>;
  saveAssistantMode(payload: AssistantModeSavePayload): Promise<boolean>;
  deleteAssistantMode(modeId: string): Promise<boolean>;
  resetAssistantMode(modeId?: string): Promise<boolean>;
  clearError(): void;
}

function syncAppSettingsToWorkspace(settings: AppSettings): void {
  useWorkspaceStore.setState({ settings });
}

async function refreshMountedAssistantState(): Promise<void> {
  const runtime = useAssistantStore.getState().runtime;
  if (!runtime || runtime.busy) return;
  await useAssistantStore.getState().syncBookScope({
    bookId: runtime.bookId,
    bookRoot: runtime.bookRoot,
    bookTitle: runtime.bookTitle
  });
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => {
  const updateAppToggle = async (patch: Partial<AppSettings>): Promise<boolean> => {
    const api = window.novelApi;
    if (!api) return false;
    const res = await api.settings.updateApp(patch);
    if (res.ok) {
      set({ appSettings: res.data });
      syncAppSettingsToWorkspace(res.data);
      return true;
    }
    return false;
  };

  return {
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
    assistantModes: [],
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
      const [appRes, provRes, connRes, harnessRes, clisRes, skillsRes, modesRes] = await Promise.all([
        api.settings.getApp(),
        api.settings.getProviders(),
        api.settings.listApiConnections(),
        api.settings.getHarnesses(),
        api.settings.listClis(false),
        api.skills.list(bookKey),
        api.assistant.listModes()
      ]);
      set({
        loading: false,
        channelsLoaded: true,
        ...(appRes.ok ? { appSettings: appRes.data } : {}),
        ...(provRes.ok ? { providers: provRes.data } : {}),
        ...(connRes.ok ? { apiConnections: connRes.data } : {}),
        ...(harnessRes.ok ? { harnesses: harnessRes.data } : {}),
        ...(clisRes.ok ? { clis: clisRes.data } : {}),
        ...(skillsRes.ok ? { skillsOverview: skillsRes.data } : {}),
        ...(modesRes.ok ? { assistantModes: modesRes.data.modes } : {})
      });
      if (appRes.ok) syncAppSettingsToWorkspace(appRes.data);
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
      if (appRes.ok) syncAppSettingsToWorkspace(appRes.data);
    },

    ...createSettingsChannelActions(set, get, syncAppSettingsToWorkspace),

    setWebSearchEnabled: (enabled) => updateAppToggle({ webSearchEnabled: enabled }),
    setAcpToolPermissionMode: async (mode) => {
      const ok = await updateAppToggle({ acpToolPermissionMode: mode });
      if (ok) {
        useAssistantStore.setState((s) =>
          s.runtime ? { runtime: { ...s.runtime, acpToolPermissionMode: mode } } : {}
        );
      }
      return ok;
    },
    setAutoCheckUpdates: (enabled) => updateAppToggle({ autoCheckUpdates: enabled }),
    setAutoSaveEnabled: (enabled) => updateAppToggle({ autoSaveEnabled: enabled }),
    setKbPriorityEnabled: (enabled) => updateAppToggle({ kbPriorityEnabled: enabled }),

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

    resetBuiltinSkill: async (skillId, bookKey) => {
      const api = window.novelApi;
      if (!api) return false;
      const payload =
        skillId || bookKey
          ? { ...(skillId ? { skillId } : {}), ...(bookKey ? { bookKey } : {}) }
          : undefined;
      const res = await api.skills.resetBuiltin(payload);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ skillsOverview: res.data, errorMessage: null });
      await refreshMountedAssistantState();
      return true;
    },

    openSkillsFolder: async () => {
      const api = window.novelApi;
      if (!api) return;
      await api.skills.openFolder();
    },

    loadAssistantModes: async () => {
      const api = window.novelApi;
      if (!api) return;
      const res = await api.assistant.listModes();
      if (res.ok) set({ assistantModes: res.data.modes });
    },

    saveAssistantMode: async (payload) => {
      const api = window.novelApi;
      if (!api) return false;
      const res = await api.assistant.saveMode(payload);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ assistantModes: res.data.modes, errorMessage: null });
      await refreshMountedAssistantState();
      return true;
    },

    deleteAssistantMode: async (modeId) => {
      const api = window.novelApi;
      if (!api) return false;
      const res = await api.assistant.deleteMode({ modeId });
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ assistantModes: res.data.modes, errorMessage: null });
      await refreshMountedAssistantState();
      return true;
    },

    resetAssistantMode: async (modeId) => {
      const api = window.novelApi;
      if (!api) return false;
      const res = await api.assistant.resetMode(modeId ? { modeId } : undefined);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ assistantModes: res.data.modes, errorMessage: null });
      await refreshMountedAssistantState();
      return true;
    },

    clearError: () => set({ errorMessage: null })
  };
});

registerAppSettingsSyncListener((settings) => {
  useSettingsStore.setState({ appSettings: settings });
  syncAppSettingsToWorkspace(settings);
});

export function getProviderDisplayName(
  providers: readonly ProviderProfileState[],
  id: ProviderPresetId
): string {
  return providers.find((p) => p.id === id)?.name ?? id;
}
