import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  AGENTS_FILENAME,
  CREATION_LOG_FILENAME,
  DEFAULT_MATERIAL_FOLDERS,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import { isGenericEntityTerm } from "../../shared/entity-matcher";
import { cleanMarkdownForPrompt } from "../../shared/markdown-clean";
import { classifyMaterialKind } from "../../shared/materials-rank";
import type {
  BookNoteIndexItem,
  BookNoteKind,
  EntityDictionaryItem,
  MaterialKind
} from "../../shared/types";
import { isStrictlyInside } from "./book-sandbox-fs";

const FORBIDDEN_DIRS = new Set([".git", ".obsidian", ".trash", ".novel-studio", "node_modules"]);
const ENTITY_SOURCE_FOLDERS = new Set(["人物", "人设", "角色", "设定", "世界观", "资料"]);
const MATERIAL_FOLDER_SET = new Set<string>(DEFAULT_MATERIAL_FOLDERS);

function toPosixRel(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).split(/[\\/]+/).join("/");
}

export function summarizeMarkdown(body: string, maxChars = 280, stripFrontmatter = false): string {
  const cleaned = cleanMarkdownForPrompt(body, { stripFrontmatter })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  let end = maxChars - 1;
  if (end > 0 && cleaned.charCodeAt(end - 1) >= 0xd800 && cleaned.charCodeAt(end - 1) <= 0xdbff) {
    end--;
  }
  return `${cleaned.slice(0, Math.max(0, end)).trimEnd()}…`;
}

export function classifyNoteKind(bookRelPath: string, frontmatterKind: unknown): BookNoteKind {
  if (bookRelPath === AGENTS_FILENAME) return "memory";
  if (bookRelPath === CREATION_LOG_FILENAME) return "log";
  const top = bookRelPath.split("/")[0] ?? "";
  if (top === MANUSCRIPT_DIR_NAME) return "chapter";
  if (MATERIAL_FOLDER_SET.has(top)) {
    return classifyMaterialKind(bookRelPath, frontmatterKind);
  }
  if (
    frontmatterKind === "outline" ||
    frontmatterKind === "character" ||
    frontmatterKind === "setting"
  ) {
    return frontmatterKind;
  }
  return "other";
}

export function collectBookMarkdownFiles(
  realWorkspaceRoot: string,
  realBookRoot: string
): Array<{ realFile: string; relPath: string; bookRelPath: string; filename: string }> {
  const collected: Array<{ realFile: string; relPath: string; bookRelPath: string; filename: string }> = [];

  const walk = (dirReal: string): void => {
    const entries = readdirSync(dirReal, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || FORBIDDEN_DIRS.has(entry.name)) continue;
      const fullPath = join(dirReal, entry.name);
      let realEntry: string;
      let st;
      try {
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isStrictlyInside(realBookRoot, realEntry)) continue;
      if (st.isDirectory()) {
        walk(realEntry);
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        collected.push({
          realFile: realEntry,
          relPath: toPosixRel(realWorkspaceRoot, realEntry),
          bookRelPath: toPosixRel(realBookRoot, realEntry),
          filename: entry.name
        });
      }
    }
  };

  walk(realBookRoot);
  return collected;
}

export function normalizeLinkLookup(rawTarget: string): { pathNoExt: string; baseName: string } {
  const withoutHeading = rawTarget.split("#")[0].trim().replace(/\\/g, "/");
  const pathNoExt = withoutHeading.replace(/\.md$/i, "").replace(/^\/+/, "").toLowerCase();
  const slashIdx = pathNoExt.lastIndexOf("/");
  const baseName = (slashIdx >= 0 ? pathNoExt.slice(slashIdx + 1) : pathNoExt).trim();
  return { pathNoExt, baseName };
}

export function extractLineLinkTargets(line: string): string[] {
  const targets: string[] = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > 0 && line[m.index - 1] === "!") continue;
    const inner = m[1];
    const pipeIdx = inner.indexOf("|");
    const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    if (target) targets.push(target);
  }
  return targets;
}

export function formatLineSnippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 159).trimEnd()}…` : trimmed;
}

export function computeLineStarts(normalizedText: string): number[] {
  const starts = [0];
  for (let i = 0; i < normalizedText.length; i++) {
    if (normalizedText.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToLineNumber(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

export function normalizeExplicitTerm(rawTarget: string, fallbackTitle: string): string {
  const withoutHeading = rawTarget.split("#")[0].trim().replace(/\\/g, "/");
  const noExt = withoutHeading.replace(/\.md$/i, "").replace(/^\/+/, "");
  const slashIdx = noExt.lastIndexOf("/");
  const base = (slashIdx >= 0 ? noExt.slice(slashIdx + 1) : noExt).trim();
  return base || fallbackTitle;
}

export function buildEntityDictionary(
  rawEntries: Array<{ note: BookNoteIndexItem }>
): EntityDictionaryItem[] {
  const byTermLower = new Map<string, EntityDictionaryItem>();

  for (const { note } of rawEntries) {
    const topFolder = note.bookRelPath.split("/")[0] ?? "";
    if (!ENTITY_SOURCE_FOLDERS.has(topFolder)) continue;
    if (note.kind !== "character" && note.kind !== "setting" && note.kind !== "outline") continue;

    const kind: MaterialKind = note.kind;
    const candidates = [note.name, note.title, ...note.aliases];
    for (const rawTerm of candidates) {
      const term = rawTerm.trim();
      if (term.length < 2) continue;
      if (isGenericEntityTerm(term)) continue;
      const key = term.toLowerCase();
      if (!byTermLower.has(key)) {
        byTermLower.set(key, {
          term,
          relPath: note.relPath,
          bookRelPath: note.bookRelPath,
          title: note.title,
          kind,
          summary: note.summary,
          aliases: note.aliases
        });
      }
    }
  }

  return Array.from(byTermLower.values()).sort(
    (a, b) => b.term.length - a.term.length || a.term.localeCompare(b.term, "zh-CN")
  );
}
