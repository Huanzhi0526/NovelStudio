import { BrowserWindow, dialog, ipcMain } from "electron";
import type {
  BookExportRequest,
  BookExportResult,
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
import { exportBook, listExportVolumes } from "../book/book-exporter";
import { BookTimeMachineService } from "../book/time-machine";
import { ReferenceShelfStore } from "../reference/shelf-store";
import { resolveScopedBook, wrapIpc } from "./editor-ipc";

export interface M5IpcDeps {
  shelfStore: ReferenceShelfStore;
  timeMachine: BookTimeMachineService;
  getActiveRoot: () => string | null;
  getMainWindow: () => BrowserWindow | null;
}

export function registerM5IpcHandlers(deps: M5IpcDeps): void {
  // ---- Reference Shelf ----
  ipcMain.handle(
    "reference:listOverview",
    (): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => deps.shelfStore.listOverview())
  );

  ipcMain.handle(
    "reference:importFile",
    (_event, filePath: string): Promise<IpcResult<ReferenceWorkInfo>> =>
      wrapIpc(() => deps.shelfStore.importFile(filePath))
  );

  ipcMain.handle(
    "reference:importDialog",
    (): Promise<IpcResult<ReferenceImportDialogResult>> =>
      wrapIpc(async () => {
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
          return { canceled: true, imported: [], overview: deps.shelfStore.listOverview() };
        }
        const imported: ReferenceWorkInfo[] = [];
        for (const p of picked.filePaths) {
          imported.push(await deps.shelfStore.importFile(p));
        }
        return {
          canceled: false,
          imported,
          overview: deps.shelfStore.listOverview()
        };
      })
  );

  ipcMain.handle(
    "reference:deleteWork",
    (_event, workId: string): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => {
        deps.shelfStore.deleteWork(workId);
        return deps.shelfStore.listOverview();
      })
  );

  ipcMain.handle(
    "reference:search",
    (
      _event,
      payload: {
        query: string;
        mode?: string;
        workIds?: string[];
        categories?: string[];
        limit?: number;
      }
    ): Promise<IpcResult<ReferenceSearchResult>> =>
      wrapIpc(() => deps.shelfStore.search(payload))
  );

  ipcMain.handle(
    "reference:readRange",
    (
      _event,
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
      wrapIpc(() => deps.shelfStore.readRange(payload))
  );

  ipcMain.handle(
    "reference:setExternalDb",
    (_event, dbPath: string | null): Promise<IpcResult<ReferenceShelfOverview>> =>
      wrapIpc(() => deps.shelfStore.setExternalDbPath(dbPath))
  );

  ipcMain.handle(
    "reference:pickExternalDb",
    (): Promise<IpcResult<ReferencePickExternalDbResult>> =>
      wrapIpc(async () => {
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
          return { canceled: true, overview: deps.shelfStore.listOverview() };
        }
        const overview = deps.shelfStore.setExternalDbPath(picked.filePaths[0]);
        return { canceled: false, overview };
      })
  );

  // ---- Time Machine ----
  ipcMain.handle(
    "timeMachine:record",
    (
      _event,
      payload: {
        bookRoot?: string;
        bookId?: string;
        relPath: string;
        content: string;
        trigger: TimeMachineTrigger;
      }
    ): Promise<IpcResult<TimeMachineSnapshotMeta | null>> =>
      wrapIpc(() => {
        const scoped = resolveScopedBook(deps.getActiveRoot, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return deps.timeMachine.recordSnapshot({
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
      _event,
      payload: { bookRoot?: string; bookId?: string; relPath: string; limit?: number }
    ): Promise<IpcResult<TimeMachineSnapshotMeta[]>> =>
      wrapIpc(() => {
        const scoped = resolveScopedBook(deps.getActiveRoot, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return deps.timeMachine.listSnapshots(scoped.bookRoot, payload.relPath, payload.limit);
      })
  );

  ipcMain.handle(
    "timeMachine:get",
    (
      _event,
      payload: { bookRoot?: string; bookId?: string; snapshotId: string }
    ): Promise<IpcResult<TimeMachineSnapshotDetail | null>> =>
      wrapIpc(() => {
        const scoped = resolveScopedBook(deps.getActiveRoot, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return deps.timeMachine.getSnapshot(scoped.bookRoot, payload.snapshotId);
      })
  );

  ipcMain.handle(
    "timeMachine:restore",
    (
      _event,
      payload: { bookRoot?: string; bookId?: string; snapshotId: string }
    ): Promise<IpcResult<TimeMachineRestoreResult>> =>
      wrapIpc(() => {
        const scoped = resolveScopedBook(deps.getActiveRoot, {
          bookRoot: payload.bookRoot,
          bookId: payload.bookId
        });
        return deps.timeMachine.restoreSnapshot(scoped.bookRoot, payload.snapshotId);
      })
  );

  // ---- Book Export ----
  ipcMain.handle(
    "export:listVolumes",
    (
      _event,
      payload: { bookRoot?: string; bookId?: string }
    ): Promise<IpcResult<BookVolumeChoice[]>> =>
      wrapIpc(() => {
        const scoped = resolveScopedBook(deps.getActiveRoot, payload);
        return listExportVolumes(scoped.bookRoot);
      })
  );

  ipcMain.handle(
    "export:run",
    (_event, payload: BookExportRequest): Promise<IpcResult<BookExportResult>> =>
      wrapIpc(async () => {
        const scoped = resolveScopedBook(deps.getActiveRoot, { bookRoot: payload.bookRoot });
        let outputPath = payload.outputPath?.trim();
        if (!outputPath) {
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
          outputPath = picked.filePath;
        }
        return exportBook({
          ...payload,
          bookRoot: scoped.bookRoot,
          outputPath
        });
      })
  );
}
