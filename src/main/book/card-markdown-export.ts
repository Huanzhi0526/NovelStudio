import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { BookCard, ExportCardToMdResult } from "../../shared/types";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  isStrictlyInside,
  SandboxError
} from "./book-sandbox-fs";
import {
  assertValidString,
  MAX_CARD_CONTENT_CHARS,
  MAX_CARD_TITLE_CHARS,
  MAX_DIRECT_EXPORT_MD_CHARS
} from "./card-validator";
import type { VaultBookAdapter } from "./vault-book-adapter";

const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/g;

function sanitizeCardExportBaseName(title: string): string {
  const cleaned = title
    .replace(INVALID_FILENAME_CHARS_RE, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim()
    .slice(0, 80);
  return cleaned || "未命名卡片";
}

function escapeYamlDoubleQuoted(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

export interface ExportBookCardToMdOptions {
  cardId?: string;
  title?: string;
  content?: string;
  targetDir?: string;
  bindOrigin?: boolean;
}

function validateCardExportTargetDir(
  adapter: VaultBookAdapter,
  targetDir?: string
): string {
  if (targetDir === undefined || !targetDir.trim()) {
    return "大纲";
  }

  assertSafePathInput(targetDir, "导出目录");
  if (
    isAbsolute(targetDir) ||
    targetDir.startsWith("/") ||
    targetDir.startsWith("\\") ||
    /^[A-Za-z]:/.test(targetDir)
  ) {
    throw new SandboxError("INVALID_PATH", "导出目录必须是相对路径");
  }
  const parts = targetDir.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new SandboxError("PATH_TRAVERSAL", "导出目录包含非法路径跳转");
  }
  if (parts.some((p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase())) {
    throw new SandboxError(
      "FORBIDDEN_MANUSCRIPT_WRITE",
      "禁止将卡片导出到正文目录（正文/ 严格只读）"
    );
  }
  if (parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止将卡片导出到隐藏目录");
  }
  if (!adapter.materialFolders.has(parts[0])) {
    throw new SandboxError(
      "FORBIDDEN_WRITE_PATH",
      "仅允许将卡片导出到设定/人物/大纲/资料等允许的资料目录"
    );
  }
  return parts.join("/");
}

/**
 * Exports a card from `.novel-studio/cards.json` (or direct multi-card markdown content)
 * as a standalone `.md` file inside an allowed non-manuscript material folder (never `正文/`).
 * When exporting an existing card with `bindOrigin !== false`, atomically updates its origin
 * to `{ kind: "doc-whole", relPath }` and returns the updated `card` and `collection`.
 */
export function exportBookCardToMarkdown(
  adapter: VaultBookAdapter,
  cardIdOrOptions: string | ExportBookCardToMdOptions,
  legacyTargetDir?: string
): ExportCardToMdResult {
  const isLegacyCall = typeof cardIdOrOptions === "string";
  const opts: ExportBookCardToMdOptions = isLegacyCall
    ? { cardId: cardIdOrOptions, targetDir: legacyTargetDir }
    : (cardIdOrOptions ?? {});

  let card: BookCard | undefined;
  const cleanId = typeof opts.cardId === "string" ? opts.cardId.trim() : "";
  if (isLegacyCall || cleanId) {
    const collection = adapter.readCards();
    card = collection.cards.find((c) => c.id === cleanId);
    if (!card) {
      throw new SandboxError("CARD_NOT_FOUND", `找不到指定卡片: ${opts.cardId ?? ""}`);
    }
  }

  const exportTitle = card
    ? (typeof opts.title === "string" && opts.title.trim()
        ? assertValidString(opts.title, "title").trim().slice(0, MAX_CARD_TITLE_CHARS)
        : card.title)
    : assertValidString(opts.title, "title").trim().slice(0, MAX_CARD_TITLE_CHARS);

  const rawContent =
    opts.content !== undefined
      ? assertValidString(opts.content, "content", true)
      : (card?.content ?? "");
  const maxContentBudget = card ? MAX_CARD_CONTENT_CHARS : MAX_DIRECT_EXPORT_MD_CHARS;
  if (rawContent.length > maxContentBudget) {
    throw new SandboxError(
      "INVALID_CONTENT",
      `导出内容超过 ${maxContentBudget.toLocaleString("en-US")} 字上限，请精简或分批导出`
    );
  }
  const exportContent = rawContent;

  const exportTags = card?.tags ?? [];
  const cleanTargetDir = validateCardExportTargetDir(adapter, opts.targetDir);

  const baseName = sanitizeCardExportBaseName(exportTitle);
  const targetDirAbs = resolve(adapter.bookRoot, ...cleanTargetDir.split("/"));
  assertNoSymlinkInChain(adapter.bookRoot, targetDirAbs);
  if (!existsSync(targetDirAbs)) {
    mkdirSync(targetDirAbs, { recursive: true });
  }
  const realTargetDir = realpathSync(targetDirAbs);
  if (!isStrictlyInside(adapter.bookRoot, realTargetDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "导出目标目录越界");
  }

  const fmLines = ["---", `title: "${escapeYamlDoubleQuoted(exportTitle)}"`];
  if (exportTags.length > 0) {
    fmLines.push(`tags: [${exportTags.map((t) => `"${escapeYamlDoubleQuoted(t)}"`).join(", ")}]`);
  }
  fmLines.push("---");

  const body = exportContent.trim();
  const mdContent = body
    ? `${fmLines.join("\n")}\n\n# ${exportTitle}\n\n${body}\n`
    : `${fmLines.join("\n")}\n\n# ${exportTitle}\n`;

  let relPath = "";
  let createdAbsPath = "";
  let created = false;
  for (let attempt = 1; attempt <= 1000; attempt++) {
    const fileName = attempt === 1 ? `${baseName}.md` : `${baseName} (${attempt}).md`;
    const candidateAbs = join(realTargetDir, fileName);
    if (!isStrictlyInside(adapter.bookRoot, candidateAbs)) {
      throw new SandboxError("PATH_TRAVERSAL", "导出文件路径越界");
    }
    try {
      writeFileSync(candidateAbs, mdContent, { encoding: "utf8", flag: "wx" });
      relPath = `${cleanTargetDir}/${fileName}`;
      createdAbsPath = candidateAbs;
      created = true;
      break;
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }
  if (!created || !relPath) {
    throw new SandboxError("EXPORT_CONFLICT", "导出目录中同名文件过多，请更换卡片标题后重试");
  }

  if (card && opts.bindOrigin !== false) {
    try {
      const latestCollection = adapter.readCards();
      const latestCard = latestCollection.cards.find((c) => c.id === card.id);
      if (!latestCard) {
        throw new SandboxError("CARD_NOT_FOUND", `找不到指定卡片: ${card.id}`);
      }
      const updatedRes = adapter.upsertCard({
        id: latestCard.id,
        title: latestCard.title,
        content: latestCard.content,
        color: latestCard.color,
        tags: latestCard.tags,
        ...(latestCard.pinnedTop !== undefined ? { pinnedTop: latestCard.pinnedTop } : {}),
        origin: { kind: "doc-whole", relPath }
      });
      return {
        relPath,
        title: exportTitle,
        card: updatedRes.card,
        collection: updatedRes.collection
      };
    } catch (err) {
      if (createdAbsPath) {
        try {
          rmSync(createdAbsPath, { force: true });
        } catch {
          // ignore rollback cleanup failure
        }
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new SandboxError(
        "EXPORT_BIND_FAILED",
        `自动绑定卡片来源失败，已回滚清理新建文档 ${relPath}：${detail}`
      );
    }
  }

  return {
    relPath,
    title: exportTitle
  };
}
