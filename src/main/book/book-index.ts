import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  compileEntityMatcher,
  findFirstEntityOccurrencesInText
} from "../../shared/entity-matcher";
import {
  extractAliasesFromFrontmatter,
  extractWikiLinks,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import type {
  BacklinkHit,
  BookIndexData,
  BookNoteIndexItem,
  ExpansionSyntaxOptions,
  OutgoingLinkHit,
  WorkspaceMode
} from "../../shared/types";
import {
  listBookMaterialsList,
  resolveBookExpansionMaterials
} from "./book-expansion-materials";
import {
  buildEntityDictionary,
  classifyNoteKind,
  collectBookMarkdownFiles,
  computeLineStarts,
  extractLineLinkTargets,
  formatLineSnippet,
  normalizeExplicitTerm,
  normalizeLinkLookup,
  offsetToLineNumber,
  summarizeMarkdown
} from "./book-index-helpers";
import { isSameOrInside, isStrictlyInside, SandboxError } from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

export { listBookMaterialsList, resolveBookExpansionMaterials };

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
    const { frontmatter, body } = parseSimpleFrontmatter(raw);
    const name = basename(file.filename, ".md");
    const title =
      typeof frontmatter.title === "string" && frontmatter.title.trim()
        ? frontmatter.title.trim()
        : name;
    const aliases = extractAliasesFromFrontmatter(frontmatter);
    const kind = classifyNoteKind(file.bookRelPath, frontmatter.kind);
    const summary = summarizeMarkdown(body, 280, false);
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
