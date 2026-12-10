import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type {
  BookshelfCatalogState,
  DeleteBookshelfBookResult,
  IpcResult
} from "../../shared/types";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import { sameCanonicalPath } from "../utils/path-utils";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import {
  assertRegisteredBookshelfBook,
  clearBookCover,
  createBookshelfBook,
  deleteBook,
  importLocalBookFolder,
  listBookshelfCatalog,
  removeBookFromBookshelf,
  setBookCoverFromFile,
  setBookCoverPreset,
  setPrimaryVaultFolder,
  validateDeletableBookshelfBook
} from "../workspace/bookshelf-catalog";
import { assertTrustedIpcSender } from "./ipc-guard";
import { wrapIpc } from "./ipc-wrap";

export interface BookshelfIpcDeps {
  settingsStore: AppSettingsStore;
  getMainWindow: () => BrowserWindow | null;
  getActiveRoot: () => string | null;
  setActiveRoot: (root: string | null) => void;
  enqueueTransition: <T>(fn: () => Promise<T>) => Promise<T>;
  stopWatcher: () => Promise<void>;
  startWatcherForActiveRoot: (realRoot: string) => void;
  getProtectedPaths?: () => readonly string[];
  beforeDeleteBook?: (bookRoot: string) => Promise<void> | void;
  afterDeleteBook?: (bookRoot: string) => Promise<void> | void;
  onBookCreatedBindKbs?: (
    bookRoot: string,
    kbMountIds?: string[],
    kbConnectorIds?: string[]
  ) => Promise<void> | void;
}

export function registerBookshelfIpcHandlers(deps: BookshelfIpcDeps): void {
  ipcMain.handle("bookshelf:list", (event): Promise<IpcResult<BookshelfCatalogState>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event, {
        requireMainWindow: true,
        mainWindow: deps.getMainWindow()
      });
      return listBookshelfCatalog(deps.settingsStore);
    })
  );

  ipcMain.handle(
    "bookshelf:setPrimaryVault",
    (
      event,
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        let targetPath = folderPath?.trim();
        if (!targetPath) {
          const parent = deps.getMainWindow();
          const picked = parent
            ? await dialog.showOpenDialog(parent, {
                title: "选择主书库根目录",
                properties: ["openDirectory", "createDirectory"]
              })
            : await dialog.showOpenDialog({
                title: "选择主书库根目录",
                properties: ["openDirectory", "createDirectory"]
              });
          if (picked.canceled || picked.filePaths.length === 0) {
            return { canceled: true, catalog: listBookshelfCatalog(deps.settingsStore) };
          }
          targetPath = picked.filePaths[0];
        }
        const catalog = setPrimaryVaultFolder(deps.settingsStore, targetPath);
        return { canceled: false, catalog };
      })
  );

  ipcMain.handle(
    "bookshelf:importLocalBook",
    (
      event,
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        let targetPath = folderPath?.trim();
        if (!targetPath) {
          const parent = deps.getMainWindow();
          const picked = parent
            ? await dialog.showOpenDialog(parent, {
                title: "选择本地作品或书库文件夹",
                properties: ["openDirectory"]
              })
            : await dialog.showOpenDialog({
                title: "选择本地作品或书库文件夹",
                properties: ["openDirectory"]
              });
          if (picked.canceled || picked.filePaths.length === 0) {
            return { canceled: true, catalog: listBookshelfCatalog(deps.settingsStore) };
          }
          targetPath = picked.filePaths[0];
        }
        const catalog = importLocalBookFolder(deps.settingsStore, targetPath);
        return { canceled: false, catalog };
      })
  );

  ipcMain.handle(
    "bookshelf:createBook",
    (
      event,
      payload: {
        title: string;
        parentDir?: string;
        coverImagePath?: string;
        coverPresetId?: string;
        kbMountIds?: string[];
        kbConnectorIds?: string[];
      }
    ): Promise<
      IpcResult<{
        bookRoot: string;
        workspaceRoot: string;
        bookId: string;
        catalog: BookshelfCatalogState;
      }>
    > =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const created = createBookshelfBook(deps.settingsStore, payload);
        if (deps.onBookCreatedBindKbs) {
          const kbMountIds = Array.isArray(payload?.kbMountIds)
            ? payload.kbMountIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            : undefined;
          const kbConnectorIds = Array.isArray(payload?.kbConnectorIds)
            ? payload.kbConnectorIds.filter(
                (id): id is string => typeof id === "string" && id.trim().length > 0
              )
            : undefined;
          if ((kbMountIds && kbMountIds.length > 0) || (kbConnectorIds && kbConnectorIds.length > 0)) {
            await deps.onBookCreatedBindKbs(created.bookRoot, kbMountIds, kbConnectorIds);
          }
        }
        return created;
      })
  );

  ipcMain.handle(
    "bookshelf:pickCoverImage",
    (event): Promise<IpcResult<{ canceled: boolean; path?: string }>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const parent = deps.getMainWindow();
        const picked = parent
          ? await dialog.showOpenDialog(parent, {
              title: "选择作品封面图片",
              properties: ["openFile"],
              filters: [{ name: "封面图片", extensions: ["png", "jpg", "jpeg", "webp"] }]
            })
          : await dialog.showOpenDialog({
              title: "选择作品封面图片",
              properties: ["openFile"],
              filters: [{ name: "封面图片", extensions: ["png", "jpg", "jpeg", "webp"] }]
            });
        if (picked.canceled || picked.filePaths.length === 0) {
          return { canceled: true };
        }
        return { canceled: false, path: picked.filePaths[0] };
      })
  );

  ipcMain.handle(
    "bookshelf:setCover",
    (
      event,
      payload: { bookRoot: string; imagePath: string }
    ): Promise<IpcResult<BookshelfCatalogState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const realBook = assertRegisteredBookshelfBook(deps.settingsStore, payload.bookRoot);
        setBookCoverFromFile(realBook, payload.imagePath);
        return listBookshelfCatalog(deps.settingsStore);
      })
  );

  ipcMain.handle(
    "bookshelf:setCoverPreset",
    (
      event,
      payload: { bookRoot: string; presetId: string }
    ): Promise<IpcResult<BookshelfCatalogState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const realBook = assertRegisteredBookshelfBook(deps.settingsStore, payload.bookRoot);
        setBookCoverPreset(realBook, payload.presetId);
        return listBookshelfCatalog(deps.settingsStore);
      })
  );

  ipcMain.handle(
    "bookshelf:clearCover",
    (event, payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const realBook = assertRegisteredBookshelfBook(deps.settingsStore, payload.bookRoot);
        clearBookCover(realBook);
        return listBookshelfCatalog(deps.settingsStore);
      })
  );

  ipcMain.handle(
    "bookshelf:removeFromShelf",
    (event, payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        return removeBookFromBookshelf(deps.settingsStore, payload.bookRoot);
      })
  );

  ipcMain.handle(
    "bookshelf:deleteBook",
    (
      event,
      payload: { bookRoot: string; expectedTitle?: string }
    ): Promise<IpcResult<DeleteBookshelfBookResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const deleteOpts = {
          ...(typeof payload?.expectedTitle === "string" && payload.expectedTitle.trim()
            ? { expectedTitle: payload.expectedTitle }
            : {}),
          requireTitleConfirmation: false,
          protectedPaths: deps.getProtectedPaths?.()
        };
        const { realBookRoot, dirIdentity } = validateDeletableBookshelfBook(
          deps.settingsStore,
          payload?.bookRoot,
          deleteOpts
        );
        return deps.enqueueTransition(async () => {
          const prevActiveRoot = deps.getActiveRoot();
          const sameActive = Boolean(
            prevActiveRoot && sameCanonicalPath(prevActiveRoot, realBookRoot)
          );
          const activeContainsBook = Boolean(
            prevActiveRoot && !sameActive && isStrictlyInside(prevActiveRoot, realBookRoot)
          );
          const pausedWatcher = sameActive || activeContainsBook;

          if (pausedWatcher) {
            await deps.stopWatcher();
          }

          try {
            await deps.beforeDeleteBook?.(realBookRoot);
            const result = await deleteBook(
              deps.settingsStore,
              realBookRoot,
              (targetPath) => shell.trashItem(targetPath),
              {
                ...deleteOpts,
                expectedRealBookRoot: realBookRoot,
                expectedDirIdentity: dirIdentity
              }
            );
            if (sameActive) {
              deps.setActiveRoot(null);
            } else if (activeContainsBook && prevActiveRoot) {
              deps.startWatcherForActiveRoot(prevActiveRoot);
            }
            await deps.afterDeleteBook?.(realBookRoot);
            return result;
          } catch (err) {
            if (pausedWatcher && prevActiveRoot) {
              try {
                deps.startWatcherForActiveRoot(prevActiveRoot);
              } catch {
                // ignore watcher restart failure on error path
              }
            }
            throw err;
          }
        });
      })
  );

  ipcMain.handle(
    "bookshelf:revealFolder",
    (event, payload: { bookRoot: string }): Promise<IpcResult<{ revealed: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const realBook = assertRegisteredBookshelfBook(deps.settingsStore, payload.bookRoot);
        shell.showItemInFolder(realBook);
        return { revealed: true };
      })
  );
}
