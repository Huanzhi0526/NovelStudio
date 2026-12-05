import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DockviewApi } from "dockview-react";
import type { Edge as FlowEdge } from "@xyflow/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoryFlowNode } from "../src/renderer/board/board-flow-builder";
import {
  areSamePlacementSelection,
  isSameLoadedBookRoot,
  mergeSyncedStoryFlowEdges,
  mergeSyncedStoryFlowNodes
} from "../src/renderer/board/storyline-canvas-node-ops";
import {
  clearPendingDockviewOpens,
  openWorkspaceTab,
  registerWorkspaceTabOpener,
  setDockviewApi
} from "../src/renderer/layout/dockview-bridge";
import { useBoardStore } from "../src/renderer/stores/board-store";
import { sameWorkspacePath } from "../src/renderer/stores/workspace-state-types";
import { useWorkspaceStore } from "../src/renderer/stores/workspace-store";
import type { WorkspaceSnapshot } from "../src/shared/types";

function makeFlowNode(
  id: string,
  overrides: Partial<StoryFlowNode> = {}
): StoryFlowNode {
  return {
    id,
    type: "stickyCard",
    position: { x: 10, y: 20 },
    style: { width: 188, height: 172, zIndex: 2 },
    data: {
      placementId: id,
      cardId: `card-${id}`,
      card: null,
      isActiveFile: false,
      onOpenFile: () => {},
      onFocusBoardTarget: () => {},
      onEditPlacement: () => {},
      onPinCard: () => {},
      onRemovePlacement: () => {},
      onResizeCardLive: () => {},
      onResizeCardEnd: () => {}
    },
    ...overrides
  } as StoryFlowNode;
}

describe("v0.8.0 M1 board & UI regressions", () => {
  afterEach(() => {
    setDockviewApi(null);
    clearPendingDockviewOpens();
    registerWorkspaceTabOpener(async () => {});
    useBoardStore.setState({ bookRoot: null, loadedBookRoot: null, board: null });
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
  });

  it("areSamePlacementSelection preserves reference equality for empty and identical selections", () => {
    const empty: string[] = [];
    expect(areSamePlacementSelection(empty, [])).toBe(true);

    const sel = ["pl-1", "pl-2"];
    expect(areSamePlacementSelection(sel, ["pl-1", "pl-2"])).toBe(true);
    expect(areSamePlacementSelection(sel, ["pl-2", "pl-1"])).toBe(false);
    expect(areSamePlacementSelection(sel, ["pl-1"])).toBe(false);
  });

  it("mergeSyncedStoryFlowNodes/Edges avoid empty-canvas setState loops and preserve measured cache", () => {
    const emptyPrevNodes: StoryFlowNode[] = [];
    const emptyPrevEdges: FlowEdge[] = [];
    expect(mergeSyncedStoryFlowNodes(emptyPrevNodes, [])).toBe(emptyPrevNodes);
    expect(mergeSyncedStoryFlowEdges(emptyPrevEdges, [])).toBe(emptyPrevEdges);

    const prevNode = makeFlowNode("pl-1", {
      selected: true,
      dragging: false,
      measured: { width: 188, height: 172 }
    });
    const nextSameSize = makeFlowNode("pl-1", {
      selected: false,
      dragging: false
    });
    const mergedSame = mergeSyncedStoryFlowNodes([prevNode], [nextSameSize]);
    expect(mergedSame[0].selected).toBe(true);
    expect(mergedSame[0].measured).toEqual({ width: 188, height: 172 });

    const nextResized = makeFlowNode("pl-1", {
      style: { width: 260, height: 220, zIndex: 2 }
    });
    const mergedResized = mergeSyncedStoryFlowNodes([prevNode], [nextResized]);
    expect(mergedResized[0].measured).toBeUndefined();

    const draggingPrev = makeFlowNode("pl-2", {
      dragging: true,
      position: { x: 140, y: 240 },
      measured: { width: 188, height: 172 }
    });
    const nextPos = makeFlowNode("pl-2", { position: { x: 10, y: 20 } });
    const mergedDrag = mergeSyncedStoryFlowNodes([draggingPrev], [nextPos]);
    expect(mergedDrag[0].position).toEqual({ x: 140, y: 240 });
    expect(mergedDrag[0].measured).toEqual({ width: 188, height: 172 });
  });

  it("dockview-bridge replays pendingOpens serially, deduplicates relPath, and clears cross-book leftovers", async () => {
    const events: string[] = [];
    const delays: Record<string, number> = {
      "a.md": 30,
      "b.md": 5,
      "c.md": 1
    };

    registerWorkspaceTabOpener(async (relPath) => {
      events.push(`prepare-start:${relPath}`);
      await new Promise((r) => setTimeout(r, delays[relPath] ?? 1));
      events.push(`prepare-end:${relPath}`);
    });

    await openWorkspaceTab("a.md");
    await openWorkspaceTab("b.md");
    await openWorkspaceTab("c.md");
    // Re-activating a.md while dockviewApi is null should deduplicate and move a.md last
    await openWorkspaceTab("a.md");

    events.length = 0;

    const panels = new Map<string, { id: string; api: { setActive: () => void } }>();
    let activeId: string | null = null;
    const addedOrder: string[] = [];

    const mockApi = {
      get activePanel() {
        return activeId ? panels.get(activeId) : undefined;
      },
      getPanel: (id: string) => panels.get(id),
      addPanel: (opts: { id: string }) => {
        addedOrder.push(opts.id);
        const panel = {
          id: opts.id,
          api: {
            setActive: () => {
              activeId = opts.id;
            }
          }
        };
        panels.set(opts.id, panel);
        activeId = opts.id;
        return panel;
      }
    } as unknown as DockviewApi;

    setDockviewApi(mockApi);
    await new Promise((r) => setTimeout(r, 80));

    // Serial order: b.md -> c.md -> a.md (deduplicated, a.md active last!)
    expect(addedOrder).toEqual(["b.md", "c.md", "a.md"]);
    expect(activeId).toBe("a.md");
    expect(events).toEqual([
      "prepare-start:b.md",
      "prepare-end:b.md",
      "prepare-start:c.md",
      "prepare-end:c.md",
      "prepare-start:a.md",
      "prepare-end:a.md"
    ]);

    // Cross-book isolation: clearPendingDockviewOpens drops queued tabs from old book
    setDockviewApi(null);
    panels.clear();
    addedOrder.length = 0;
    activeId = null;

    await openWorkspaceTab("old-book/01.md");
    clearPendingDockviewOpens();
    await openWorkspaceTab("new-book/01.md");
    setDockviewApi(mockApi);
    await new Promise((r) => setTimeout(r, 30));

    expect(addedOrder).toEqual(["new-book/01.md"]);
    expect(activeId).toBe("new-book/01.md");
  });

  it("sameWorkspacePath and isSameLoadedBookRoot normalize Windows drive letter and casing", () => {
    expect(sameWorkspacePath("C:\\Novel\\BookA\\", "c:/novel/booka", "win32")).toBe(true);
    expect(sameWorkspacePath("/Novel/BookA", "/novel/booka", "linux")).toBe(false);

    (globalThis as { window?: unknown }).window = {
      novelApi: { platform: "win32" }
    };
    useBoardStore.setState({
      bookRoot: "D:\\Vault\\MyBook\\",
      loadedBookRoot: "d:/vault/mybook"
    });
    expect(isSameLoadedBookRoot("d:\\vault\\MyBook")).toBe(true);
  });

  it("closing secondary EntityDocModal/DockedDoc/Compare auto-saves backgroundOnly dirty buffers silently", async () => {
    const writes: Array<{ relPath: string; content: string }> = [];
    const snap: WorkspaceSnapshot = {
      workspaceRoot: "/ws-sec",
      workspaceName: "Test",
      mode: "single-book",
      books: [{ id: ".", title: "Test", bookRoot: "/ws-sec", workspaceMode: "single-book" }],
      tree: []
    };

    (globalThis as { window?: unknown }).window = {
      novelApi: {
        workspace: {
          getSettings: async () => ({
            ok: true,
            data: { theme: "cornflower", autoSaveEnabled: true }
          }),
          open: async () => ({ ok: true, data: snap }),
          close: async () => ({ ok: true, data: null })
        },
        file: {
          read: async (relPath: string) => ({
            ok: true,
            data: {
              relPath,
              name: relPath,
              extension: ".md",
              content: "初始内容",
              contentHash: "h0",
              workspaceRoot: "/ws-sec",
              mtimeMs: 1,
              size: 10
            }
          }),
          write: async (payload: { relPath: string; content: string }) => {
            writes.push({ relPath: payload.relPath, content: payload.content });
            return {
              ok: true,
              data: { relPath: payload.relPath, contentHash: "h1", mtimeMs: 2, size: 20 }
            };
          }
        },
        book: {
          getIndex: async () => ({ ok: false, error: "skip" }),
          getWritingStats: async () => ({ ok: false, error: "skip" })
        }
      }
    };

    await useWorkspaceStore.getState().openWorkspace("/ws-sec");
    useWorkspaceStore.setState({ activeRelPath: "正文/01.md" });

    // Open entity doc modal (loads secondary buffer without changing activeRelPath) and edit it
    useWorkspaceStore.getState().openEntityDocModal("人物/沈清河.md");
    await new Promise((r) => setTimeout(r, 15));
    expect(useWorkspaceStore.getState().openFiles["人物/沈清河.md"]?.loading).toBe(false);
    expect(useWorkspaceStore.getState().activeRelPath).toBe("正文/01.md");

    useWorkspaceStore.getState().updateFileContent("人物/沈清河.md", "修改后的设定");
    expect(useWorkspaceStore.getState().openFiles["人物/沈清河.md"]?.dirty).toBe(true);

    // Close modal -> silently saves without changing main activeRelPath
    useWorkspaceStore.getState().closeEntityDocModal();
    await new Promise((r) => setTimeout(r, 15));

    expect(writes).toEqual([{ relPath: "人物/沈清河.md", content: "修改后的设定" }]);
    expect(useWorkspaceStore.getState().openFiles["人物/沈清河.md"]?.dirty).toBe(false);
    expect(useWorkspaceStore.getState().activeRelPath).toBe("正文/01.md");

    // Also verify docked-doc and compare pane flush dirty changes on close/switch
    useWorkspaceStore.getState().dockEntityDocToSidebar("人物/沈清河.md");
    useWorkspaceStore.getState().updateFileContent("人物/沈清河.md", "侧栏停靠修改");
    useWorkspaceStore.getState().closeDockedDoc();
    await new Promise((r) => setTimeout(r, 15));
    expect(writes.at(-1)).toEqual({ relPath: "人物/沈清河.md", content: "侧栏停靠修改" });

    useWorkspaceStore.getState().setCompareRelPath("大纲/总纲.md");
    await new Promise((r) => setTimeout(r, 15));
    useWorkspaceStore.getState().updateFileContent("大纲/总纲.md", "对照区修改");
    useWorkspaceStore.getState().setCompareRelPath(null);
    await new Promise((r) => setTimeout(r, 15));
    expect(writes.at(-1)).toEqual({ relPath: "大纲/总纲.md", content: "对照区修改" });
    expect(useWorkspaceStore.getState().activeRelPath).toBe("正文/01.md");

    await useWorkspaceStore.getState().closeWorkspace();
  });

  it("source invariants hold for StorylineCanvas, DockviewWorkspace, WorkbenchModalsHost, and ExportBookModal", () => {
    const canvasSrc = readFileSync(resolve("src/renderer/board/StorylineCanvas.tsx"), "utf8");
    expect(canvasSrc).toContain("const PAN_ON_DRAG = [1];");
    expect(canvasSrc).toContain("const FIT_VIEW_OPTIONS = { padding: 0.2 };");
    expect(canvasSrc).toContain("const MINIMAP_STYLE = { width: 132, height: 88 };");
    expect(canvasSrc).not.toContain("onSelectionChange={(");
    expect(canvasSrc).not.toContain("onNodeClick={(");
    expect(canvasSrc).not.toContain("onEdgeClick={(");
    expect(canvasSrc).not.toContain("onPaneClick={(");
    expect(canvasSrc).not.toContain("onMoveStart={(");
    expect(canvasSrc).not.toContain("onNodeDragStart={(");

    const dockviewSrc = readFileSync(resolve("src/renderer/layout/DockviewWorkspace.tsx"), "utf8");
    const subIdx = dockviewSrc.indexOf("event.api.onDidActivePanelChange");
    const setApiIdx = dockviewSrc.indexOf("setDockviewApi(event.api)");
    expect(subIdx).toBeGreaterThan(-1);
    expect(setApiIdx).toBeGreaterThan(subIdx);

    const modalsSrc = readFileSync(resolve("src/renderer/layout/WorkbenchModalsHost.tsx"), "utf8");
    expect(modalsSrc).toContain('import { WorkspacePromptModal } from "./WorkspacePromptModal";');
    expect((modalsSrc.match(/<Suspense fallback=\{null\}>/g) ?? []).length).toBe(9);

    const exportSrc = readFileSync(resolve("src/renderer/settings/ExportBookModal.tsx"), "utf8");
    expect(exportSrc).toContain("bookId: activeBook.id");
  });
});
