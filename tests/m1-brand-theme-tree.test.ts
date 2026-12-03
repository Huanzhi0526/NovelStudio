import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateBookPrefs } from "../src/main/book/book-config-schema";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  filterHiddenBookMemoryFiles,
  resolveInlineRenameSubmitName
} from "../src/renderer/layout/tree-utils";
import {
  EDITOR_WIDTH_PRESETS,
  resolveEditorFontFamily
} from "../src/renderer/stores/editor-comfort-presets";
import {
  getMainWindowChromeOptions,
  getTitleBarOverlayColors,
  TOPBAR_HEIGHT_PX
} from "../src/shared/window-chrome-config";
import {
  APP_DATA_DIR_NAME,
  APP_EN_NAME,
  APP_ID,
  APP_NAME,
  APP_REPO_NAME,
  APP_REPO_OWNER,
  BOOK_CONFIG_DIR
} from "../src/shared/brand";
import { THEME_MODES, type FileTreeNode } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-m1-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.3.0 M1 brand, 6 themes, autosave default & bookshelf tree utils", () => {
  it("rebrands to 矢车菊 (Centaurea) while preserving update & config compatibility ids", () => {
    expect(APP_NAME).toBe("矢车菊");
    expect(APP_EN_NAME).toBe("Centaurea");
    expect(APP_ID).toBe("com.novelstudio.app");
    expect(APP_DATA_DIR_NAME).toBe("novel-studio-app");
    expect(APP_REPO_OWNER).toBe("Huanzhi0526");
    expect(APP_REPO_NAME).toBe("NovelStudio");
    expect(BOOK_CONFIG_DIR).toBe(".novel-studio");
  });

  it("supports all 6 ThemeModes in AppSettingsStore & validateBookPrefs and defaults to cornflower + autoSaveEnabled", () => {
    const dir = makeTempDir();
    const settingsPath = join(dir, "settings.json");

    // Legacy file without theme or autoSaveEnabled should default to cornflower + true
    writeFileSync(settingsPath, JSON.stringify({ version: 1 }), "utf8");
    const store = new AppSettingsStore({ settingsPath });
    const initial = store.load();
    expect(initial.theme).toBe("cornflower");
    expect(initial.autoSaveEnabled).toBe(true);

    // Invalid theme falls back to cornflower; legacy v1 autoSaveEnabled=false migrates once to true
    writeFileSync(
      settingsPath,
      JSON.stringify({ version: 1, theme: "unknown-theme", autoSaveEnabled: false }),
      "utf8"
    );
    const migrated = store.load();
    expect(migrated.theme).toBe("cornflower");
    expect(migrated.autoSaveEnabled).toBe(true);
    expect(migrated.settingsSchemaVersion).toBe(2);

    // Explicit v2 user opt-out of autoSaveEnabled is preserved
    store.save({ ...migrated, autoSaveEnabled: false });
    expect(store.load().autoSaveEnabled).toBe(false);

    for (const mode of THEME_MODES) {
      const updated = store.setTheme(mode);
      expect(updated.theme).toBe(mode);
      expect(store.load().theme).toBe(mode);

      const prefs = validateBookPrefs({
        version: 1,
        dailyWordGoal: 4000,
        firstLineIndent: true,
        entityHighlightEnabled: true,
        typewriterMode: false,
        theme: mode
      });
      expect(prefs.theme).toBe(mode);
    }

    expect(() =>
      validateBookPrefs({
        version: 1,
        dailyWordGoal: 4000,
        firstLineIndent: true,
        entityHighlightEnabled: true,
        typewriterMode: false,
        theme: "neon-invalid"
      })
    ).toThrow();
  });

  it("keeps root AGENTS.md visible and groups system docs cleanly at the bottom in both vault and single-book trees", () => {
    const singleTree: FileTreeNode[] = [
      { id: "AGENTS.md", relPath: "AGENTS.md", name: "AGENTS.md", kind: "file", extension: ".md" },
      { id: "创作日志.md", relPath: "创作日志.md", name: "创作日志.md", kind: "file", extension: ".md" },
      {
        id: "正文",
        relPath: "正文",
        name: "正文",
        kind: "folder",
        children: [
          { id: "正文/01.md", relPath: "正文/01.md", name: "01.md", kind: "file", extension: ".md" }
        ]
      }
    ];

    const filteredSingle = filterHiddenBookMemoryFiles(singleTree, "single-book");
    expect(filteredSingle.map((n) => n.name)).toEqual(["正文", "创作日志.md", "AGENTS.md"]);
    expect(filteredSingle[0].children?.map((c) => c.name)).toEqual(["01.md"]);

    const vaultTree: FileTreeNode[] = [
      {
        id: "山河剑气",
        relPath: "山河剑气",
        name: "山河剑气",
        kind: "folder",
        bookId: "山河剑气",
        children: [
          {
            id: "山河剑气/AGENTS.md",
            relPath: "山河剑气/AGENTS.md",
            name: "AGENTS.md",
            kind: "file",
            extension: ".md",
            bookId: "山河剑气"
          },
          {
            id: "山河剑气/正文",
            relPath: "山河剑气/正文",
            name: "正文",
            kind: "folder",
            bookId: "山河剑气",
            children: [
              {
                id: "山河剑气/正文/01.md",
                relPath: "山河剑气/正文/01.md",
                name: "01.md",
                kind: "file",
                extension: ".md",
                bookId: "山河剑气"
              }
            ]
          }
        ]
      }
    ];

    const filteredVault = filterHiddenBookMemoryFiles(vaultTree, "vault");
    expect(filteredVault[0].children?.map((c) => c.name)).toEqual(["正文", "AGENTS.md"]);
    expect(filteredVault[0].children?.[0].children?.map((c) => c.name)).toEqual(["01.md"]);
  });

  it("resolves extensionless inline rename input back to original .md / .canvas extension", () => {
    expect(
      resolveInlineRenameSubmitName("第二章 风起", {
        kind: "file",
        name: "第一章 雾起.md",
        extension: ".md"
      })
    ).toBe("第二章 风起.md");

    expect(
      resolveInlineRenameSubmitName("1.5 序章", {
        kind: "file",
        name: "1.0 序章.md",
        extension: ".md"
      })
    ).toBe("1.5 序章.md");

    expect(
      resolveInlineRenameSubmitName("关系脑图", {
        kind: "file",
        name: "白板.canvas",
        extension: ".canvas"
      })
    ).toBe("关系脑图.canvas");

    expect(
      resolveInlineRenameSubmitName("第一章 雾起", {
        kind: "file",
        name: "第一章 雾起.md",
        extension: ".md"
      })
    ).toBeNull();

    expect(
      resolveInlineRenameSubmitName("新卷名", {
        kind: "folder",
        name: "第一卷",
        extension: ""
      })
    ).toBe("新卷名");
  });

  it("maps all 6 themes to unified single-layer titlebar chrome and resolves font/width presets", () => {
    expect(TOPBAR_HEIGHT_PX).toBe(40);
    for (const mode of THEME_MODES) {
      const overlay = getTitleBarOverlayColors(mode);
      expect(overlay.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(overlay.symbolColor).toMatch(/^#[0-9a-f]{6}$/i);
    }

    const winOpts = getMainWindowChromeOptions("dark", "win32");
    expect(winOpts.titleBarStyle).toBe("hidden");
    expect(winOpts.titleBarOverlay).toEqual({
      color: "#1b1f2e",
      symbolColor: "#b3bdd6",
      height: 40
    });

    const macOpts = getMainWindowChromeOptions("cornflower", "darwin");
    expect(macOpts.titleBarStyle).toBe("hiddenInset");

    const linuxOpts = getMainWindowChromeOptions("cornflower", "linux");
    expect(linuxOpts.frame).toBe(false);
    expect(linuxOpts.resizable).toBe(true);

    expect(resolveEditorFontFamily("noto-serif", "")).toContain("Noto Serif SC");
    expect(resolveEditorFontFamily("lxgw-wenkai", "")).toContain("LXGW WenKai Lite");
    expect(resolveEditorFontFamily("sans", "")).toContain("Inter");
    expect(resolveEditorFontFamily("custom", "方正书宋;{}<>")).toContain('"方正书宋"');
    expect(resolveEditorFontFamily("custom", "   ")).toContain("Noto Sans SC");

    expect(EDITOR_WIDTH_PRESETS.standard.width).toBe("min(78%, 740px)");
    expect(EDITOR_WIDTH_PRESETS.wide.width).toBe("min(84%, 920px)");
    expect(EDITOR_WIDTH_PRESETS.full.width).toBe("100%");
  });
});
