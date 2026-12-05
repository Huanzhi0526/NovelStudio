import { BrowserWindow } from "electron";
import { basename, join, resolve } from "node:path";
import { APP_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { ThemeMode, WorkspaceRenamedPair } from "../../shared/types";
import { getMainWindowChromeOptions } from "../../shared/window-chrome-config";
import { isSameOrInside, isStrictlyInside } from "../book/book-sandbox-fs";
import { assertValidWorkspaceRelParts } from "../book/workspace-file-io";
import { attachWindowReadyWatchdog } from "../single-instance";
import { canonicalizePath, sameCanonicalPath, samePathString } from "../utils/path-utils";
import { WindowCloseCoordinator } from "../window/close-coordinator";
import { applyWindowMenuPolicy } from "../window/window-chrome";
import {
  attachExternalLinkHandler,
  broadcastEntriesRenamedToWindows,
  computeRemappedPopoutFileBinding,
  createSharedWebPreferences,
  loadRendererTarget,
  makePopoutFileKey,
  matchesBoardPopoutBinding,
  matchesFilePopoutBinding,
  promptUnresponsiveWindowForceClose,
  resolveAuthorizedPopoutBookRoot,
  verifyUnredirectedDir
} from "./window-security-helpers";

export interface PopoutFileBinding {
  workspaceRoot: string;
  relPath: string;
  bookRoot: string | null;
}

export interface PopoutBoardBinding {
  workspaceRoot: string;
  bookRoot: string;
}

export interface MainWindowManagerOptions {
  getActiveWorkspaceRoot: () => string | null;
  onAllApprovedForQuit: () => void;
}

export class MainWindowManager {
  mainWindow: BrowserWindow | null = null;
  readonly popoutWindows = new Map<string, BrowserWindow>();
  readonly popoutFileBindings = new Map<number, PopoutFileBinding>();
  readonly popoutBoardBindings = new Map<number, PopoutBoardBinding>();
  readonly closeCoordinator: WindowCloseCoordinator;
  private readonly getActiveWorkspaceRoot: () => string | null;

  constructor(options: MainWindowManagerOptions) {
    this.getActiveWorkspaceRoot = options.getActiveWorkspaceRoot;
    this.closeCoordinator = new WindowCloseCoordinator({
      getMainWindow: () => this.mainWindow,
      getTrackedPopoutWindows: () => Array.from(this.popoutWindows.values()),
      isPopoutFileWindow: (wcId) => this.popoutFileBindings.has(wcId),
      promptUnresponsiveForceClose: (win) => promptUnresponsiveWindowForceClose(win),
      onAllApprovedForQuit: options.onAllApprovedForQuit
    });
  }

  isMainWindowSender = (senderId: number): boolean => {
    return Boolean(
      this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.webContents.id === senderId
    );
  };

  getBoundPopoutRoot = (senderId: number): string | null => {
    return (
      this.popoutFileBindings.get(senderId)?.workspaceRoot ??
      this.popoutBoardBindings.get(senderId)?.workspaceRoot ??
      null
    );
  };

  getBoundBookRootForSender = (senderId: number): string | null => {
    const boardBinding = this.popoutBoardBindings.get(senderId);
    if (boardBinding) {
      // Return stored canonical identity verbatim — never re-resolve aliases/symlinks.
      return boardBinding.bookRoot;
    }
    const fileBinding = this.popoutFileBindings.get(senderId);
    if (fileBinding) {
      return fileBinding.bookRoot ?? null;
    }
    return null;
  };

  getWorkspaceRootForSender = (senderId: number): string | null => {
    const bound = this.getBoundPopoutRoot(senderId);
    if (bound) return bound;
    if (this.isMainWindowSender(senderId)) {
      return this.getActiveWorkspaceRoot();
    }
    return null;
  };

  private removeWindowFromPopoutMap(win: BrowserWindow): void {
    for (const [k, w] of this.popoutWindows.entries()) {
      if (w === win) {
        this.popoutWindows.delete(k);
      }
    }
  }

  private attachCloseHandshake(win: BrowserWindow): void {
    const wcId = win.webContents.id;
    win.on("close", (e) => {
      if (this.closeCoordinator.shouldAllowImmediateClose(win)) {
        return;
      }
      e.preventDefault();
      this.closeCoordinator.handleWindowCloseIntercepted(win);
    });
    win.on("unresponsive", () => {
      this.closeCoordinator.handleWindowUnresponsive(win);
    });
    win.webContents.on("render-process-gone", () => {
      this.closeCoordinator.handleWindowGone(wcId);
    });
    win.webContents.on("did-fail-load", () => {
      this.closeCoordinator.handleWindowGone(wcId);
    });
    win.on("closed", () => {
      this.closeCoordinator.handleWindowGone(wcId);
    });
  }

  broadcastToWindows = (channel: string, payload: unknown): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  };

  broadcastToWorkspaceWindows = (
    workspaceRoot: string,
    channel: string,
    payload: unknown
  ): void => {
    const targetCanonical = canonicalizePath(workspaceRoot);
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const senderRoot = this.getWorkspaceRootForSender(win.webContents.id);
      if (!senderRoot) continue;
      if (sameCanonicalPath(canonicalizePath(senderRoot), targetCanonical)) {
        win.webContents.send(channel, payload);
      }
    }
  };

  broadcastToBookWindows = (bookRoot: string, channel: string, payload: unknown): void => {
    const canonicalBook = canonicalizePath(bookRoot);
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const wcId = win.webContents.id;
      if (this.isMainWindowSender(wcId)) {
        const senderRoot = this.getActiveWorkspaceRoot();
        if (senderRoot && isSameOrInside(canonicalizePath(senderRoot), canonicalBook)) {
          win.webContents.send(channel, payload);
        }
        continue;
      }
      const boundBook = this.getBoundBookRootForSender(wcId);
      if (boundBook && samePathString(boundBook, canonicalBook) && verifyUnredirectedDir(boundBook)) {
        win.webContents.send(channel, payload);
      }
    }
  };

  broadcastEntriesRenamed = (
    workspaceRoot: string,
    pairs: readonly WorkspaceRenamedPair[],
    bookRoot?: string
  ): void => {
    broadcastEntriesRenamedToWindows({
      workspaceRoot,
      pairs,
      ...(bookRoot ? { bookRoot } : {}),
      isMainWindowSender: this.isMainWindowSender,
      getActiveWorkspaceRoot: this.getActiveWorkspaceRoot,
      popoutFileBindings: this.popoutFileBindings,
      popoutBoardBindings: this.popoutBoardBindings
    });
  };

  createMainWindow = (initialTheme: ThemeMode): BrowserWindow => {
    const win = new BrowserWindow({
      width: 1400,
      height: 880,
      minWidth: 960,
      minHeight: 640,
      title: APP_NAME,
      show: false,
      ...getMainWindowChromeOptions(initialTheme),
      webPreferences: createSharedWebPreferences()
    });

    applyWindowMenuPolicy(win);
    attachExternalLinkHandler(win);
    this.attachCloseHandshake(win);
    win.on("maximize", () => {
      if (!win.isDestroyed()) win.webContents.send("window:maximizedChanged", true);
    });
    win.on("unmaximize", () => {
      if (!win.isDestroyed()) win.webContents.send("window:maximizedChanged", false);
    });
    attachWindowReadyWatchdog(win, 1800);
    loadRendererTarget(win);

    win.on("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
    });

    this.mainWindow = win;
    return win;
  };

  openPopoutWindow = (
    workspaceRoot: string,
    relPath: string,
    title?: string,
    authorizedBookRoot?: string
  ): number => {
    const canonicalRoot = canonicalizePath(workspaceRoot);
    const normalizedRelPath = assertValidWorkspaceRelParts(relPath).join("/");
    const boundBookRoot = resolveAuthorizedPopoutBookRoot(
      canonicalRoot,
      normalizedRelPath,
      authorizedBookRoot
    );
    const key = makePopoutFileKey(canonicalRoot, normalizedRelPath, boundBookRoot);
    const existing = this.popoutWindows.get(key);
    if (
      existing &&
      !existing.isDestroyed() &&
      matchesFilePopoutBinding(
        this.popoutFileBindings.get(existing.webContents.id),
        canonicalRoot,
        normalizedRelPath,
        boundBookRoot
      )
    ) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return existing.id;
    }

    const win = new BrowserWindow({
      width: 820,
      height: 700,
      minWidth: 480,
      minHeight: 400,
      title: title ? `${title} - ${APP_NAME}` : APP_NAME,
      autoHideMenuBar: true,
      show: false,
      webPreferences: createSharedWebPreferences()
    });

    applyWindowMenuPolicy(win);
    const wcId = win.webContents.id;
    this.popoutWindows.set(key, win);
    this.popoutFileBindings.set(wcId, {
      workspaceRoot: canonicalRoot,
      relPath: normalizedRelPath,
      bookRoot: boundBookRoot
    });
    attachExternalLinkHandler(win);
    this.attachCloseHandshake(win);
    attachWindowReadyWatchdog(win, 1800);

    loadRendererTarget(win, `popout?file=${encodeURIComponent(normalizedRelPath)}`);

    win.on("closed", () => {
      this.popoutFileBindings.delete(wcId);
      this.removeWindowFromPopoutMap(win);
    });

    return win.id;
  };

  openBoardPopoutWindow = (payload?: {
    workspaceRoot?: string;
    bookId?: string;
    bookRoot?: string;
    tab?: string;
    title?: string;
  }): number => {
    const canonicalWorkspaceRoot = payload?.workspaceRoot
      ? canonicalizePath(payload.workspaceRoot)
      : undefined;
    const canonicalBookRoot = payload?.bookRoot ? canonicalizePath(payload.bookRoot) : undefined;
    const key = `__popout_board__:${canonicalBookRoot ?? "active"}`;
    const existing = this.popoutWindows.get(key);
    if (
      existing &&
      !existing.isDestroyed() &&
      matchesBoardPopoutBinding(
        this.popoutBoardBindings.get(existing.webContents.id),
        canonicalWorkspaceRoot,
        canonicalBookRoot
      )
    ) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return existing.id;
    }

    const win = new BrowserWindow({
      width: 1120,
      height: 740,
      minWidth: 680,
      minHeight: 480,
      title: payload?.title ? `${payload.title} · 白板 - ${APP_NAME}` : `白板 - ${APP_NAME}`,
      autoHideMenuBar: true,
      show: false,
      webPreferences: createSharedWebPreferences()
    });

    applyWindowMenuPolicy(win);
    const wcId = win.webContents.id;
    this.popoutWindows.set(key, win);
    if (canonicalWorkspaceRoot && canonicalBookRoot) {
      this.popoutBoardBindings.set(wcId, {
        workspaceRoot: canonicalWorkspaceRoot,
        bookRoot: canonicalBookRoot
      });
    }
    attachExternalLinkHandler(win);
    this.attachCloseHandshake(win);
    attachWindowReadyWatchdog(win, 1800);

    const params = new URLSearchParams();
    if (payload?.bookId) params.set("bookId", payload.bookId);
    if (payload?.bookRoot) params.set("bookRoot", payload.bookRoot);
    if (payload?.tab) params.set("tab", payload.tab);
    const query = params.toString();
    loadRendererTarget(win, query ? `popout-board?${query}` : "popout-board");

    win.on("closed", () => {
      this.popoutBoardBindings.delete(wcId);
      this.removeWindowFromPopoutMap(win);
    });

    return win.id;
  };

  remapPopoutBoardBinding(oldBookRoot: string, newBookRoot: string, newTitle: string): void {
    const oldResolved = resolve(oldBookRoot);
    const liveNew = verifyUnredirectedDir(newBookRoot);
    if (!liveNew) return;
    for (const [wcId, b] of this.popoutBoardBindings.entries()) {
      if (!samePathString(b.bookRoot, oldResolved)) continue;
      if (!verifyUnredirectedDir(b.workspaceRoot) || !isStrictlyInside(b.workspaceRoot, liveNew)) {
        continue;
      }
      this.popoutBoardBindings.set(wcId, { workspaceRoot: b.workspaceRoot, bookRoot: liveNew });
      const oldKey = `__popout_board__:${b.bookRoot}`;
      const newKey = `__popout_board__:${liveNew}`;
      const win = this.popoutWindows.get(oldKey);
      if (win) {
        this.popoutWindows.delete(oldKey);
        this.popoutWindows.set(newKey, win);
        if (!win.isDestroyed()) {
          win.setTitle(`${newTitle} · 白板 - ${APP_NAME}`);
        }
      }
    }
  }

  remapPopoutFileBindings(workspaceRoot: string, pairs: readonly WorkspaceRenamedPair[]): void {
    const liveRoot = verifyUnredirectedDir(workspaceRoot);
    if (!liveRoot) return;
    const stagedWindows: Array<{ wcId: number; newRel: string; newKey: string; win: BrowserWindow }> = [];
    for (const [wcId, binding] of this.popoutFileBindings.entries()) {
      const remapped = computeRemappedPopoutFileBinding(binding, liveRoot, pairs);
      if (!remapped) continue;
      const { nextRel, nextBookRoot } = remapped;
      const oldKey = makePopoutFileKey(binding.workspaceRoot, binding.relPath, binding.bookRoot);
      const newKey = makePopoutFileKey(binding.workspaceRoot, nextRel, nextBookRoot);
      const win = this.popoutWindows.get(oldKey);
      this.popoutFileBindings.set(wcId, {
        workspaceRoot: binding.workspaceRoot,
        relPath: nextRel,
        bookRoot: nextBookRoot
      });
      if (win) {
        this.popoutWindows.delete(oldKey);
        stagedWindows.push({ wcId, newRel: nextRel, newKey, win });
      }
    }
    for (const item of stagedWindows) {
      this.popoutWindows.set(item.newKey, item.win);
      if (!item.win.isDestroyed()) {
        item.win.setTitle(`${stripDocExtension(basename(item.newRel))} - ${APP_NAME}`);
      }
    }
  }

  destroyPopoutsForBook(bookRoot: string): void {
    const canonicalBook = canonicalizePath(bookRoot);
    const windowsToClose = new Set<BrowserWindow>();

    for (const [wcId, binding] of this.popoutBoardBindings.entries()) {
      if (sameCanonicalPath(binding.bookRoot, canonicalBook)) {
        for (const win of this.popoutWindows.values()) {
          if (!win.isDestroyed() && win.webContents.id === wcId) {
            windowsToClose.add(win);
          }
        }
      }
    }
    for (const [wcId, binding] of this.popoutFileBindings.entries()) {
      const wsCanon = canonicalizePath(binding.workspaceRoot);
      const fileAbs = canonicalizePath(join(binding.workspaceRoot, binding.relPath));
      if (sameCanonicalPath(wsCanon, canonicalBook) || isSameOrInside(canonicalBook, fileAbs)) {
        for (const win of this.popoutWindows.values()) {
          if (!win.isDestroyed() && win.webContents.id === wcId) {
            windowsToClose.add(win);
          }
        }
      }
    }
    for (const win of windowsToClose) {
      try {
        win.destroy();
      } catch {
        // ignore already destroyed popout window
      }
    }
  }
}
