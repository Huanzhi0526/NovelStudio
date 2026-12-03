import { BrowserWindow, dialog, ipcMain, shell } from "electron";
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
  IpcResult,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  SkillPackageInfo,
  SkillsOverviewState,
  ThemeMode
} from "../../shared/types";
import type { CliRegistry } from "../agent/cli-drivers/cli-registry";
import type { HarnessRegistry } from "../agent/harness-registry";
import type { SkillsManager } from "../agent/skills-manager";
import type { ApiConnectionManager } from "../llm/api-connection-manager";
import type { ProviderManager } from "../llm/provider-presets";
import { assertValidHttpsUpdateUrl } from "../updater/update-source-resolver";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface SettingsIpcDeps {
  settingsStore: AppSettingsStore;
  providerManager: ProviderManager;
  apiConnectionManager?: ApiConnectionManager;
  harnessRegistry: HarnessRegistry;
  cliRegistry?: CliRegistry;
  skillsManager: SkillsManager;
  getMainWindow: () => BrowserWindow | null;
  onConfigChanged?: () => Promise<void> | void;
  onThemeChanged?: (theme: ThemeMode) => void;
  onUpdaterConfigChanged?: (settings: AppSettings) => void;
}

function wrapIpc<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data): IpcResult<T> => ({ ok: true, data }))
    .catch((err): IpcResult<T> => {
      if (err instanceof Error) {
        const code = "code" in err && typeof err.code === "string" ? err.code : undefined;
        return { ok: false, error: err.message, ...(code ? { code } : {}) };
      }
      return { ok: false, error: String(err) };
    });
}

export function registerSettingsIpcHandlers(deps: SettingsIpcDeps): void {
  const buildHarnessConfig = (forceRefresh = false): ActiveHarnessConfig => {
    if (forceRefresh) deps.harnessRegistry.detectAll(true);
    const settings = deps.settingsStore.load();
    const hasConfigured = deps.apiConnectionManager
      ? deps.apiConnectionManager
          .listConnections()
          .some((c) => c.hasApiKey || Boolean(c.apiKeyOptional))
      : (() => {
          const conn = deps.providerManager.resolveConnection();
          return conn.hasApiKey || Boolean(conn.preset.apiKeyOptional);
        })();
    return deps.harnessRegistry.getActiveConfig(settings.activeHarnessId, hasConfigured);
  };

  ipcMain.handle("settings:getApp", (event): Promise<IpcResult<AppSettings>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return deps.settingsStore.load();
    })
  );

  ipcMain.handle(
    "settings:updateApp",
    (event, patch: Partial<AppSettings>): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => {
        const mutatesUpdaterSource = Boolean(
          patch &&
            typeof patch === "object" &&
            (patch.updateChannelMode !== undefined ||
              patch.customUpdateBaseUrl !== undefined ||
              patch.customMirrorPrefix !== undefined)
        );
        assertTrustedIpcSender(
          event,
          mutatesUpdaterSource
            ? { requireMainWindow: true, mainWindow: deps.getMainWindow() }
            : undefined
        );
        const safePatch: Partial<AppSettings> = {};
        let updaterConfigTouched = false;
        if (patch && typeof patch === "object") {
          if (patch.theme !== undefined) safePatch.theme = patch.theme;
          if (patch.activeProviderId !== undefined) safePatch.activeProviderId = patch.activeProviderId;
          if (patch.providerConfigs !== undefined) safePatch.providerConfigs = patch.providerConfigs;
          if (patch.activeHarnessId !== undefined) safePatch.activeHarnessId = patch.activeHarnessId;
          if (patch.webSearchEnabled !== undefined) safePatch.webSearchEnabled = patch.webSearchEnabled;
          if (typeof patch.autoCheckUpdates === "boolean") {
            safePatch.autoCheckUpdates = patch.autoCheckUpdates;
          }
          if (patch.updateChannelMode !== undefined) {
            if (
              patch.updateChannelMode !== "auto" &&
              patch.updateChannelMode !== "official-custom" &&
              patch.updateChannelMode !== "github-direct"
            ) {
              throw new Error("无效的更新下载源模式");
            }
            safePatch.updateChannelMode = patch.updateChannelMode;
            updaterConfigTouched = true;
          }
          if (patch.customUpdateBaseUrl !== undefined) {
            if (typeof patch.customUpdateBaseUrl !== "string") {
              throw new Error("自有官网更新源必须为字符串");
            }
            safePatch.customUpdateBaseUrl = assertValidHttpsUpdateUrl(
              patch.customUpdateBaseUrl,
              "自有官网更新源",
              false
            );
            updaterConfigTouched = true;
          }
          if (patch.customMirrorPrefix !== undefined) {
            if (typeof patch.customMirrorPrefix !== "string") {
              throw new Error("自定义镜像前缀必须为字符串");
            }
            safePatch.customMirrorPrefix = assertValidHttpsUpdateUrl(
              patch.customMirrorPrefix,
              "自定义镜像前缀",
              true
            );
            updaterConfigTouched = true;
          }
          if (typeof patch.autoSaveEnabled === "boolean") {
            safePatch.autoSaveEnabled = patch.autoSaveEnabled;
          }
          if (typeof patch.kbPriorityEnabled === "boolean") {
            safePatch.kbPriorityEnabled = patch.kbPriorityEnabled;
          }
          if (
            patch.exportTitleMode === "smart_dedupe" ||
            patch.exportTitleMode === "filename_strip_h1" ||
            patch.exportTitleMode === "body_only"
          ) {
            safePatch.exportTitleMode = patch.exportTitleMode;
          }
          if (patch.expansionPrefs !== undefined) safePatch.expansionPrefs = patch.expansionPrefs;
        }
        const updated = deps.settingsStore.update(safePatch);
        if (safePatch.theme !== undefined) {
          deps.onThemeChanged?.(updated.theme);
        }
        if (updaterConfigTouched) {
          deps.onUpdaterConfigChanged?.(updated);
        }
        return updated;
      })
  );

  ipcMain.handle("settings:getProviders", (event): Promise<IpcResult<ProviderProfileState[]>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return deps.providerManager.listProfiles();
    })
  );

  ipcMain.handle(
    "settings:saveProvider",
    (event, payload: ProviderSavePayload): Promise<IpcResult<ProviderProfileState[]>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const profiles = deps.providerManager.saveProfile(payload);
        await deps.onConfigChanged?.();
        return profiles;
      })
  );

  ipcMain.handle(
    "settings:testProvider",
    (
      event,
      payload: {
        providerId: ProviderPresetId;
        apiKey?: string;
        baseUrl?: string;
        model?: string;
      }
    ): Promise<IpcResult<ProviderTestResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return deps.providerManager.testConnection(payload);
      })
  );

  ipcMain.handle("settings:listApiConnections", (event): Promise<IpcResult<ApiConnectionState[]>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      if (!deps.apiConnectionManager) {
        throw new Error("API 连接管理器未初始化");
      }
      return deps.apiConnectionManager.listConnections();
    })
  );

  ipcMain.handle(
    "settings:saveApiConnection",
    (event, payload: ApiConnectionSavePayload): Promise<IpcResult<ApiConnectionState[]>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        if (!deps.apiConnectionManager) {
          throw new Error("API 连接管理器未初始化");
        }
        const connections = deps.apiConnectionManager.saveConnection(payload);
        await deps.onConfigChanged?.();
        return connections;
      })
  );

  ipcMain.handle(
    "settings:deleteApiConnection",
    (event, id: string): Promise<IpcResult<ApiConnectionState[]>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        if (!deps.apiConnectionManager) {
          throw new Error("API 连接管理器未初始化");
        }
        const connections = deps.apiConnectionManager.deleteConnection(String(id ?? ""));
        await deps.onConfigChanged?.();
        return connections;
      })
  );

  ipcMain.handle(
    "settings:fetchApiModels",
    (
      event,
      payload: {
        id?: string;
        protocol: ApiProtocolKind;
        baseUrl: string;
        apiKey?: string;
        apiKeyOptional?: boolean;
      }
    ): Promise<IpcResult<ApiFetchModelsResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        if (!deps.apiConnectionManager) {
          throw new Error("API 连接管理器未初始化");
        }
        return deps.apiConnectionManager.fetchModels(payload);
      })
  );

  ipcMain.handle(
    "settings:testApiConnection",
    (
      event,
      payload: {
        id?: string;
        name?: string;
        protocol: ApiProtocolKind;
        baseUrl: string;
        apiKey?: string;
        model?: string;
        apiKeyOptional?: boolean;
      }
    ): Promise<IpcResult<ApiConnectionTestResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        if (!deps.apiConnectionManager) {
          throw new Error("API 连接管理器未初始化");
        }
        return deps.apiConnectionManager.testConnection(payload);
      })
  );

  ipcMain.handle("settings:getHarnesses", (event): Promise<IpcResult<ActiveHarnessConfig>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return buildHarnessConfig(false);
    })
  );

  ipcMain.handle("settings:refreshHarnesses", (event): Promise<IpcResult<ActiveHarnessConfig>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return buildHarnessConfig(true);
    })
  );

  ipcMain.handle(
    "settings:setActiveHarness",
    (event, harnessId: HarnessId): Promise<IpcResult<ActiveHarnessConfig>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const current = deps.settingsStore.load();
        if (harnessId === "auto" || harnessId === "builtin-pi") {
          const providerId =
            current.assistantTarget?.kind === "builtin-pi" && current.assistantTarget.providerId
              ? current.assistantTarget.providerId
              : current.activeProviderId;
          deps.settingsStore.setChannelTarget("assistant", {
            kind: "builtin-pi",
            providerId,
            modelId: ""
          });
        } else {
          deps.settingsStore.setChannelTarget("assistant", {
            kind: "external-cli",
            cliInstanceId: harnessId,
            modelId: ""
          });
        }
        deps.settingsStore.update({ activeHarnessId: harnessId });
        await deps.onConfigChanged?.();
        return buildHarnessConfig(false);
      })
  );

  ipcMain.handle(
    "settings:setChannelTarget",
    (
      event,
      payload: { slot: AiChannelSlot; target: AiChannelTarget }
    ): Promise<IpcResult<AppSettings>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const slot: AiChannelSlot = payload?.slot === "expansion" ? "expansion" : "assistant";
        deps.settingsStore.setChannelTarget(slot, payload.target);
        if (slot === "assistant") {
          await deps.onConfigChanged?.();
        }
        return deps.settingsStore.load();
      })
  );

  ipcMain.handle(
    "settings:listClis",
    (event, forceRefresh?: boolean): Promise<IpcResult<CliInstanceInfo[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        if (!deps.cliRegistry) return [];
        return deps.cliRegistry.listInstances(Boolean(forceRefresh));
      })
  );

  ipcMain.handle(
    "settings:probeCli",
    (event, cliId: string): Promise<IpcResult<CliProbeResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        if (!deps.cliRegistry) {
          throw new Error("CLI 注册表未初始化");
        }
        return deps.cliRegistry.probeInstance(String(cliId ?? ""));
      })
  );

  ipcMain.handle(
    "settings:saveCustomCli",
    (
      event,
      config: CustomCliConfig
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        if (!deps.cliRegistry) {
          throw new Error("CLI 注册表未初始化");
        }
        const clis = deps.cliRegistry.saveCustomCli(config);
        await deps.onConfigChanged?.();
        return { clis, settings: deps.settingsStore.load() };
      })
  );

  ipcMain.handle(
    "settings:deleteCustomCli",
    (
      event,
      cliId: string
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        if (!deps.cliRegistry) {
          throw new Error("CLI 注册表未初始化");
        }
        const clis = deps.cliRegistry.deleteCustomCli(String(cliId ?? ""));
        await deps.onConfigChanged?.();
        return { clis, settings: deps.settingsStore.load() };
      })
  );

  ipcMain.handle(
    "skills:list",
    (event, bookKey?: string): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return deps.skillsManager.listSkills(bookKey);
      })
  );

  ipcMain.handle(
    "skills:importFolder",
    async (event, bookKey?: string): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const parent = deps.getMainWindow();
        const picked = parent
          ? await dialog.showOpenDialog(parent, {
              title: "选择包含 SKILL.md 的技能包文件夹",
              properties: ["openDirectory"]
            })
          : await dialog.showOpenDialog({
              title: "选择包含 SKILL.md 的技能包文件夹",
              properties: ["openDirectory"]
            });
        if (picked.canceled || picked.filePaths.length === 0) {
          return { imported: null, overview: deps.skillsManager.listSkills(bookKey) };
        }
        const imported = deps.skillsManager.importFolder(picked.filePaths[0]);
        return { imported, overview: deps.skillsManager.listSkills(bookKey) };
      })
  );

  ipcMain.handle(
    "skills:importZip",
    async (event, bookKey?: string): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const parent = deps.getMainWindow();
        const picked = parent
          ? await dialog.showOpenDialog(parent, {
              title: "选择技能包 .zip 压缩包",
              properties: ["openFile"],
              filters: [{ name: "Skill Zip Archive", extensions: ["zip"] }]
            })
          : await dialog.showOpenDialog({
              title: "选择技能包 .zip 压缩包",
              properties: ["openFile"],
              filters: [{ name: "Skill Zip Archive", extensions: ["zip"] }]
            });
        if (picked.canceled || picked.filePaths.length === 0) {
          return { imported: null, overview: deps.skillsManager.listSkills(bookKey) };
        }
        const imported = await deps.skillsManager.importZip(picked.filePaths[0]);
        return { imported, overview: deps.skillsManager.listSkills(bookKey) };
      })
  );

  ipcMain.handle(
    "skills:delete",
    (event, payload: { skillId: string; bookKey?: string }): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        deps.skillsManager.deleteSkill(payload.skillId);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle(
    "skills:setGlobalEnabled",
    (
      event,
      payload: { skillId: string; enabled: boolean; bookKey?: string }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        deps.skillsManager.setGlobalEnabled(payload.skillId, payload.enabled);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle(
    "skills:setBookEnabled",
    (
      event,
      payload: { bookKey: string; skillId: string; enabled: boolean | null }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        deps.skillsManager.setBookEnabled(payload.bookKey, payload.skillId, payload.enabled);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle("skills:openFolder", (event): Promise<IpcResult<{ path: string }>> =>
    wrapIpc(async () => {
      assertTrustedIpcSender(event);
      const overview = deps.skillsManager.listSkills();
      await shell.openPath(overview.skillsDir);
      return { path: overview.skillsDir };
    })
  );
}
