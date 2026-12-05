import type { AssistantService } from "../agent/assistant-service";
import type { CliRegistry } from "../agent/cli-drivers/cli-registry";
import type { HarnessRegistry } from "../agent/harness-registry";
import type { SkillsManager } from "../agent/skills-manager";
import type { BookTimeMachineService } from "../book/time-machine";
import { registerAssistantIpcHandlers } from "../ipc/assistant-ipc";
import { registerBoardIpcHandlers } from "../ipc/board-ipc";
import { registerCardIpcHandlers } from "../ipc/card-ipc";
import { registerEditorIpcHandlers } from "../ipc/editor-ipc";
import { registerForeshadowIpcHandlers } from "../ipc/foreshadow-ipc";
import { registerKbConnectorIpcHandlers } from "../ipc/kb-connector-ipc";
import { registerKbIpcHandlers } from "../ipc/kb-ipc";
import { registerM5IpcHandlers } from "../ipc/m5-ipc";
import { registerSessionIpcHandlers } from "../ipc/session-ipc";
import { registerSettingsIpcHandlers } from "../ipc/settings-ipc";
import type { ApiConnectionManager } from "../llm/api-connection-manager";
import type { ProviderManager } from "../llm/provider-presets";
import type { KbConnectorStore } from "../reference/kb-connector-store";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import type { ReferenceShelfStore } from "../reference/shelf-store";
import type { AppUpdaterService } from "../updater/app-updater";
import { updateMainWindowTitleBarOverlay } from "../window/window-chrome";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import type { DraftRecoveryStore } from "../workspace/draft-recovery-store";
import type { WorkspaceSessionStore } from "../workspace/workspace-session-store";
import type { MainWindowManager } from "./window-manager";

export interface DomainIpcWiringDeps {
  userDataDir: string;
  windowManager: MainWindowManager;
  getActiveRoot: () => string | null;
  settingsStore: AppSettingsStore;
  providerManager: ProviderManager;
  apiConnectionManager: ApiConnectionManager;
  harnessRegistry: HarnessRegistry;
  cliRegistry: CliRegistry;
  skillsManager: SkillsManager;
  assistantService: AssistantService;
  shelfStore: ReferenceShelfStore | null;
  kbStore: KnowledgeBaseStore | null;
  kbConnectorStore: KbConnectorStore | null;
  timeMachineService: BookTimeMachineService | null;
  draftStore: DraftRecoveryStore;
  sessionStore: WorkspaceSessionStore;
  getUpdaterService: () => AppUpdaterService | null;
}

export function registerDomainIpcHandlers(deps: DomainIpcWiringDeps): void {
  const { windowManager, settingsStore } = deps;

  registerEditorIpcHandlers({
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
    statsDir: deps.userDataDir,
    settingsStore,
    kbStore: deps.kbStore ?? undefined
  });

  registerBoardIpcHandlers({
    getMainWindow: () => windowManager.mainWindow,
    getActiveRoot: deps.getActiveRoot,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
    settingsStore,
    broadcastBoardChanged: (event) =>
      windowManager.broadcastToBookWindows(event.bookRoot, "board:changed", event),
    openBoardPopoutWindow: windowManager.openBoardPopoutWindow,
    focusMainAndOpenFile: (relPath) => {
      const mainWin = windowManager.mainWindow;
      if (mainWin && !mainWin.isDestroyed()) {
        if (mainWin.isMinimized()) mainWin.restore();
        mainWin.focus();
        mainWin.webContents.send("workspace:openFileInMain", relPath);
      }
    }
  });

  registerForeshadowIpcHandlers({
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
    broadcastForeshadowChanged: (_workspaceRoot, event) =>
      windowManager.broadcastToBookWindows(event.bookRoot, "foreshadow:changed", event)
  });

  registerCardIpcHandlers({
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
    broadcastCardsChanged: (_workspaceRoot, event) =>
      windowManager.broadcastToBookWindows(event.bookRoot, "cards:changed", event)
  });

  registerSettingsIpcHandlers({
    settingsStore,
    providerManager: deps.providerManager,
    apiConnectionManager: deps.apiConnectionManager,
    harnessRegistry: deps.harnessRegistry,
    cliRegistry: deps.cliRegistry,
    skillsManager: deps.skillsManager,
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    onConfigChanged: () => deps.assistantService.notifyConfigChanged(),
    onThemeChanged: (nextTheme) => updateMainWindowTitleBarOverlay(windowManager.mainWindow, nextTheme),
    onUpdaterConfigChanged: (updated) => deps.getUpdaterService()?.updateSourcePreferences(updated)
  });

  registerAssistantIpcHandlers(deps.assistantService, {
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender
  });

  registerM5IpcHandlers({
    shelfStore: deps.shelfStore,
    timeMachine: deps.timeMachineService,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
    getMainWindow: () => windowManager.mainWindow
  });

  registerKbIpcHandlers({
    kbStore: deps.kbStore,
    settingsStore,
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender
  });

  registerKbConnectorIpcHandlers({
    connectorStore: deps.kbConnectorStore,
    settingsStore,
    apiConnectionManager: deps.apiConnectionManager,
    providerManager: deps.providerManager,
    getMainWindow: () => windowManager.mainWindow,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getBoundBookRootForSender: windowManager.getBoundBookRootForSender
  });

  registerSessionIpcHandlers({
    draftStore: deps.draftStore,
    sessionStore: deps.sessionStore,
    settingsStore,
    getWorkspaceRootForSender: windowManager.getWorkspaceRootForSender,
    getMainWindow: () => windowManager.mainWindow,
    getPopoutFileBinding: (senderId) => windowManager.popoutFileBindings.get(senderId) ?? null
  });
}
