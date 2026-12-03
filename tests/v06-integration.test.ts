import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import {
  createNewBook,
  NEW_BOOK_PRESET_SUBFOLDERS,
  NEW_BOOK_STARTER_CHAPTER_REL
} from "../src/main/book/workspace-scope";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  listBookshelfCatalog,
  setBookCoverPreset,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";
import {
  clampSidebarWidth,
  computeDockedLayoutBudget
} from "../src/renderer/layout/useLayoutBudget";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ns-v06-int-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.6.0 cross-milestone integration (subfolders, starter whiteboard, cover presets, non-occluding sidebar)", () => {
  it("scaffolds 2nd-level preset subfolders, starter chapter, starter whiteboard, and coverPresetId on createBookshelfBook & createNewBook", () => {
    const root = makeTempDir();
    const vaultDir = join(root, "主书库");
    mkdirSync(vaultDir, { recursive: true });
    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    setPrimaryVaultFolder(settingsStore, vaultDir);

    const created = createBookshelfBook(settingsStore, {
      title: "星港长明",
      coverPresetId: "poster-03"
    });

    for (const sub of NEW_BOOK_PRESET_SUBFOLDERS) {
      expect(existsSync(join(created.bookRoot, sub))).toBe(true);
    }
    expect(existsSync(join(created.bookRoot, NEW_BOOK_STARTER_CHAPTER_REL))).toBe(true);

    // Starter whiteboard seeded automatically
    const adapter = new VaultBookAdapter({ bookRoot: created.bookRoot });
    const board = adapter.readBoard();
    const cards = adapter.readCards();
    expect(board.pages[0]?.name).toBe("主线白板");
    expect(cards.cards.length).toBeGreaterThanOrEqual(3);

    // Cover preset persisted and readable via catalog, and updateable via setBookCoverPreset
    let catalog = listBookshelfCatalog(settingsStore);
    const bookEntry = catalog.books.find((b) => b.title === "星港长明");
    expect(bookEntry?.coverPresetId).toBe("poster-03");

    setBookCoverPreset(created.bookRoot, "poster-07");
    catalog = listBookshelfCatalog(settingsStore);
    expect(catalog.books.find((b) => b.title === "星港长明")?.coverPresetId).toBe("poster-07");

    expect(() => setBookCoverPreset(created.bookRoot, "../evil")).toThrowError(
      /INVALID_COVER_PRESET|封面预设 ID 格式无效/
    );

    // Direct createNewBook also scaffolds preset subfolders + starter whiteboard
    const created2 = createNewBook(vaultDir, "风雪长安");
    expect(existsSync(join(created2.bookRoot, NEW_BOOK_STARTER_CHAPTER_REL))).toBe(true);
    const adapter2 = new VaultBookAdapter({ bookRoot: created2.bookRoot });
    expect(adapter2.readBoard().pages[0]?.name).toBe("主线白板");
  });

  it("keeps right sidebar docked and non-occluding during drag or resize on standard desktop widths", () => {
    // Dragging right sidebar left with left sidebar open stops before encroaching on 420px editor budget
    const clamped = clampSidebarWidth(760, 240, 1280, {
      otherSidebarWidth: 260,
      otherSidebarOpen: true
    });
    expect(260 + clamped + 44 + 420).toBeLessThanOrEqual(1280);

    // Desktop 1100px window with wide saved rightSidebarWidth clamps right width in flow instead of overlaying
    const dockedBoth = computeDockedLayoutBudget({
      containerWidth: 1100,
      leftWidth: 260,
      rightWidth: 460,
      leftOpen: true,
      rightOpen: true
    });
    expect(dockedBoth.rightOverlay).toBe(false);
    expect(dockedBoth.autoCollapsedLeft).toBe(false);
    expect(dockedBoth.effectiveRightWidth).toBe(1100 - 260 - 44 - 420);

    // Narrower 860px window auto-collapses left sidebar first while keeping right sidebar docked (non-occluding)
    const collapsedLeft = computeDockedLayoutBudget({
      containerWidth: 860,
      leftWidth: 260,
      rightWidth: 360,
      leftOpen: true,
      rightOpen: true
    });
    expect(collapsedLeft.rightOverlay).toBe(false);
    expect(collapsedLeft.autoCollapsedLeft).toBe(true);
    expect(collapsedLeft.effectiveRightWidth).toBe(360);

    // Only ultra-narrow window (< 704px) falls back to overlay
    const ultraNarrow = computeDockedLayoutBudget({
      containerWidth: 660,
      leftWidth: 260,
      rightWidth: 320,
      leftOpen: true,
      rightOpen: true
    });
    expect(ultraNarrow.rightOverlay).toBe(true);
    expect(ultraNarrow.autoCollapsedLeft).toBe(true);
  });
});
