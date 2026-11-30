import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { ReferenceShelfStore } from "../src/main/reference/shelf-store";
import { normalizeTextV2, tokenizeForIndex } from "../src/main/reference/text-index";

// GB18030 encoded:
// "第一卷 北境风云\n第一章 龙渊剑出\n少年沈清秋握紧手中龙渊剑，剑身如水，寒芒照亮了整座青云峰的夜色。"
const GB18030_NOVEL_BYTES = Buffer.from([
  181, 218, 210, 187, 190, 237, 32, 177, 177, 190, 179, 183, 231, 212, 198, 10,
  181, 218, 210, 187, 213, 194, 32, 193, 250, 212, 168, 189, 163, 179, 246, 10,
  201, 217, 196, 234, 201, 242, 199, 229, 199, 239, 206, 213, 189, 244, 202, 214,
  214, 208, 193, 250, 212, 168, 189, 163, 163, 172, 189, 163, 201, 237, 200, 231,
  203, 174, 163, 172, 186, 174, 195, 162, 213, 213, 193, 193, 193, 203, 213, 251,
  215, 249, 199, 224, 212, 198, 183, 229, 181, 196, 210, 185, 201, 171, 161, 163
]);

const tempRoots: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-ref-shelf-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function buildSampleEpub(destPath: string): Promise<void> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>沧溟剑录</dc:title>
    <dc:creator>云中客</dc:creator>
  </metadata>
  <manifest>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
  </spine>
</package>`
  );
  zip.file(
    "OEBPS/text/ch1.xhtml",
    `<html><head><title>序幕</title><script>console.log("ignore")</script></head><body>
      <h1>第一章 寒江孤影</h1>
      <p>风雪漫过沧溟渡口，&ldquo;青霜剑&rdquo;在鞘中微微震鸣。</p>
      <p>渡头老翁提灯而来，声如洪钟。</p>
    </body></html>`
  );
  zip.file(
    "OEBPS/text/ch2.xhtml",
    `<html><body>
      <h1>第二章 剑阁问心</h1>
      <p>阶前石碑刻着三百年前的试剑规矩&nbsp;：凡登阁者须留名。</p>
    </body></html>`
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  writeFileSync(destPath, buf);
}

function buildMinimalExternalV2Db(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE works (work_id TEXT PRIMARY KEY, title TEXT NOT NULL, deleted INTEGER);
    CREATE TABLE volumes (volume_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, title TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE revisions (volume_id TEXT NOT NULL, revision_id TEXT NOT NULL, count INTEGER NOT NULL, imported INTEGER NOT NULL, PRIMARY KEY (volume_id, revision_id));
    CREATE TABLE blocks (volume_id TEXT NOT NULL, revision_id TEXT NOT NULL, ordinal INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, asset_sha256 TEXT, note_target TEXT, PRIMARY KEY (volume_id, revision_id, ordinal));
    CREATE TABLE structures (volume_id TEXT NOT NULL, revision_id TEXT NOT NULL, structure_id TEXT NOT NULL, parent_id TEXT, type TEXT NOT NULL, title TEXT, start INTEGER NOT NULL, end INTEGER NOT NULL, PRIMARY KEY (volume_id, revision_id, structure_id));
    CREATE TABLE passage_chunks (id INTEGER PRIMARY KEY, work_id TEXT NOT NULL, volume_id TEXT NOT NULL, revision_id TEXT NOT NULL, chunk_id TEXT NOT NULL, chapter_title TEXT NOT NULL, start_ordinal INTEGER NOT NULL, end_ordinal INTEGER NOT NULL, text TEXT NOT NULL, search_text TEXT NOT NULL);
    CREATE VIRTUAL TABLE passage_fts USING fts5(tokens, tokenize='unicode61 remove_diacritics 0');
  `);

  db.prepare("INSERT INTO works(work_id, title, deleted) VALUES(?, ?, NULL)").run(
    "ext_w1",
    "外部拆书参考集"
  );
  db.prepare("INSERT INTO volumes(volume_id, work_id, title, sort_order) VALUES(?, ?, ?, ?)").run(
    "ext_v1",
    "ext_w1",
    "第一卷 朝堂博弈",
    1
  );
  db.prepare("INSERT INTO revisions(volume_id, revision_id, count, imported) VALUES(?, ?, ?, ?)").run(
    "ext_v1",
    "rev1",
    4,
    Date.now()
  );

  const paras = [
    "金銮殿内烛影摇红，群臣屏息。",
    "宰相顾怀远缓缓展开那卷密诏，目光如炬。",
    "密诏上赫然盖着先帝遗留的玄鸟玉玺。",
    "殿外春雷滚滚，暴雨倾盆而下。"
  ];
  const insBlock = db.prepare(
    "INSERT INTO blocks(volume_id, revision_id, ordinal, kind, text) VALUES(?, ?, ?, 'text', ?)"
  );
  paras.forEach((p, idx) => insBlock.run("ext_v1", "rev1", idx + 1, p));
  db.prepare(
    "INSERT INTO structures(volume_id, revision_id, structure_id, parent_id, type, title, start, end) VALUES(?, ?, ?, NULL, 'chapter', ?, 1, 4)"
  ).run("ext_v1", "rev1", "s1", "第十二章 密诏惊变");

  const chunkText = `${paras[1]}\n${paras[2]}`;
  const norm = normalizeTextV2(`第十二章 密诏惊变 ${chunkText}`);
  const tokens = tokenizeForIndex(norm).join(" ");
  const res = db
    .prepare(
      "INSERT INTO passage_chunks(work_id, volume_id, revision_id, chunk_id, chapter_title, start_ordinal, end_ordinal, text, search_text) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run("ext_w1", "ext_v1", "rev1", "chk_2_3", "第十二章 密诏惊变", 2, 3, chunkText, norm);
  db.prepare("INSERT INTO passage_fts(rowid, tokens) VALUES(?, ?)").run(
    res.lastInsertRowid,
    tokens
  );
  db.close();
}

describe("ReferenceShelfStore & Importer", () => {
  it("imports GB18030 TXT without mojibake, UTF-8 TXT, and EPUB, supporting Traditional->Simplified search and bidirectional readRange", async () => {
    const dir = makeTempDir();
    const store = new ReferenceShelfStore({ dbPath: join(dir, "shelf.sqlite") });

    try {
      const gbPath = join(dir, "北境剑影.txt");
      writeFileSync(gbPath, GB18030_NOVEL_BYTES);
      const gbWork = await store.importFile(gbPath);
      expect(gbWork.sourceFormat).toBe("txt");
      expect(gbWork.chapterCount).toBe(1);
      expect(gbWork.paragraphCount).toBe(2);

      // UTF-8 TXT with multiple paragraphs for pagination testing
      const utf8Lines = ["第一卷 东海篇", "第一章 潮生"];
      for (let i = 1; i <= 26; i++) {
        utf8Lines.push(`第${i}段：东海浪涛拍打礁石，渔火在夜雾中明灭不定，记录编号P${i}。`);
      }
      const utf8Path = join(dir, "东海纪事.txt");
      writeFileSync(utf8Path, utf8Lines.join("\n"), "utf8");
      const utf8Work = await store.importFile(utf8Path);
      expect(utf8Work.paragraphCount).toBe(27);

      const epubPath = join(dir, "jianlu.epub");
      await buildSampleEpub(epubPath);
      const epubWork = await store.importFile(epubPath);
      expect(epubWork.title).toBe("沧溟剑录");
      expect(epubWork.author).toBe("云中客");
      expect(epubWork.sourceFormat).toBe("epub");
      expect(epubWork.chapterCount).toBe(2);

      // Search using Traditional Chinese for Simplified GB18030 content ("龍淵劍" -> "龙渊剑")
      const tradSearch = store.search({ query: "龍淵劍" });
      expect(tradSearch.available).toBe(true);
      expect(tradSearch.hits.length).toBeGreaterThan(0);
      expect(tradSearch.hits[0].workTitle).toBe("北境剑影");
      expect(tradSearch.hits[0].snippet).toContain("龙渊剑");

      // Search EPUB content and verify script tags were stripped
      const epubSearch = store.search({ query: "青霜剑" });
      expect(epubSearch.hits.length).toBeGreaterThan(0);
      expect(epubSearch.hits[0].workTitle).toBe("沧溟剑录");
      expect(epubSearch.hits[0].snippet).not.toContain("console.log");

      // Bidirectional pagination on UTF-8 multi-paragraph volume
      const midSearch = store.search({ query: "P14", workIds: [utf8Work.workId] });
      expect(midSearch.hits.length).toBeGreaterThan(0);
      const hit = midSearch.hits[0];

      const page1 = store.readRange({
        workId: hit.workId,
        volumeId: hit.volumeId,
        startOrdinal: 14,
        endOrdinal: 15,
        beforeCount: 4,
        afterCount: 4
      });
      expect(page1.startOrdinal).toBe(10);
      expect(page1.endOrdinal).toBe(19);
      expect(page1.hasMoreBefore).toBe(true);
      expect(page1.hasMoreAfter).toBe(true);

      const pageBefore = store.readRange({
        workId: hit.workId,
        volumeId: hit.volumeId,
        startOrdinal: 1,
        endOrdinal: 9,
        beforeCount: 0,
        afterCount: 0
      });
      expect(pageBefore.hasMoreBefore).toBe(false);
      expect(pageBefore.paragraphs[0].ordinal).toBe(1);

      const deleted = store.deleteWork(gbWork.workId);
      expect(deleted).toBe(true);
      expect(store.listOverview().works.some((w) => w.workId === gbWork.workId)).toBe(false);
    } finally {
      store.close();
    }
  });

  it("mounts external read-only reference-v2.sqlite for combined search and readRange, and handles invalid DB gracefully", () => {
    const dir = makeTempDir();
    const extDbPath = join(dir, "reference-v2.sqlite");
    buildMinimalExternalV2Db(extDbPath);

    const store = new ReferenceShelfStore({ dbPath: join(dir, "shelf.sqlite") });
    try {
      const overview = store.setExternalDbPath(extDbPath);
      expect(overview.externalWorksCount).toBe(1);
      expect(overview.externalDbError).toBeUndefined();
      expect(overview.works.some((w) => w.source === "external" && w.title === "外部拆书参考集")).toBe(
        true
      );

      // Traditional query against external DB
      const searchRes = store.search({ query: "玄鳥玉璽" });
      expect(searchRes.available).toBe(true);
      expect(searchRes.hits.length).toBeGreaterThan(0);
      const extHit = searchRes.hits.find((h) => h.source === "external");
      expect(extHit).toBeDefined();
      expect(extHit!.chapterTitle).toContain("第十二章");

      const range = store.readRange({
        workId: extHit!.workId,
        volumeId: extHit!.volumeId,
        source: "external",
        startOrdinal: extHit!.startOrdinal,
        endOrdinal: extHit!.endOrdinal,
        beforeCount: 1,
        afterCount: 1
      });
      expect(range.source).toBe("external");
      expect(range.paragraphs.length).toBe(4);
      expect(range.paragraphs[0].text).toContain("金銮殿");

      // Invalid external DB reports graceful error without throwing from listOverview
      const badPath = join(dir, "corrupt.sqlite");
      mkdirSync(dirnameSafe(badPath), { recursive: true });
      writeFileSync(badPath, "not a sqlite database");
      expect(() => store.setExternalDbPath(badPath)).toThrow();
      const errOverview = store.listOverview();
      expect(errOverview.externalDbError).toBeTruthy();
    } finally {
      store.close();
    }
  });
});

function dirnameSafe(p: string): string {
  return join(p, "..");
}
