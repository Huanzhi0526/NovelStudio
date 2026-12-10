import { ipcRenderer } from "electron";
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
  AssistantBookScopePayload,
  AssistantManuscriptPermissionScope,
  AssistantModeSavePayload,
  AssistantModesOverview,
  AssistantRuntimeState,
  AssistantSendPayload,
  CliInstanceInfo,
  CliProbeResult,
  CustomCliConfig,
  HarnessId,
  IpcResult,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  SkillPackageInfo,
  SkillsOverviewState
} from "../shared/types";

export interface AgentBridgeSlice {
  settings: {
    getApp(): Promise<IpcResult<AppSettings>>;
    updateApp(patch: Partial<AppSettings>): Promise<IpcResult<AppSettings>>;
    getProviders(): Promise<IpcResult<ProviderProfileState[]>>;
    saveProvider(payload: ProviderSavePayload): Promise<IpcResult<ProviderProfileState[]>>;
    testProvider(payload: {
      providerId: ProviderPresetId;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
    }): Promise<IpcResult<ProviderTestResult>>;
    listApiConnections(): Promise<IpcResult<ApiConnectionState[]>>;
    saveApiConnection(payload: ApiConnectionSavePayload): Promise<IpcResult<ApiConnectionState[]>>;
    deleteApiConnection(id: string): Promise<IpcResult<ApiConnectionState[]>>;
    fetchApiModels(payload: {
      id?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      apiKeyOptional?: boolean;
    }): Promise<IpcResult<ApiFetchModelsResult>>;
    testApiConnection(payload: {
      id?: string;
      name?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      model?: string;
      apiKeyOptional?: boolean;
    }): Promise<IpcResult<ApiConnectionTestResult>>;
    getHarnesses(): Promise<IpcResult<ActiveHarnessConfig>>;
    refreshHarnesses(): Promise<IpcResult<ActiveHarnessConfig>>;
    setActiveHarness(harnessId: HarnessId): Promise<IpcResult<ActiveHarnessConfig>>;
    setChannelTarget(payload: {
      slot: AiChannelSlot;
      target: AiChannelTarget;
    }): Promise<IpcResult<AppSettings>>;
    listClis(forceRefresh?: boolean): Promise<IpcResult<CliInstanceInfo[]>>;
    probeCli(cliId: string): Promise<IpcResult<CliProbeResult>>;
    saveCustomCli(
      config: CustomCliConfig
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>>;
    deleteCustomCli(
      cliId: string
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>>;
  };
  skills: {
    list(bookKey?: string): Promise<IpcResult<SkillsOverviewState>>;
    importFolder(
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>>;
    importZip(
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>>;
    importPath(
      path: string,
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo; overview: SkillsOverviewState }>>;
    delete(payload: { skillId: string; bookKey?: string }): Promise<IpcResult<SkillsOverviewState>>;
    setGlobalEnabled(payload: {
      skillId: string;
      enabled: boolean;
      bookKey?: string;
    }): Promise<IpcResult<SkillsOverviewState>>;
    setBookEnabled(payload: {
      bookKey: string;
      skillId: string;
      enabled: boolean | null;
    }): Promise<IpcResult<SkillsOverviewState>>;
    resetBuiltin(payload?: {
      skillId?: string;
      bookKey?: string;
    }): Promise<IpcResult<SkillsOverviewState>>;
    openFolder(): Promise<IpcResult<{ path: string }>>;
  };
  assistant: {
    getState(scope?: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>>;
    setBookScope(scope: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>>;
    send(payload: AssistantSendPayload): Promise<IpcResult<AssistantRuntimeState>>;
    stop(scope?: AssistantBookScopePayload): Promise<IpcResult<{ stopped: boolean }>>;
    newThread(
      payload?: AssistantBookScopePayload & { title?: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    selectThread(
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    renameThread(
      payload: AssistantBookScopePayload & { threadId: string; title: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    deleteThread(
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    countLaterChanges(
      payload: AssistantBookScopePayload & { changeId: string }
    ): Promise<IpcResult<{ count: number }>>;
    undoCheckpoint(
      payload: AssistantBookScopePayload & { changeId: string; includeLater: boolean }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    respondPermission(
      payload: AssistantBookScopePayload & {
        id: string;
        optionId: string;
        rememberForSession?: boolean;
      }
    ): Promise<IpcResult<{ ok: boolean }>>;
    setMode(
      payload: AssistantBookScopePayload & { modeId: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    listModes(): Promise<IpcResult<AssistantModesOverview>>;
    saveMode(payload: AssistantModeSavePayload): Promise<IpcResult<AssistantModesOverview>>;
    deleteMode(payload: { modeId: string }): Promise<IpcResult<AssistantModesOverview>>;
    resetMode(payload?: { modeId?: string }): Promise<IpcResult<AssistantModesOverview>>;
    setManuscriptPermission(
      payload: AssistantBookScopePayload & {
        enabled: boolean;
        permissionScope?: AssistantManuscriptPermissionScope;
      }
    ): Promise<IpcResult<AssistantRuntimeState>>;
  };
}

export function createAgentBridge(): AgentBridgeSlice {
  return {
    settings: {
      getApp: () => ipcRenderer.invoke("settings:getApp"),
      updateApp: (patch) => ipcRenderer.invoke("settings:updateApp", patch),
      getProviders: () => ipcRenderer.invoke("settings:getProviders"),
      saveProvider: (payload) => ipcRenderer.invoke("settings:saveProvider", payload),
      testProvider: (payload) => ipcRenderer.invoke("settings:testProvider", payload),
      listApiConnections: () => ipcRenderer.invoke("settings:listApiConnections"),
      saveApiConnection: (payload) => ipcRenderer.invoke("settings:saveApiConnection", payload),
      deleteApiConnection: (id) => ipcRenderer.invoke("settings:deleteApiConnection", id),
      fetchApiModels: (payload) => ipcRenderer.invoke("settings:fetchApiModels", payload),
      testApiConnection: (payload) => ipcRenderer.invoke("settings:testApiConnection", payload),
      getHarnesses: () => ipcRenderer.invoke("settings:getHarnesses"),
      refreshHarnesses: () => ipcRenderer.invoke("settings:refreshHarnesses"),
      setActiveHarness: (harnessId) => ipcRenderer.invoke("settings:setActiveHarness", harnessId),
      setChannelTarget: (payload) => ipcRenderer.invoke("settings:setChannelTarget", payload),
      listClis: (forceRefresh) => ipcRenderer.invoke("settings:listClis", forceRefresh),
      probeCli: (cliId) => ipcRenderer.invoke("settings:probeCli", cliId),
      saveCustomCli: (config) => ipcRenderer.invoke("settings:saveCustomCli", config),
      deleteCustomCli: (cliId) => ipcRenderer.invoke("settings:deleteCustomCli", cliId)
    },
    skills: {
      list: (bookKey) => ipcRenderer.invoke("skills:list", bookKey),
      importFolder: (bookKey) => ipcRenderer.invoke("skills:importFolder", bookKey),
      importZip: (bookKey) => ipcRenderer.invoke("skills:importZip", bookKey),
      importPath: (path, bookKey) => ipcRenderer.invoke("skills:importPath", { path, bookKey }),
      delete: (payload) => ipcRenderer.invoke("skills:delete", payload),
      setGlobalEnabled: (payload) => ipcRenderer.invoke("skills:setGlobalEnabled", payload),
      setBookEnabled: (payload) => ipcRenderer.invoke("skills:setBookEnabled", payload),
      resetBuiltin: (payload) => ipcRenderer.invoke("skills:resetBuiltin", payload),
      openFolder: () => ipcRenderer.invoke("skills:openFolder")
    },
    assistant: {
      getState: (scope) => ipcRenderer.invoke("assistant:getState", scope),
      setBookScope: (scope) => ipcRenderer.invoke("assistant:setBookScope", scope),
      send: (payload) => ipcRenderer.invoke("assistant:send", payload),
      stop: (scope) => ipcRenderer.invoke("assistant:stop", scope),
      newThread: (payload) => ipcRenderer.invoke("assistant:newThread", payload),
      selectThread: (payload) => ipcRenderer.invoke("assistant:selectThread", payload),
      renameThread: (payload) => ipcRenderer.invoke("assistant:renameThread", payload),
      deleteThread: (payload) => ipcRenderer.invoke("assistant:deleteThread", payload),
      countLaterChanges: (payload) => ipcRenderer.invoke("assistant:countLaterChanges", payload),
      undoCheckpoint: (payload) => ipcRenderer.invoke("assistant:undoCheckpoint", payload),
      respondPermission: (payload) => ipcRenderer.invoke("assistant:respondPermission", payload),
      setMode: (payload) => ipcRenderer.invoke("assistant:setMode", payload),
      listModes: () => ipcRenderer.invoke("assistant:listModes"),
      saveMode: (payload) => ipcRenderer.invoke("assistant:saveMode", payload),
      deleteMode: (payload) => ipcRenderer.invoke("assistant:deleteMode", payload),
      resetMode: (payload) => ipcRenderer.invoke("assistant:resetMode", payload),
      setManuscriptPermission: (payload) =>
        ipcRenderer.invoke("assistant:setManuscriptPermission", payload)
    }
  };
}
