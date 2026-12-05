import { BrowserWindow, dialog, ipcMain } from "electron";
import { lstatSync } from "node:fs";
import { extname, resolve } from "node:path";
import type {
  BookExportPreviewResult,
  BookExportRequest,
  BookExportResult,
  BookExportTitleMode,
  BookVolumeChoice,
  IpcResult,
  ReferenceImportDialogResult,
  ReferencePickExternalDbResult,
  ReferenceReadRangeResult,
  ReferenceSearchResult,
  ReferenceShelfOverview,
  ReferenceSourceKind,
  ReferenceWorkInfo,
  TimeMachineRestoreResult,
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger
} from "../../shared/types";
import { exportBook, listExportVolumes, previewBookExport } from "../book/book-exporter";
import { SandboxError } from "../book/book-sandbox-fs";
import { BookTimeMachineService } from "../book/time-machine";
import { ReferenceShelfStore } from "../reference/shelf-store";
import { resolveAuthorizedScopedBook, wrapIpc } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

const ALLOWED_REFERENCE_EXTS = new Set([".txt", ".epub", ".md"]);
const MAX_REFERENCE_IMPORT_BYTES = 64 * 1024 * 1024;
const VALID_TITLE_MODES = new Set<BookExportTitleMode>([
  "smart_dedupe",
  "filename_strip_h1",
  "body_only"
]);

function normalizeExportTitleMode(raw: unknown): BookExportTitleMode {
  if (typeof raw === "string" && VALID_TITLE_MODES.has(raw as BookExportTitleMode)) {
    return raw as BookExportTitleMode;
  }
  return "smart_dedupe";
}

function normalizeVolumeNames(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new SandboxError("INVALID_ARGUMENT", "volumeNames 必须是字符串数组");
  }
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export interface M5IpcDeps {
  shelfStore: ReferenceShelfStore | null;
  timeMachine: BookTimeMachineService | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  getMainWindow: () => BrowserWindow | null;
}

export function registerM5IpcHandlers(deps: M5IpcDeps): void {
  const requireShelfStore = (): ReferenceShelfStore => {
    if (!deps.shelfStore) {
      throw new SandboxError(
        "SERVICE_UNAVAILABLE",
        "本地参考书数据库初始化失败，请检查数据目录权限后重启应用"
      );
    }
    return deps.shelfStore;
  };

  const requireTimeMachine = (): BookTimeMachineService => {
    if (!deps.timeMachine) {
      throw new SandboxError(
        "SERVICE_UNAVAILABLE",
        "历史快照数据库初始化失败，请检查数据目录权限后重启应用"
      );
    }
    return deps.timeMachine;
  };

  // ---- Reference Shelf ----
  ipcMain.handle(
    "reference:listOverview",
    (event): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return requireShelfStore().listOverview();
      })
  );

  ipcMain.handle(
    "reference:importFile",
    (event, filePath: string): Promise<IpcResult<ReferenceWorkInfo>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const shelfStore = requireShelfStore();
        if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
          throw new SandboxError("INVALID_PATH", "参考书文件路径无效");
        }
        const resolved = resolve(filePath.trim());
        const ext = extname(resolved).toLowerCase();
        if (!ALLOWED_REFERENCE_EXTS.has(ext)) {
          throw new SandboxError("INVALID_EXTENSION", "仅支持导入 .txt / .epub / .md 参考书籍");
        }
        const lst = lstatSync(resolved);
        if (lst.isSymbolicLink() || !lst.isFile()) {
          throw new SandboxError("INVALID_PATH", "仅支持导入常规本地文件（禁止符号链接）");
        }
        if (lst.size > MAX_REFERENCE_IMPORT_BYTES) {
          throw new SandboxError("FILE_TOO_LARGE", "参考书文件大小超过 64MB 上限");
        }
        return shelfStore.importFile(resolved);
      })
  );

  ipcMain.handle(
    "reference:importDialog",
    (event): Promise<IpcResult<ReferenceImportDialogResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const shelfStore = requireShelfStore();
        const parent = deps.getMainWindow();
        const opts: Electron.OpenDialogOptions = {
          title: "导入本地参考书籍（TXT / EPUB / Markdown）",
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "参考书籍文件", extensions: ["txt", "epub", "md"] }]
        };
        const picked = parent
          ? await dialog.showOpenDialog(parent, opts)
          : await dialog.showOpenDialog(opts);
        if (picked.canceled || picked.filePaths.length === 0) {
          return { canceled: true, imported: [], overview: shelfStore.listOverview() };
        }
        const imported: ReferenceWorkInfo[] = [];
        for (const p of picked.filePaths) {
          imported.push(await shelfStore.importFile(p));
        }
        return {
          canceled: false,
          imported,
          overview: shelfStore.listOverview()
        };
      })
  );

  ipcMain.handle(
    "reference:deleteWork",
    (event, workId: string): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const shelfStore = requireShelfStore();
        shelfStore.deleteWork(workId);
        return shelfStore.listOverview();
      })
  );

  ipcMain.handle(
    "reference:search",
    (
      event,
      payload: {
        query: string;
        mode?: string;
        workIds?: string[];
        categories?: string[];
        limit?: number;
      }
    ): Promise<IpcResult<ReferenceSearchResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return requireShelfStore().search(payload);
      })
  );

  ipcMain.handle(
    "reference:readRange",
    (
      event,
      payload: {
        workId?: string;
        volumeId: string;
        revisionId?: string;
        source?: ReferenceSourceKind;
        startOrdinal?: number;
        endOrdinal?: number;
        beforeCount?: number;
        afterCount?: number;
      }
    ): Promise<IpcResult<ReferenceReadRangeResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return requireShelfStore().readRange(payload);
      })
  );

  ipcMain.handle(
    "reference:setExternalDb",
    (event, dbPath: string | null): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const shelfStore = requireShelfStore();
        if (dbPath !== null) {
          throw new SandboxError(
            "FORBIDDEN_DIRECT_PATH",
            "禁止直接传入外部数据库路径，请通过系统文件选择对话框挂载"
          );
        }
        return shelfStore.setExternalDbPath(null);
      })
  );

  ipcMain.handle(
    "reference:pickExternalDb",
    (event): Promise<IpcResult<ReferencePickExternalDbResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const shelfStore = requireShelfStore();
        const parent = deps.getMainWindow();
        const opts: Electron.OpenDialogOptions = {
          title: "挂载外部只读参考库（reference-v2.sqlite）",
          properties: ["openFile"],
          filters: [{ name: "SQLite 参考库", extensions: ["sqlite", "db", "sqlite3"] }]
        };
        const picked = parent
          ? await dialog.showOpenDialog(parent, opts)
          : await dialog.showOpenDialog(opts);
        if (picked.canceled || picked.filePaths.length === 0) {
          return { canceled: true, overview: shelfStore.listOverview() };
        }
        const overview = shelfStore.setExternalDbPath(picked.filePaths[0]);
        return { canceled: false, overview };
      })
  );

  // ---- Time Machine ----
  ipcMain.handle(
    "timeMachine:record",
    (
      event,
      payload: {
        bookRoot?: string;
        bookId?: string;
        relPath: string;
        content: string;
        trigger: TimeMachineTrigger;
      }
    ): Promise<IpcResult<TimeMachineSnapshotMeta | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const timeMachine = requireTimeMachine();
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return timeMachine.recordSnapshot({
          bookRoot: scoped.bookRoot,
          relPath: payload.relPath,
          content: payload.content,
          trigger: payload.trigger
        });
      })
  );

  ipcMain.handle(
    "timeMachine:list",
    (
      event,
      payload: { bookRoot?: string; bookId?: string; relPath: string; limit?: number }
    ): Promise<IpcResult<TimeMachineSnapshotMeta[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const timeMachine = requireTimeMachine();
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return timeMachine.listSnapshots(scoped.bookRoot, payload.relPath, payload.limit);
      })
  );

  ipcMain.handle(
    "timeMachine:get",
    (
      event,
      payload: { bookRoot?: string; bookId?: string; snapshotId: string }
    ): Promise<IpcResult<TimeMachineSnapshotDetail | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const timeMachine = requireTimeMachine();
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return timeMachine.getSnapshot(scoped.bookRoot, payload.snapshotId);
      })
  );

  ipcMain.handle(
    "timeMachine:restore",
    (
      event,
      payload: {
        bookRoot?: string;
        bookId?: string;
        snapshotId: string;
        currentEditorContent?: string;
      }
    ): Promise<IpcResult<TimeMachineRestoreResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const timeMachine = requireTimeMachine();
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return timeMachine.restoreSnapshot(scoped.bookRoot, payload.snapshotId, {
          currentEditorContent: payload.currentEditorContent
        });
      })
  );

  // ---- Book Export ----
  ipcMain.handle(
    "export:listVolumes",
    (
      event,
      payload: { bookRoot?: string; bookId?: string }
    ): Promise<IpcResult<BookVolumeChoice[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        return listExportVolumes(scoped.bookRoot);
      })
  );

  ipcMain.handle(
    "export:preview",
    (
      event,
      payload: {
        bookRoot?: string;
        bookId?: string;
        volumeNames?: string[];
        titleMode?: BookExportTitleMode;
      }
    ): Promise<IpcResult<BookExportPreviewResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload?.bookRoot,
          bookId: payload?.bookId
        });
        return previewBookExport({
          bookRoot: scoped.bookRoot,
          volumeNames: normalizeVolumeNames(payload?.volumeNames),
          titleMode: normalizeExportTitleMode(payload?.titleMode)
        });
      })
  );

  ipcMain.handle(
    "export:run",
    (event, payload: BookExportRequest): Promise<IpcResult<BookExportResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, {
          bookRoot: payload.bookRoot,
          bookId: (payload as BookExportRequest & { bookId?: string }).bookId
        });
        const ext = payload.format;
        const filterName =
          ext === "txt" ? "纯文本文件" : ext === "epub" ? "EPUB 电子书" : "Word 文档";
        const safeTitle = (payload.bookTitle || "未命名作品").replace(/[\\/:*?"<>|]/g, "_");
        const parent = deps.getMainWindow();
        const dialogOpts: Electron.SaveDialogOptions = {
          title: `导出《${payload.bookTitle || "未命名作品"}》为 ${ext.toUpperCase()}`,
          defaultPath: `${safeTitle}.${ext}`,
          filters: [{ name: filterName, extensions: [ext] }]
        };
        const picked = parent
          ? await dialog.showSaveDialog(parent, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (picked.canceled || !picked.filePath) {
          return {
            outputPath: "",
            format: payload.format,
            volumeCount: 0,
            chapterCount: 0,
            wordCount: 0,
            canceled: true
          };
        }
        return exportBook({
          ...payload,
          volumeNames: normalizeVolumeNames(payload.volumeNames),
          titleMode: normalizeExportTitleMode(payload.titleMode),
          bookRoot: scoped.bookRoot,
          outputPath: picked.filePath
        });
      })
  );
}
