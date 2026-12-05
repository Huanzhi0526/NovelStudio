import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  CREATION_LOG_FILENAME,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import { computeLineDiff } from "../../shared/diff";
import { cleanMarkdownForPrompt, parseSimpleFrontmatter } from "../../shared/markdown-clean";
import { classifyMaterialKind } from "../../shared/materials-rank";
import type { FileWriteSnapshot } from "../../shared/types";
import {
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  resolveCanonicalBookRelPath,
  SandboxError,
  walkMarkdownFiles
} from "./book-sandbox-fs";
import { readVaultLog, readVaultMemory } from "./vault-memory-log-ops";
import {
  type ChapterEntry,
  FORBIDDEN_TOP_FOLDERS,
  type MaterialEntry,
  type ReadBookFileResult,
  type ReadMaterialResult,
  resolveVaultWritableTarget,
  type VaultWriteOptions
} from "./vault-path-ops";

export const MAX_MATERIAL_CHARS = 60_000;
export const MAX_WRITE_CHARS = 120_000;
const SKIP_MANUSCRIPT_SUBDIR = new Set([MANUSCRIPT_DIR_NAME]);
const EMPTY_SKIP_SET = new Set<string>();

export function listVaultMaterials(
  bookRoot: string,
  materialFolders: ReadonlySet<string>
): MaterialEntry[] {
  const items: MaterialEntry[] = [];
  const topEntries = readdirSync(bookRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );
  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || FORBIDDEN_TOP_FOLDERS.has(entry.name)) continue;
    if (!materialFolders.has(entry.name)) continue;
    const realFolder = realpathSync(join(bookRoot, entry.name));
    if (!isStrictlyInside(bookRoot, realFolder)) continue;
    walkMarkdownFiles(bookRoot, realFolder, entry.name, SKIP_MANUSCRIPT_SUBDIR, (realFile, relPosix, name) => {
      const raw = readFileSync(realFile, "utf8");
      const { frontmatter } = parseSimpleFrontmatter(raw);
      const kind = classifyMaterialKind(relPosix, frontmatter.kind);
      const title =
        typeof frontmatter.title === "string" && frontmatter.title.trim()
          ? frontmatter.title.trim()
          : basename(name, ".md");
      const aliases = Array.isArray(frontmatter.aliases) ? frontmatter.aliases : [];
      items.push({ id: relPosix, docId: relPosix, title, kind, aliases, path: relPosix });
    });
  }
  return items;
}

export function listVaultWorkspaceFiles(
  bookRoot: string,
  materialFolders: ReadonlySet<string>
): {
  materials: Array<Pick<MaterialEntry, "path" | "title" | "kind" | "aliases">>;
  chapters: ChapterEntry[];
} {
  const materials = listVaultMaterials(bookRoot, materialFolders).map((m) => ({
    path: m.path,
    title: m.title,
    kind: m.kind,
    aliases: m.aliases
  }));
  const chapters: ChapterEntry[] = [];
  const manuscriptDir = join(bookRoot, MANUSCRIPT_DIR_NAME);
  if (
    existsSync(manuscriptDir) &&
    !lstatSync(manuscriptDir).isSymbolicLink() &&
    statSync(manuscriptDir).isDirectory()
  ) {
    const realDir = realpathSync(manuscriptDir);
    if (isStrictlyInside(bookRoot, realDir)) {
      walkMarkdownFiles(bookRoot, realDir, MANUSCRIPT_DIR_NAME, EMPTY_SKIP_SET, (_real, relPosix, name) => {
        chapters.push({ path: relPosix, title: basename(name, ".md") });
      });
    }
  }
  return { materials, chapters };
}

export function readVaultMaterial(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  docId: string
): ReadMaterialResult {
  assertSafePathInput(docId, "设定文档");
  if (isAbsolute(docId)) {
    throw new SandboxError("INVALID_PATH", "设定文档标识必须为相对路径");
  }
  const parts = docId.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) {
    throw new SandboxError("FORBIDDEN_READ_PATH", "设定文档必须位于允许的设定子目录中");
  }
  const topFolder = parts[0];
  if (FORBIDDEN_TOP_FOLDERS.has(topFolder) || topFolder.startsWith(".") || !materialFolders.has(topFolder)) {
    throw new SandboxError("FORBIDDEN_READ_PATH", "只能读取本书设定目录中的资料，禁止读取正文或越界文件");
  }
  if (parts.includes(MANUSCRIPT_DIR_NAME) || parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止读取正文目录或隐藏目录");
  }
  if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new SandboxError("INVALID_EXTENSION", "仅支持读取 Markdown (.md) 设定文档");
  }

  const candidate = resolve(bookRoot, ...parts);
  const { canonicalAbs } = resolveCanonicalBookRelPath(bookRoot, candidate, {
    allowManuscript: false,
    allowConfigJson: false
  });
  if (!existsSync(canonicalAbs) || !statSync(canonicalAbs).isFile()) {
    throw new SandboxError("FILE_NOT_FOUND", `找不到指定的设定文档: ${docId}`);
  }
  const realTarget = realpathSync(canonicalAbs);
  if (!isStrictlyInside(bookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "设定文档路径越界");
  }

  const raw = readFileSync(realTarget, "utf8");
  const { frontmatter } = parseSimpleFrontmatter(raw);
  const normalizedId = parts.join("/");
  const kind = classifyMaterialKind(normalizedId, frontmatter.kind);
  const title =
    typeof frontmatter.title === "string" && frontmatter.title.trim()
      ? frontmatter.title.trim()
      : basename(parts[parts.length - 1], ".md");
  const cleaned = cleanMarkdownForPrompt(raw, { stripFrontmatter: true });
  return {
    id: normalizedId,
    docId: normalizedId,
    title,
    kind,
    text: cleaned.slice(0, MAX_MATERIAL_CHARS),
    truncated: cleaned.length > MAX_MATERIAL_CHARS
  };
}

export function readVaultBookFile(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  agentsMdPath: string,
  logMdPath: string,
  relPath: string
): ReadBookFileResult {
  assertSafePathInput(relPath, "作品文件");
  if (isAbsolute(relPath)) {
    throw new SandboxError("INVALID_PATH", "作品文件路径必须为相对路径");
  }
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止读取隐藏目录或无效路径");
  }
  if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new SandboxError("INVALID_EXTENSION", "仅支持读取 Markdown (.md) 文件");
  }

  const normalizedRel = parts.join("/");
  const isAgents = parts.length === 1 && parts[0] === AGENTS_FILENAME;
  const isLog = parts.length === 1 && parts[0] === CREATION_LOG_FILENAME;
  const isMaterial =
    parts.length >= 2 && materialFolders.has(parts[0]) && !parts.includes(MANUSCRIPT_DIR_NAME);
  const isChapter = parts.length >= 2 && parts[0] === MANUSCRIPT_DIR_NAME;

  if (!isAgents && !isLog && !isMaterial && !isChapter) {
    throw new SandboxError(
      "FORBIDDEN_READ_PATH",
      "仅支持读取设定资料、AGENTS.md、创作日志.md 或显式指定的正文/*.md"
    );
  }

  const candidate = resolve(bookRoot, ...parts);
  resolveCanonicalBookRelPath(bookRoot, candidate, {
    allowManuscript: isChapter,
    allowConfigJson: false
  });
  if (!existsSync(candidate)) {
    if (isAgents) {
      const tpl = readVaultMemory(bookRoot, agentsMdPath);
      return { path: normalizedRel, title: AGENTS_FILENAME, kind: "memory", content: tpl, text: tpl, existed: false, truncated: false };
    }
    if (isLog) {
      const logInfo = readVaultLog(bookRoot, logMdPath);
      return { path: normalizedRel, title: CREATION_LOG_FILENAME, kind: "log", content: logInfo.text, text: logInfo.text, existed: false, truncated: false };
    }
    throw new SandboxError("FILE_NOT_FOUND", `找不到指定文件: ${normalizedRel}`);
  }
  if (!statSync(candidate).isFile()) {
    throw new SandboxError("NOT_A_FILE", `目标不是文件: ${normalizedRel}`);
  }

  const realTarget = realpathSync(candidate);
  if (!isStrictlyInside(bookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品文件路径越界");
  }

  const raw = readFileSync(realTarget, "utf8");
  const text = raw.slice(0, MAX_MATERIAL_CHARS);
  const { frontmatter } = parseSimpleFrontmatter(raw);
  const kind = isAgents
    ? "memory"
    : isLog
      ? "log"
      : isChapter
        ? "chapter"
        : classifyMaterialKind(normalizedRel, frontmatter.kind);
  const title =
    typeof frontmatter.title === "string" && frontmatter.title.trim()
      ? frontmatter.title.trim()
      : basename(parts[parts.length - 1], ".md");

  return {
    path: normalizedRel,
    title,
    kind,
    content: text,
    text,
    existed: true,
    truncated: raw.length > MAX_MATERIAL_CHARS
  };
}

export function writeVaultMaterialFile(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  relPath: string,
  content: string,
  options: VaultWriteOptions = {}
): FileWriteSnapshot {
  const { normalizedRel, targetAbs } = resolveVaultWritableTarget(
    bookRoot,
    materialFolders,
    relPath,
    options
  );
  if (typeof content !== "string" || content.includes("\0") || content.length > MAX_WRITE_CHARS) {
    throw new SandboxError("INVALID_CONTENT", `文件内容无效或超过 ${MAX_WRITE_CHARS} 字`);
  }

  let existedBefore = false;
  let beforeContent = "";
  if (existsSync(targetAbs)) {
    if (!statSync(targetAbs).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
    }
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
    }
    existedBefore = true;
    beforeContent = readFileSync(realTarget, "utf8");
  }

  options.onBeforeWrite?.({
    relPath: normalizedRel,
    existedBefore,
    beforeContent,
    afterContent: content
  });

  atomicWriteInsideRoot(bookRoot, targetAbs, content);
  return { relPath: normalizedRel, existedBefore, beforeContent, afterContent: content, ...computeLineDiff(beforeContent, content) };
}

export function patchVaultMaterialFile(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  relPath: string,
  target: string,
  replacement: string,
  options: VaultWriteOptions = {}
): FileWriteSnapshot {
  const { normalizedRel, targetAbs } = resolveVaultWritableTarget(
    bookRoot,
    materialFolders,
    relPath,
    options
  );
  if (typeof target !== "string" || !target.length) {
    throw new SandboxError("INVALID_PATCH_TARGET", "patch target 不能为空");
  }
  if (typeof replacement !== "string" || replacement.includes("\0")) {
    throw new SandboxError("INVALID_CONTENT", "patch replacement 无效");
  }
  if (!existsSync(targetAbs) || !statSync(targetAbs).isFile()) {
    throw new SandboxError("FILE_NOT_FOUND", `找不到待修改文件: ${normalizedRel}`);
  }
  const realTarget = realpathSync(targetAbs);
  if (!isStrictlyInside(bookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
  }

  const beforeContent = readFileSync(realTarget, "utf8");
  let sourceForMatch = beforeContent;
  let matchTarget = target;
  let matchReplacement = replacement;

  if (!sourceForMatch.includes(matchTarget)) {
    const normSource = beforeContent.replace(/\r\n?/g, "\n");
    const normTarget = target.replace(/\r\n?/g, "\n");
    if (normSource.includes(normTarget)) {
      sourceForMatch = normSource;
      matchTarget = normTarget;
      matchReplacement = replacement.replace(/\r\n?/g, "\n");
    } else {
      throw new SandboxError("PATCH_TARGET_NOT_FOUND", `未在 ${normalizedRel} 中找到匹配片段，请先读取最新内容后再局部修改`);
    }
  }

  const firstIdx = sourceForMatch.indexOf(matchTarget);
  if (sourceForMatch.indexOf(matchTarget, firstIdx + matchTarget.length) >= 0) {
    throw new SandboxError("PATCH_TARGET_AMBIGUOUS", `目标片段在 ${normalizedRel} 中出现多次，请提供更多上下文以唯一匹配`);
  }

  const afterContent =
    sourceForMatch.slice(0, firstIdx) + matchReplacement + sourceForMatch.slice(firstIdx + matchTarget.length);
  if (afterContent.length > MAX_WRITE_CHARS) {
    throw new SandboxError("INVALID_CONTENT", `修改后文件内容超过 ${MAX_WRITE_CHARS} 字上限`);
  }

  options.onBeforeWrite?.({
    relPath: normalizedRel,
    existedBefore: true,
    beforeContent,
    afterContent
  });

  atomicWriteInsideRoot(bookRoot, targetAbs, afterContent);
  return { relPath: normalizedRel, existedBefore: true, beforeContent, afterContent, ...computeLineDiff(beforeContent, afterContent) };
}
