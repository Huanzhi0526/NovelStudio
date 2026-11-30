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
    boardA.storylineBoard.cards.push({
      id: "card-a",
      title: "甲书事件",
      position: { x: 0, y: 0 }
    });
    const boardB = createEmptyBoard("2026-12-01T00:00:00.000Z");
    boardB.storylineBoard.cards.push({
      id: "card-b",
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
          getAutoOutline: () => Promise.resolve({ ok: true, data: [] })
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
    expect(useBoardStore.getState().board?.storylineBoard.cards[0]?.title).toBe("乙书事件");

    // Now Book A's stale response arrives -> must be discarded!
    resolveReadA({ ok: true, data: boardA });
    await loadAPromise;
    expect(useBoardStore.getState().bookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().loadedBookRoot).toBe("/vault/B");
    expect(useBoardStore.getState().board?.storylineBoard.cards[0]?.title).toBe("乙书事件");

    // If bookRoot mismatches loadedBookRoot (mid-load), writeBoard/patchBoard must refuse to write
    useBoardStore.setState({ bookRoot: "/vault/C" });
    const blocked = await useBoardStore.getState().writeBoard(boardA);
    expect(blocked).toBe(false);
    expect(writeCalls).toBe(0);
  });
});
