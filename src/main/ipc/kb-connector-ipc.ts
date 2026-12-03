import { BrowserWindow, dialog, ipcMain } from "electron";
import type {
  IpcResult,
  KbConnectorAddPayload,
  KbConnectorOverview,
  KbConnectorPickLocalResult,
  KbConnectorStatus,
  KbConnectorUpdatePayload,
  KbOnboardingResult
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { ApiConnectionManager } from "../llm/api-connection-manager";
import type { ProviderManager } from "../llm/provider-presets";
import { onboardKbConnector } from "../reference/kb-agent-onboarding";
import {
  assertValidConnectorId,
  type KbConnectorStore,
  resolveLocalDataRoot
} from "../reference/kb-connector-store";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { wrapIpc } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";
import { resolveAuthorizedKbBookKey } from "./kb-ipc";

export interface KbConnectorIpcDeps {
  connectorStore: KbConnectorStore;
  settingsStore: AppSettingsStore;
  apiConnectionManager: ApiConnectionManager;
  providerManager: ProviderManager;
  getMainWindow: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  onKbChanged?: () => Promise<void> | void;
}

export function stripConnectorOverviewBookScopesForPopout(
  overview: KbConnectorOverview
): KbConnectorOverview {
  return {
    ...overview,
    connectors: overview.connectors.map((c) => ({
      ...c,
      bookScopes: {}
    }))
  };
}

export function registerKbConnectorIpcHandlers(deps: KbConnectorIpcDeps): void {
  const isMainSender = (senderId: number): boolean => {
    const mainWin = deps.getMainWindow();
    return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.webContents.id === senderId);
  };

  const resolveBookForSender = (senderId: number, rawBookKey: unknown): string | null => {
    const main = isMainSender(senderId);
    const boundBookRoot = main ? null : deps.getBoundBookRootForSender?.(senderId) ?? null;
    return resolveAuthorizedKbBookKey(() => deps.getWorkspaceRootForSender(senderId), rawBookKey, {
      allowBookshelfCatalog: main ? deps.settingsStore : null,
      boundBookRoot
    });
  };

  ipcMain.handle(
    "kbConnector:getOverview",
    (event, bookKey?: string | null): Promise<IpcResult<KbConnectorOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const authorizedBookKey = resolveBookForSender(event.sender.id, bookKey);
        const overview = deps.connectorStore.getOverview(authorizedBookKey);
        return isMainSender(event.sender.id)
          ? overview
          : stripConnectorOverviewBookScopesForPopout(overview);
      })
  );

  ipcMain.handle(
    "kbConnector:pickLocalPath",
    (
      event,
      payload?: { mode?: "directory" | "sqlite-file" }
    ): Promise<IpcResult<KbConnectorPickLocalResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const parent = deps.getMainWindow();
        const isSqlite = payload?.mode === "sqlite-file";
        const opts: Electron.OpenDialogOptions = isSqlite
          ? {
              title: "选择外部知识库 SQLite 数据库文件（只读）",
              properties: ["openFile"],
              filters: [
                { name: "SQLite 数据库", extensions: ["sqlite", "db", "sqlite3"] }
              ]
            }
          : {
              title: "选择外部知识库目录（只读，不执行目录内脚本）",
              properties: ["openDirectory"]
            };
        const picked = parent
          ? await dialog.showOpenDialog(parent, opts)
          : await dialog.showOpenDialog(opts);

        if (picked.canceled || picked.filePaths.length === 0) {
          return { canceled: true };
        }
        const resolved = resolveLocalDataRoot(picked.filePaths[0]);
        return {
          canceled: false,
          path: resolved.realPath,
          rootType: resolved.rootType
        };
      })
  );

  ipcMain.handle(
    "kbConnector:add",
    (
      event,
      payload: KbConnectorAddPayload & { enableForBook?: boolean }
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const enableForBook = Boolean(payload?.enableForBook === true && bookKey);
        const connector = deps.connectorStore.addConnector(
          {
            ...payload,
            enabledByDefault: enableForBook
              ? false
              : typeof payload?.enabledByDefault === "boolean"
                ? payload.enabledByDefault
                : false,
            bookKey
          },
          { bookKey, enableForBook }
        );
        await deps.onKbChanged?.();
        return {
          connector,
          overview: deps.connectorStore.getOverview(bookKey)
        };
      })
  );

  ipcMain.handle(
    "kbConnector:update",
    (
      event,
      payload: KbConnectorUpdatePayload
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        assertValidConnectorId(payload?.id);
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const connector = deps.connectorStore.updateConnector({ ...payload, bookKey });
        await deps.onKbChanged?.();
        return {
          connector,
          overview: deps.connectorStore.getOverview(bookKey)
        };
      })
  );

  ipcMain.handle(
    "kbConnector:remove",
    (
      event,
      payload: { id: string; bookKey?: string | null }
    ): Promise<IpcResult<KbConnectorOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const id = assertValidConnectorId(payload?.id);
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        deps.connectorStore.removeConnector(id);
        await deps.onKbChanged?.();
        return deps.connectorStore.getOverview(bookKey);
      })
  );

  ipcMain.handle(
    "kbConnector:updateScope",
    (
      event,
      payload: {
        id: string;
        enabledByDefault?: boolean;
        bookKey?: string | null;
        bookEnabled?: boolean | null;
        name?: string;
      }
    ): Promise<IpcResult<KbConnectorOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const id = assertValidConnectorId(payload?.id);
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const bookEnabled =
          payload?.bookEnabled === null
            ? null
            : typeof payload?.bookEnabled === "boolean"
              ? payload.bookEnabled
              : undefined;
        deps.connectorStore.updateConnectorScope({
          id,
          enabledByDefault:
            typeof payload?.enabledByDefault === "boolean" ? payload.enabledByDefault : undefined,
          bookKey,
          bookEnabled,
          name: typeof payload?.name === "string" ? payload.name : undefined
        });
        await deps.onKbChanged?.();
        return deps.connectorStore.getOverview(bookKey);
      })
  );

  ipcMain.handle(
    "kbConnector:onboard",
    (
      event,
      payload: { id: string; bookKey?: string | null }
    ): Promise<IpcResult<KbOnboardingResult & { overview: KbConnectorOverview }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const id = assertValidConnectorId(payload?.id);
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const result = await onboardKbConnector({
          connectorId: id,
          connectorStore: deps.connectorStore,
          settingsStore: deps.settingsStore,
          apiConnectionManager: deps.apiConnectionManager,
          providerManager: deps.providerManager,
          bookKey
        });
        await deps.onKbChanged?.();
        return {
          ...result,
          overview: deps.connectorStore.getOverview(bookKey)
        };
      })
  );

  ipcMain.handle(
    "kbConnector:readProfile",
    (
      event,
      payload: { id: string }
    ): Promise<IpcResult<{ id: string; content: string }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const id = assertValidConnectorId(payload?.id);
        return {
          id,
          content: deps.connectorStore.readProfile(id)
        };
      })
  );

  ipcMain.handle(
    "kbConnector:saveProfile",
    (
      event,
      payload: { id: string; content: string; bookKey?: string | null }
    ): Promise<IpcResult<{ id: string; content: string; overview: KbConnectorOverview }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const id = assertValidConnectorId(payload?.id);
        if (typeof payload?.content !== "string") {
          throw new SandboxError("INVALID_ARGUMENT", "调用指南内容无效");
        }
        if (payload.content.length > 8000) {
          throw new SandboxError("INVALID_ARGUMENT", "调用指南内容过长（建议 <= 1200 字）");
        }
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const saved = deps.connectorStore.writeProfile(id, payload.content);
        await deps.onKbChanged?.();
        return {
          id,
          content: saved,
          overview: deps.connectorStore.getOverview(bookKey)
        };
      })
  );
}
