import { randomUUID } from "node:crypto";
import type { Paragraph as DocxParagraph } from "docx";
import { APP_NAME } from "../../shared/brand";

export interface CollectedChapter {
  relPath: string;
  title: string;
  paragraphs: string[];
  wordCount: number;
  hasLeadingH1?: boolean;
  emitHeading?: boolean;
}

export interface CollectedVolume {
  name: string;
  relPath: string;
  chapters: CollectedChapter[];
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildTxtExport(
  bookTitle: string,
  author: string,
  volumes: readonly CollectedVolume[]
): string {
  const lines: string[] = [bookTitle];
  if (author) lines.push(`作者：${author}`);
  lines.push("");

  for (const vol of volumes) {
    if (vol.name) {
      lines.push(`=== ${vol.name} ===`, "");
    }
    for (const chap of vol.chapters) {
      if (chap.emitHeading !== false) {
        lines.push(chap.title, "");
      }
      for (const p of chap.paragraphs) {
        lines.push(`　　${p}`);
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export async function buildEpubExport(
  bookTitle: string,
  author: string,
  volumes: readonly CollectedVolume[]
): Promise<Buffer> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });

  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`
  );

  zip.file(
    "OEBPS/styles.css",
    `body { font-family: "Noto Serif CJK SC", "Source Han Serif SC", serif; line-height: 1.85; margin: 1.2em; }
h1, h2 { font-weight: 700; margin: 1.2em 0 0.8em; }
p { text-indent: 2em; margin: 0 0 0.75em; }
.volume-label { font-size: 0.9em; opacity: 0.7; margin-bottom: 0.3em; text-indent: 0; }
`
  );

  const chapterItems: Array<{ id: string; href: string; title: string; volumeName: string }> = [];
  let seq = 0;

  for (const vol of volumes) {
    for (const chap of vol.chapters) {
      seq += 1;
      const id = `chap_${String(seq).padStart(4, "0")}`;
      const href = `chapter-${String(seq).padStart(4, "0")}.xhtml`;
      const bodyParas = chap.paragraphs.map((p) => `  <p>${escapeXml(p)}</p>`).join("\n");
      const volLine = vol.name ? `  <p class="volume-label">${escapeXml(vol.name)}</p>\n` : "";
      const headingLine =
        chap.emitHeading !== false ? `  <h2>${escapeXml(chap.title)}</h2>\n` : "";

      zip.file(
        `OEBPS/${href}`,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(chap.title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${volLine}${headingLine}${bodyParas}
</body>
</html>
`
      );
      chapterItems.push({ id, href, title: chap.title, volumeName: vol.name });
    }
  }

  const navLis = chapterItems
    .map(
      (c) =>
        `      <li><a href="${c.href}">${escapeXml(c.volumeName ? `${c.volumeName} · ${c.title}` : c.title)}</a></li>`
    )
    .join("\n");

  zip.file(
    "OEBPS/nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8"/>
  <title>目录 - ${escapeXml(bookTitle)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${navLis}
    </ol>
  </nav>
</body>
</html>
`
  );

  const bookUuid = `urn:uuid:${randomUUID()}`;
  const navPoints = chapterItems
    .map(
      (c, i) => `    <navPoint id="navPoint-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>${escapeXml(c.title)}</text></navLabel>
      <content src="${c.href}"/>
    </navPoint>`
    )
    .join("\n");

  zip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${bookUuid}"/>
  </head>
  <docTitle><text>${escapeXml(bookTitle)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`
  );

  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifestChaps = chapterItems
    .map((c) => `    <item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`)
    .join("\n");
  const spineChaps = chapterItems.map((c) => `    <itemref idref="${c.id}"/>`).join("\n");

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${bookUuid}</dc:identifier>
    <dc:title>${escapeXml(bookTitle)}</dc:title>
    <dc:creator>${escapeXml(author || "佚名")}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>
${manifestChaps}
  </manifest>
  <spine toc="ncx">
${spineChaps}
  </spine>
</package>
`
  );

  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function buildDocxExport(
  bookTitle: string,
  author: string,
  volumes: readonly CollectedVolume[]
): Promise<Buffer> {
  const { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } = await import("docx");
  const children: DocxParagraph[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 400, after: 180 },
      children: [new TextRun({ text: bookTitle, bold: true, size: 40 })]
    })
  ];

  if (author) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 480 },
        children: [new TextRun({ text: `作者：${author}`, size: 24 })]
      })
    );
  }

  for (const vol of volumes) {
    if (vol.name) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 360, after: 180 },
          children: [new TextRun({ text: vol.name, bold: true, size: 32 })]
        })
      );
    }
    for (const chap of vol.chapters) {
      if (chap.emitHeading !== false) {
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 280, after: 140 },
            children: [new TextRun({ text: chap.title, bold: true, size: 26 })]
          })
        );
      }
      for (const p of chap.paragraphs) {
        children.push(
          new Paragraph({
            indent: { firstLine: 420 },
            spacing: { after: 120, line: 360 },
            children: [new TextRun({ text: p, size: 22 })]
          })
        );
      }
    }
  }

  const doc = new Document({
    title: bookTitle,
    creator: author || APP_NAME,
    sections: [{ children }]
  });
  return Packer.toBuffer(doc);
}
