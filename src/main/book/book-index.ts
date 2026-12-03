import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  CREATION_LOG_FILENAME,
  DEFAULT_MATERIAL_FOLDERS,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import {
  compileEntityMatcher,
  findFirstEntityOccurrencesInText,
  isGenericEntityTerm
} from "../../shared/entity-matcher";
import {
  cleanMarkdownForPrompt,
  extractWikiLinks,
  parseFrontmatterAliases,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import { classifyMaterialKind, rankAndSelectMaterials } from "../../shared/materials-rank";
import type {
  BacklinkHit,
  BookIndexData,
  BookNoteIndexItem,
  BookNoteKind,
  EntityDictionaryItem,
  ExpansionSyntaxOptions,
  MaterialCandidate,
  MaterialKind,
  OutgoingLinkHit,
  ResolvedMaterial,
  WorkspaceMode
} from "../../shared/types";
import { isSameOrInside, isStrictlyInside, SandboxError, walkMarkdownFiles } from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

const FORBIDDEN_DIRS = new Set([".git", ".obsidian", ".trash", ".novel-studio", "node_modules"]);
const ENTITY_SOURCE_FOLDERS = new Set(["人物", "人设", "角色", "设定", "世界观", "资料"]);
const MATERIAL_FOLDER_SET = new Set<string>(DEFAULT_MATERIAL_FOLDERS);

function toPosixRel(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).split(/[\\/]+/).join("/");
}

function summarizeMarkdown(raw: string, maxChars = 280): string {
  const cleaned = cleanMarkdownForPrompt(raw, { stripFrontmatter: true })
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

function classifyNoteKind(bookRelPath: string, frontmatterKind: unknown): BookNoteKind {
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

function collectBookMarkdownFiles(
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

function normalizeLinkLookup(rawTarget: string): { pathNoExt: string; baseName: string } {
  const withoutHeading = rawTarget.split("#")[0].trim().replace(/\\/g, "/");
  const pathNoExt = withoutHeading.replace(/\.md$/i, "").replace(/^\/+/, "").toLowerCase();
  const slashIdx = pathNoExt.lastIndexOf("/");
  const baseName = (slashIdx >= 0 ? pathNoExt.slice(slashIdx + 1) : pathNoExt).trim();
  return { pathNoExt, baseName };
}

function extractLineLinkTargets(line: string): string[] {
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

function formatLineSnippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 159).trimEnd()}…` : trimmed;
}

function computeLineStarts(normalizedText: string): number[] {
  const starts = [0];
  for (let i = 0; i < normalizedText.length; i++) {
    if (normalizedText.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineNumber(lineStarts: number[], offset: number): number {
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

function normalizeExplicitTerm(rawTarget: string, fallbackTitle: string): string {
  const withoutHeading = rawTarget.split("#")[0].trim().replace(/\\/g, "/");
  const noExt = withoutHeading.replace(/\.md$/i, "").replace(/^\/+/, "");
  const slashIdx = noExt.lastIndexOf("/");
  const base = (slashIdx >= 0 ? noExt.slice(slashIdx + 1) : noExt).trim();
  return base || fallbackTitle;
}

function buildEntityDictionary(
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

/**
 * Builds an in-memory note index, anti-eat-book entity dictionary, and bidirectional links map for one book.
 */
export function buildBookIndex(
  workspaceRoot: string,
  bookRoot: string,
  _mode: WorkspaceMode,
  bookId: string,
  opts: { expansionOptions?: ExpansionSyntaxOptions } = {}
): BookIndexData {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const files = collectBookMarkdownFiles(realWorkspaceRoot, realBookRoot);
  const parsedNotes: Array<{ note: BookNoteIndexItem; raw: string }> = [];

  for (const file of files) {
    let raw = "";
    try {
      raw = readFileSync(file.realFile, "utf8");
    } catch {
      continue;
    }
    const { frontmatter } = parseSimpleFrontmatter(raw);
    const name = basename(file.filename, ".md");
    const title =
      typeof frontmatter.title === "string" && frontmatter.title.trim()
        ? frontmatter.title.trim()
        : name;
    const aliases = parseFrontmatterAliases(raw);
    const kind = classifyNoteKind(file.bookRelPath, frontmatter.kind);
    const summary = summarizeMarkdown(raw, 280);
    const outgoingLinks = extractWikiLinks(raw);

    parsedNotes.push({
      note: {
        relPath: file.relPath,
        bookRelPath: file.bookRelPath,
        name,
        title,
        kind,
        aliases,
        summary,
        outgoingLinks
      },
      raw
    });
  }

  const notes = parsedNotes.map((p) => p.note);
  const entities = buildEntityDictionary(parsedNotes);
  const compiledMatcher = compileEntityMatcher(entities);

  // Build target lookup maps for fast backlink resolution
  const byRelPath = new Map<string, BookNoteIndexItem>();
  const byRelNoExt = new Map<string, BookNoteIndexItem>();
  const byBookRelNoExt = new Map<string, BookNoteIndexItem>();
  const byTerm = new Map<string, BookNoteIndexItem[]>();

  const pushTerm = (key: string, note: BookNoteIndexItem) => {
    const clean = key.trim().toLowerCase();
    if (!clean) return;
    const list = byTerm.get(clean) ?? [];
    if (!list.includes(note)) {
      list.push(note);
      byTerm.set(clean, list);
    }
  };

  for (const note of notes) {
    byRelPath.set(note.relPath, note);
    byRelNoExt.set(note.relPath.replace(/\.md$/i, "").toLowerCase(), note);
    byBookRelNoExt.set(note.bookRelPath.replace(/\.md$/i, "").toLowerCase(), note);
    pushTerm(note.name, note);
    pushTerm(note.title, note);
    for (const alias of note.aliases) {
      pushTerm(alias, note);
    }
  }

  const backlinksByTarget: Record<string, BacklinkHit[]> = {};
  const outgoingBySource: Record<string, OutgoingLinkHit[]> = {};

  for (const { note: sourceNote, raw } of parsedNotes) {
    const normalizedRaw = raw.replace(/\r\n?/g, "\n");
    const lines = normalizedRaw.split("\n");
    const seenPerLine = new Set<string>();
    const explicitTargetSet = new Set<string>();
    const outgoingByTarget = new Map<string, OutgoingLinkHit>();

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const targets = extractLineLinkTargets(line);
      if (targets.length === 0) continue;

      for (const rawTarget of targets) {
        const { pathNoExt, baseName } = normalizeLinkLookup(rawTarget);
        const matchedTargets: BookNoteIndexItem[] = [];

        const exactBook = byBookRelNoExt.get(pathNoExt);
        const exactWs = byRelNoExt.get(pathNoExt);
        if (exactBook) {
          matchedTargets.push(exactBook);
        } else if (exactWs) {
          matchedTargets.push(exactWs);
        } else if (baseName) {
          const byName = byTerm.get(baseName);
          if (byName) matchedTargets.push(...byName);
        }

        for (const targetNote of matchedTargets) {
          if (targetNote.relPath === sourceNote.relPath) continue;
          const snippet = formatLineSnippet(line);
          explicitTargetSet.add(targetNote.relPath);

          if (!outgoingByTarget.has(targetNote.relPath)) {
            outgoingByTarget.set(targetNote.relPath, {
              targetRelPath: targetNote.relPath,
              targetBookRelPath: targetNote.bookRelPath,
              targetTitle: targetNote.title,
              targetKind: targetNote.kind,
              term: normalizeExplicitTerm(rawTarget, targetNote.title),
              lineNumber: idx + 1,
              snippet,
              source: "wikilink"
            });
          }

          const dedupeKey = `${targetNote.relPath}::${idx + 1}`;
          if (seenPerLine.has(dedupeKey)) continue;
          seenPerLine.add(dedupeKey);

          const list = backlinksByTarget[targetNote.relPath] ?? [];
          list.push({
            sourceRelPath: sourceNote.relPath,
            sourceTitle: sourceNote.title,
            lineNumber: idx + 1,
            snippet,
            source: "wikilink"
          });
          backlinksByTarget[targetNote.relPath] = list;
        }
      }
    }

    const autoMatches = findFirstEntityOccurrencesInText(normalizedRaw, entities, {
      selfRelPath: sourceNote.relPath,
      compiledMatcher,
      expansionOptions: opts.expansionOptions
    });
    if (autoMatches.length > 0) {
      const lineStarts = computeLineStarts(normalizedRaw);
      for (const match of autoMatches) {
        const targetNote = byRelPath.get(match.entity.relPath);
        if (!targetNote || targetNote.relPath === sourceNote.relPath) continue;

        const lineNumber = offsetToLineNumber(lineStarts, match.from);
        const snippet = formatLineSnippet(lines[lineNumber - 1] ?? "");

        if (!outgoingByTarget.has(targetNote.relPath)) {
          outgoingByTarget.set(targetNote.relPath, {
            targetRelPath: targetNote.relPath,
            targetBookRelPath: targetNote.bookRelPath,
            targetTitle: targetNote.title,
            targetKind: targetNote.kind,
            term: match.entity.term,
            lineNumber,
            snippet,
            source: "auto"
          });
        }

        if (!explicitTargetSet.has(targetNote.relPath)) {
          const list = backlinksByTarget[targetNote.relPath] ?? [];
          list.push({
            sourceRelPath: sourceNote.relPath,
            sourceTitle: sourceNote.title,
            lineNumber,
            snippet,
            source: "auto"
          });
          backlinksByTarget[targetNote.relPath] = list;
        }
      }
    }

    if (outgoingByTarget.size > 0) {
      outgoingBySource[sourceNote.relPath] = Array.from(outgoingByTarget.values()).sort(
        (a, b) => a.lineNumber - b.lineNumber
      );
    }
  }

  return {
    bookId,
    notes,
    entities,
    backlinksByTarget,
    outgoingBySource
  };
}

function collectBookMaterialCandidates(workspaceRoot: string, bookRoot: string): MaterialCandidate[] {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const candidates: MaterialCandidate[] = [];
  const skipManuscript = new Set([MANUSCRIPT_DIR_NAME]);
  const topEntries = readdirSync(realBookRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );

  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || entry.name === MANUSCRIPT_DIR_NAME) continue;
    if (!MATERIAL_FOLDER_SET.has(entry.name)) continue;

    const realFolder = realpathSync(join(realBookRoot, entry.name));
    if (!isStrictlyInside(realBookRoot, realFolder)) continue;

    walkMarkdownFiles(realBookRoot, realFolder, entry.name, skipManuscript, (realFile, relPosix, filename) => {
      const rawContent = readFileSync(realFile, "utf8");
      const { frontmatter } = parseSimpleFrontmatter(rawContent);
      const baseName = basename(filename, ".md");
      const title =
        typeof frontmatter.title === "string" && frontmatter.title.trim()
          ? frontmatter.title.trim()
          : baseName;
      const aliases = parseFrontmatterAliases(rawContent);
      candidates.push({
        path: relPosix,
        name: title,
        rawContent,
        aliases,
        frontmatterKind: frontmatter.kind
      });
    });
  }

  return candidates;
}

/**
 * Ranks and selects relevant material notes (excluding 正文/) for Alt+E bracket expansion.
 */
export function resolveBookExpansionMaterials(
  workspaceRoot: string,
  bookRoot: string,
  opts: {
    prompt: string;
    before: string;
    after: string;
    maxTotalChars?: number;
    maxNoteChars?: number;
    maxNotes?: number;
  }
): ResolvedMaterial[] {
  const candidates = collectBookMaterialCandidates(workspaceRoot, bookRoot);
  return rankAndSelectMaterials(candidates, opts);
}

/**
 * Lists all available material notes inside a book (excluding 正文/) for manual picker selection.
 */
export function listBookMaterialsList(
  workspaceRoot: string,
  bookRoot: string
): ResolvedMaterial[] {
  const candidates = collectBookMaterialCandidates(workspaceRoot, bookRoot);
  const out: ResolvedMaterial[] = [];

  for (const item of candidates) {
    const cleaned = cleanMarkdownForPrompt(item.rawContent);
    if (!cleaned) continue;
    const kind = classifyMaterialKind(item.path, item.frontmatterKind);
    const excerpt = cleaned.length > 720 ? `${cleaned.slice(0, 719).trimEnd()}…` : cleaned;
    out.push({
      path: item.path,
      name: basename(item.path, ".md"),
      kind,
      title: item.name || basename(item.path, ".md"),
      excerpt,
      score: 0,
      matchedBy: "manual",
      selected: true
    });
  }

  return out;
}

export function resolveBookRootFromSnapshotBook(
  workspaceRoot: string,
  bookId: string
): string {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  if (!bookId || bookId === ".") return realWorkspaceRoot;
  const candidate = resolve(realWorkspaceRoot, bookId);
  if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `找不到作品目录: ${bookId}`);
  }
  const realBook = realpathSync(candidate);
  if (!isStrictlyInside(realWorkspaceRoot, realBook)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界");
  }
  return realBook;
}
