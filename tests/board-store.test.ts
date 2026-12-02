import { afterEach, describe, expect, it } from "vitest";
import { createEmptyBoard } from "../src/main/book/book-config-schema";
import { useBoardStore } from "../src/renderer/stores/board-store";

describe("useBoardStore cross-book isolation (H6)", () => {
  afterEach(() => {
    useBoardStore.getState().clearBoard();
    delete (globalThis as Record<string, unknown>).window;
  });

  it("clears previous board immediately on book switch, discards stale responses, and blocks mismatched writes", async () => {
    const boardA = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardA.pages[0].nodes.push({
      id: "card-a",
      kind: "card",
      title: "甲书事件",
      position: { x: 0, y: 0 }
    });
    const boardB = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardB.pages[0].nodes.push({
      id: "card-b",
      kind: "card",
      title: "乙书事件",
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
    expect(useBoardStore.getState().board?.pages[0]?.nodes[0]?.title).toBe("乙书事件");

    // Now Book A's stale response arrives -> must be discarded!
    resolveReadA({ ok: true, data: boardA });
    await loadAPromise;
    expect(useBoardStore.getState().bookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().board?.pages[0]?.nodes[0]?.title).toBe("乙书事件");

    // If bookRoot mismatches loadedBookRoot (mid-load), writeBoard/patchBoard must refuse to write
    useBoardStore.setState({ bookRoot: "/vault/C" });
    const blocked = await useBoardStore.getState().writeBoard(boardA);
    expect(blocked).toBe(false);
    expect(writeCalls).toBe(0);
  });

  it("does not clear board or loadedBookRoot when reloading the same already-loaded bookRoot (F8)", async () => {
    const boardB1 = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardB1.pages[0].nodes.push({
      id: "card-1",
      kind: "card",
      title: "初版事件",
      position: { x: 0, y: 0 }
    });
    const boardB2 = createEmptyBoard("2026-12-01T00:00:05.000Z");
    boardB2.pages[0].nodes.push({
      id: "card-1",
      kind: "card",
      title: "更新后事件",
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
    expect(useBoardStore.getState().board?.pages[0]?.nodes[0]?.title).toBe("初版事件");

    // Trigger reload for the exact same bookRoot (e.g. after file save / snapshot refresh)
    const reloadPromise = useBoardStore.getState().loadBoard("B", "/vault/B");
    expect(useBoardStore.getState().board?.pages[0]?.nodes[0]?.title).toBe("初版事件");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().loading).toBe(false);

    resolveSecond({ ok: true, data: boardB2 });
    await reloadPromise;
    expect(useBoardStore.getState().board?.pages[0]?.nodes[0]?.title).toBe("更新后事件");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
  });
});
