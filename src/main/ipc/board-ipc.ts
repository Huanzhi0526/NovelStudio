import { ipcMain } from "electron";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import type {
  AutoOutlineItem,
  BoardChangedEvent,
  BoardPatchOp,
  BookVisualBoard,
  EntityGraphData,
  ExpansionSyntaxOptions,
  IpcResult,
  OutlinePresetData
} from "../../shared/types";
import { assertSafePathInput, isSameOrInside, isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import { buildBookEntityGraph } from "../book/entity-graph";
import { scanBookAutoOutline, scanOutlinePresetData } from "../book/outline-scanner";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { resolveExistingDir } from "../book/workspace-scope";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { resolveScopedBook, wrapIpc, type BookScopePayload } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml"
};

export interface BoardIpcDeps {
  getActiveRoot: () => string | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  settingsStore?: AppSettingsStore;
  broadcastBoardChanged: (event: BoardChangedEvent) => void;
  openBoardPopoutWindow: (payload?: {
    workspaceRoot?: string;
    bookId?: string;
    bookRoot?: string;
    tab?: string;
    title?: string;
  }) => number;
  focusMainAndOpenFile: (relPath: string) => void;
}

export interface ReadImageDataUrlResult {
  dataUrl: string;
  mimeType: string;
  relPath: string;
}

function readImageDataUrlInWorkspace(
  workspaceRoot: string,
  payload: { relPath: string; bookRoot?: string; canvasRelPath?: string }
): ReadImageDataUrlResult {
  const rawRel = String(payload?.relPath ?? "").trim();
  assertSafePathInput(rawRel, "图片");
  if (isAbsolute(rawRel) || rawRel.startsWith("/") || rawRel.startsWith("\\") || /^[A-Za-z]:/.test(rawRel)) {
    throw new SandboxError("INVALID_PATH", "图片路径必须为相对路径");
  }

  const parts = rawRel.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..") || parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("PATH_TRAVERSAL", "图片路径包含非法目录片段");
  }

  const ext = extname(parts[parts.length - 1]).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    throw new SandboxError("INVALID_EXTENSION", "仅支持 .png/.jpg/.jpeg/.webp/.gif/.svg 图片格式");
  }

  const realWorkspace = resolveExistingDir(workspaceRoot, "工作区根目录");
  const candidateBases: string[] = [realWorkspace];

  if (payload?.canvasRelPath?.trim()) {
    const cleanCanvas = payload.canvasRelPath.trim();
    if (!isAbsolute(cleanCanvas) && !cleanCanvas.includes("\0") && !cleanCanvas.split(/[\\/]+/).includes("..")) {
      const canvasAbs = resolve(realWorkspace, ...cleanCanvas.split(/[\\/]+/).filter(Boolean));
      const canvasDir = dirname(canvasAbs);
      if (isSameOrInside(realWorkspace, canvasDir)) {
        candidateBases.push(canvasDir);
      }
    }
  }

  if (payload?.bookRoot?.trim()) {
    try {
      const realBook = resolveExistingDir(payload.bookRoot.trim(), "作品根目录");
      if (isSameOrInside(realWorkspace, realBook)) {
        candidateBases.push(realBook);
      }
    } catch {
      // ignore invalid optional bookRoot hint
    }
  }

  let resolvedRealFile: string | null = null;
  for (const baseDir of candidateBases) {
    const candidate = resolve(baseDir, ...parts);
    if (!existsSync(candidate)) continue;
    let realTarget: string;
    try {
      realTarget = realpathSync(candidate);
    } catch {
      continue;
    }
    if (!isStrictlyInside(realWorkspace, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "图片路径越界，不在当前工作区内");
    }
    if (statSync(realTarget).isFile()) {
      resolvedRealFile = realTarget;
      break;
    }
  }

  if (!resolvedRealFile) {
    throw new SandboxError("FILE_NOT_FOUND", `找不到图片文件: ${parts.join("/")}`);
  }

  const st = statSync(resolvedRealFile);
  if (st.size > MAX_IMAGE_BYTES) {
    throw new SandboxError("FILE_TOO_LARGE", "图片文件超过 8MB 大小限制");
  }

  const bytes = readFileSync(resolvedRealFile);
  return {
    dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
    mimeType,
    relPath: parts.join("/")
  };
}

export function registerBoardIpcHandlers(deps: BoardIpcDeps): void {
  ipcMain.handle(
    "board:read",
    (event, payload?: BookScopePayload): Promise<IpcResult<BookVisualBoard>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        return adapter.readBoard();
      })
  );

  ipcMain.handle(
    "board:write",
    (event, payload: BookScopePayload & { board: unknown }): Promise<IpcResult<BookVisualBoard>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        adapter.writeBoard(payload.board);
        const nextBoard = adapter.readBoard();
        deps.broadcastBoardChanged({ bookRoot: adapter.bookRoot, board: nextBoard });
        return nextBoard;
      })
  );

  ipcMain.handle(
    "board:patch",
    (
      event,
      payload: BookScopePayload & { ops: ReadonlyArray<BoardPatchOp> }
    ): Promise<IpcResult<BookVisualBoard>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        const res = adapter.patchBoard(payload.ops);
        deps.broadcastBoardChanged({ bookRoot: adapter.bookRoot, board: res.board });
        return res.board;
      })
  );

  ipcMain.handle(
    "board:getAutoOutline",
    (event, payload?: BookScopePayload): Promise<IpcResult<AutoOutlineItem[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        return scanBookAutoOutline(scoped.workspaceRoot, scoped.bookRoot, scoped.mode, scoped.bookId);
      })
  );

  ipcMain.handle(
    "board:getOutlinePresetData",
    (
      event,
      payload?: BookScopePayload & { sourceDir?: string; relPaths?: string[] }
    ): Promise<IpcResult<OutlinePresetData>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        return scanOutlinePresetData(scoped.workspaceRoot, scoped.bookRoot, {
          sourceDir: payload?.sourceDir,
          relPaths: payload?.relPaths
        });
      })
  );

  ipcMain.handle(
    "graph:getEntityGraph",
    (
      event,
      payload?: BookScopePayload & { includeOutline?: boolean }
    ): Promise<IpcResult<EntityGraphData>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const ep = deps.settingsStore?.load().expansionPrefs;
        const expansionOptions: ExpansionSyntaxOptions = ep
          ? { syntax: ep.syntax, prefix: ep.prefix }
          : { syntax: "double", prefix: "AI" };
        return buildBookEntityGraph(scoped.workspaceRoot, scoped.bookRoot, scoped.mode, scoped.bookId, {
          includeOutline: payload?.includeOutline,
          expansionOptions
        });
      })
  );

  ipcMain.handle(
    "file:readImageDataUrl",
    (
      event,
      payload: { relPath: string; bookRoot?: string; canvasRelPath?: string }
    ): Promise<IpcResult<ReadImageDataUrlResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scopedRoot = deps.getWorkspaceRootForSender(event.sender.id);
        if (!scopedRoot) {
          throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
        }
        return readImageDataUrlInWorkspace(scopedRoot, payload);
      })
  );

  ipcMain.handle(
    "window:openBoardPopout",
    (
      event,
      payload?: { bookId?: string; bookRoot?: string; tab?: string; title?: string }
    ): Promise<IpcResult<{ windowId: number }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), {
          bookId: payload?.bookId,
          bookRoot: payload?.bookRoot
        });
        const windowId = deps.openBoardPopoutWindow({
          workspaceRoot: scoped.workspaceRoot,
          bookId: scoped.bookId,
          bookRoot: scoped.bookRoot,
          tab: payload?.tab,
          title: payload?.title
        });
        return { windowId };
      })
  );

  ipcMain.handle(
    "window:focusMainAndOpenFile",
    (
      event,
      payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
    ): Promise<IpcResult<{ ok: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const relPath =
          typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
        const requestedRoot =
          typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;

        const senderRoot = deps.getWorkspaceRootForSender(event.sender.id);
        const activeMainRoot = deps.getActiveRoot();
        if (!senderRoot || !activeMainRoot) {
          throw new SandboxError("STALE_WORKSPACE", "主窗口已切换至其他工作区，已取消跨工作区跳转");
        }
        const senderReal = resolveExistingDir(senderRoot, "工作区根目录");
        const mainReal = resolveExistingDir(activeMainRoot, "工作区根目录");
        if (senderReal !== mainReal) {
          throw new SandboxError("STALE_WORKSPACE", "主窗口已切换至其他工作区，已取消跨工作区跳转");
        }
        if (requestedRoot?.trim()) {
          const reqReal = resolveExistingDir(requestedRoot.trim(), "工作区根目录");
          if (reqReal !== mainReal) {
            throw new SandboxError("STALE_WORKSPACE", "主窗口已切换至其他工作区，已取消跨工作区跳转");
          }
        }
        if (typeof relPath === "string" && relPath.trim()) {
          deps.focusMainAndOpenFile(relPath.trim());
        }
        return { ok: true };
      })
  );
}
