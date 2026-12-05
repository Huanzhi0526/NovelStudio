import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { DEFAULT_MATERIAL_FOLDERS, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import {
  cleanMarkdownForPrompt,
  extractAliasesFromFrontmatter,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import { classifyMaterialKind, rankAndSelectMaterials } from "../../shared/materials-rank";
import type { MaterialCandidate, ResolvedMaterial } from "../../shared/types";
import { isSameOrInside, isStrictlyInside, SandboxError, walkMarkdownFiles } from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

const MATERIAL_FOLDER_SET = new Set<string>(DEFAULT_MATERIAL_FOLDERS);

export function collectBookMaterialCandidates(
  workspaceRoot: string,
  bookRoot: string
): MaterialCandidate[] {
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
      const aliases = extractAliasesFromFrontmatter(frontmatter);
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
