import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listCustomTemplates } from "../src/main/book/template-scanner";
import {
  getTemplatesForCategory,
  suggestNextDocName,
  validateDocFilename
} from "../src/shared/doc-templates";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-tpl-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("doc-templates & template-scanner", () => {
  it("suggests non-colliding chapter and material filenames cleanly", () => {
    expect(suggestNextDocName("chapter", [])).toBe("新章节.md");
    expect(suggestNextDocName("chapter", ["新章节.md"])).toBe("新章节 2.md");
    expect(suggestNextDocName("chapter", ["新章节.md", "新章节 2.md"])).toBe("新章节 3.md");
    expect(suggestNextDocName("chapter", ["01 雾中来信.md", "02 灯塔回信.md"])).toBe("03 新章节.md");
    expect(suggestNextDocName("chapter", ["第01章 开篇.md", "第02章 遇险.md"])).toBe(
      "第03章 新章节.md"
    );
    expect(suggestNextDocName("character", ["新人物.md"])).toBe("新人物 2.md");
    expect(suggestNextDocName("canvas", ["白板.canvas"])).toBe("白板 2.canvas");
  });

  it("validates duplicate, hidden, and illegal filenames inline", () => {
    const dup = validateDocFilename("新章节", ".md", ["新章节.md"]);
    expect(dup.valid).toBe(false);
    expect(dup.error).toContain("已存在");

    const hidden = validateDocFilename(".secret", ".md", []);
    expect(hidden.valid).toBe(false);

    const illegal = validateDocFilename("a/b", ".md", []);
    expect(illegal.valid).toBe(false);

    const reserved = validateDocFilename("CON", ".md", []);
    expect(reserved.valid).toBe(false);

    const reservedCom = validateDocFilename("com1.md", ".md", []);
    expect(reservedCom.valid).toBe(false);

    const trailingDot = validateDocFilename("chapter.", ".md", []);
    expect(trailingDot.valid).toBe(false);

    const ok = validateDocFilename("03 码头风声", ".md", ["01 雾中来信.md"]);
    expect(ok.valid).toBe(true);
    expect(ok.finalName).toBe("03 码头风声.md");
  });

  it("scans workspace and book 模板/ directories safely while ignoring symlinks and hidden files", () => {
    const root = makeTempDir();
    const bookRoot = join(root, "雾港信箱");
    mkdirSync(join(root, "模板"), { recursive: true });
    mkdirSync(join(bookRoot, "模板"), { recursive: true });

    writeFileSync(join(root, "模板", "通用三幕式.md"), "# 三幕式大纲\n", "utf8");
    writeFileSync(join(root, "模板", ".hidden.md"), "ignore", "utf8");
    writeFileSync(join(bookRoot, "模板", "本书人物模板.md"), "---\nkind: character\n---\n", "utf8");

    const outsideSecret = join(root, "outside.md");
    writeFileSync(outsideSecret, "secret", "utf8");
    symlinkSync(outsideSecret, join(bookRoot, "模板", "evil-link.md"));

    const custom = listCustomTemplates(root, bookRoot);
    expect(custom.map((t) => t.relPath)).toEqual(["模板/本书人物模板.md", "模板/通用三幕式.md"]);

    const charTemplates = getTemplatesForCategory("character", custom);
    expect(charTemplates.some((t) => t.id === "builtin:character-card")).toBe(true);
    expect(charTemplates.some((t) => t.relPath === "模板/本书人物模板.md")).toBe(true);
  });
});
