import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { exportBook, listExportVolumes, previewBookExport } from "../src/main/book/book-exporter";
import { BookTimeMachineService, normalizeManuscriptRelPath } from "../src/main/book/time-machine";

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

  it("backs up unsaved currentEditorContent on restore (H2), preserves segment spaces and migrates snapshots on rename (M1)", () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);
    const tm = new BookTimeMachineService({ storageDir: join(dir, "tm-m1-h2") });

    try {
      // M1: leading/trailing spaces in segment names must NOT be trimmed/merged
      const spaced = normalizeManuscriptRelPath(bookRoot, "正文/ 第01章.md");
      const unspaced = normalizeManuscriptRelPath(bookRoot, "正文/第01章.md");
      expect(spaced).toBe("正文/ 第01章.md");
      expect(unspaced).toBe("正文/第01章.md");
      expect(spaced).not.toBe(unspaced);

      const snapOld = tm.recordSnapshot({
        bookRoot,
        relPath: "正文/第一卷_山海初行/ch_b.md",
        content: "旧版本快照内容",
        trigger: "manual"
      });
      expect(snapOld).not.toBeNull();

      // H2: restore with unsaved editor draft that differs from disk
      const unsavedDraft = "作者刚写了一半还没保存的草稿！";
      const res = tm.restoreSnapshot(bookRoot, snapOld!.id, {
        currentEditorContent: unsavedDraft
      });
      expect(res.restoredContent).toBe("旧版本快照内容");
      expect(res.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(res.backupSnapshot?.trigger).toBe("before_restore");

      const allSnaps = tm.listSnapshots(bookRoot, "正文/第一卷_山海初行/ch_b.md");
      const draftSaved = allSnaps.some(
        (s) => s.trigger === "before_restore" && tm.getSnapshot(bookRoot, s.id)?.content === unsavedDraft
      );
      expect(draftSaved).toBe(true);

      // M1: migrate chapter rename + volume folder rename (including underscores in folder name)
      const movedVol = tm.migratePathPrefix(
        bookRoot,
        "沧澜剑尊/正文/第一卷_山海初行",
        "沧澜剑尊/正文/第一卷_山海重命名"
      );
      expect(movedVol).toBe(allSnaps.length);
      expect(tm.listSnapshots(bookRoot, "正文/第一卷_山海初行/ch_b.md")).toHaveLength(0);
      expect(tm.listSnapshots(bookRoot, "正文/第一卷_山海重命名/ch_b.md")).toHaveLength(allSnaps.length);

      const movedChap = tm.migratePathPrefix(
        bookRoot,
        "正文/第一卷_山海重命名/ch_b.md",
        "正文/第一卷_山海重命名/ch_b_renamed.md"
      );
      expect(movedChap).toBe(allSnaps.length);
      expect(tm.listSnapshots(bookRoot, "正文/第一卷_山海重命名/ch_b_renamed.md")).toHaveLength(
        allSnaps.length
      );
    } finally {
      tm.closeAll();
    }
  });

  it("ignores symlinks inside 正文/ pointing to ancestor or 设定/ during export (M4)", async () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);

    // Plant symlinks inside 正文/ pointing to 设定/, ancestor .., and a cycle
    symlinkSync(join(bookRoot, "设定"), join(bookRoot, "正文", "误链设定"));
    symlinkSync(join(bookRoot, "正文"), join(bookRoot, "正文", "第一卷_山海初行", "自环"));
    symlinkSync(join(bookRoot, "设定", "主角.md"), join(bookRoot, "正文", "误链文件.md"));

    const vols = listExportVolumes(bookRoot);
    expect(vols.map((v) => v.name)).toEqual(["第二卷_剑指中州", "第一卷_山海初行"]);

    const outTxt = join(dir, "safe.txt");
    const expRes = await exportBook({
      bookRoot,
      bookTitle: "沧澜剑尊",
      format: "txt",
      outputPath: outTxt
    });
    expect(expRes.chapterCount).toBe(3);
    const txt = readFileSync(outTxt, "utf8");
    expect(txt).not.toContain("主角设定");
  });

  it("migrates emoji supplementary-plane folder prefixes and whole book root DB on rename (F7)", () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);
    const tm = new BookTimeMachineService({ storageDir: join(dir, "tm-f7") });

    try {
      const emojiRel = "正文/卷📚/第一章.md";
      const snap = tm.recordSnapshot({
        bookRoot,
        relPath: emojiRel,
        content: "带表情符号卷名的一章正文",
        trigger: "save"
      });
      expect(snap).not.toBeNull();

      const moved = tm.migratePathPrefix(bookRoot, "正文/卷📚", "正文/卷二");
      expect(moved).toBe(1);
      expect(tm.listSnapshots(bookRoot, emojiRel)).toHaveLength(0);
      expect(tm.listSnapshots(bookRoot, "正文/卷二/第一章.md")).toHaveLength(1);

      // Rename the entire book directory on disk and call migrateBookRoot
      const renamedBookRoot = join(dir, "沧澜剑尊_重命名");
      renameSync(bookRoot, renamedBookRoot);
      const migratedRoot = tm.migrateBookRoot(bookRoot, renamedBookRoot);
      expect(migratedRoot).toBe(true);

      const snapsAfterBookRename = tm.listSnapshots(renamedBookRoot, "正文/卷二/第一章.md");
      expect(snapsAfterBookRename).toHaveLength(1);
      expect(tm.getSnapshot(renamedBookRoot, snapsAfterBookRename[0].id)?.content).toBe(
        "带表情符号卷名的一章正文"
      );
    } finally {
      tm.closeAll();
    }
  });

  it("preserves all committed WAL snapshots during migrateBookRoot even when another connection holds a read lock (Round 3 F7)", () => {
    const dir = makeTempDir();
    const bookRoot = createSampleBook(dir);
    const storageDir = join(dir, "tm-wal-busy");
    const tm = new BookTimeMachineService({ storageDir });
    let readerDb: DatabaseSync | null = null;

    try {
      const chap = "正文/第一卷_山海初行/ch_b.md";
      const snap1 = tm.recordSnapshot({
        bookRoot,
        relPath: chap,
        content: "第一份已提交快照",
        trigger: "save"
      });
      expect(snap1).not.toBeNull();

      // Open a second SQLite reader connection holding a read transaction so wal_checkpoint(TRUNCATE) returns busy=1
      const realBook = realpathSync(bookRoot);
      const bookHash = createHash("sha256").update(realBook, "utf8").digest("hex").slice(0, 16);
      const dbPath = join(storageDir, `${bookHash}.sqlite`);
      readerDb = new DatabaseSync(dbPath);
      readerDb.exec("BEGIN");
      const countWhileLocked = readerDb.prepare("SELECT COUNT(*) AS c FROM snapshots").get() as { c: number };
      expect(countWhileLocked.c).toBe(1);

      // Commit a second snapshot into WAL while reader holds the older read snapshot
      const snap2 = tm.recordSnapshot({
        bookRoot,
        relPath: chap,
        content: "第二份位于 WAL 中的已提交快照",
        trigger: "save"
      });
      expect(snap2).not.toBeNull();

      // Rename book directory and migrate DB while WAL checkpoint is busy
      const renamedBookRoot = join(dir, "沧澜剑尊_并发改名");
      renameSync(bookRoot, renamedBookRoot);
      expect(tm.migrateBookRoot(bookRoot, renamedBookRoot)).toBe(true);

      // Release reader and verify BOTH snapshots survived intact in the migrated DB
      readerDb.exec("COMMIT");
      readerDb.close();
      readerDb = null;

      const migratedSnaps = tm.listSnapshots(renamedBookRoot, chap);
      expect(migratedSnaps).toHaveLength(2);
      const contents = migratedSnaps.map((s) => tm.getSnapshot(renamedBookRoot, s.id)?.content);
      expect(contents).toContain("第一份已提交快照");
      expect(contents).toContain("第二份位于 WAL 中的已提交快照");
    } finally {
      if (readerDb) {
        try {
          readerDb.close();
        } catch {
          // ignore
        }
      }
      tm.closeAll();
    }
  });

  it("supports smart_dedupe, filename_strip_h1, and body_only titleModes without double titles across TXT/DOCX/EPUB and matches previewBookExport", async () => {
    const dir = makeTempDir();
    const bookRoot = join(dir, "标题去重测试书");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    mkdirSync(join(bookRoot, ".novel-studio"), { recursive: true });

    writeFileSync(
      join(bookRoot, "正文", "01 雾中来信.md"),
      "---\ntags: [开篇]\n---\n# 第一章 雾港钟声\n\n夜雾漫过码头，灯塔亮起。\n",
      "utf8"
    );
    writeFileSync(
      join(bookRoot, "正文", "02 无标题章.md"),
      "第二章没有写一级标题，直接使用文件名作为章名。\n",
      "utf8"
    );
    writeFileSync(
      join(bookRoot, ".novel-studio", "order.json"),
      JSON.stringify(
        {
          version: 1,
          updatedAt: new Date().toISOString(),
          orderByDir: { "正文": ["01 雾中来信.md", "02 无标题章.md"] }
        },
        null,
        2
      ),
      "utf8"
    );

    // 1. smart_dedupe (default): H1 becomes title and is stripped from body (appears once)
    const previewSmart = previewBookExport({ bookRoot, titleMode: "smart_dedupe" });
    expect(previewSmart.chapterCount).toBe(2);
    expect(previewSmart.chapters.map((c) => c.title)).toEqual(["第一章 雾港钟声", "02 无标题章"]);
    expect(previewSmart.chapters.map((c) => c.hasLeadingH1)).toEqual([true, false]);

    const smartTxt = join(dir, "smart.txt");
    const smartRes = await exportBook({
      bookRoot,
      bookTitle: "测试书",
      format: "txt",
      titleMode: "smart_dedupe",
      outputPath: smartTxt
    });
    expect(smartRes.wordCount).toBe(previewSmart.wordCount);
    const smartTxtBody = readFileSync(smartTxt, "utf8");
    expect(smartTxtBody.match(/第一章 雾港钟声/g)?.length).toBe(1);
    expect(smartTxtBody).not.toContain("01 雾中来信");

    // 2. filename_strip_h1: filename becomes title, leading H1 is stripped from body
    const previewFile = previewBookExport({ bookRoot, titleMode: "filename_strip_h1" });
    expect(previewFile.chapters.map((c) => c.title)).toEqual(["01 雾中来信", "02 无标题章"]);

    const fileDocx = join(dir, "file.docx");
    await exportBook({
      bookRoot,
      bookTitle: "测试书",
      format: "docx",
      titleMode: "filename_strip_h1",
      outputPath: fileDocx
    });
    const docxXml = await (await JSZip.loadAsync(readFileSync(fileDocx)))
      .file("word/document.xml")
      ?.async("string");
    expect(docxXml).toContain("01 雾中来信");
    expect(docxXml).not.toContain("第一章 雾港钟声");

    // 3. body_only: no extra outer filename title inserted in body across TXT / DOCX / EPUB
    const bodyTxt = join(dir, "body.txt");
    await exportBook({
      bookRoot,
      bookTitle: "测试书",
      format: "txt",
      titleMode: "body_only",
      outputPath: bodyTxt
    });
    const bodyTxtStr = readFileSync(bodyTxt, "utf8");
    expect(bodyTxtStr.match(/第一章 雾港钟声/g)?.length).toBe(1);
    expect(bodyTxtStr).not.toContain("02 无标题章");

    const bodyEpub = join(dir, "body.epub");
    await exportBook({
      bookRoot,
      bookTitle: "测试书",
      format: "epub",
      titleMode: "body_only",
      outputPath: bodyEpub
    });
    const epubZip = await JSZip.loadAsync(readFileSync(bodyEpub));
    const ch1Xhtml = await epubZip.file("OEBPS/chapter-0001.xhtml")?.async("string");
    const ch2Xhtml = await epubZip.file("OEBPS/chapter-0002.xhtml")?.async("string");
    // body_only preserves an explicit leading # H1 as a structured heading without adding filename titles
    expect(ch1Xhtml).toContain("<h2>第一章 雾港钟声</h2>");
    expect(ch1Xhtml).not.toContain("<p>第一章 雾港钟声</p>");
    expect(ch2Xhtml).not.toContain("<h2>");
    expect(ch2Xhtml).toContain("第二章没有写一级标题");

    // 4. Edge cases: 4-space indented `#` is code, not H1; leading HTML comments before `# H1` still detect H1
    writeFileSync(
      join(bookRoot, "正文", "03 代码缩进.md"),
      "    # 这不是一级标题\n\n正文段落。\n",
      "utf8"
    );
    writeFileSync(
      join(bookRoot, "正文", "04 注释前置.md"),
      "<!-- 作者注释 -->\n%% 写作备注 %%\n# 第四章 破晓\n\n晨光照亮港湾。\n",
      "utf8"
    );
    writeFileSync(
      join(bookRoot, ".novel-studio", "order.json"),
      JSON.stringify(
        {
          version: 1,
          updatedAt: new Date().toISOString(),
          orderByDir: {
            "正文": ["01 雾中来信.md", "02 无标题章.md", "03 代码缩进.md", "04 注释前置.md"]
          }
        },
        null,
        2
      ),
      "utf8"
    );

    const edgePreview = previewBookExport({ bookRoot, titleMode: "smart_dedupe" });
    expect(edgePreview.chapters[2].title).toBe("03 代码缩进");
    expect(edgePreview.chapters[2].hasLeadingH1).toBe(false);
    expect(edgePreview.chapters[3].title).toBe("第四章 破晓");
    expect(edgePreview.chapters[3].hasLeadingH1).toBe(true);
  });
});
