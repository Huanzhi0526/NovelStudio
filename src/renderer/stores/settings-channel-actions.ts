import type { StoreApi } from "zustand";
import type {
  AiChannelSlot,
  AiChannelTarget,
  ApiConnectionSavePayload,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  AppSettings,
  CliProbeResult,
  CustomCliConfig,
  HarnessId,
  ProviderSavePayload,
  ProviderTestResult
} from "../../shared/types";
import type { SettingsStoreState } from "./settings-store";

type SetState = StoreApi<SettingsStoreState>["setState"];
type GetState = StoreApi<SettingsStoreState>["getState"];

const probeSeqByCli = new Map<string, number>();

export function createSettingsChannelActions(
  set: SetState,
  get: GetState,
  syncAppSettingsToWorkspace: (settings: AppSettings) => void
) {
  return {
    saveProvider: async (payload: ProviderSavePayload): Promise<boolean> => {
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
      if (appRes.ok) syncAppSettingsToWorkspace(appRes.data);
      return true;
    },

    testAndSaveProvider: async (payload: ProviderSavePayload): Promise<ProviderTestResult> => {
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

    saveApiConnection: async (payload: ApiConnectionSavePayload): Promise<boolean> => {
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
      if (appRes.ok) syncAppSettingsToWorkspace(appRes.data);
      return true;
    },

    deleteApiConnection: async (id: string): Promise<boolean> => {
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
      if (appRes.ok) syncAppSettingsToWorkspace(appRes.data);
      return true;
    },

    fetchApiModels: async (payload: {
      id?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      apiKeyOptional?: boolean;
    }): Promise<{ ok: true; data: ApiFetchModelsResult } | { ok: false; error: string }> => {
      const api = window.novelApi;
      if (!api) {
        return { ok: false, error: "当前不在桌面环境，无法获取模型列表。" };
      }
      set({ fetchingApiModels: true, errorMessage: null });
      const res = await api.settings.fetchApiModels(payload);
      set({ fetchingApiModels: false });
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, data: res.data };
    },

    testAndSaveApiConnection: async (
      payload: ApiConnectionSavePayload
    ): Promise<ApiConnectionTestResult> => {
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

    setActiveHarness: async (harnessId: HarnessId) => {
      const api = window.novelApi;
      if (!api) return;
      const res = await api.settings.setActiveHarness(harnessId);
      if (res.ok) {
        set({ harnesses: res.data });
        const appRes = await api.settings.getApp();
        if (appRes.ok) {
          set({ appSettings: appRes.data });
          syncAppSettingsToWorkspace(appRes.data);
        }
      } else {
        set({ errorMessage: res.error });
      }
    },

    setChannelTarget: async (slot: AiChannelSlot, target: AiChannelTarget) => {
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
          syncAppSettingsToWorkspace(merged);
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

    probeCli: async (cliId: string): Promise<CliProbeResult | null> => {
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

    saveCustomCli: async (config: CustomCliConfig): Promise<boolean> => {
      const api = window.novelApi;
      if (!api) return false;
      const res = await api.settings.saveCustomCli(config);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ clis: res.data.clis, appSettings: res.data.settings, errorMessage: null });
      syncAppSettingsToWorkspace(res.data.settings);
      return true;
    },

    deleteCustomCli: async (cliId: string): Promise<boolean> => {
      const api = window.novelApi;
      if (!api) return false;
      const res = await api.settings.deleteCustomCli(cliId);
      if (!res.ok) {
        set({ errorMessage: res.error });
        return false;
      }
      set({ clis: res.data.clis, appSettings: res.data.settings, errorMessage: null });
      syncAppSettingsToWorkspace(res.data.settings);
      return true;
    }
  };
}
