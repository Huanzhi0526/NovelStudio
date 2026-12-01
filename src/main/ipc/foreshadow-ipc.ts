import { ipcMain } from "electron";
import type {
  BookForeshadowStore,
  ForeshadowChangedEvent,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput,
  IpcResult
} from "../../shared/types";
import {
  deleteBookForeshadow,
  readBookForeshadows,
  toggleBookForeshadowStatus,
  upsertBookForeshadow
} from "../book/foreshadow-store";
import { resolveScopedBook, wrapIpc, type BookScopePayload } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface ForeshadowIpcDeps {
  getWorkspaceRootForSender: (senderId: number) => string | null;
  broadcastForeshadowChanged: (workspaceRoot: string, event: ForeshadowChangedEvent) => void;
}

export function registerForeshadowIpcHandlers(deps: ForeshadowIpcDeps): void {
  ipcMain.handle(
    "foreshadow:list",
    (event, payload?: BookScopePayload): Promise<IpcResult<BookForeshadowStore>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        return readBookForeshadows(scoped.bookRoot);
      })
  );

  ipcMain.handle(
    "foreshadow:upsert",
    (
      event,
      payload: BookScopePayload & { input: ForeshadowUpsertInput }
    ): Promise<IpcResult<{ store: BookForeshadowStore; item: ForeshadowItem }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const res = upsertBookForeshadow(scoped.bookRoot, payload.input);
        deps.broadcastForeshadowChanged(scoped.workspaceRoot, {
          bookId: scoped.bookId,
          bookRoot: scoped.bookRoot,
          store: res.store
        });
        return res;
      })
  );

  ipcMain.handle(
    "foreshadow:toggleStatus",
    (
      event,
      payload: BookScopePayload & { id: string; status: ForeshadowStatus; resolvedRelPath?: string }
    ): Promise<IpcResult<{ store: BookForeshadowStore; item: ForeshadowItem }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const res = toggleBookForeshadowStatus(
          scoped.bookRoot,
          payload.id,
          payload.status,
          payload.resolvedRelPath
        );
        deps.broadcastForeshadowChanged(scoped.workspaceRoot, {
          bookId: scoped.bookId,
          bookRoot: scoped.bookRoot,
          store: res.store
        });
        return res;
      })
  );

  ipcMain.handle(
    "foreshadow:delete",
    (
      event,
      payload: BookScopePayload & { id: string }
    ): Promise<IpcResult<{ store: BookForeshadowStore; deleted: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const res = deleteBookForeshadow(scoped.bookRoot, payload.id);
        if (res.deleted) {
          deps.broadcastForeshadowChanged(scoped.workspaceRoot, {
            bookId: scoped.bookId,
            bookRoot: scoped.bookRoot,
            store: res.store
          });
        }
        return res;
      })
  );
}
