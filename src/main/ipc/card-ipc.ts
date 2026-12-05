import { BrowserWindow, ipcMain } from "electron";
import type {
  BookCard,
  BookCardChangedEvent,
  BookCardCollection,
  BookCardUpsertInput,
  ExportCardToMdResult,
  IpcResult
} from "../../shared/types";
import { exportBookCardToMarkdown } from "../book/card-store";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { resolveAuthorizedScopedBook, wrapIpc, type BookScopePayload } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface CardIpcDeps {
  getMainWindow?: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  broadcastCardsChanged: (workspaceRoot: string, event: BookCardChangedEvent) => void;
}

function resolveAuthorizedCardBook(
  deps: Pick<CardIpcDeps, "getMainWindow" | "getWorkspaceRootForSender" | "getBoundBookRootForSender">,
  senderId: number,
  payload?: BookScopePayload
) {
  return resolveAuthorizedScopedBook(deps, senderId, payload);
}

export function registerCardIpcHandlers(deps: CardIpcDeps): void {
  ipcMain.handle(
    "cards:list",
    (event, payload?: BookScopePayload): Promise<IpcResult<BookCardCollection>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedCardBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        return adapter.readCards();
      })
  );

  ipcMain.handle(
    "cards:upsert",
    (
      event,
      payload: BookScopePayload & { input: BookCardUpsertInput }
    ): Promise<IpcResult<{ collection: BookCardCollection; card: BookCard }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedCardBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        const res = adapter.upsertCard(payload.input);
        deps.broadcastCardsChanged(scoped.workspaceRoot, {
          bookId: scoped.bookId,
          bookRoot: adapter.bookRoot,
          collection: res.collection
        });
        return { collection: res.collection, card: res.card };
      })
  );

  ipcMain.handle(
    "cards:delete",
    (
      event,
      payload: BookScopePayload & { id: string }
    ): Promise<IpcResult<{ collection: BookCardCollection; deleted: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedCardBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        const res = adapter.deleteCard(payload.id);
        if (res.deleted) {
          deps.broadcastCardsChanged(scoped.workspaceRoot, {
            bookId: scoped.bookId,
            bookRoot: adapter.bookRoot,
            collection: res.collection
          });
        }
        return { collection: res.collection, deleted: res.deleted };
      })
  );

  ipcMain.handle(
    "cards:exportToMd",
    (
      event,
      payload: BookScopePayload & {
        cardId?: string;
        title?: string;
        content?: string;
        targetDir?: string;
        bindOrigin?: boolean;
      }
    ): Promise<IpcResult<ExportCardToMdResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedCardBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        const result = exportBookCardToMarkdown(adapter, {
          cardId: payload.cardId,
          title: payload.title,
          content: payload.content,
          targetDir: payload.targetDir,
          bindOrigin: payload.bindOrigin
        });
        if (result.collection) {
          deps.broadcastCardsChanged(scoped.workspaceRoot, {
            bookId: scoped.bookId,
            bookRoot: adapter.bookRoot,
            collection: result.collection
          });
        }
        return result;
      })
  );
}
