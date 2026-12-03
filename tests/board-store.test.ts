import { afterEach, describe, expect, it } from "vitest";
import { createEmptyBoard } from "../src/main/book/book-config-schema";
import { buildExportedStorylineCard } from "../src/renderer/board/storyline-card-exporter";
import { useBoardStore } from "../src/renderer/stores/board-store";
import type { BookCard, BookVisualBoard, StoryCanvasPage } from "../src/shared/types";

function makeCard(id: string, title: string, content = ""): BookCard {
  const now = "2026-12-02T00:00:00.000Z";
  return {
    id,
    title,
    content,
    color: "yellow",
    tags: [],
    origin: { kind: "manual" },
    createdAt: now,
    updatedAt: now
  };
}

describe("useBoardStore v3 cross-book isolation, writes, patches, and focusBoardTarget", () => {
  afterEach(() => {
    useBoardStore.getState().clearBoard();
    delete (globalThis as Record<string, unknown>).window;
  });

  it("clears previous board immediately on book switch, discards stale responses, and blocks mismatched writes", async () => {
    const boardA = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardA.pages[0].placements.push({
      id: "pl-a",
      cardId: "card-a",
      position: { x: 0, y: 0 }
    });
    const boardB = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardB.pages[0].placements.push({
      id: "pl-b",
      cardId: "card-b",
      position: { x: 10, y: 10 }
    });

    let resolveReadA!: (v: unknown) => void;
    let writeCalls = 0;

    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        board: {
          read: ({ bookRoot }: { bookRoot: string }) => {
            if (bookRoot === "/vault/A") {
              return new Promise((r) => {
                resolveReadA = r;
              });
            }
            return Promise.resolve({ ok: true, data: boardB });
          },
          write: () => {
            writeCalls += 1;
            return Promise.resolve({ ok: true, data: boardB });
          },
          patch: () => Promise.resolve({ ok: true, data: boardB }),
          getOutlinePresetData: () =>
            Promise.resolve({ ok: true, data: { sourceDir: "大纲", tree: [], summariesByRelPath: {} } })
        }
      }
    };

    const store = useBoardStore.getState();

    // Start loading Book A (slow)
    const loadAPromise = store.loadBoard("A", "/vault/A");
    expect(useBoardStore.getState().board).toBeNull();
    expect(useBoardStore.getState().loadedBookRoot).toBeNull();

    // Switch to Book B before A resolves
    await useBoardStore.getState().loadBoard("B", "/vault/B");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().board?.version).toBe(3);
    expect(useBoardStore.getState().board?.pages[0]?.placements[0]?.cardId).toBe("card-b");

    // Now Book A's stale response arrives -> must be discarded!
    resolveReadA({ ok: true, data: boardA });
    await loadAPromise;
    expect(useBoardStore.getState().bookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().board?.pages[0]?.placements[0]?.cardId).toBe("card-b");

    // If bookRoot mismatches loadedBookRoot (mid-load), writeBoard/patchBoard must refuse to write
    useBoardStore.setState({ bookRoot: "/vault/C" });
    const blockedWrite = await useBoardStore.getState().writeBoard(boardA);
    const blockedPatch = await useBoardStore
      .getState()
      .patchBoard([{ op: "setActivePage", id: boardB.activePageId }]);
    expect(blockedWrite).toBe(false);
    expect(blockedPatch).toBe(false);
    expect(writeCalls).toBe(0);
  });

  it("does not clear board or loadedBookRoot when reloading the same already-loaded bookRoot", async () => {
    const boardB1 = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardB1.pages[0].placements.push({
      id: "pl-1",
      cardId: "card-initial",
      position: { x: 0, y: 0 }
    });
    const boardB2 = createEmptyBoard("2026-12-01T00:00:05.000Z");
    boardB2.pages[0].placements.push({
      id: "pl-1",
      cardId: "card-updated",
      position: { x: 20, y: 20 }
    });

    let callCount = 0;
    let resolveSecond!: (v: unknown) => void;
    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        board: {
          read: () => {
            callCount += 1;
            if (callCount === 1) {
              return Promise.resolve({ ok: true, data: boardB1 });
            }
            return new Promise((r) => {
              resolveSecond = r;
            });
          },
          write: () => Promise.resolve({ ok: true, data: boardB2 }),
          patch: () => Promise.resolve({ ok: true, data: boardB2 }),
          getOutlinePresetData: () =>
            Promise.resolve({ ok: true, data: { sourceDir: "大纲", tree: [], summariesByRelPath: {} } })
        }
      }
    };

    await useBoardStore.getState().loadBoard("B", "/vault/B");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().board?.pages[0]?.placements[0]?.cardId).toBe("card-initial");

    // Trigger reload for the exact same bookRoot
    const reloadPromise = useBoardStore.getState().loadBoard("B", "/vault/B");
    expect(useBoardStore.getState().board?.pages[0]?.placements[0]?.cardId).toBe("card-initial");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().loading).toBe(false);

    resolveSecond({ ok: true, data: boardB2 });
    await reloadPromise;
    expect(useBoardStore.getState().board?.pages[0]?.placements[0]?.cardId).toBe("card-updated");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
  });

  it("writes and patches v3 boards with frames/placements/edges and supports focusBoardTarget", async () => {
    const initial = createEmptyBoard("2026-12-02T00:00:00.000Z");
    initial.pages.push({
      id: "page-sub",
      name: "支线一",
      edgeStyle: "smooth",
      frames: [],
      placements: [{ id: "pl-sub-1", cardId: "c-sub", position: { x: 100, y: 100 } }],
      edges: []
    });

    const writtenPayloads: BookVisualBoard[] = [];
    const patchCalls: Array<{ ops: unknown[] }> = [];

    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        board: {
          read: () => Promise.resolve({ ok: true, data: initial }),
          write: ({ board }: { board: BookVisualBoard }) => {
            writtenPayloads.push(board);
            return Promise.resolve({ ok: true, data: board });
          },
          patch: ({ ops }: { ops: unknown[] }) => {
            patchCalls.push({ ops });
            const current = useBoardStore.getState().board ?? initial;
            return Promise.resolve({ ok: true, data: current });
          },
          getOutlinePresetData: () =>
            Promise.resolve({ ok: true, data: { sourceDir: "大纲", tree: [], summariesByRelPath: {} } })
        }
      }
    };

    await useBoardStore.getState().loadBoard("book1", "/vault/book1");

    const nextBoard: BookVisualBoard = {
      ...initial,
      pages: initial.pages.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              frames: [
                {
                  id: "f1",
                  title: "第一幕",
                  color: "blue",
                  position: { x: 20, y: 30 },
                  size: { width: 440, height: 280 }
                }
              ],
              placements: [{ id: "pl-1", cardId: "c-1", position: { x: 60, y: 90 } }]
            }
          : p
      )
    };

    const writeOk = await useBoardStore.getState().writeBoard(nextBoard);
    expect(writeOk).toBe(true);
    expect(writtenPayloads).toHaveLength(1);
    expect(writtenPayloads[0].version).toBe(3);
    expect(useBoardStore.getState().board?.pages[0].frames).toHaveLength(1);

    // focusBoardTarget switches active page when target page differs and records pendingFocusTarget
    useBoardStore.getState().focusBoardTarget("page-sub", ["pl-sub-1"]);
    const afterFocus = useBoardStore.getState();
    expect(afterFocus.pendingFocusTarget).toMatchObject({
      pageId: "page-sub",
      nodeIds: ["pl-sub-1"]
    });
    expect(afterFocus.board?.activePageId).toBe("page-sub");
    expect(patchCalls.some((c) => JSON.stringify(c.ops).includes("setActivePage"))).toBe(true);

    useBoardStore.getState().clearPendingFocusTarget();
    expect(useBoardStore.getState().pendingFocusTarget).toBeNull();
  });
});

describe("buildExportedStorylineCard (v3 polyline export)", () => {
  it("returns null when page or selected subset has no placements", () => {
    const emptyPage: StoryCanvasPage = {
      id: "page-main",
      name: "主故事线",
      edgeStyle: "polyline",
      frames: [],
      placements: [],
      edges: []
    };
    expect(buildExportedStorylineCard({ page: emptyPage, cardsById: {} })).toBeNull();

    const populatedPage: StoryCanvasPage = {
      ...emptyPage,
      placements: [{ id: "p1", cardId: "c1", position: { x: 100, y: 100 } }]
    };
    expect(
      buildExportedStorylineCard({
        page: populatedPage,
        cardsById: { c1: makeCard("c1", "开篇") },
        selectedPlacementIds: ["non-existent"]
      })
    ).toBeNull();
  });

  it("orders full canvas topologically along edges and normalizes sparkline geometry", () => {
    // Directed chain: p3 (x=400, y=300) -> p1 (x=100, y=100) -> p2 (x=250, y=200)
    // Proves topological edge order wins over array order or raw x coordinate.
    const page: StoryCanvasPage = {
      id: "page-main",
      name: "第一卷主线",
      edgeStyle: "polyline",
      frames: [],
      placements: [
        { id: "p1", cardId: "c1", position: { x: 100, y: 100 } },
        { id: "p2", cardId: "c2", position: { x: 250, y: 200 } },
        { id: "p3", cardId: "c3", position: { x: 400, y: 300 } }
      ],
      edges: [
        { id: "e1", source: "p3", target: "p1" },
        { id: "e2", source: "p1", target: "p2" }
      ]
    };
    const cardsById: Record<string, BookCard> = {
      c1: makeCard("c1", "冲突爆发", "夜袭码头"),
      c2: makeCard("c2", "落水逃生"),
      c3: makeCard("c3", "暗线引爆", "密信泄露")
    };

    const exported = buildExportedStorylineCard({ page, cardsById });
    expect(exported).not.toBeNull();
    expect(exported!.title).toBe("第一卷主线（剧情汇总）");
    expect(exported!.content).toBe(
      "### 1. 暗线引爆\n\n密信泄露\n\n### 2. 冲突爆发\n\n夜袭码头\n\n### 3. 落水逃生"
    );
    expect(exported!.origin).toMatchObject({
      kind: "storyline-export",
      pageId: "page-main",
      pageName: "第一卷主线",
      nodeIds: ["p3", "p1", "p2"]
    });

    if (exported!.origin?.kind === "storyline-export") {
      const pts = exported!.origin.sparklinePoints!;
      expect(pts).toHaveLength(3);
      // Normalized 0..1: p3 (y=300 -> 0), p1 (y=100 -> 1), p2 (y=200 -> 0.5)
      expect(pts[0]).toEqual({ x: 0, y: 0 });
      expect(pts[1]).toEqual({ x: 0.5, y: 1 });
      expect(pts[2]).toEqual({ x: 1, y: 0.5 });
    }
  });

  it("exports marquee-selected subset with directional title and restricts edges to subset", () => {
    const page: StoryCanvasPage = {
      id: "page-arc",
      name: "支线",
      edgeStyle: "smooth",
      frames: [],
      placements: [
        { id: "p0", cardId: "c0", position: { x: 20, y: 80 } },
        { id: "p1", cardId: "c1", position: { x: 200, y: 240 } },
        { id: "p2", cardId: "c2", position: { x: 400, y: 120 } },
        { id: "p3", cardId: "c3", position: { x: 600, y: 120 } }
      ],
      edges: [
        { id: "e0", source: "p0", target: "p1" },
        { id: "e1", source: "p1", target: "p2" },
        { id: "e2", source: "p2", target: "p3" }
      ]
    };
    const cardsById: Record<string, BookCard> = {
      c0: makeCard("c0", "前置"),
      c1: makeCard("c1", "潜入"),
      c2: makeCard("c2", "得手"),
      c3: makeCard("c3", "撤离")
    };

    const exported = buildExportedStorylineCard({
      page,
      cardsById,
      selectedPlacementIds: ["p2", "p1"]
    });
    expect(exported).not.toBeNull();
    expect(exported!.title).toBe("潜入 → 得手");
    expect(exported!.origin).toMatchObject({
      kind: "storyline-export",
      pageId: "page-arc",
      pageName: "支线",
      nodeIds: ["p1", "p2"]
    });
    if (exported!.origin?.kind === "storyline-export") {
      expect(exported!.origin.sparklinePoints).toEqual([
        { x: 0, y: 0 },
        { x: 1, y: 1 }
      ]);
    }
  });

  it("handles cyclic edges and flat/single-node sparkline coordinates gracefully", () => {
    const cyclicPage: StoryCanvasPage = {
      id: "page-cycle",
      name: "循环",
      edgeStyle: "polyline",
      frames: [],
      placements: [
        { id: "p2", cardId: "c2", position: { x: 300, y: 150 } },
        { id: "p1", cardId: "c1", position: { x: 100, y: 150 } },
        { id: "p3", cardId: "c3", position: { x: 500, y: 150 } }
      ],
      edges: [
        { id: "e1", source: "p1", target: "p2" },
        { id: "e2", source: "p2", target: "p3" },
        { id: "e3", source: "p3", target: "p1" }
      ]
    };
    const cardsById: Record<string, BookCard> = {
      c1: makeCard("c1", "节点一"),
      c2: makeCard("c2", "节点二"),
      c3: makeCard("c3", "节点三")
    };

    const exportedCycle = buildExportedStorylineCard({ page: cyclicPage, cardsById });
    expect(exportedCycle).not.toBeNull();
    expect(exportedCycle!.origin?.kind).toBe("storyline-export");
    if (exportedCycle!.origin?.kind === "storyline-export") {
      expect(exportedCycle!.origin.nodeIds).toEqual(["p1", "p2", "p3"]);
      // All at y=150 -> flat midline y=0.5
      expect(exportedCycle!.origin.sparklinePoints).toEqual([
        { x: 0, y: 0.5 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.5 }
      ]);
    }

    const singleExport = buildExportedStorylineCard({
      page: cyclicPage,
      cardsById,
      selectedPlacementIds: ["p1"]
    });
    expect(singleExport?.title).toBe("节点一");
    if (singleExport?.origin?.kind === "storyline-export") {
      expect(singleExport.origin.sparklinePoints).toEqual([{ x: 0.5, y: 0.5 }]);
    }
  });
});
