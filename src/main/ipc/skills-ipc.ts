import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { IpcResult, SkillPackageInfo, SkillsOverviewState } from "../../shared/types";
import type { SkillsManager } from "../agent/skills-manager";
import { resolveScopedBook } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";
import { wrapIpc } from "./ipc-wrap";

export interface SkillsIpcDeps {
  skillsManager: SkillsManager;
  getMainWindow: () => BrowserWindow | null;
  getWorkspaceRootForSender?: (senderId: number) => string | null;
  onSkillsChanged?: () => Promise<void> | void;
}

export function registerSkillsIpcHandlers(deps: SkillsIpcDeps): void {
  const authorizeSkillBookKey = (senderId: number, rawBookKey?: string): string | undefined => {
    const trimmed = typeof rawBookKey === "string" ? rawBookKey.trim() : "";
    if (!trimmed) return undefined;
    if (!deps.getWorkspaceRootForSender) return trimmed;
    const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender!(senderId), {
      bookRoot: trimmed
    });
    return scoped.bookRoot;
  };

  ipcMain.handle(
    "skills:list",
    (event, bookKey?: string): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, bookKey);
        return deps.skillsManager.listSkills(authorizedBookKey);
      })
  );

  ipcMain.handle(
    "skills:importFolder",
    async (
      event,
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, bookKey);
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
          return { imported: null, overview: deps.skillsManager.listSkills(authorizedBookKey) };
        }
        const imported = deps.skillsManager.importFolder(picked.filePaths[0]);
        await deps.onSkillsChanged?.();
        return { imported, overview: deps.skillsManager.listSkills(authorizedBookKey) };
      })
  );

  ipcMain.handle(
    "skills:importZip",
    async (
      event,
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, bookKey);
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
          return { imported: null, overview: deps.skillsManager.listSkills(authorizedBookKey) };
        }
        const imported = await deps.skillsManager.importZip(picked.filePaths[0]);
        await deps.onSkillsChanged?.();
        return { imported, overview: deps.skillsManager.listSkills(authorizedBookKey) };
      })
  );

  ipcMain.handle(
    "skills:importPath",
    (
      event,
      payload: { path: string; bookKey?: string }
    ): Promise<IpcResult<{ imported: SkillPackageInfo; overview: SkillsOverviewState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, payload?.bookKey);
        const result = await deps.skillsManager.importFromPath(payload?.path ?? "", authorizedBookKey);
        await deps.onSkillsChanged?.();
        return result;
      })
  );

  ipcMain.handle(
    "skills:delete",
    (
      event,
      payload: { skillId: string; bookKey?: string }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, payload?.bookKey);
        deps.skillsManager.deleteSkill(payload.skillId);
        await deps.onSkillsChanged?.();
        return deps.skillsManager.listSkills(authorizedBookKey);
      })
  );

  ipcMain.handle(
    "skills:setGlobalEnabled",
    (
      event,
      payload: { skillId: string; enabled: boolean; bookKey?: string }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, payload?.bookKey);
        deps.skillsManager.setGlobalEnabled(payload.skillId, payload.enabled);
        await deps.onSkillsChanged?.();
        return deps.skillsManager.listSkills(authorizedBookKey);
      })
  );

  ipcMain.handle(
    "skills:setBookEnabled",
    (
      event,
      payload: { bookKey: string; skillId: string; enabled: boolean | null }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, payload?.bookKey);
        if (!authorizedBookKey) {
          throw new Error("无效的作品作用域 bookKey");
        }
        deps.skillsManager.setBookEnabled(authorizedBookKey, payload.skillId, payload.enabled);
        await deps.onSkillsChanged?.();
        return deps.skillsManager.listSkills(authorizedBookKey);
      })
  );

  ipcMain.handle(
    "skills:resetBuiltin",
    (
      event,
      payload?: { skillId?: string; bookKey?: string }
    ): Promise<IpcResult<SkillsOverviewState>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const authorizedBookKey = authorizeSkillBookKey(event.sender.id, payload?.bookKey);
        deps.skillsManager.resetBuiltinPresets(payload?.skillId);
        await deps.onSkillsChanged?.();
        return deps.skillsManager.listSkills(authorizedBookKey);
      })
  );

  ipcMain.handle("skills:openFolder", (event): Promise<IpcResult<{ path: string }>> =>
    wrapIpc(async () => {
      assertTrustedIpcSender(event, {
        requireMainWindow: true,
        mainWindow: deps.getMainWindow()
      });
      const overview = deps.skillsManager.listSkills();
      await shell.openPath(overview.skillsDir);
      return { path: overview.skillsDir };
    })
  );
}
