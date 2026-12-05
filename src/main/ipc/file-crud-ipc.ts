import { BrowserWindow, ipcMain } from "electron";
import { basename } from "node:path";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  IpcResult,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  WorkspaceChangeEvent,
  WorkspaceRenamedPair,
  WorkspaceSnapshot,
  WriteWorkspaceFileResult
} from "../../shared/types";
import {
  buildWorkspaceSnapshot,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  readWorkspaceFile,
  renameWorkspaceEntry,
  writeWorkspaceFile
} from "../book/workspace-fs";
import { assertTrustedIpcSender } from "./ipc-guard";
import { wrapIpc } from "./ipc-wrap";
import type { AuthorizedFileTarget, FileAccessMode } from "./workspace-request-helpers";

export interface FileCrudIpcDeps {
  getMainWindow: () => BrowserWindow | null;
  assertExpectedActiveRoot: (expectedWorkspaceRoot?: string) => string;
  resolveFileRequestAccess: (
    senderId: number,
    relPath: string,
    mode: FileAccessMode,
    requestedWorkspaceRoot?: string
  ) => AuthorizedFileTarget;
  buildSnapshotForSender?: (senderId: number, workspaceRoot: string) => WorkspaceSnapshot;
  recordSelfWrite: (workspaceRoot: string, relPath: string, contentHash: string) => void;
  broadcastExcept: (excludeSenderId: number, channel: string, payload: unknown) => void;
  openPopoutWindow: (
    workspaceRoot: string,
    relPath: string,
    title?: string,
    authorizedBookRoot?: string
  ) => number;
  onEntryRenamed?: (info: { workspaceRoot: string; oldRelPath: string; newRelPath: string }) => void;
  onEntriesBatchRenamed?: (info: { workspaceRoot: string; pairs: WorkspaceRenamedPair[] }) => void;
}

export function registerFileCrudIpcHandlers(deps: FileCrudIpcDeps): void {
  ipcMain.handle(
    "file:read",
    (
      event,
      payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
    ): Promise<IpcResult<ReadWorkspaceFileResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const relPath =
          typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
        const requestedRoot =
          typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
        const target = deps.resolveFileRequestAccess(event.sender.id, relPath, "read", requestedRoot);
        return readWorkspaceFile(target.workspaceRoot, relPath, {
          restrictToDir: target.restrictToDir
        });
      })
  );

  ipcMain.handle(
    "file:write",
    (
      event,
      payload: {
        relPath: string;
        content: string;
        expectedHash?: string;
        workspaceRoot?: string;
      }
    ): Promise<IpcResult<WriteWorkspaceFileResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const target = deps.resolveFileRequestAccess(
          event.sender.id,
          payload.relPath,
          "write",
          payload.workspaceRoot
        );
        const res = writeWorkspaceFile(target.workspaceRoot, payload.relPath, payload.content, {
          expectedHash: payload.expectedHash,
          restrictToDir: target.restrictToDir
        });
        deps.recordSelfWrite(target.workspaceRoot, res.relPath, res.contentHash);
        deps.broadcastExcept(event.sender.id, "workspace:changed", [
          {
            type: "change",
            relPath: res.relPath,
            workspaceRoot: target.workspaceRoot
          } satisfies WorkspaceChangeEvent
        ]);
        return res;
      })
  );

  ipcMain.handle(
    "file:create",
    (
      event,
      payload: { relPath: string; content?: string; workspaceRoot?: string }
    ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, { requireMainWindow: true, mainWindow: deps.getMainWindow() });
        const root = deps.assertExpectedActiveRoot(payload?.workspaceRoot);
        const created = createWorkspaceFile(root, payload.relPath, payload.content);
        return { relPath: created.relPath, snapshot: buildWorkspaceSnapshot(root) };
      })
  );

  ipcMain.handle(
    "file:createFolder",
    (
      event,
      payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
    ): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, { requireMainWindow: true, mainWindow: deps.getMainWindow() });
        const relPath =
          typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
        const reqRoot =
          typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
        const root = deps.assertExpectedActiveRoot(reqRoot);
        const created = createWorkspaceFolder(root, relPath);
        return { ...created, snapshot: buildWorkspaceSnapshot(root) };
      })
  );

  ipcMain.handle(
    "file:rename",
    (
      event,
      payload: { relPath: string; newName: string; workspaceRoot?: string }
    ): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const target = deps.resolveFileRequestAccess(
          event.sender.id,
          payload.relPath,
          "rename",
          payload.workspaceRoot
        );
        const res = renameWorkspaceEntry(target.workspaceRoot, payload.relPath, payload.newName, {
          restrictToDir: target.restrictToDir
        });
        deps.onEntryRenamed?.({
          workspaceRoot: target.workspaceRoot,
          oldRelPath: res.oldRelPath,
          newRelPath: res.newRelPath
        });
        if (res.oldRelPath !== res.newRelPath) {
          deps.onEntriesBatchRenamed?.({
            workspaceRoot: target.workspaceRoot,
            pairs: [{ from: res.oldRelPath, to: res.newRelPath }]
          });
        }
        const snapshot = deps.buildSnapshotForSender
          ? deps.buildSnapshotForSender(event.sender.id, target.workspaceRoot)
          : buildWorkspaceSnapshot(target.workspaceRoot);
        return { ...res, snapshot };
      })
  );

  ipcMain.handle(
    "file:delete",
    (
      event,
      payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
    ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, { requireMainWindow: true, mainWindow: deps.getMainWindow() });
        const relPath =
          typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
        const reqRoot =
          typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
        const root = deps.assertExpectedActiveRoot(reqRoot);
        const res = deleteWorkspaceEntry(root, relPath);
        return { relPath: res.relPath, snapshot: buildWorkspaceSnapshot(root) };
      })
  );

  ipcMain.handle(
    "window:openPopout",
    (
      event,
      payload: { relPath: string; title?: string; workspaceRoot?: string }
    ): Promise<IpcResult<{ windowId: number }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const target = deps.resolveFileRequestAccess(
          event.sender.id,
          payload.relPath,
          "open-popout",
          payload.workspaceRoot
        );
        const file = readWorkspaceFile(target.workspaceRoot, payload.relPath, {
          restrictToDir: target.restrictToDir
        });
        const title = payload.title?.trim() || stripDocExtension(basename(file.relPath));
        const windowId = deps.openPopoutWindow(
          target.workspaceRoot,
          file.relPath,
          title,
          target.restrictToDir
        );
        return { windowId };
      })
  );
}
