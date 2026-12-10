import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listCustomTemplates } from "../src/main/book/template-scanner";
import {
  getDefaultDocContent,
  stripDocExtension,
  suggestNextDocName,
  suggestNextDocStem,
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

describe("doc-templates & extension stripping", () => {
  it("strips .md and .canvas extensions cleanly while leaving other names untouched", () => {
    expect(stripDocExtension("01 雾中来信.md")).toBe("01 雾中来信");
    expect(stripDocExtension("人物关系.MD")).toBe("人物关系");
    expect(stripDocExtension("故事线脑暴.canvas")).toBe("故事线脑暴");
    expect(stripDocExtension("草图.CANVAS")).toBe("草图");
    expect(stripDocExtension("书名/正文/第一章.md")).toBe("书名/正文/第一章");
    expect(stripDocExtension("备份.md.bak")).toBe("备份.md.bak");
    expect(stripDocExtension("正文")).toBe("正文");
  });

  it("creates blank content for all Markdown categories and empty JSON Canvas for canvas", () => {
    expect(getDefaultDocContent("chapter")).toBe("");
    expect(getDefaultDocContent("character")).toBe("");
    expect(getDefaultDocContent("setting")).toBe("");
    expect(getDefaultDocContent("outline")).toBe("");
    expect(getDefaultDocContent("canvas")).toBe('{\n  "nodes": [],\n  "edges": []\n}\n');
  });

  it("suggests non-colliding stems and filenames cleanly", () => {
    expect(suggestNextDocStem("chapter", [])).toBe("第1章 新章节");
    expect(suggestNextDocStem("chapter", ["第1章 新章节.md"])).toBe("第2章 新章节");
    expect(suggestNextDocStem("chapter", ["新章节.md"])).toBe("第1章 新章节");
    expect(suggestNextDocStem("chapter", ["01 雾中来信.md", "02 灯塔回信.md"])).toBe("03 新章节");
    expect(suggestNextDocStem("chapter", ["第01章 开篇.md", "第02章 遇险.md"])).toBe(
      "第03章 新章节"
    );
    expect(suggestNextDocStem("canvas", ["白板.canvas"])).toBe("白板 2");

    expect(suggestNextDocName("chapter", [])).toBe("第1章 新章节.md");
    expect(suggestNextDocName("chapter", ["第1章 新章节.md"])).toBe("第2章 新章节.md");
    expect(suggestNextDocName("chapter", ["第1章 新章节.md", "第2章 新章节.md"])).toBe(
      "第3章 新章节.md"
    );
    expect(suggestNextDocName("chapter", ["01 雾中来信.md", "02 灯塔回信.md"])).toBe("03 新章节.md");
    expect(suggestNextDocName("chapter", ["第01章 开篇.md", "第02章 遇险.md"])).toBe(
      "第03章 新章节.md"
    );
    expect(suggestNextDocName("character", ["新人物.md"])).toBe("新人物 2.md");
    expect(suggestNextDocName("canvas", ["白板.canvas"])).toBe("白板 2.canvas");
  });

  it("validates duplicate, hidden, and illegal filenames inline without exposing .md in duplicate hint", () => {
    const dup = validateDocFilename("新章节", ".md", ["新章节.md"]);
    expect(dup.valid).toBe(false);
    expect(dup.error).toContain("已存在");
    expect(dup.error).not.toContain(".md");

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
  });
});
