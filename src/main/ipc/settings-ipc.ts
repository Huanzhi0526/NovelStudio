import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type {
  ActiveHarnessConfig,
  AppSettings,
  HarnessId,
  IpcResult,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  SkillPackageInfo,
  SkillsOverviewState
} from "../../shared/types";
import type { HarnessRegistry } from "../agent/harness-registry";
import type { SkillsManager } from "../agent/skills-manager";
import type { ProviderManager } from "../llm/provider-presets";
import type { AppSettingsStore } from "../workspace/app-settings-store";

export interface SettingsIpcDeps {
  settingsStore: AppSettingsStore;
  providerManager: ProviderManager;
  harnessRegistry: HarnessRegistry;
  skillsManager: SkillsManager;
  getMainWindow: () => BrowserWindow | null;
  onConfigChanged?: () => Promise<void> | void;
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
    const conn = deps.providerManager.resolveConnection();
    return deps.harnessRegistry.getActiveConfig(
      settings.activeHarnessId,
      conn.hasApiKey || Boolean(conn.preset.apiKeyOptional)
    );
  };

  ipcMain.handle("settings:getApp", (): Promise<IpcResult<AppSettings>> =>
    wrapIpc(() => deps.settingsStore.load())
  );

  ipcMain.handle(
    "settings:updateApp",
    (_event, patch: Partial<AppSettings>): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => deps.settingsStore.update(patch))
  );

  ipcMain.handle("settings:getProviders", (): Promise<IpcResult<ProviderProfileState[]>> =>
    wrapIpc(() => deps.providerManager.listProfiles())
  );

  ipcMain.handle(
    "settings:saveProvider",
    (_event, payload: ProviderSavePayload): Promise<IpcResult<ProviderProfileState[]>> =>
      wrapIpc(async () => {
        const profiles = deps.providerManager.saveProfile(payload);
        await deps.onConfigChanged?.();
        return profiles;
      })
  );

  ipcMain.handle(
    "settings:testProvider",
    (
      _event,
      payload: {
        providerId: ProviderPresetId;
        apiKey?: string;
        baseUrl?: string;
        model?: string;
      }
    ): Promise<IpcResult<ProviderTestResult>> =>
      wrapIpc(() => deps.providerManager.testConnection(payload))
  );

  ipcMain.handle("settings:getHarnesses", (): Promise<IpcResult<ActiveHarnessConfig>> =>
    wrapIpc(() => buildHarnessConfig(false))
  );

  ipcMain.handle("settings:refreshHarnesses", (): Promise<IpcResult<ActiveHarnessConfig>> =>
    wrapIpc(() => buildHarnessConfig(true))
  );

  ipcMain.handle(
    "settings:setActiveHarness",
    (_event, harnessId: HarnessId): Promise<IpcResult<ActiveHarnessConfig>> =>
      wrapIpc(async () => {
        deps.settingsStore.update({ activeHarnessId: harnessId });
        await deps.onConfigChanged?.();
        return buildHarnessConfig(false);
      })
  );

  ipcMain.handle(
    "skills:list",
    (_event, bookKey?: string): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => deps.skillsManager.listSkills(bookKey))
  );

  ipcMain.handle(
    "skills:importFolder",
    async (_event, bookKey?: string): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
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
    async (_event, bookKey?: string): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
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
    (_event, payload: { skillId: string; bookKey?: string }): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        deps.skillsManager.deleteSkill(payload.skillId);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle(
    "skills:setGlobalEnabled",
    (
      _event,
      payload: { skillId: string; enabled: boolean; bookKey?: string }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        deps.skillsManager.setGlobalEnabled(payload.skillId, payload.enabled);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle(
    "skills:setBookEnabled",
    (
      _event,
      payload: { bookKey: string; skillId: string; enabled: boolean | null }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        deps.skillsManager.setBookEnabled(payload.bookKey, payload.skillId, payload.enabled);
        return deps.skillsManager.listSkills(payload.bookKey);
      })
  );

  ipcMain.handle("skills:openFolder", (): Promise<IpcResult<{ path: string }>> =>
    wrapIpc(async () => {
      const overview = deps.skillsManager.listSkills();
      await shell.openPath(overview.skillsDir);
      return { path: overview.skillsDir };
    })
  );
}
