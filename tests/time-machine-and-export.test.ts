import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { exportBook, listExportVolumes } from "../src/main/book/book-exporter";
import { BookTimeMachineService } from "../src/main/book/time-machine";

const tempRoots: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-tm-exp-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createSampleBook(rootDir: string): string {
  const bookRoot = join(rootDir, "沧澜剑尊");
  mkdirSync(join(bookRoot, "正文", "第一卷_山海初行"), { recursive: true });
  mkdirSync(join(bookRoot, "正文", "第二卷_剑指中州"), { recursive: true });
  mkdirSync(join(bookRoot, "设定"), { recursive: true });
  mkdirSync(join(bookRoot, ".novel-studio"), { recursive: true });

  writeFileSync(join(bookRoot, "设定", "主角.md"), "# 林墨\n主角设定", "utf8");

  // Intentional filenames whose alphabetical order differs from order.json
  writeFileSync(
    join(bookRoot, "正文", "第一卷_山海初行", "ch_a.md"),
    `---
title: 第二幕
---
# 夜市风波

[[林墨|墨哥]]走进灯火阑珊的夜市。(AI: 此处扩写人群喧闹)
`,
    "utf8"
  );
  writeFileSync(
    join(bookRoot, "正文", "第一卷_山海初行", "ch_b.md"),
    `# 山门试剑

**剑光**破空而至，惊起群鸦。
`,
    "utf8"
  );
  writeFileSync(
    join(bookRoot, "正文", "第二卷_剑指中州", "ch_c.md"),
    `# 中州风云

群雄齐聚天剑台。
`,
    "utf8"
  );

  // Put 第二卷 before 第一卷, and ch_b.md before ch_a.md
  writeFileSync(
    join(bookRoot, ".novel-studio", "order.json"),
    JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        orderByDir: {
          "正文": ["第二卷_剑指中州", "第一卷_山海初行"],
          "正文/第一卷_山海初行": ["ch_b.md", "ch_a.md"]
        }
      },
      null,
      2
    ),
    "utf8"
  );

  return bookRoot;
}

describe("BookTimeMachineService & BookExporter", () => {
  it("ignores non-manuscript paths, deduplicates by SHA-256, and creates before_restore backup on restore", () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);
    const tm = new BookTimeMachineService({ storageDir: join(dir, "tm-storage") });

    try {
      // Non-manuscript path is ignored
      const ignored = tm.recordSnapshot({
        bookRoot,
        relPath: "设定/主角.md",
        content: "# 林墨\n主角设定",
        trigger: "save"
      });
      expect(ignored).toBeNull();

      // Traversal path is ignored
      const traversal = tm.recordSnapshot({
        bookRoot,
        relPath: "../正文/evil.md",
        content: "evil",
        trigger: "save"
      });
      expect(traversal).toBeNull();

      // Vault-prefixed manuscript path normalizes cleanly
      const snap1 = tm.recordSnapshot({
        bookRoot,
        relPath: "沧澜剑尊/正文/第一卷_山海初行/ch_b.md",
        content: "第一版草稿：剑光初现。",
        trigger: "manual"
      });
      expect(snap1).not.toBeNull();
      expect(snap1!.relPath).toBe("正文/第一卷_山海初行/ch_b.md");

      // Duplicate content is deduplicated
      const dup = tm.recordSnapshot({
        bookRoot,
        relPath: "正文/第一卷_山海初行/ch_b.md",
        content: "第一版草稿：剑光初现。",
        trigger: "save"
      });
      expect(dup).toBeNull();

      const snap2 = tm.recordSnapshot({
        bookRoot,
        relPath: "正文/第一卷_山海初行/ch_b.md",
        content: "第二版草稿：剑光如虹，直冲云霄。",
        trigger: "save"
      });
      expect(snap2).not.toBeNull();

      const listBefore = tm.listSnapshots(bookRoot, "正文/第一卷_山海初行/ch_b.md");
      expect(listBefore.length).toBe(2);
      expect(listBefore[0].id).toBe(snap2!.id);

      // Restore snap1; disk currently holds "# 山门试剑\n..."
      const chapterAbs = join(bookRoot, "正文", "第一卷_山海初行", "ch_b.md");
      const originalDisk = readFileSync(chapterAbs, "utf8");
      const restored = tm.restoreSnapshot(bookRoot, snap1!.id);
      expect(restored.restoredContent).toBe("第一版草稿：剑光初现。");
      expect(restored.backupSnapshot).not.toBeNull();
      expect(restored.backupSnapshot!.trigger).toBe("before_restore");
      expect(readFileSync(chapterAbs, "utf8")).toBe("第一版草稿：剑光初现。");

      const listAfter = tm.listSnapshots(bookRoot, "正文/第一卷_山海初行/ch_b.md");
      expect(listAfter.length).toBe(3);
      expect(listAfter[0].trigger).toBe("before_restore");
      const backupDetail = tm.getSnapshot(bookRoot, listAfter[0].id);
      expect(backupDetail?.content).toBe(originalDisk);
    } finally {
      tm.closeAll();
    }
  });

  it("exports TXT, EPUB3, and DOCX strictly in order.json sequence with Markdown/wikilink/prompt cleanup", async () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);

    const volumes = listExportVolumes(bookRoot);
    expect(volumes.map((v) => v.name)).toEqual(["第二卷_剑指中州", "第一卷_山海初行"]);

    // 1. TXT export
    const txtOut = join(dir, "out.txt");
    const txtRes = await exportBook({
      bookRoot,
      bookTitle: "沧澜剑尊",
      author: "清风",
      format: "txt",
      outputPath: txtOut
    });
    expect(txtRes.volumeCount).toBe(2);
    expect(txtRes.chapterCount).toBe(3);
    const txtContent = readFileSync(txtOut, "utf8");
    const idxVol2 = txtContent.indexOf("第二卷_剑指中州");
    const idxVol1 = txtContent.indexOf("第一卷_山海初行");
    const idxChB = txtContent.indexOf("山门试剑");
    const idxChA = txtContent.indexOf("夜市风波");
    expect(idxVol2).toBeGreaterThan(-1);
    expect(idxVol1).toBeGreaterThan(idxVol2);
    expect(idxChB).toBeGreaterThan(idxVol1);
    expect(idxChA).toBeGreaterThan(idxChB);
    expect(txtContent).toContain("墨哥走进灯火阑珊的夜市。");
    expect(txtContent).not.toContain("[[林墨|墨哥]]");
    expect(txtContent).not.toContain("此处扩写");
    expect(txtContent).not.toContain("(AI:");
    expect(txtContent).not.toContain("**剑光**");
    expect(txtContent).not.toContain("title: 第二幕");

    // 2. EPUB3 export
    const epubOut = join(dir, "out.epub");
    await exportBook({
      bookRoot,
      bookTitle: "沧澜剑尊",
      author: "清风",
      format: "epub",
      outputPath: epubOut
    });
    const epubBytes = readFileSync(epubOut);
    // Uncompressed mimetype must appear as the very first entry
    expect(epubBytes.subarray(30, 38).toString("ascii")).toBe("mimetype");
    expect(epubBytes.subarray(38, 58).toString("ascii")).toBe("application/epub+zip");

    const epubZip = await JSZip.loadAsync(epubBytes);
    expect(await epubZip.file("META-INF/container.xml")?.async("string")).toContain(
      "OEBPS/content.opf"
    );
    const opf = await epubZip.file("OEBPS/content.opf")?.async("string");
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain("沧澜剑尊");
    const nav = await epubZip.file("OEBPS/nav.xhtml")?.async("string");
    expect(nav).toContain("epub:type=\"toc\"");
    const epubCh1 = await epubZip.file("OEBPS/chapter-0001.xhtml")?.async("string");
    const epubCh2 = await epubZip.file("OEBPS/chapter-0002.xhtml")?.async("string");
    const epubCh3 = await epubZip.file("OEBPS/chapter-0003.xhtml")?.async("string");
    expect(epubCh1).toContain("群雄齐聚天剑台");
    expect(epubCh2).toContain("剑光破空而至");
    expect(epubCh3).toContain("墨哥走进灯火阑珊的夜市");

    // 3. DOCX export (single volume filter)
    const docxOut = join(dir, "vol1.docx");
    const docxRes = await exportBook({
      bookRoot,
      bookTitle: "沧澜剑尊",
      author: "清风",
      format: "docx",
      volumeNames: ["第一卷_山海初行"],
      outputPath: docxOut
    });
    expect(docxRes.volumeCount).toBe(1);
    expect(docxRes.chapterCount).toBe(2);
    const docxZip = await JSZip.loadAsync(readFileSync(docxOut));
    const docXml = await docxZip.file("word/document.xml")?.async("string");
    expect(docXml).toBeTruthy();
    expect(docXml).toContain("山门试剑");
    expect(docXml).toContain("墨哥走进灯火阑珊的夜市");
    expect(docXml).not.toContain("群雄齐聚天剑台");
  });
});
