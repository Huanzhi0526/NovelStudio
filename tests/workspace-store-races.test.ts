import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceSnapshot } from "../src/shared/types";
import { useWorkspaceStore } from "../src/renderer/stores/workspace-store";

function makeSnapshot(workspaceRoot: string, name: string): WorkspaceSnapshot {
  return {
    workspaceRoot,
    workspaceName: name,
    mode: "single-book",
    books: [
      {
        id: ".",
        title: name,
        bookRoot: workspaceRoot,
        workspaceMode: "single-book"
      }
    ],
    tree: []
  };
}

describe("useWorkspaceStore async save race protection (F3)", () => {
  afterEach(async () => {
    const api = (globalThis as Record<string, unknown>).window;
    if (api) {
      await useWorkspaceStore.getState().closeWorkspace();
    }
    delete (globalThis as Record<string, unknown>).window;
  });

  it("discards stale saveFile responses from workspace A after switching to workspace B with the same relPath", async () => {
    const relPath = "正文/第01章.md";
    const snapA = makeSnapshot("/ws-a", "作品甲");
    const snapB = makeSnapshot("/ws-b", "作品乙");

    let currentOpenRoot = "/ws-a";
    let resolveWriteA!: (v: unknown) => void;

    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        workspace: {
          getSettings: () =>
            Promise.resolve({
              ok: true,
              data: {
                version: 1,
                theme: "light",
                lastWorkspacePath: currentOpenRoot,
                recentWorkspaces: [],
                activeProviderId: "deepseek",
                providerConfigs: {},
                activeHarnessId: "auto",
                webSearchEnabled: true
              }
            }),
          open: (target?: string) => {
            if (target) currentOpenRoot = target;
            return Promise.resolve({
              ok: true,
              data: currentOpenRoot === "/ws-a" ? snapA : snapB
            });
          },
          close: () => Promise.resolve({ ok: true, data: null })
        },
        file: {
          read: (_rel: string, wsRoot?: string) => {
            if (wsRoot === "/ws-a") {
              return Promise.resolve({
                ok: true,
                data: {
                  relPath,
                  name: "第01章.md",
                  extension: ".md",
                  content: "甲工作区初始正文",
                  contentHash: "hash-a-0",
                  workspaceRoot: "/ws-a",
                  mtimeMs: 1,
                  size: 10
                }
              });
            }
            return Promise.resolve({
              ok: true,
              data: {
                relPath,
                name: "第01章.md",
                extension: ".md",
                content: "乙工作区初始正文",
                contentHash: "hash-b-0",
                workspaceRoot: "/ws-b",
                mtimeMs: 2,
                size: 10
              }
            });
          },
          write: (payload: { workspaceRoot?: string }) => {
            if (payload.workspaceRoot === "/ws-a") {
              return new Promise((r) => {
                resolveWriteA = r;
              });
            }
            return Promise.resolve({
              ok: true,
              data: { relPath, contentHash: "hash-b-1", mtimeMs: 3, size: 12 }
            });
          }
        },
        book: {
          getIndex: () => Promise.resolve({ ok: false, error: "skip" }),
          getWritingStats: () => Promise.resolve({ ok: false, error: "skip" })
        }
      }
    };

    const store = useWorkspaceStore.getState();
    await store.openWorkspace("/ws-a");
    await useWorkspaceStore.getState().openFile(relPath);
    useWorkspaceStore.getState().updateFileContent(relPath, "甲工作区修改后草稿");

    // Start saving in workspace A (deferred)
    const saveAPromise = useWorkspaceStore.getState().saveFile(relPath);
    expect(useWorkspaceStore.getState().openFiles[relPath]?.saving).toBe(true);

    // Switch to workspace B and open the same relative path
    await useWorkspaceStore.getState().openWorkspace("/ws-b");
    await useWorkspaceStore.getState().openFile(relPath);
    useWorkspaceStore.getState().updateFileContent(relPath, "乙工作区未保存草稿");

    const beforeStale = useWorkspaceStore.getState().openFiles[relPath];
    expect(beforeStale?.savedContent).toBe("乙工作区初始正文");
    expect(beforeStale?.contentHash).toBe("hash-b-0");
    expect(beforeStale?.dirty).toBe(true);

    // Now workspace A's delayed write response resolves
    resolveWriteA({
      ok: true,
      data: { relPath, contentHash: "hash-a-1", mtimeMs: 99, size: 20 }
    });
    const saveAResult = await saveAPromise;
    expect(saveAResult).toBe(false);

    // Workspace B's buffer must remain completely untouched
    const afterStale = useWorkspaceStore.getState().openFiles[relPath];
    expect(useWorkspaceStore.getState().snapshot?.workspaceRoot).toBe("/ws-b");
    expect(afterStale?.content).toBe("乙工作区未保存草稿");
    expect(afterStale?.savedContent).toBe("乙工作区初始正文");
    expect(afterStale?.contentHash).toBe("hash-b-0");
    expect(afterStale?.dirty).toBe(true);
    expect(afterStale?.saving).toBe(false);
  });
});
