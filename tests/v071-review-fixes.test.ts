import { ChangeSet } from "@codemirror/state";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";

const {
  registeredIpcHandlers,
  mockWindowsBySenderId,
  createdMockWindows,
  MockBrowserWindow
} = vi.hoisted(() => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const windowsBySender = new Map<
    number,
    { isDestroyed: () => boolean; webContents: { id: number; send: ReturnType<typeof vi.fn> } }
  >();
  let nextMockWinSeq = 9000;
  const created: Array<{
    id: number;
    webContents: { id: number; send: ReturnType<typeof vi.fn> };
    emitClosed: () => void;
  }> = [];

  class BrowserWindowMock {
    static fromWebContents(sender: { id: number }) {
      return windowsBySender.get(sender.id) ?? null;
    }
    static getAllWindows() {
      return Array.from(windowsBySender.values());
    }

    readonly id: number;
    readonly webContents: {
      id: number;
      send: ReturnType<typeof vi.fn>;
      on: (ev: string, fn: (...args: unknown[]) => void) => void;
      once: (ev: string, fn: (...args: unknown[]) => void) => void;
      setWindowOpenHandler: (fn: unknown) => void;
    };
    private destroyed = false;
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(_opts?: unknown) {
      nextMockWinSeq += 1;
      this.id = nextMockWinSeq;
      const wcId = nextMockWinSeq + 10000;
      this.webContents = {
        id: wcId,
        send: vi.fn(),
        on: () => {},
        once: () => {},
        setWindowOpenHandler: () => {}
      };
      windowsBySender.set(wcId, this);
      created.push({
        id: this.id,
        webContents: this.webContents,
        emitClosed: () => this.destroy()
      });
    }

    isDestroyed(): boolean {
      return this.destroyed;
    }
    isMinimized(): boolean {
      return false;
    }
    isVisible(): boolean {
      return true;
    }
    restore(): void {}
    focus(): void {}
    show(): void {}
    setTitle(_title: string): void {}
    setAutoHideMenuBar(_v: boolean): void {}
    removeMenu(): void {}
    loadFile(_p: string, _opts?: unknown): Promise<void> {
      return Promise.resolve();
    }
    loadURL(_u: string): Promise<void> {
      return Promise.resolve();
    }
    on(event: string, fn: (...args: unknown[]) => void): void {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
    }
    once(event: string, fn: (...args: unknown[]) => void): void {
      this.on(event, fn);
    }
    destroy(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      windowsBySender.delete(this.webContents.id);
      for (const fn of this.listeners.get("closed") ?? []) {
        fn();
      }
    }
  }

  return {
    registeredIpcHandlers: handlers,
    mockWindowsBySenderId: windowsBySender,
    createdMockWindows: created,
    MockBrowserWindow: BrowserWindowMock
  };
});

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      registeredIpcHandlers.set(channel, handler);
    }
  },
  BrowserWindow: MockBrowserWindow,
  Menu: {
    setApplicationMenu: vi.fn(),
    buildFromTemplate: vi.fn()
  },
  dialog: {
    showMessageBox: vi.fn()
  },
  shell: {
    openExternal: vi.fn()
  }
}));

import { executeClaudeStream } from "../src/main/agent/cli-drivers/claude-stream-parser";
import { BookTimeMachineService } from "../src/main/book/time-machine";
import { readVaultBoard } from "../src/main/book/vault-board-ops";
import { buildScopedWorkspaceSnapshot } from "../src/main/book/workspace-snapshot";
import { MainWindowManager } from "../src/main/bootstrap/window-manager";
import { broadcastEntriesRenamedToWindows } from "../src/main/bootstrap/window-security-helpers";
import { registerAssistantIpcHandlers } from "../src/main/ipc/assistant-ipc";
import { registerBoardIpcHandlers } from "../src/main/ipc/board-ipc";
import { registerCardIpcHandlers } from "../src/main/ipc/card-ipc";
import { registerEditorIpcHandlers } from "../src/main/ipc/editor-ipc";
import { registerFileCrudIpcHandlers } from "../src/main/ipc/file-crud-ipc";
import { registerForeshadowIpcHandlers } from "../src/main/ipc/foreshadow-ipc";
import { registerM5IpcHandlers } from "../src/main/ipc/m5-ipc";
import { registerSessionIpcHandlers } from "../src/main/ipc/session-ipc";
import { registerSettingsIpcHandlers } from "../src/main/ipc/settings-ipc";
import { WorkspaceRuntimeController } from "../src/main/ipc/workspace-ipc";
import {
  assertStoredDirUnredirected,
  broadcastWorkspaceChangedToWindows,
  resolveAuthorizedFileAccess
} from "../src/main/ipc/workspace-request-helpers";
import { registerExpansionEngine } from "../src/main/llm/expansion-contract";
import { DraftRecoveryStore } from "../src/main/workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "../src/main/workspace/workspace-session-store";
import { buildHttpApiBody } from "../src/main/reference/kb-http-api-client";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { mapFirstMatchesAcrossChanges } from "../src/renderer/editor/extensions/entity-highlight";
import { useAssistantStore } from "../src/renderer/stores/assistant-store";
import type { AssistantRuntimeState, KbConnectorConfig } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTrustedEvent(senderId: number, onSend?: (channel: string, payload: unknown) => void): IpcMainInvokeEvent {
  if (!mockWindowsBySenderId.has(senderId)) {
    mockWindowsBySenderId.set(senderId, {
      isDestroyed: () => false,
      webContents: { id: senderId, send: vi.fn() }
    });
  }
  const mainFrame = { routingId: 1, processId: 1 };
  return {
    sender: {
      id: senderId,
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => onSend?.(channel, payload),
      mainFrame,
      getURL: () => "file:///app/index.html"
    },
    senderFrame: mainFrame
  } as unknown as IpcMainInvokeEvent;
}

afterEach(() => {
  registeredIpcHandlers.clear();
  mockWindowsBySenderId.clear();
  vi.restoreAllMocks();
  delete (globalThis as { window?: unknown }).window;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.7.1 GPT Sol review fixes regression suite", () => {
  it("P0-1: board/card/foreshadow IPC rejects cross-book requests from bound popouts", async () => {
    const vault = makeTempDir("ns-p01-vault-");
    const bookA = join(vault, "作品A");
    const bookB = join(vault, "作品B");
    mkdirSync(join(bookA, "正文"), { recursive: true });
    mkdirSync(join(bookB, "正文"), { recursive: true });
    writeFileSync(join(bookB, "cover.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]), "binary");

    const popoutSenderId = 201;
    const unboundPopoutSenderId = 204;
    const mainSenderId = 100;
    const fakeMainWin = {
      isDestroyed: () => false,
      webContents: { id: mainSenderId, send: vi.fn() }
    };
    mockWindowsBySenderId.set(mainSenderId, fakeMainWin);

    registerBoardIpcHandlers({
      getMainWindow: () => fakeMainWin as never,
      getActiveRoot: () => vault,
      getWorkspaceRootForSender: (id) =>
        id === mainSenderId || id === popoutSenderId || id === unboundPopoutSenderId ? vault : null,
      getBoundBookRootForSender: (id) => (id === popoutSenderId ? bookA : null),
      broadcastBoardChanged: vi.fn(),
      openBoardPopoutWindow: vi.fn(() => 99),
      focusMainAndOpenFile: vi.fn()
    });
    registerCardIpcHandlers({
      getMainWindow: () => fakeMainWin as never,
      getWorkspaceRootForSender: (id) =>
        id === mainSenderId || id === popoutSenderId || id === unboundPopoutSenderId ? vault : null,
      getBoundBookRootForSender: (id) => (id === popoutSenderId ? bookA : null),
      broadcastCardsChanged: vi.fn()
    });
    registerForeshadowIpcHandlers({
      getMainWindow: () => fakeMainWin as never,
      getWorkspaceRootForSender: (id) =>
        id === mainSenderId || id === popoutSenderId || id === unboundPopoutSenderId ? vault : null,
      getBoundBookRootForSender: (id) => (id === popoutSenderId ? bookA : null),
      broadcastForeshadowChanged: vi.fn()
    });

    const boardRead = registeredIpcHandlers.get("board:read")!;
    const cardsList = registeredIpcHandlers.get("cards:list")!;
    const foreshadowList = registeredIpcHandlers.get("foreshadow:list")!;
    const readImage = registeredIpcHandlers.get("file:readImageDataUrl")!;
    const focusMainAndOpen = registeredIpcHandlers.get("window:focusMainAndOpenFile")!;

    // Unbound/unregistered non-main window is denied fail-closed on board/cards/foreshadow/focusMain
    expect(
      ((await boardRead(makeTrustedEvent(unboundPopoutSenderId), { bookId: "作品A" })) as { ok: boolean }).ok
    ).toBe(false);
    expect(
      ((await cardsList(makeTrustedEvent(unboundPopoutSenderId), { bookId: "作品A" })) as { ok: boolean }).ok
    ).toBe(false);
    expect(
      ((await foreshadowList(makeTrustedEvent(unboundPopoutSenderId), { bookId: "作品A" })) as { ok: boolean }).ok
    ).toBe(false);
    expect(
      ((await focusMainAndOpen(makeTrustedEvent(unboundPopoutSenderId), { relPath: "作品A/正文/01.md" })) as {
        ok: boolean;
      }).ok
    ).toBe(false);

    // Bound popout can read its own book A
    const ownBoard = (await boardRead(makeTrustedEvent(popoutSenderId), { bookId: "作品A" })) as {
      ok: boolean;
    };
    expect(ownBoard.ok).toBe(true);

    // Bound popout CANNOT read sibling book B
    const crossBoard = (await boardRead(makeTrustedEvent(popoutSenderId), { bookId: "作品B" })) as {
      ok: boolean;
      error?: string;
    };
    expect(crossBoard.ok).toBe(false);
    expect(crossBoard.error).toContain("绑定");

    const crossCards = (await cardsList(makeTrustedEvent(popoutSenderId), { bookId: "作品B" })) as {
      ok: boolean;
      error?: string;
    };
    expect(crossCards.ok).toBe(false);

    const crossForeshadow = (await foreshadowList(makeTrustedEvent(popoutSenderId), {
      bookId: "作品B"
    })) as { ok: boolean };
    expect(crossForeshadow.ok).toBe(false);

    const crossImage = (await readImage(makeTrustedEvent(popoutSenderId), {
      relPath: "作品B/cover.png"
    })) as { ok: boolean; error?: string };
    expect(crossImage.ok).toBe(false);

    // Main window (unbound) can read book B freely
    const mainBoardB = (await boardRead(makeTrustedEvent(mainSenderId), { bookId: "作品B" })) as {
      ok: boolean;
    };
    expect(mainBoardB.ok).toBe(true);

    // Rename/normalization sync hooks use book-scoped broadcasts, never vault-wide
    const hooksSrc = readFileSync(resolve("src/main/bootstrap/workspace-sync-hooks.ts"), "utf8");
    expect(hooksSrc).not.toContain("broadcastToWorkspaceWindows");
    expect(hooksSrc).toContain('broadcastToBookWindows(canonicalBook, "board:changed"');
    expect(hooksSrc).toContain('broadcastToBookWindows(canonicalBook, "cards:changed"');
    expect(hooksSrc).toContain('broadcastToBookWindows(canonicalBook, "foreshadow:changed"');
  });

  it("P0-2: file CRUD and global settings/CLI/provider IPC enforce main-window or exact file binding", async () => {
    const dir = makeTempDir("ns-p02-");
    const vault = join(dir, "vault");
    const bookA = join(vault, "作品A");
    const bookB = join(vault, "作品B");
    mkdirSync(join(bookA, "正文"), { recursive: true });
    mkdirSync(join(bookB, "正文"), { recursive: true });
    writeFileSync(join(bookA, "正文", "01.md"), "A1", "utf8");
    writeFileSync(join(bookA, "正文", "02.md"), "A2", "utf8");
    writeFileSync(join(bookB, "正文", "01.md"), "B1", "utf8");

    const mainSenderId = 100;
    const popoutFileSenderId = 202;
    const popoutBoardSenderId = 203;
    const unknownSenderId = 299;
    const fakeMainWin = {
      isDestroyed: () => false,
      webContents: { id: mainSenderId, send: vi.fn() }
    };
    mockWindowsBySenderId.set(mainSenderId, fakeMainWin);

    registerFileCrudIpcHandlers({
      getMainWindow: () => fakeMainWin as never,
      assertExpectedActiveRoot: () => vault,
      resolveFileRequestAccess: (senderId, relPath, mode, reqRoot) =>
        resolveAuthorizedFileAccess({
          relPath,
          mode,
          requestedWorkspaceRoot: reqRoot,
          isMainWindow: senderId === mainSenderId,
          popoutBinding:
            senderId === popoutFileSenderId
              ? { workspaceRoot: vault, relPath: "作品A/正文/01.md", bookRoot: bookA }
              : null,
          popoutBoardBinding:
            senderId === popoutBoardSenderId
              ? { workspaceRoot: vault, bookRoot: bookA }
              : null,
          boundBookRoot:
            senderId === popoutFileSenderId || senderId === popoutBoardSenderId ? bookA : null,
          requireActiveRoot: () => vault
        }),
      buildSnapshotForSender: (senderId, root) =>
        senderId === popoutFileSenderId || senderId === popoutBoardSenderId
          ? buildScopedWorkspaceSnapshot(root, bookA)
          : buildScopedWorkspaceSnapshot(root, null),
      recordSelfWrite: vi.fn(),
      broadcastExcept: vi.fn(),
      openPopoutWindow: vi.fn(() => 10)
    });

    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    registerSettingsIpcHandlers({
      settingsStore,
      providerManager: {
        listProfiles: () => [],
        saveProfile: vi.fn(() => []),
        resolveConnection: () => ({ hasApiKey: false, preset: {} }),
        testConnection: vi.fn()
      } as never,
      apiConnectionManager: {
        listConnections: () => [],
        saveConnection: vi.fn(() => []),
        deleteConnection: vi.fn(() => []),
        fetchModels: vi.fn(),
        testConnection: vi.fn()
      } as never,
      harnessRegistry: {
        detectAll: vi.fn(),
        getActiveConfig: vi.fn(() => ({ activeHarnessId: "builtin-pi", harnesses: [] }))
      } as never,
      cliRegistry: {
        listInstances: () => [],
        probeInstance: vi.fn(),
        saveCustomCli: vi.fn(() => []),
        deleteCustomCli: vi.fn(() => [])
      } as never,
      skillsManager: {
        listSkills: () => [],
        listSkillsWithScope: () => []
      } as never,
      getMainWindow: () => fakeMainWin as never
    });

    const fileRead = registeredIpcHandlers.get("file:read")!;
    const fileWrite = registeredIpcHandlers.get("file:write")!;
    const fileCreate = registeredIpcHandlers.get("file:create")!;
    const fileDelete = registeredIpcHandlers.get("file:delete")!;
    const fileRename = registeredIpcHandlers.get("file:rename")!;
    const openPopout = registeredIpcHandlers.get("window:openPopout")!;
    const saveCustomCli = registeredIpcHandlers.get("settings:saveCustomCli")!;
    const saveApiConn = registeredIpcHandlers.get("settings:saveApiConnection")!;
    const setChannelTarget = registeredIpcHandlers.get("settings:setChannelTarget")!;
    const updateApp = registeredIpcHandlers.get("settings:updateApp")!;

    // Board popout CANNOT read sibling book B or write ANY file; CAN read own book A
    const boardReadSibling = (await fileRead(makeTrustedEvent(popoutBoardSenderId), "作品B/正文/01.md")) as {
      ok: boolean;
      error?: string;
    };
    expect(boardReadSibling.ok).toBe(false);
    expect(boardReadSibling.error).toContain("白板副窗口");

    const boardReadOwn = (await fileRead(makeTrustedEvent(popoutBoardSenderId), "作品A/正文/01.md")) as {
      ok: boolean;
    };
    expect(boardReadOwn.ok).toBe(true);

    const boardWriteOwn = (await fileWrite(makeTrustedEvent(popoutBoardSenderId), {
      relPath: "作品A/正文/01.md",
      content: "tampered"
    })) as { ok: boolean; error?: string };
    expect(boardWriteOwn.ok).toBe(false);
    expect(boardWriteOwn.error).toContain("白板副窗口");

    // Unknown non-main window is rejected fail-closed on file:read / file:write / window:openPopout
    expect(
      ((await fileRead(makeTrustedEvent(unknownSenderId), "作品A/正文/01.md")) as { ok: boolean }).ok
    ).toBe(false);
    expect(
      ((await openPopout(makeTrustedEvent(unknownSenderId), { relPath: "作品A/正文/01.md" })) as {
        ok: boolean;
      }).ok
    ).toBe(false);

    // Popout windows CANNOT openPopout sibling book B, CAN openPopout own book A
    expect(
      ((await openPopout(makeTrustedEvent(popoutFileSenderId), { relPath: "作品B/正文/01.md" })) as {
        ok: boolean;
      }).ok
    ).toBe(false);
    expect(
      ((await openPopout(makeTrustedEvent(popoutBoardSenderId), { relPath: "作品B/正文/01.md" })) as {
        ok: boolean;
      }).ok
    ).toBe(false);
    expect(
      ((await openPopout(makeTrustedEvent(popoutFileSenderId), { relPath: "作品A/正文/02.md" })) as {
        ok: boolean;
      }).ok
    ).toBe(true);

    // Path-spelling parity: leading/trailing spaces must NOT silently trim to match bound file
    expect(
      ((await fileRead(makeTrustedEvent(popoutFileSenderId), " 作品A/正文/01.md ")) as { ok: boolean }).ok
    ).toBe(false);

    // workspace:open & workspace:refresh reject unregistered windows and scope popout snapshots to bound book only
    const wsController = new WorkspaceRuntimeController({
      settingsStore,
      getAllWindows: () => [],
      getMainWindow: () => fakeMainWin as never,
      openPopoutWindow: vi.fn(() => 10),
      getPopoutFileBinding: (id) =>
        id === popoutFileSenderId
          ? { workspaceRoot: vault, relPath: "作品A/正文/01.md", bookRoot: bookA }
          : null,
      getPopoutBoardBinding: (id) =>
        id === popoutBoardSenderId ? { workspaceRoot: vault, bookRoot: bookA } : null,
      getBoundPopoutRoot: (id) =>
        id === popoutFileSenderId || id === popoutBoardSenderId ? vault : null,
      getBoundBookRootForSender: (id) =>
        id === popoutFileSenderId || id === popoutBoardSenderId ? bookA : null
    });
    wsController.registerHandlers();
    const wsOpen = registeredIpcHandlers.get("workspace:open")!;
    const wsRefresh = registeredIpcHandlers.get("workspace:refresh")!;

    // Main window opens full vault
    const mainSnap = (await wsOpen(makeTrustedEvent(mainSenderId), vault)) as {
      ok: boolean;
      data?: { books: Array<{ id: string }>; tree: Array<{ relPath: string }> };
    };
    expect(mainSnap.ok).toBe(true);
    expect(mainSnap.data?.books.map((b) => b.id).sort()).toEqual(["作品A", "作品B"]);

    // Registered popout receives ONLY its bound book A (sibling book B stripped from books & tree)
    const popoutSnap = (await wsRefresh(makeTrustedEvent(popoutBoardSenderId))) as {
      ok: boolean;
      data?: { books: Array<{ id: string }>; tree: Array<{ relPath: string }> };
    };
    expect(popoutSnap.ok).toBe(true);
    expect(popoutSnap.data?.books.map((b) => b.id)).toEqual(["作品A"]);
    expect(popoutSnap.data?.tree.map((n) => n.relPath)).toEqual(["作品A"]);

    // Unregistered non-main window is rejected on workspace:open and workspace:refresh
    expect(((await wsOpen(makeTrustedEvent(unknownSenderId), vault)) as { ok: boolean }).ok).toBe(false);
    expect(((await wsRefresh(makeTrustedEvent(unknownSenderId))) as { ok: boolean }).ok).toBe(false);
    await wsController.dispose();

    // Round-4 P0-1 & P0-2: book:listAllMaterials & timeMachine:get enforce bound book,
    // scoped snapshot hides symlinks pointing into sibling book B, and redirected stored binding is rejected
    const tmService = new BookTimeMachineService({ storageDir: join(dir, "tm") });
    try {
      const snapMeta = tmService.recordSnapshot({
        bookRoot: bookB,
        relPath: "正文/01.md",
        content: "B secret",
        trigger: "save"
      });
      registerEditorIpcHandlers({
        getMainWindow: () => fakeMainWin as never,
        getWorkspaceRootForSender: (id) =>
          id === mainSenderId || id === popoutBoardSenderId || id === popoutFileSenderId ? vault : null,
        getBoundBookRootForSender: (id) =>
          id === popoutBoardSenderId || id === popoutFileSenderId ? bookA : null,
        statsDir: join(dir, "stats")
      });
      registerM5IpcHandlers({
        shelfStore: null,
        timeMachine: tmService,
        getMainWindow: () => fakeMainWin as never,
        getWorkspaceRootForSender: (id) =>
          id === mainSenderId || id === popoutBoardSenderId || id === popoutFileSenderId ? vault : null,
        getBoundBookRootForSender: (id) =>
          id === popoutBoardSenderId || id === popoutFileSenderId ? bookA : null
      });

      const listMaterials = registeredIpcHandlers.get("book:listAllMaterials")!;
      const tmGet = registeredIpcHandlers.get("timeMachine:get")!;

      // Popout bound to bookA CANNOT list bookB materials or fetch bookB timeMachine snapshot
      expect(
        ((await listMaterials(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品B" })) as { ok: boolean }).ok
      ).toBe(false);
      expect(
        ((await tmGet(makeTrustedEvent(popoutBoardSenderId), {
          bookId: "作品B",
          snapshotId: snapMeta!.id
        })) as { ok: boolean }).ok
      ).toBe(false);

      // Popout bound to bookA CAN list bookA materials
      expect(
        ((await listMaterials(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品A" })) as { ok: boolean }).ok
      ).toBe(true);

      // Round-5 P0-1: assistant:*, skills:list, workspace:listTemplates, and board-popout drafts:* reject popouts
      registerAssistantIpcHandlers(
        {
          getState: vi.fn(() => ({})),
          setBookScope: vi.fn(() => ({})),
          send: vi.fn(() => ({}))
        } as never,
        { getMainWindow: () => fakeMainWin as never }
      );
      registerSessionIpcHandlers({
        draftStore: new DraftRecoveryStore({ storageDir: join(dir, "drafts") }),
        sessionStore: new WorkspaceSessionStore({ sessionPath: join(dir, "sessions.json") }),
        getMainWindow: () => fakeMainWin as never,
        getWorkspaceRootForSender: (id) =>
          id === mainSenderId || id === popoutBoardSenderId || id === popoutFileSenderId ? vault : null,
        getPopoutFileBinding: (id) =>
          id === popoutFileSenderId
            ? { workspaceRoot: vault, relPath: "作品A/正文/01.md", bookRoot: bookA }
            : null
      });
      const assistantGetState = registeredIpcHandlers.get("assistant:getState")!;
      const skillsList = registeredIpcHandlers.get("skills:list")!;
      const listTemplates = registeredIpcHandlers.get("workspace:listTemplates")!;
      const draftsList = registeredIpcHandlers.get("drafts:listForWorkspace")!;

      expect(
        ((await assistantGetState(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品B" })) as { ok: boolean }).ok
      ).toBe(false);
      expect(
        ((await skillsList(makeTrustedEvent(popoutBoardSenderId), bookB)) as { ok: boolean }).ok
      ).toBe(false);
      expect(
        ((await listTemplates(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品B" })) as { ok: boolean }).ok
      ).toBe(false);
      expect(
        ((await draftsList(makeTrustedEvent(popoutBoardSenderId))) as { ok: boolean }).ok
      ).toBe(false);

      if (process.platform !== "win32") {
        // Symlink inside bookA pointing to sibling bookB/正文/01.md must NOT appear in bookA's scoped snapshot
        const escapeLink = join(bookA, "正文", "leak-b.md");
        symlinkSync(join(bookB, "正文", "01.md"), escapeLink);
        const scopedSnap = buildScopedWorkspaceSnapshot(vault, bookA);
        const allPaths = JSON.stringify(scopedSnap.tree);
        expect(allPaths).not.toContain("leak-b.md");
        expect(allPaths).not.toContain("作品B");

        // Exact-file popout bound to a symlinked file escaping to bookB is blocked at auth + I/O
        expect(() =>
          resolveAuthorizedFileAccess({
            relPath: "作品A/正文/leak-b.md",
            mode: "read",
            isMainWindow: false,
            popoutBinding: { workspaceRoot: vault, relPath: "作品A/正文/leak-b.md", bookRoot: bookA },
            requireActiveRoot: () => vault
          })
        ).toThrow();

        // Redirecting stored bookA directory to a symlink pointing at bookB MUST be rejected (no silent drift!)
        const bookABackup = join(dir, "bookA-moved");
        renameSync(bookA, bookABackup);
        symlinkSync(bookB, bookA);
        try {
          expect(
            ((await listMaterials(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品B" })) as { ok: boolean }).ok
          ).toBe(false);
          expect(
            ((await listMaterials(makeTrustedEvent(popoutBoardSenderId), { bookId: "作品A" })) as { ok: boolean }).ok
          ).toBe(false);
        } finally {
          rmSync(bookA, { force: true });
          renameSync(bookABackup, bookA);
        }

        // Round-5 P0-2: ancestor symlink redirect while bookA remains a regular dir MUST be rejected
        const evilVault = join(dir, "vault-evil");
        mkdirSync(join(evilVault, "作品A", "正文"), { recursive: true });
        const vaultBackup = join(dir, "vault-backup");
        renameSync(vault, vaultBackup);
        symlinkSync(evilVault, vault);
        try {
          expect(() => assertStoredDirUnredirected(bookA, "作品根目录")).toThrow(/偏移|符号链接/);
          const scopedAfterAncestorRedirect = buildScopedWorkspaceSnapshot(vault, bookA);
          expect(scopedAfterAncestorRedirect.books).toHaveLength(0);
          expect(scopedAfterAncestorRedirect.tree).toHaveLength(0);
        } finally {
          rmSync(vault, { force: true });
          renameSync(vaultBackup, vault);
        }

        // Round-5 P0-2: remapPopoutBoardBinding MUST NOT rebind onto a symlink destination
        const wm = new MainWindowManager({
          getActiveWorkspaceRoot: () => vault,
          onAllApprovedForQuit: () => {}
        });
        wm.popoutBoardBindings.set(777, { workspaceRoot: vault, bookRoot: bookA });
        const symlinkDest = join(vault, "作品A-链接");
        symlinkSync(bookB, symlinkDest);
        try {
          wm.remapPopoutBoardBinding(bookA, symlinkDest, "作品A-链接");
          expect(wm.popoutBoardBindings.get(777)?.bookRoot).toBe(bookA);
        } finally {
          rmSync(symlinkDest, { force: true });
        }

        // Round-6 P0-2: remapPopoutFileBindings MUST NOT adopt a redirected workspace
        const evilWs = join(dir, "evil-ws-remap");
        mkdirSync(join(evilWs, "作品A", "正文"), { recursive: true });
        writeFileSync(join(evilWs, "作品A", "正文", "01-new.md"), "evil", "utf8");
        const staleAliasWs = join(dir, "stale-alias-ws");
        symlinkSync(evilWs, staleAliasWs);
        try {
          wm.popoutFileBindings.set(778, {
            workspaceRoot: staleAliasWs,
            relPath: "作品A/正文/01.md",
            bookRoot: join(staleAliasWs, "作品A")
          });
          wm.remapPopoutFileBindings(evilWs, [{ from: "作品A/正文/01.md", to: "作品A/正文/01-new.md" }]);
          expect(wm.popoutFileBindings.get(778)?.workspaceRoot).toBe(staleAliasWs);
          expect(wm.popoutFileBindings.get(778)?.relPath).toBe("作品A/正文/01.md");
        } finally {
          rmSync(staleAliasWs, { force: true });
        }

        // Round-7 P0-2: remapPopoutFileBindings MUST NOT widen a child-book binding to the vault root
        // even if a vault suddenly gains a top-level 正文/ folder (single-book reclassification)
        const vaultTopManuscript = join(vault, "正文");
        mkdirSync(vaultTopManuscript, { recursive: true });
        try {
          wm.popoutFileBindings.set(779, {
            workspaceRoot: vault,
            relPath: "作品A/正文/02.md",
            bookRoot: bookA
          });
          wm.remapPopoutFileBindings(vault, [{ from: "作品A/正文/02.md", to: "作品A/正文/02-moved.md" }]);
          expect(wm.popoutFileBindings.get(779)?.bookRoot).toBe(bookA);
          expect(wm.popoutFileBindings.get(779)?.relPath).toBe("作品A/正文/02-moved.md");
        } finally {
          rmSync(vaultTopManuscript, { recursive: true, force: true });
        }
      }

      // Round-6 P0-1: expansion requestId normalization, cross-window collision rejection, and scoped workspace:changed / board rename delivery
      let releaseEngine!: () => void;
      const engineStarted = new Promise<void>((resolveStarted) => {
        registerExpansionEngine(async (req, signal, onChunk) => {
          onChunk?.({ requestId: req.requestId, chunk: "gen", accumulated: "gen" });
          resolveStarted();
          await new Promise<void>((resolveWait) => {
            releaseEngine = resolveWait;
            signal.addEventListener("abort", () => resolveWait(), { once: true });
          });
          return { requestId: req.requestId, text: "gen", usedMaterials: [] };
        });
      });
      const expandGen = registeredIpcHandlers.get("expansion:generate")!;
      const expandCancel = registeredIpcHandlers.get("expansion:cancel")!;
      const mainChunks: unknown[] = [];
      const mainExpandPromise = expandGen(
        makeTrustedEvent(mainSenderId, (ch, p) => {
          if (ch === "expansion:chunk") mainChunks.push(p);
        }),
        {
          requestId: "  req-shared  ",
          prompt: "p",
          before: "",
          after: "",
          materials: []
        }
      );
      await engineStarted;
      expect(mainChunks).toHaveLength(1);
      // Popout attempting cross-window collision with trimmed same ID or cancelling with padded ID is rejected
      const collideRes = (await expandGen(makeTrustedEvent(popoutFileSenderId), {
        requestId: "req-shared",
        prompt: "p",
        before: "",
        after: "",
        materials: []
      })) as { ok: boolean };
      expect(collideRes.ok).toBe(false);
      const crossCancelRes = (await expandCancel(makeTrustedEvent(popoutFileSenderId), " req-shared ")) as {
        ok: boolean;
      };
      expect(crossCancelRes.ok).toBe(false);
      releaseEngine();
      const mainExpandRes = (await mainExpandPromise) as { ok: boolean };
      expect(mainExpandRes.ok).toBe(true);

      // workspace:changed delivery is scoped per window (board popout bound to bookA never sees bookB changes)
      const boardReceived: unknown[] = [];
      const mainReceived: unknown[] = [];
      const mockMainForBc = {
        isDestroyed: () => false,
        webContents: { id: mainSenderId, send: (_c: string, p: unknown) => mainReceived.push(p) }
      };
      const mockBoardForBc = {
        isDestroyed: () => false,
        webContents: { id: popoutBoardSenderId, send: (_c: string, p: unknown) => boardReceived.push(p) }
      };
      broadcastWorkspaceChangedToWindows({
        windows: [mockMainForBc as never, mockBoardForBc as never],
        events: [
          { type: "change", relPath: "作品B/正文/01.md", workspaceRoot: vault },
          { type: "change", relPath: "作品B/.novel-studio/cards.json", workspaceRoot: vault },
          { type: "change", relPath: "作品A/.git/config", workspaceRoot: vault },
          { type: "change", relPath: "作品A/.novel-studio/cards.json", workspaceRoot: vault },
          { type: "change", relPath: "作品A/正文/02.md", workspaceRoot: vault }
        ],
        isMainSender: (id) => id === mainSenderId,
        activeRoot: vault,
        getPopoutBoardBinding: (id) =>
          id === popoutBoardSenderId ? { workspaceRoot: vault, bookRoot: bookA } : null
      });
      expect(mainReceived).toHaveLength(1);
      expect(boardReceived).toHaveLength(1);
      expect((boardReceived[0] as Array<{ relPath: string }>).map((e) => e.relPath)).toEqual([
        "作品A/.novel-studio/cards.json",
        "作品A/正文/02.md"
      ]);

      // Board popout receives exact top-level book rename pair { from: "旧书名", to: "作品A" }
      const renameEvents: unknown[] = [];
      mockWindowsBySenderId.set(popoutBoardSenderId, {
        isDestroyed: () => false,
        webContents: {
          id: popoutBoardSenderId,
          send: (_c: string, p: unknown) => renameEvents.push(p)
        } as never
      });
      broadcastEntriesRenamedToWindows({
        workspaceRoot: vault,
        pairs: [{ from: "旧书名", to: "作品A" }],
        isMainWindowSender: (id) => id === mainSenderId,
        getActiveWorkspaceRoot: () => vault,
        popoutFileBindings: new Map(),
        popoutBoardBindings: new Map([[popoutBoardSenderId, { workspaceRoot: vault, bookRoot: bookA }]])
      });
      expect(renameEvents).toHaveLength(1);

      // File popout drafts:listForWorkspace uses O(1) hashed lookup — never reads or prunes sibling drafts!
      const isolatedDraftStore = new DraftRecoveryStore({ storageDir: join(dir, "drafts-iso") });
      isolatedDraftStore.saveDraft({
        workspaceRoot: vault,
        relPath: "作品B/正文/01.md",
        content: "B1"
      });
      isolatedDraftStore.saveDraft({
        workspaceRoot: vault,
        relPath: "作品A/正文/02.md",
        content: "unsaved A2"
      });
      const readSpy = vi.spyOn(
        isolatedDraftStore as unknown as { readEntrySafe: (p: string) => unknown },
        "readEntrySafe"
      );
      const scopedDrafts = isolatedDraftStore.listForWorkspace(vault, {
        pruneMatchingDisk: true,
        onlyRelPath: "作品A/正文/02.md"
      });
      expect(readSpy).toHaveBeenCalledTimes(1);
      readSpy.mockRestore();
      expect(scopedDrafts.map((d) => d.relPath)).toEqual(["作品A/正文/02.md"]);
      // Sibling draft B1 must still exist untouched on disk (not pruned by bookA popout!)
      expect(
        isolatedDraftStore.listForWorkspace(vault, { pruneMatchingDisk: false }).some((d) => d.relPath === "作品B/正文/01.md")
      ).toBe(true);
      // Round-8 P0: window:openPopout must pass authorizedBookRoot into MainWindowManager.openPopoutWindow,
      // never widen a child-book popout after single-book reclassification, and never reuse a broader-scoped window
      const topManuscriptDir = join(vault, "正文");
      mkdirSync(topManuscriptDir, { recursive: true });
      const createdBefore = createdMockWindows.length;
      try {
        const realWm = new MainWindowManager({
          getActiveWorkspaceRoot: () => vault,
          onAllApprovedForQuit: () => {}
        });
        const realMainWin = {
          isDestroyed: () => false,
          webContents: { id: mainSenderId, send: vi.fn() }
        };
        realWm.mainWindow = realMainWin as never;
        realWm.popoutFileBindings.set(popoutFileSenderId, {
          workspaceRoot: vault,
          relPath: "作品A/正文/01.md",
          bookRoot: bookA
        });
        realWm.popoutBoardBindings.set(popoutBoardSenderId, {
          workspaceRoot: vault,
          bookRoot: bookA
        });
        const realWsCtrl = new WorkspaceRuntimeController({
          settingsStore,
          getAllWindows: () => [realMainWin as never],
          getMainWindow: () => realMainWin as never,
          openPopoutWindow: realWm.openPopoutWindow,
          getPopoutFileBinding: (sid) => realWm.popoutFileBindings.get(sid) ?? null,
          getPopoutBoardBinding: (sid) => realWm.popoutBoardBindings.get(sid) ?? null,
          getBoundPopoutRoot: realWm.getBoundPopoutRoot,
          getBoundBookRootForSender: realWm.getBoundBookRootForSender
        });
        realWsCtrl.registerHandlers();
        const openMain = registeredIpcHandlers.get("workspace:open")!;
        await openMain(makeTrustedEvent(mainSenderId), vault);
        const openPopoutReal = registeredIpcHandlers.get("window:openPopout")!;

        // 1. File popout bound to bookA opens 作品A/正文/02.md after top-level 正文/ exists -> binding stays strictly bookA (NOT vault!)
        const openedFromFilePopout = (await openPopoutReal(makeTrustedEvent(popoutFileSenderId), {
          relPath: "作品A/正文/02.md"
        })) as { ok: boolean; data?: { windowId: number } };
        expect(openedFromFilePopout.ok).toBe(true);
        const winA2 = createdMockWindows.find((w) => w.id === openedFromFilePopout.data?.windowId);
        expect(winA2).toBeDefined();
        expect(realWm.popoutFileBindings.get(winA2!.webContents.id)?.bookRoot).toBe(bookA);
        expect(realWm.getBoundBookRootForSender(winA2!.webContents.id)).toBe(bookA);

        // 2. Board popout bound to bookA opening the same file reuses the bookA-scoped window
        const reusedFromBoardPopout = (await openPopoutReal(makeTrustedEvent(popoutBoardSenderId), {
          relPath: "作品A/正文/02.md"
        })) as { ok: boolean; data?: { windowId: number } };
        expect(reusedFromBoardPopout.ok).toBe(true);
        expect(reusedFromBoardPopout.data?.windowId).toBe(openedFromFilePopout.data?.windowId);

        // 3. Main window opens 作品A/正文/01.md under single-book reclassification (broader bookRoot = vault);
        //    bookA popout MUST NOT reuse that broader window and instead gets a strictly bookA-bound window!
        const openedByMain = (await openPopoutReal(makeTrustedEvent(mainSenderId), {
          relPath: "作品A/正文/01.md"
        })) as { ok: boolean; data?: { windowId: number } };
        expect(openedByMain.ok).toBe(true);
        const winMainA1 = createdMockWindows.find((w) => w.id === openedByMain.data?.windowId);
        expect(realWm.popoutFileBindings.get(winMainA1!.webContents.id)?.bookRoot).toBe(vault);

        const openedByScopedPopout = (await openPopoutReal(makeTrustedEvent(popoutBoardSenderId), {
          relPath: "作品A/正文/01.md"
        })) as { ok: boolean; data?: { windowId: number } };
        expect(openedByScopedPopout.ok).toBe(true);
        expect(openedByScopedPopout.data?.windowId).not.toBe(openedByMain.data?.windowId);
        const winScopedA1 = createdMockWindows.find((w) => w.id === openedByScopedPopout.data?.windowId);
        expect(realWm.popoutFileBindings.get(winScopedA1!.webContents.id)?.bookRoot).toBe(bookA);

        // Second call from bookA popout reuses its own bookA-bound window
        const reusedScopedA1 = (await openPopoutReal(makeTrustedEvent(popoutFileSenderId), {
          relPath: "作品A/正文/01.md"
        })) as { ok: boolean; data?: { windowId: number } };
        expect(reusedScopedA1.ok).toBe(true);
        expect(reusedScopedA1.data?.windowId).toBe(openedByScopedPopout.data?.windowId);

        // 4. Direct openPopoutWindow with out-of-scope authorizedBookRoot fails closed
        expect(() => realWm.openPopoutWindow(vault, "作品B/正文/01.md", "01", bookA)).toThrow(
          /超出授权作品边界/
        );
        await realWsCtrl.dispose();
      } finally {
        for (const w of createdMockWindows.slice(createdBefore)) {
          w.emitClosed();
        }
        rmSync(topManuscriptDir, { recursive: true, force: true });
      }
    } finally {
      tmService.closeAll();
    }

    // Popout cannot create or delete files (must fail with main-window guard)
    const createRes = (await fileCreate(makeTrustedEvent(popoutFileSenderId), {
      relPath: "作品A/正文/03.md"
    })) as { ok: boolean; error?: string };
    expect(createRes.ok).toBe(false);
    expect(createRes.error).toContain("主窗口");

    const deleteRes = (await fileDelete(makeTrustedEvent(popoutFileSenderId), {
      relPath: "作品A/正文/02.md"
    })) as { ok: boolean; error?: string };
    expect(deleteRes.ok).toBe(false);
    expect(deleteRes.error).toContain("主窗口");

    // Popout file window cannot rename a different file; board popout cannot rename any file
    const wrongFileRename = (await fileRename(makeTrustedEvent(popoutFileSenderId), {
      relPath: "作品A/正文/02.md",
      newName: "hacked.md"
    })) as { ok: boolean; error?: string };
    expect(wrongFileRename.ok).toBe(false);
    expect(wrongFileRename.error).toContain("绑定");

    const boardRename = (await fileRename(makeTrustedEvent(popoutBoardSenderId), {
      relPath: "作品A/正文/01.md",
      newName: "hacked.md"
    })) as { ok: boolean; error?: string };
    expect(boardRename.ok).toBe(false);
    expect(boardRename.error).toContain("白板副窗口");

    // Popout file window CAN rename its own bound file, AND its returned snapshot is book-scoped (no sibling book B)
    const ownFileRename = (await fileRename(makeTrustedEvent(popoutFileSenderId), {
      relPath: "作品A/正文/01.md",
      newName: "01-renamed.md"
    })) as { ok: boolean; data?: { snapshot: { books: Array<{ id: string }>; tree: Array<{ relPath: string }> } } };
    expect(ownFileRename.ok).toBe(true);
    expect(ownFileRename.data?.snapshot.books.map((b) => b.id)).toEqual(["作品A"]);
    expect(ownFileRename.data?.snapshot.tree.map((n) => n.relPath)).toEqual(["作品A"]);

    // Popout cannot mutate global CLI / API credentials / channel targets / privileged settings
    const cliRes = (await saveCustomCli(makeTrustedEvent(popoutFileSenderId), {
      id: "x",
      name: "x",
      executable: "/bin/sh"
    })) as { ok: boolean; error?: string };
    expect(cliRes.ok).toBe(false);
    expect(cliRes.error).toContain("主窗口");

    const apiRes = (await saveApiConn(makeTrustedEvent(popoutFileSenderId), {
      name: "x",
      protocol: "openai",
      baseUrl: "https://a.com"
    })) as { ok: boolean; error?: string };
    expect(apiRes.ok).toBe(false);
    expect(apiRes.error).toContain("主窗口");

    const targetRes = (await setChannelTarget(makeTrustedEvent(popoutFileSenderId), {
      slot: "assistant",
      target: { kind: "builtin-pi", providerId: "openai", modelId: "" }
    })) as { ok: boolean; error?: string };
    expect(targetRes.ok).toBe(false);
    expect(targetRes.error).toContain("主窗口");

    const harnessUpdateRes = (await updateApp(makeTrustedEvent(popoutFileSenderId), {
      activeHarnessId: "claude-code"
    })) as { ok: boolean; error?: string };
    expect(harnessUpdateRes.ok).toBe(false);
    expect(harnessUpdateRes.error).toContain("主窗口");

    // Main window CAN perform privileged settings updates
    expect(
      ((await updateApp(makeTrustedEvent(mainSenderId), { activeHarnessId: "builtin-pi" })) as {
        ok: boolean;
      }).ok
    ).toBe(true);
  });

  it("P1-1: legacy .canvas import continues across >50 files and re-imports after in-place repair", () => {
    const bookRoot = makeTempDir("ns-p11-canvas-");
    const canvasDir = join(bookRoot, "白板");
    mkdirSync(canvasDir, { recursive: true });
    mkdirSync(join(bookRoot, "正文"), { recursive: true });

    // Create 52 valid .canvas files (> MAX_CANVAS_FILES_PER_IMPORT = 50)
    for (let i = 1; i <= 52; i++) {
      const name = `board-${String(i).padStart(3, "0")}.canvas`;
      writeFileSync(
        join(canvasDir, name),
        JSON.stringify({
          nodes: [{ id: `n-${i}`, type: "text", text: `节点 ${i}`, x: 10, y: 20, width: 200, height: 120 }],
          edges: []
        }),
        "utf8"
      );
    }

    const firstBoard = readVaultBoard(bookRoot);
    const firstImported = firstBoard.pages.filter((p) => p.id.startsWith("canvas-import:"));
    expect(firstImported).toHaveLength(50);

    // Second read must NOT be blocked by a premature cache entry; it must import the remaining 2 files
    const secondBoard = readVaultBoard(bookRoot);
    const secondImported = secondBoard.pages.filter((p) => p.id.startsWith("canvas-import:"));
    expect(secondImported).toHaveLength(52);

    // Now test in-place edit of a previously corrupt .canvas file (directory mtime unchanged!)
    const bookRoot2 = makeTempDir("ns-p11-inplace-");
    const canvasDir2 = join(bookRoot2, "白板");
    mkdirSync(canvasDir2, { recursive: true });
    const badPath = join(canvasDir2, "repaired.canvas");
    writeFileSync(badPath, "{invalid-json", "utf8");

    const beforeRepair = readVaultBoard(bookRoot2);
    expect(beforeRepair.pages.some((p) => p.id === "canvas-import:repaired.canvas")).toBe(false);

    // Edit file content in place (does not change directory mtime on Linux)
    writeFileSync(
      badPath,
      JSON.stringify({
        nodes: [{ id: "fixed-1", type: "text", text: "修复后的画布", x: 0, y: 0, width: 200, height: 120 }],
        edges: []
      }),
      "utf8"
    );
    const bumped = new Date(Date.now() + 2000);
    utimesSync(badPath, bumped, bumped);

    const afterRepair = readVaultBoard(bookRoot2);
    expect(afterRepair.pages.some((p) => p.id === "canvas-import:repaired.canvas")).toBe(true);

    // Whitespace-only stem .canvas must not poison valid sibling .canvas files in the same batch
    const bookRoot3 = makeTempDir("ns-p11-whitespace-");
    const canvasDir3 = join(bookRoot3, "白板");
    mkdirSync(canvasDir3, { recursive: true });
    writeFileSync(
      join(canvasDir3, "   .canvas"),
      JSON.stringify({
        nodes: [{ id: "ws-1", type: "text", text: "空白文件名", x: 0, y: 0, width: 200, height: 120 }],
        edges: []
      }),
      "utf8"
    );
    writeFileSync(
      join(canvasDir3, "sibling.canvas"),
      JSON.stringify({
        nodes: [{ id: "ok-1", type: "text", text: "正常兄弟画布", x: 0, y: 0, width: 200, height: 120 }],
        edges: []
      }),
      "utf8"
    );
    const board3 = readVaultBoard(bookRoot3);
    expect(board3.pages.some((p) => p.id === "canvas-import:sibling.canvas")).toBe(true);
    expect(board3.pages.some((p) => p.id === "canvas-import:   .canvas")).toBe(true);
  });

  it("P1-2: buildHttpApiBody handles literal $&, literal {{query}}, and escaped trailing backslashes in one pass", () => {
    const connector: KbConnectorConfig = {
      id: "conn-1",
      name: "HTTP Test",
      kind: "http-api",
      enabledByDefault: true,
      bookScopes: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      endpointUrl: "http://127.0.0.1:8080/search",
      method: "POST",
      bodyTemplateJson:
        '{"path\\\\": {{query}}, "quoted": "prefix {{query}} suffix", "exact": "{{query}}"}'
    };

    const trickyQuery = 'price "$&" and {{query}} \\ end';
    const rendered = buildHttpApiBody(connector, trickyQuery);
    const parsed = JSON.parse(rendered) as Record<string, string>;
    expect(parsed["path\\"]).toBe(trickyQuery);
    expect(parsed.quoted).toBe(`prefix ${trickyQuery} suffix`);
    expect(parsed.exact).toBe(trickyQuery);

    // Invalid template must throw instead of emitting broken JSON
    expect(() =>
      buildHttpApiBody({ ...connector, bodyTemplateJson: '{"broken": {{query}}' }, "hello")
    ).toThrow(/JSON/);
  });

  it("P1-3: executeClaudeStream does not duplicate snapshot-only or delta+snapshot thinking", async () => {
    const runMockClaude = async (lines: object[]) => {
      const thoughtDeltas: string[] = [];
      const textDeltas: string[] = [];
      const script = `for (const line of ${JSON.stringify(lines.map((l) => JSON.stringify(l)))}) { console.log(line); }`;
      const result = await executeClaudeStream({
        command: process.execPath,
        args: ["-e", script],
        cwd: process.cwd(),
        env: process.env,
        prompt: "hi",
        signal: new AbortController().signal,
        timeoutMs: 10_000,
        onDelta: (d) => textDeltas.push(d),
        onThought: (t) => thoughtDeltas.push(t)
      });
      return { result, thoughtText: thoughtDeltas.join(""), textOut: textDeltas.join("") };
    };

    // Case 1: snapshot-only growing frames
    const snapOnly = await runMockClaude([
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "Step 1" }] } },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Step 1. Step 2" },
            { type: "text", text: "Answer" }
          ]
        }
      }
    ]);
    expect(snapOnly.thoughtText).toBe("Step 1. Step 2");
    expect(snapOnly.result.thought).toBe("Step 1. Step 2");
    expect(snapOnly.result.text).toBe("Answer");

    // Case 2: delta + trailing snapshot (no duplicate)
    const deltaPlusSnap = await runMockClaude([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Delta " } },
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "thought" } },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Delta thought" },
            { type: "text", text: "Done" }
          ]
        }
      }
    ]);
    expect(deltaPlusSnap.thoughtText).toBe("Delta thought");
    expect(deltaPlusSnap.result.thought).toBe("Delta thought");

    // Case 3: multi-turn distinct snapshot thinking blocks across tool use (including shared prefix + distinct message IDs)
    const multiTurnSharedPrefix = await runMockClaude([
      {
        type: "assistant",
        message: { id: "msg_1", content: [{ type: "thinking", thinking: "Check file" }] }
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: false }] }
      },
      {
        type: "assistant",
        message: {
          id: "msg_2",
          content: [
            { type: "thinking", thinking: "Check file and verify" },
            { type: "text", text: "Final" }
          ]
        }
      }
    ]);
    expect(multiTurnSharedPrefix.thoughtText).toBe("Check file\n\nCheck file and verify");
    expect(multiTurnSharedPrefix.result.thought).toBe("Check file\n\nCheck file and verify");

    // Case 4: turn 1 uses thinking_delta, turn 2 sends snapshot-only thinking (must NOT be dropped)
    const mixedDeltaThenSnapshot = await runMockClaude([
      { type: "stream_event", event: { type: "message_start", message: { id: "msg_a" } } },
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Turn 1 delta" } },
      {
        type: "assistant",
        message: { id: "msg_a", content: [{ type: "thinking", thinking: "Turn 1 delta" }] }
      },
      { type: "stream_event", event: { type: "message_stop" } },
      {
        type: "assistant",
        message: {
          id: "msg_b",
          content: [
            { type: "thinking", thinking: "Turn 2 snapshot" },
            { type: "text", text: "Complete" }
          ]
        }
      }
    ]);
    expect(mixedDeltaThenSnapshot.thoughtText).toBe("Turn 1 delta\n\nTurn 2 snapshot");
    expect(mixedDeltaThenSnapshot.result.thought).toBe("Turn 1 delta\n\nTurn 2 snapshot");

    // Case 5: partial same-ID delta followed by complete snapshot with unstreamed suffix
    const partialDeltaThenCompleteSnap = await runMockClaude([
      { type: "stream_event", event: { type: "message_start", message: { id: "msg_p" } } },
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Part 1" } },
      {
        type: "assistant",
        message: {
          id: "msg_p",
          content: [
            { type: "thinking", thinking: "Part 1 + Part 2" },
            { type: "text", text: "OK" }
          ]
        }
      }
    ]);
    expect(partialDeltaThenCompleteSnap.thoughtText).toBe("Part 1 + Part 2");
    expect(partialDeltaThenCompleteSnap.result.thought).toBe("Part 1 + Part 2");

    // Case 6: anonymous delta -> message_stop -> anonymous trailing snapshot (no duplicate, suffix preserved)
    const anonPostStopExact = await runMockClaude([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Anon thought" } },
      { type: "message_stop" },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Anon thought" },
            { type: "text", text: "Done" }
          ]
        }
      }
    ]);
    expect(anonPostStopExact.thoughtText).toBe("Anon thought");
    expect(anonPostStopExact.result.thought).toBe("Anon thought");

    const anonPostStopSuffix = await runMockClaude([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Anon" } },
      { type: "message_stop" },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Anon tail" },
            { type: "text", text: "Done" }
          ]
        }
      }
    ]);
    expect(anonPostStopSuffix.thoughtText).toBe("Anon tail");
    expect(anonPostStopSuffix.result.thought).toBe("Anon tail");

    // Case 7: anonymous post-stop exact/stale snapshot followed by complete snapshot (no duplicate!)
    const anonMultiPostStop = await runMockClaude([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Alpha" } },
      { type: "message_stop" },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "Alpha" }] } },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "Alpha + Beta" },
            { type: "text", text: "Done" }
          ]
        }
      }
    ]);
    expect(anonMultiPostStop.thoughtText).toBe("Alpha + Beta");
    expect(anonMultiPostStop.result.thought).toBe("Alpha + Beta");

    // Case 8: two consecutive late updates to msg_1 after msg_2 stay contiguous and preserve word-boundary whitespace
    const outOfOrderContiguousLate = await runMockClaude([
      { type: "stream_event", event: { type: "message_start", message: { id: "msg_1" } } },
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "First" } },
      { type: "stream_event", event: { type: "message_stop" } },
      {
        type: "assistant",
        message: { id: "msg_2", content: [{ type: "thinking", thinking: "Second" }] }
      },
      {
        type: "assistant",
        message: { id: "msg_1", content: [{ type: "thinking", thinking: "First late " }] }
      },
      {
        type: "assistant",
        message: {
          id: "msg_1",
          content: [
            { type: "thinking", thinking: "First late detail" },
            { type: "text", text: "Result" }
          ]
        }
      }
    ]);
    expect(outOfOrderContiguousLate.thoughtText).toBe("First\n\nSecond\n\nlate detail");
    expect(outOfOrderContiguousLate.result.thought).toBe(outOfOrderContiguousLate.thoughtText);

    // Case 9: text-only frame with explicit message.id closes the anonymous post-stop reconciliation window
    const explicitIdTextClosesAnonWindow = await runMockClaude([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Anon1" } },
      { type: "message_stop" },
      { type: "assistant", message: { id: "msg_text_only", content: [{ type: "text", text: "Hi" }] } },
      {
        type: "assistant",
        message: { content: [{ type: "thinking", thinking: "Anon1 next turn" }] }
      }
    ]);
    expect(explicitIdTextClosesAnonWindow.thoughtText).toBe("Anon1\n\nAnon1 next turn");
    expect(explicitIdTextClosesAnonWindow.result.thought).toBe("Anon1\n\nAnon1 next turn");
  });

  it("P1-4: mapFirstMatchesAcrossChanges shifts untouched matches and drops equal-length & interior edits", () => {
    const doc = "第一章：林风走出青云宗。";
    const entity = {
      term: "林风",
      relPath: "人物/林风.md",
      bookRelPath: "人物/林风.md",
      kind: "character" as const,
      title: "林风",
      aliases: [],
      summary: ""
    };
    const entity2 = {
      term: "青云宗",
      relPath: "设定/青云宗.md",
      bookRelPath: "设定/青云宗.md",
      kind: "setting" as const,
      title: "青云宗",
      aliases: [],
      summary: ""
    };
    const matches = [
      { from: 4, to: 6, entity },
      { from: 8, to: 11, entity: entity2 }
    ];

    // Insert 3 chars before both matches -> both shift by +3 without invalidation
    const insertPrefix = ChangeSet.of([{ from: 0, insert: "卷一·" }], doc.length);
    const shifted = mapFirstMatchesAcrossChanges(matches, insertPrefix);
    expect(shifted.invalidated).toBe(false);
    expect(shifted.matches).toHaveLength(2);
    expect(shifted.matches[0]).toMatchObject({ from: 7, to: 9 });
    expect(shifted.matches[1]).toMatchObject({ from: 11, to: 14 });

    // Equal-length replacement inside first match ("林风" -> "陈风") -> drops first match immediately!
    const equalLenEdit = ChangeSet.of([{ from: 4, to: 5, insert: "陈" }], doc.length);
    const afterEqualEdit = mapFirstMatchesAcrossChanges(matches, equalLenEdit);
    expect(afterEqualEdit.invalidated).toBe(true);
    expect(afterEqualEdit.matches).toHaveLength(1);
    expect(afterEqualEdit.matches[0]).toMatchObject({ from: 8, to: 11, entity: entity2 });

    // Edit interior of first match -> first match dropped, second shifted cleanly
    const breakFirst = ChangeSet.of([{ from: 5, insert: "某" }], doc.length);
    const afterBreak = mapFirstMatchesAcrossChanges(matches, breakFirst);
    expect(afterBreak.invalidated).toBe(true);
    expect(afterBreak.matches).toHaveLength(1);
    expect(afterBreak.matches[0]).toMatchObject({ from: 9, to: 12, entity: entity2 });
  });

  it("P2-1: assistant-store syncBookScope clears loading:true when superseding loadScope", async () => {
    let resolveLoad!: (value: { ok: true; data: AssistantRuntimeState }) => void;
    const baseRuntime = {
      bookKey: "/tmp/book-a",
      bookId: "book-a",
      bookRoot: "/tmp/book-a",
      bookTitle: "A",
      busy: false,
      activity: "",
      partial: "",
      partialThought: "",
      liveToolSteps: [],
      liveFileChanges: [],
      permissions: [],
      threads: [],
      activeThreadId: "thread-1"
    } as unknown as AssistantRuntimeState;

    (globalThis as { window?: unknown }).window = {
      novelApi: {
        platform: "linux",
        assistant: {
          getState: () =>
            new Promise((resolveFn) => {
              resolveLoad = resolveFn;
            }),
          setBookScope: async () => ({ ok: false, error: "scope sync failed" })
        }
      }
    };

    useAssistantStore.setState({ runtime: null, loading: false, errorMessage: null, pendingScope: null });
    const loadPromise = useAssistantStore.getState().loadScope({ bookId: "book-a", bookRoot: "/tmp/book-a" });
    expect(useAssistantStore.getState().loading).toBe(true);

    await useAssistantStore.getState().syncBookScope({ bookId: "book-b", bookRoot: "/tmp/book-b" });
    expect(useAssistantStore.getState().loading).toBe(false);

    // Resolving the stale loadScope must stay ignored
    resolveLoad({ ok: true, data: baseRuntime });
    await loadPromise;
    expect(useAssistantStore.getState().loading).toBe(false);
  });

  it("P2-2 & P2-3: dockview.css is lazy-loaded in DockviewWorkspace and bookshelf/dockview cycles are broken", () => {
    const mainTsx = readFileSync(resolve("src/renderer/main.tsx"), "utf8");
    const dockviewWs = readFileSync(resolve("src/renderer/layout/DockviewWorkspace.tsx"), "utf8");
    const dockviewBridge = readFileSync(resolve("src/renderer/layout/dockview-bridge.ts"), "utf8");
    const deleteGuard = readFileSync(resolve("src/main/workspace/bookshelf-delete-guard.ts"), "utf8");

    expect(mainTsx).not.toContain("dockview/dist/styles/dockview.css");
    expect(dockviewWs).toContain('import "dockview/dist/styles/dockview.css"');
    expect(dockviewBridge).not.toContain("workspace-store");
    expect(deleteGuard).not.toContain("./bookshelf-catalog");
  });
});
