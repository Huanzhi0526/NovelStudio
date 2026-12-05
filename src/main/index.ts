import { app, BrowserWindow, dialog, safeStorage, shell } from "electron";
import { join } from "node:path";
import {
  APP_ID,
  APP_NAME,
  APP_USER_DATA_DIR_NAME,
  APP_VERSION_FALLBACK
} from "../shared/brand";
import { AssistantModeStore } from "./agent/assistant-mode-store";
import { AssistantService } from "./agent/assistant-service";
import { CliRegistry } from "./agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "./agent/harness-registry";
import { SkillsManager } from "./agent/skills-manager";
import { BookTimeMachineService } from "./book/time-machine";
import { registerAppIpc } from "./bootstrap/app-ipc";
import { registerDomainIpcHandlers } from "./bootstrap/ipc-wiring";
import { runStartupKbScopeMigration } from "./bootstrap/kb-scope-migration";
import { MainWindowManager } from "./bootstrap/window-manager";
import { createWorkspaceSyncHooks } from "./bootstrap/workspace-sync-hooks";
import { resolveScopedBook } from "./ipc/editor-ipc";
import { registerUpdaterIpcHandlers } from "./ipc/updater-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { ApiConnectionManager } from "./llm/api-connection-manager";
import { registerExpansionEngine } from "./llm/expansion-contract";
import { ProviderManager } from "./llm/provider-presets";
import { StatelessExpansionRunner } from "./llm/stateless-expansion-runner";
import { KbConnectorStore } from "./reference/kb-connector-store";
import { KnowledgeBaseStore } from "./reference/kb-mount-manager";
import { ReferenceShelfStore } from "./reference/shelf-store";
import { SecretVault } from "./secret-vault";
import {
  initFaultTolerantService,
  scheduleHardExitWatchdog,
  SingleInstanceController
} from "./single-instance";
import { AppUpdaterService } from "./updater/app-updater";
import { configureApplicationMenu, updateMainWindowTitleBarOverlay } from "./window/window-chrome";
import { AppSettingsStore } from "./workspace/app-settings-store";
import { DraftRecoveryStore } from "./workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "./workspace/workspace-session-store";

let appSettingsStoreRef: AppSettingsStore | null = null;
let appIsQuitting = false;
let cancelHardExitWatchdog: (() => void) | null = null;
let runtimeController: WorkspaceRuntimeController | null = null;
let assistantService: AssistantService | null = null;
let shelfStore: ReferenceShelfStore | null = null;
let kbStore: KnowledgeBaseStore | null = null;
let kbConnectorStore: KbConnectorStore | null = null;
let timeMachineService: BookTimeMachineService | null = null;
let updaterService: AppUpdaterService | null = null;
let draftStore: DraftRecoveryStore | null = null;
let sessionStore: WorkspaceSessionStore | null = null;
let cleanupPromise: Promise<void> | null = null;
let cleanupDone = false;

function runAppCleanupOnce(): Promise<void> {
  if (!cleanupPromise) {
    const cleanupAll = async () => {
      updaterService?.dispose();
      await Promise.allSettled([
        assistantService?.dispose(),
        runtimeController?.dispose(),
        kbStore?.dispose()
      ]);
      shelfStore?.close();
      timeMachineService?.closeAll();
    };
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<void>((resolveDelay) => {
      timeoutHandle = setTimeout(resolveDelay, 1500);
      timeoutHandle.unref?.();
    });
    cleanupPromise = Promise.race([cleanupAll(), timeoutPromise]).finally(() => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      cleanupDone = true;
    });
  }
  return cleanupPromise;
}

const windowManager = new MainWindowManager({
  getActiveWorkspaceRoot: () => runtimeController?.getActiveRoot() ?? null,
  onAllApprovedForQuit: () => {
    appIsQuitting = true;
    void runAppCleanupOnce().finally(() => {
      app.quit();
    });
  }
});

app.setName(APP_NAME);
// Pin userData to the v0.1.0/v0.2.0 directory ("Novel Studio") so upgrading to "矢车菊"
// preserves settings.json, encrypted secrets.vault, drafts, reference shelf, and KB SQLite databases.
app.setPath("userData", join(app.getPath("appData"), APP_USER_DATA_DIR_NAME));
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}

const singleInstanceController = new SingleInstanceController<BrowserWindow>({
  platform: process.platform,
  requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
  exitProcess: (code) => app.exit(code),
  getMainWindow: () => windowManager.mainWindow,
  recreateMainWindow: () => {
    const theme = appSettingsStoreRef?.load().theme ?? "cornflower";
    return windowManager.createMainWindow(theme);
  },
  isQuitting: () => appIsQuitting
});

if (singleInstanceController.acquireOrExit()) {
  app.on("second-instance", () => {
    if (!app.isReady()) return;
    singleInstanceController.handleSecondInstance();
  });

  app.whenReady().then(() => {
    try {
      configureApplicationMenu();
      registerAppIpc({
        windowManager,
        getActiveWorkspaceRoot: () => runtimeController?.getActiveRoot() ?? null
      });

      const userDataDir = app.getPath("userData");
      const settingsStore = new AppSettingsStore({
        settingsPath: join(userDataDir, "settings.json")
      });
      appSettingsStoreRef = settingsStore;
      const secretVault = new SecretVault({
        vaultPath: join(userDataDir, "secrets.vault"),
        safeStorage
      });
      const providerManager = new ProviderManager(secretVault, settingsStore);
      const apiConnectionManager = new ApiConnectionManager(secretVault, settingsStore);
      try {
        apiConnectionManager.ensureMigrated();
      } catch (err) {
        console.error("[NovelStudio] apiConnectionManager.ensureMigrated failed:", err);
      }
      const harnessRegistry = new HarnessRegistry({ userDataDir });
      const cliRegistry = new CliRegistry({ settingsStore });
      const skillsManager = new SkillsManager(join(userDataDir, "skills"));
      try {
        skillsManager.seedBuiltinPresets();
      } catch (err) {
        console.error("[NovelStudio] skillsManager.seedBuiltinPresets failed:", err);
      }
      const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));
      const initialSettings = settingsStore.load();

      const logAuxInitFailure = (serviceName: string, err: unknown) => {
        console.error(`[NovelStudio] Non-fatal startup failure in ${serviceName}:`, err);
      };

      shelfStore = initFaultTolerantService(
        "ReferenceShelfStore",
        () =>
          new ReferenceShelfStore({
            dbPath: join(userDataDir, "reference-shelf", "shelf.sqlite"),
            initialExternalDbPath: null
          }),
        logAuxInitFailure
      );
      kbStore = initFaultTolerantService(
        "KnowledgeBaseStore",
        () =>
          new KnowledgeBaseStore({
            dbPath: join(userDataDir, "knowledge-base", "kb-index.sqlite"),
            onSyncProgress: (progress) => {
              const mainWin = windowManager.mainWindow;
              if (mainWin && !mainWin.isDestroyed()) {
                mainWin.webContents.send("kb:syncProgress", progress);
              }
            },
            onChanged: () => {
              void assistantService?.notifyConfigChanged();
            }
          }),
        logAuxInitFailure
      );
      kbConnectorStore = initFaultTolerantService(
        "KbConnectorStore",
        () =>
          new KbConnectorStore({
            userDataDir,
            secretVault,
            onChanged: () => {
              void assistantService?.notifyConfigChanged();
            }
          }),
        logAuxInitFailure
      );
      timeMachineService = initFaultTolerantService(
        "BookTimeMachineService",
        () =>
          new BookTimeMachineService({
            storageDir: join(userDataDir, "time-machine")
          }),
        logAuxInitFailure
      );

      runStartupKbScopeMigration({
        initialSettings,
        settingsStore,
        kbStore,
        kbConnectorStore
      });

      draftStore =
        initFaultTolerantService(
          "DraftRecoveryStore",
          () => new DraftRecoveryStore({ storageDir: join(userDataDir, "draft-recovery") }),
          logAuxInitFailure
        ) ??
        new DraftRecoveryStore({ storageDir: join(userDataDir, "draft-recovery-fallback") });

      sessionStore =
        initFaultTolerantService(
          "WorkspaceSessionStore",
          () =>
            new WorkspaceSessionStore({
              sessionPath: join(userDataDir, "workspace-sessions.json")
            }),
          logAuxInitFailure
        ) ??
        new WorkspaceSessionStore({
          sessionPath: join(userDataDir, "workspace-sessions-fallback.json")
        });

      const { onAssistantFileRenamed, ...workspaceSyncHooks } = createWorkspaceSyncHooks({
        windowManager,
        getActiveWorkspaceRoot: () => runtimeController?.getActiveRoot() ?? null,
        getAssistantService: () => assistantService,
        getTimeMachineService: () => timeMachineService,
        getDraftStore: () => draftStore,
        getKbStore: () => kbStore,
        getKbConnectorStore: () => kbConnectorStore
      });

      assistantService = new AssistantService({
        userDataDir,
        settingsStore,
        providerManager,
        apiConnectionManager,
        harnessRegistry,
        cliRegistry,
        skillsManager,
        modeStore,
        ...(timeMachineService ? { timeMachineService } : {}),
        ...(shelfStore ? { referenceProvider: shelfStore } : {}),
        ...(kbStore ? { kbStore } : {}),
        ...(kbConnectorStore ? { kbConnectorStore } : {}),
        resolveAuthorizedBookScope: (scope) => {
          if (!scope) return undefined;
          const rawRoot = scope.bookRoot?.trim();
          const rawId = scope.bookId?.trim();
          if (!rawRoot && (!rawId || rawId === "__global__")) {
            return { bookRoot: null, bookId: "__global__", bookTitle: scope.bookTitle };
          }
          const scoped = resolveScopedBook(
            () => runtimeController?.getActiveRoot() ?? null,
            {
              bookRoot: rawRoot || undefined,
              bookId: rawId && rawId !== "__global__" ? rawId : undefined
            }
          );
          return {
            bookRoot: scoped.bookRoot,
            bookId: scoped.bookId,
            bookTitle: scope.bookTitle
          };
        },
        onEvent: (event) => {
          const mainWin = windowManager.mainWindow;
          if (mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.send("assistant:event", event);
          }
        },
        onBoardChanged: (event) =>
          windowManager.broadcastToBookWindows(event.bookRoot, "board:changed", event),
        onCardsChanged: (event) =>
          windowManager.broadcastToBookWindows(event.bookRoot, "cards:changed", event),
        onFileRenamed: onAssistantFileRenamed
      });

      const expansionRunner = new StatelessExpansionRunner({
        settingsStore,
        providerManager,
        apiConnectionManager,
        cliRegistry,
        harnessRegistry,
        userDataDir
      });
      registerExpansionEngine((request, signal, onChunk) =>
        expansionRunner.generate(request, signal, onChunk)
      );

      runtimeController = new WorkspaceRuntimeController({
        settingsStore,
        getAllWindows: () => BrowserWindow.getAllWindows(),
        getMainWindow: () => windowManager.mainWindow,
        openPopoutWindow: windowManager.openPopoutWindow,
        getPopoutFileBinding: (senderId) => windowManager.popoutFileBindings.get(senderId) ?? null,
        getPopoutBoardBinding: (senderId) => windowManager.popoutBoardBindings.get(senderId) ?? null,
        getBoundPopoutRoot: windowManager.getBoundPopoutRoot,
        getBoundBookRootForSender: windowManager.getBoundBookRootForSender,
        onThemeChanged: (nextTheme) =>
          updateMainWindowTitleBarOverlay(windowManager.mainWindow, nextTheme),
        getProtectedPaths: () => [userDataDir, app.getPath("appData")],
        ...workspaceSyncHooks
      });
      runtimeController.registerHandlers();

      registerDomainIpcHandlers({
        userDataDir,
        windowManager,
        getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
        settingsStore,
        providerManager,
        apiConnectionManager,
        harnessRegistry,
        cliRegistry,
        skillsManager,
        assistantService,
        shelfStore,
        kbStore,
        kbConnectorStore,
        timeMachineService,
        draftStore,
        sessionStore,
        getUpdaterService: () => updaterService
      });

      updaterService = new AppUpdaterService({
        currentVersion: app.getVersion() || APP_VERSION_FALLBACK,
        isPackaged: app.isPackaged,
        userDataDir,
        getSourcePreferences: () => settingsStore.load(),
        onStateChange: (state) => windowManager.broadcastToWindows("updater:stateChanged", state),
        prepareForInstallQuit: async () => {
          const approved = await windowManager.closeCoordinator.requestAllWindowsApprovalForInstall();
          if (!approved) return false;
          appIsQuitting = true;
          windowManager.closeCoordinator.setQuitReady(true);
          return true;
        },
        onInstallQuitFailed: () => {
          appIsQuitting = false;
          windowManager.closeCoordinator.setQuitReady(false);
          windowManager.broadcastToWindows("window:quitCancelled", {});
        },
        openExternalUrl: async (url) => {
          await shell.openExternal(url);
        }
      });
      registerUpdaterIpcHandlers(updaterService, {
        getMainWindow: () => windowManager.mainWindow
      });
      updaterService.scheduleStartupCheck(initialSettings.autoCheckUpdates !== false);

      windowManager.createMainWindow(initialSettings.theme);

      app.on("activate", () => {
        singleInstanceController.handleSecondInstance();
      });
    } catch (err) {
      console.error("[NovelStudio] Fatal startup error:", err);
      const detail = err instanceof Error ? err.message : String(err);
      try {
        dialog.showErrorBox(
          `${APP_NAME}启动失败`,
          `应用初始化时发生异常，已自动退出以避免后台残留进程。\n\n错误信息：${detail}`
        );
      } catch {
        // ignore dialog errors in headless environments
      }
      appIsQuitting = true;
      app.exit(1);
    }
  });

  app.on("before-quit", (e) => {
    const allowNow = windowManager.closeCoordinator.handleBeforeQuit();
    if (!allowNow) {
      e.preventDefault();
      return;
    }
    appIsQuitting = true;
  });

  app.on("will-quit", (e) => {
    appIsQuitting = true;
    if (!cleanupDone) {
      e.preventDefault();
      void runAppCleanupOnce().finally(() => {
        app.quit();
      });
    }
  });

  app.on("quit", () => {
    cancelHardExitWatchdog?.();
    cancelHardExitWatchdog = scheduleHardExitWatchdog((code) => process.exit(code), 1500);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      appIsQuitting = true;
      windowManager.closeCoordinator.setQuitReady(true);
      void runAppCleanupOnce().finally(() => {
        app.quit();
      });
    }
  });
}
