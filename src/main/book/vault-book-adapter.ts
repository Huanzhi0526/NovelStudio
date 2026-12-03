import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  BOARD_CONFIG_FILENAME,
  BOARD_LEGACY_BACKUP_FILENAME,
  BOOK_CONFIG_DIR,
  BOOK_PREFS_FILENAME,
  CARDS_CONFIG_FILENAME,
  CREATION_LOG_FILENAME,
  DEFAULT_LOG_TEMPLATE,
  DEFAULT_MATERIAL_FOLDERS,
  DEFAULT_MEMORY_TEMPLATE,
  MANUSCRIPT_DIR_NAME,
  ORDER_CONFIG_FILENAME
} from "../../shared/brand";
import { computeLineDiff, type ComputeLineDiffOptions } from "../../shared/diff";
import { cleanMarkdownForPrompt, parseSimpleFrontmatter } from "../../shared/markdown-clean";
import { classifyMaterialKind } from "../../shared/materials-rank";
import type {
  BoardPatchOp,
  BookCard,
  BookCardCollection,
  BookCardUpsertInput,
  BookOrderConfig,
  BookPreferences,
  BookVisualBoard,
  FileWriteSnapshot,
  LineDiffResult,
  MaterialKind
} from "../../shared/types";
import {
  importLegacyCanvasFilesIntoBoard,
  migrateBoardV1ToV2,
  migrateBoardV2ToV3
} from "./board-migration";
import {
  applyBoardPatch,
  BookConfigValidationError,
  createDefaultBookPrefs,
  createEmptyBoard,
  createEmptyOrder,
  validateBoardV1,
  validateBoardV2,
  validateBoardV3,
  validateBookPrefs,
  validateOrderConfig
} from "./book-config-schema";
import {
  CARDS_REL_PATH,
  deleteBookCard,
  readBookCards,
  upsertBookCard,
  validateCardCollection
} from "./card-store";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  atomicWriteInsideRoot,
  formatLocalTimestamp,
  isStrictlyInside,
  type LogEntryItem,
  parseJsonConfigFile,
  parseLogEntries,
  resolveBookConfigFile,
  resolveCanonicalBookRelPath,
  SandboxError,
  walkMarkdownFiles,
  writeBookConfigJson
} from "./book-sandbox-fs";

export { SandboxError, type LogEntryItem };

const MAX_MATERIAL_CHARS = 60_000;
const MAX_WRITE_CHARS = 120_000;
const MAX_MEMORY_CHARS = 60_000;
const FORBIDDEN_TOP_FOLDERS = new Set([MANUSCRIPT_DIR_NAME, ".obsidian", ".trash", ".git"]);
const SKIP_MANUSCRIPT_SUBDIR = new Set([MANUSCRIPT_DIR_NAME]);
const EMPTY_SKIP_SET = new Set<string>();
const BOARD_REL_PATH = `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`;

export interface VaultBookAdapterOptions {
  bookRoot: string;
  vaultDir?: string | null;
  materialFolders?: readonly string[];
}

export interface MaterialEntry {
  id: string;
  docId: string;
  title: string;
  kind: MaterialKind;
  aliases: string[];
  path: string;
}

export interface ChapterEntry {
  path: string;
  title: string;
}

export interface ReadMaterialResult {
  id: string;
  docId: string;
  title: string;
  kind: MaterialKind;
  text: string;
  truncated: boolean;
}

export interface ReadBookFileResult {
  path: string;
  title: string;
  kind: MaterialKind | "memory" | "log" | "chapter";
  content: string;
  text: string;
  existed: boolean;
  truncated: boolean;
}

export interface RestoreSnapshotInput {
  relPath: string;
  existedBefore: boolean;
  beforeContent?: string;
}

/**
 * Controlled single-book sandbox adapter.
 * Enforces realpath boundary locks, hard read-only protection on 正文/,
 * controlled atomic writes/patches in material folders + AGENTS.md + 创作日志.md,
 * and schema-validated access to .novel-studio/ configs.
 */
export class VaultBookAdapter {
  readonly bookRoot: string;
  readonly vaultDir: string | null;
  readonly materialFolders: Set<string>;
  readonly agentsMdPath: string;
  readonly logMdPath: string;

  constructor(options: VaultBookAdapterOptions) {
    const { bookRoot, vaultDir = null, materialFolders = DEFAULT_MATERIAL_FOLDERS } = options;
    assertSafePathInput(bookRoot, "作品目录");
    if (!isAbsolute(bookRoot)) {
      throw new SandboxError("INVALID_PATH", "作品目录必须是绝对路径");
    }
    const resolvedBook = resolve(bookRoot);
    if (!existsSync(resolvedBook) || !statSync(resolvedBook).isDirectory()) {
      throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
    }
    this.bookRoot = realpathSync(resolvedBook);

    if (vaultDir) {
      assertSafePathInput(vaultDir, "书库根目录");
      if (!isAbsolute(vaultDir)) {
        throw new SandboxError("INVALID_PATH", "书库根目录必须是绝对路径");
      }
      const resolvedVault = resolve(vaultDir);
      if (!existsSync(resolvedVault) || !statSync(resolvedVault).isDirectory()) {
        throw new SandboxError("VAULT_NOT_FOUND", `书库根目录不存在: ${vaultDir}`);
      }
      this.vaultDir = realpathSync(resolvedVault);
      if (!isStrictlyInside(this.vaultDir, this.bookRoot)) {
        throw new SandboxError("PATH_TRAVERSAL", "作品目录必须位于当前书库目录内");
      }
    } else {
      this.vaultDir = null;
    }

    const folderList = materialFolders.length > 0 ? materialFolders : DEFAULT_MATERIAL_FOLDERS;
    this.materialFolders = new Set(
      folderList
        .map((f) => String(f ?? "").trim())
        .filter((f) => f && !f.startsWith(".") && !FORBIDDEN_TOP_FOLDERS.has(f))
    );
    this.agentsMdPath = join(this.bookRoot, AGENTS_FILENAME);
    this.logMdPath = join(this.bookRoot, CREATION_LOG_FILENAME);
  }

  listMaterials(): MaterialEntry[] {
    const items: MaterialEntry[] = [];
    const topEntries = readdirSync(this.bookRoot, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );
    for (const entry of topEntries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || FORBIDDEN_TOP_FOLDERS.has(entry.name)) continue;
      if (!this.materialFolders.has(entry.name)) continue;
      const realFolder = realpathSync(join(this.bookRoot, entry.name));
      if (!isStrictlyInside(this.bookRoot, realFolder)) continue;
      walkMarkdownFiles(this.bookRoot, realFolder, entry.name, SKIP_MANUSCRIPT_SUBDIR, (realFile, relPosix, name) => {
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

  listWorkspaceFiles(): {
    materials: Array<Pick<MaterialEntry, "path" | "title" | "kind" | "aliases">>;
    chapters: ChapterEntry[];
  } {
    const materials = this.listMaterials().map((m) => ({
      path: m.path,
      title: m.title,
      kind: m.kind,
      aliases: m.aliases
    }));
    const chapters: ChapterEntry[] = [];
    const manuscriptDir = join(this.bookRoot, MANUSCRIPT_DIR_NAME);
    if (
      existsSync(manuscriptDir) &&
      !lstatSync(manuscriptDir).isSymbolicLink() &&
      statSync(manuscriptDir).isDirectory()
    ) {
      const realDir = realpathSync(manuscriptDir);
      if (isStrictlyInside(this.bookRoot, realDir)) {
        walkMarkdownFiles(this.bookRoot, realDir, MANUSCRIPT_DIR_NAME, EMPTY_SKIP_SET, (_real, relPosix, name) => {
          chapters.push({ path: relPosix, title: basename(name, ".md") });
        });
      }
    }
    return { materials, chapters };
  }

  readMaterial(docId: string): ReadMaterialResult {
    assertSafePathInput(docId, "设定文档");
    if (isAbsolute(docId)) {
      throw new SandboxError("INVALID_PATH", "设定文档标识必须为相对路径");
    }
    const parts = docId.split(/[\\/]+/).filter(Boolean);
    if (parts.length < 2) {
      throw new SandboxError("FORBIDDEN_READ_PATH", "设定文档必须位于允许的设定子目录中");
    }
    const topFolder = parts[0];
    if (FORBIDDEN_TOP_FOLDERS.has(topFolder) || topFolder.startsWith(".") || !this.materialFolders.has(topFolder)) {
      throw new SandboxError("FORBIDDEN_READ_PATH", "只能读取本书设定目录中的资料，禁止读取正文或越界文件");
    }
    if (parts.includes(MANUSCRIPT_DIR_NAME) || parts.some((p) => p.startsWith("."))) {
      throw new SandboxError("FORBIDDEN_PATH", "禁止读取正文目录或隐藏目录");
    }
    if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
      throw new SandboxError("INVALID_EXTENSION", "仅支持读取 Markdown (.md) 设定文档");
    }

    const candidate = resolve(this.bookRoot, ...parts);
    const { canonicalAbs } = resolveCanonicalBookRelPath(this.bookRoot, candidate, {
      allowManuscript: false,
      allowConfigJson: false
    });
    if (!existsSync(canonicalAbs) || !statSync(canonicalAbs).isFile()) {
      throw new SandboxError("FILE_NOT_FOUND", `找不到指定的设定文档: ${docId}`);
    }
    const realTarget = realpathSync(canonicalAbs);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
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

  readBookFile(relPath: string): ReadBookFileResult {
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
      parts.length >= 2 && this.materialFolders.has(parts[0]) && !parts.includes(MANUSCRIPT_DIR_NAME);
    const isChapter = parts.length >= 2 && parts[0] === MANUSCRIPT_DIR_NAME;

    if (!isAgents && !isLog && !isMaterial && !isChapter) {
      throw new SandboxError(
        "FORBIDDEN_READ_PATH",
        "仅支持读取设定资料、AGENTS.md、创作日志.md 或显式指定的正文/*.md"
      );
    }

    const candidate = resolve(this.bookRoot, ...parts);
    resolveCanonicalBookRelPath(this.bookRoot, candidate, {
      allowManuscript: isChapter,
      allowConfigJson: false
    });
    if (!existsSync(candidate)) {
      if (isAgents) {
        const tpl = this.readMemory();
        return { path: normalizedRel, title: AGENTS_FILENAME, kind: "memory", content: tpl, text: tpl, existed: false, truncated: false };
      }
      if (isLog) {
        const logInfo = this.readLog();
        return { path: normalizedRel, title: CREATION_LOG_FILENAME, kind: "log", content: logInfo.text, text: logInfo.text, existed: false, truncated: false };
      }
      throw new SandboxError("FILE_NOT_FOUND", `找不到指定文件: ${normalizedRel}`);
    }
    if (!statSync(candidate).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标不是文件: ${normalizedRel}`);
    }

    const realTarget = realpathSync(candidate);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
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

  computeLineDiff(beforeText: string, afterText: string, opts?: ComputeLineDiffOptions): LineDiffResult {
    return computeLineDiff(beforeText, afterText, opts);
  }

  writeMaterialFile(relPath: string, content: string): FileWriteSnapshot {
    const { normalizedRel, targetAbs } = this.resolveWritableTarget(relPath);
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
      if (!isStrictlyInside(this.bookRoot, realTarget)) {
        throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
      }
      existedBefore = true;
      beforeContent = readFileSync(realTarget, "utf8");
    }

    atomicWriteInsideRoot(this.bookRoot, targetAbs, content);
    return { relPath: normalizedRel, existedBefore, beforeContent, afterContent: content, ...this.computeLineDiff(beforeContent, content) };
  }

  patchMaterialFile(relPath: string, target: string, replacement: string): FileWriteSnapshot {
    const { normalizedRel, targetAbs } = this.resolveWritableTarget(relPath);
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
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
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

    atomicWriteInsideRoot(this.bookRoot, targetAbs, afterContent);
    return { relPath: normalizedRel, existedBefore: true, beforeContent, afterContent, ...this.computeLineDiff(beforeContent, afterContent) };
  }

  readCurrentFileForConflictCheck(relPath: string): { exists: boolean; content: string | null } {
    assertSafePathInput(relPath, "检查文件");
    const normRel = relPath.split(/[\\/]+/).filter(Boolean).join("/");
    if (normRel === BOARD_REL_PATH || normRel === CARDS_REL_PATH) {
      const cfgFile = normRel === CARDS_REL_PATH ? CARDS_CONFIG_FILENAME : BOARD_CONFIG_FILENAME;
      const targetAbs = resolveBookConfigFile(this.bookRoot, cfgFile);
      resolveCanonicalBookRelPath(this.bookRoot, targetAbs, {
        allowManuscript: false,
        allowConfigJson: true
      });
      if (!existsSync(targetAbs)) return { exists: false, content: null };
      if (!statSync(targetAbs).isFile()) {
        throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normRel}`);
      }
      return { exists: true, content: readFileSync(realpathSync(targetAbs), "utf8") };
    }

    const { normalizedRel, targetAbs } = this.resolveWritableTarget(relPath);
    if (!existsSync(targetAbs)) {
      return { exists: false, content: null };
    }
    if (!statSync(targetAbs).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
    }
    return { exists: true, content: readFileSync(realpathSync(targetAbs), "utf8") };
  }

  restoreSnapshot(input: RestoreSnapshotInput): { relPath: string; restored: boolean; existedBefore: boolean } {
    assertSafePathInput(input.relPath, "快照路径");
    const normRel = input.relPath.split(/[\\/]+/).filter(Boolean).join("/");
    if (normRel === BOARD_REL_PATH) {
      return this.restoreBoardSnapshot(input);
    }
    if (normRel === CARDS_REL_PATH) {
      return this.restoreConfigJsonSnapshot(
        input,
        CARDS_CONFIG_FILENAME,
        CARDS_REL_PATH,
        validateCardCollection
      );
    }

    const { normalizedRel, targetAbs } = this.resolveWritableTarget(input.relPath);
    if (!input.existedBefore) {
      try {
        const lst = lstatSync(targetAbs);
        if (lst.isSymbolicLink()) {
          throw new SandboxError("SYMLINK_FORBIDDEN", "禁止删除符号链接目标");
        }
        if (lst.isDirectory()) {
          throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
        }
        const realTarget = realpathSync(targetAbs);
        if (!isStrictlyInside(this.bookRoot, realTarget)) {
          throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
        }
        rmSync(targetAbs, { force: true });
      } catch (err) {
        if (err instanceof SandboxError) throw err;
        if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) {
          throw err;
        }
      }
      return { relPath: normalizedRel, restored: true, existedBefore: false };
    }

    const beforeContent = input.beforeContent ?? "";
    if (typeof beforeContent !== "string" || beforeContent.includes("\0")) {
      throw new SandboxError("INVALID_SNAPSHOT", "快照内容无效，无法恢复");
    }
    atomicWriteInsideRoot(this.bookRoot, targetAbs, beforeContent);
    return { relPath: normalizedRel, restored: true, existedBefore: true };
  }

  readMemory(): string {
    assertNoSymlinkInChain(this.bookRoot, this.agentsMdPath);
    if (!existsSync(this.agentsMdPath)) return DEFAULT_MEMORY_TEMPLATE;
    const realTarget = realpathSync(this.agentsMdPath);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "AGENTS.md 路径越界");
    }
    return readFileSync(realTarget, "utf8");
  }

  writeMemory(text: string): string {
    if (typeof text !== "string" || !text.trim() || text.length > MAX_MEMORY_CHARS || text.includes("\0")) {
      throw new SandboxError("INVALID_CONTENT", "记忆内容无效或超过60000字");
    }
    resolveCanonicalBookRelPath(this.bookRoot, this.agentsMdPath, {
      allowManuscript: false,
      allowConfigJson: false
    });
    atomicWriteInsideRoot(this.bookRoot, this.agentsMdPath, text);
    return this.agentsMdPath;
  }

  readLog(opts: { limitEntries?: number } = {}): {
    path: string;
    existed: boolean;
    text: string;
    entries: LogEntryItem[];
    totalEntries: number;
  } {
    assertNoSymlinkInChain(this.bookRoot, this.logMdPath);
    if (!existsSync(this.logMdPath)) {
      return { path: CREATION_LOG_FILENAME, existed: false, text: DEFAULT_LOG_TEMPLATE, entries: [], totalEntries: 0 };
    }
    const realTarget = realpathSync(this.logMdPath);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "创作日志路径越界");
    }
    const raw = readFileSync(realTarget, "utf8");
    const allEntries = parseLogEntries(raw);
    const { limitEntries } = opts;
    if (typeof limitEntries === "number" && Number.isInteger(limitEntries) && limitEntries > 0) {
      const sliced = allEntries.slice(-limitEntries);
      return {
        path: CREATION_LOG_FILENAME,
        existed: true,
        text: sliced.map((e) => e.raw).join("\n\n"),
        entries: sliced,
        totalEntries: allEntries.length
      };
    }
    return { path: CREATION_LOG_FILENAME, existed: true, text: raw, entries: allEntries, totalEntries: allEntries.length };
  }

  appendLog(opts: { title: string; content: string; timestamp?: string }): FileWriteSnapshot & { entry: LogEntryItem } {
    const cleanTitle = String(opts.title ?? "").trim();
    const cleanContent = String(opts.content ?? "").trim();
    if (!cleanTitle || !cleanContent) {
      throw new SandboxError("INVALID_LOG_ENTRY", "创作日志标题和内容不能为空");
    }
    const ts = typeof opts.timestamp === "string" && opts.timestamp.trim() ? opts.timestamp.trim() : formatLocalTimestamp();
    const entryText = `### ${ts} · ${cleanTitle}\n${cleanContent}`;
    const current = existsSync(this.logMdPath) ? this.readLog().text : DEFAULT_LOG_TEMPLATE;
    const nextContent = `${current.replace(/\s+$/, "")}\n\n${entryText}\n`;
    const writeResult = this.writeMaterialFile(CREATION_LOG_FILENAME, nextContent);
    return { ...writeResult, entry: { header: `${ts} · ${cleanTitle}`, title: cleanTitle, body: cleanContent, raw: entryText } };
  }

  private migrateAndPersistLegacyBoard(
    legacyRec: Record<string, unknown>,
    options?: { saveBackupIfMissing?: boolean; rawLegacyJson?: string }
  ): { board: BookVisualBoard; snapshot: FileWriteSnapshot } {
    const v2 =
      legacyRec.version === 1
        ? migrateBoardV1ToV2(validateBoardV1(legacyRec))
        : validateBoardV2(legacyRec);
    const existingCards = this.readCards();
    const { board: rawV3, migratedCards } = migrateBoardV2ToV3(v2, existingCards);
    const validatedV3 = validateBoardV3(rawV3);

    let nextCollection: BookCardCollection | null = null;
    if (migratedCards.length > 0) {
      const existingIds = new Set(existingCards.cards.map((c) => c.id));
      const mergedCards = [...existingCards.cards];
      for (const card of migratedCards) {
        if (!existingIds.has(card.id)) {
          existingIds.add(card.id);
          mergedCards.push(card);
        }
      }
      // Preflight validate BOTH cards.json and board.json before writing either file
      nextCollection = validateCardCollection({
        version: 1,
        updatedAt: new Date().toISOString(),
        cards: mergedCards
      });
    }

    if (options?.saveBackupIfMissing) {
      const backupAbs = resolveBookConfigFile(this.bookRoot, BOARD_LEGACY_BACKUP_FILENAME);
      if (!existsSync(backupAbs)) {
        const backupText =
          options.rawLegacyJson ?? `${JSON.stringify(legacyRec, null, 2)}\n`;
        atomicWriteInsideRoot(this.bookRoot, backupAbs, backupText);
      }
    }

    if (nextCollection) {
      writeBookConfigJson(
        this.bookRoot,
        CARDS_CONFIG_FILENAME,
        CARDS_REL_PATH,
        nextCollection
      );
    }
    const snapshot = writeBookConfigJson(
      this.bookRoot,
      BOARD_CONFIG_FILENAME,
      BOARD_REL_PATH,
      validatedV3
    );
    return { board: validatedV3, snapshot };
  }

  private restoreBoardSnapshot(
    input: RestoreSnapshotInput
  ): { relPath: string; restored: boolean; existedBefore: boolean } {
    const targetAbs = resolveBookConfigFile(this.bookRoot, BOARD_CONFIG_FILENAME);
    resolveCanonicalBookRelPath(this.bookRoot, targetAbs, {
      allowManuscript: false,
      allowConfigJson: true
    });
    if (!input.existedBefore) {
      return this.restoreConfigJsonSnapshot(
        input,
        BOARD_CONFIG_FILENAME,
        BOARD_REL_PATH,
        validateBoardV3
      );
    }
    const beforeContent = input.beforeContent ?? "";
    if (typeof beforeContent !== "string" || beforeContent.includes("\0")) {
      throw new SandboxError("INVALID_SNAPSHOT", "board.json 快照内容无效，无法恢复");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(beforeContent) as unknown;
    } catch {
      throw new BookConfigValidationError("INVALID_JSON", "board.json 快照不是合法 JSON");
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (rec.version === 1 || rec.version === 2) {
        this.migrateAndPersistLegacyBoard(rec, {
          saveBackupIfMissing: true,
          rawLegacyJson: beforeContent
        });
        return { relPath: BOARD_REL_PATH, restored: true, existedBefore: true };
      }
    }
    const normalizedJson = `${JSON.stringify(validateBoardV3(parsed), null, 2)}\n`;
    atomicWriteInsideRoot(this.bookRoot, targetAbs, normalizedJson);
    return { relPath: BOARD_REL_PATH, restored: true, existedBefore: true };
  }

  readBoard(): BookVisualBoard {
    const targetAbs = resolveBookConfigFile(this.bookRoot, BOARD_CONFIG_FILENAME);
    let board: BookVisualBoard;

    if (!existsSync(targetAbs)) {
      board = createEmptyBoard();
    } else {
      const realTarget = realpathSync(targetAbs);
      if (!isStrictlyInside(this.bookRoot, realTarget)) {
        throw new SandboxError("PATH_TRAVERSAL", "board.json 路径越界");
      }
      const parsed = parseJsonConfigFile(realTarget, "board.json");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        if (rec.version === 1 || rec.version === 2) {
          const rawLegacyJson = readFileSync(realTarget, "utf8");
          board = this.migrateAndPersistLegacyBoard(rec, {
            saveBackupIfMissing: true,
            rawLegacyJson
          }).board;
        } else {
          board = validateBoardV3(parsed);
        }
      } else {
        board = validateBoardV3(parsed);
      }
    }

    const legacyCanvasDir = join(this.bookRoot, "白板");
    if (
      existsSync(legacyCanvasDir) &&
      !lstatSync(legacyCanvasDir).isSymbolicLink() &&
      statSync(legacyCanvasDir).isDirectory()
    ) {
      try {
        const existingCards = this.readCards();
        const canvasImport = importLegacyCanvasFilesIntoBoard(
          this.bookRoot,
          board,
          existingCards
        );
        if (canvasImport.skippedFiles.length > 0) {
          console.warn(
            "[NovelStudio] Skipped legacy .canvas files during import:",
            canvasImport.skippedFiles
          );
        }
        if (canvasImport.changed) {
          const validatedBoard = validateBoardV3(canvasImport.board);
          const validatedCards =
            canvasImport.newCards.length > 0
              ? validateCardCollection(canvasImport.cards)
              : null;
          if (validatedCards) {
            writeBookConfigJson(
              this.bookRoot,
              CARDS_CONFIG_FILENAME,
              CARDS_REL_PATH,
              validatedCards
            );
          }
          writeBookConfigJson(
            this.bookRoot,
            BOARD_CONFIG_FILENAME,
            BOARD_REL_PATH,
            validatedBoard
          );
          return validatedBoard;
        }
      } catch (err) {
        // Non-fatal: never block reading an otherwise valid board.json due to legacy .canvas import errors.
        console.warn("[NovelStudio] Legacy .canvas auto-import skipped due to error:", err);
      }
    }

    return board;
  }

  writeBoard(board: unknown): FileWriteSnapshot {
    if (board && typeof board === "object" && !Array.isArray(board)) {
      const rec = board as Record<string, unknown>;
      if (rec.version === 1 || rec.version === 2) {
        return this.migrateAndPersistLegacyBoard(rec).snapshot;
      }
    }
    return writeBookConfigJson(
      this.bookRoot,
      BOARD_CONFIG_FILENAME,
      BOARD_REL_PATH,
      validateBoardV3(board)
    );
  }

  patchBoard(ops: ReadonlyArray<BoardPatchOp>): FileWriteSnapshot & { board: BookVisualBoard } {
    const nextBoard = applyBoardPatch(this.readBoard(), ops);
    const snapshot = writeBookConfigJson(this.bookRoot, BOARD_CONFIG_FILENAME, BOARD_REL_PATH, nextBoard);
    return { ...snapshot, board: nextBoard };
  }

  readCards(): BookCardCollection {
    return readBookCards(this.bookRoot);
  }

  writeCards(collection: unknown): FileWriteSnapshot {
    return writeBookConfigJson(
      this.bookRoot,
      CARDS_CONFIG_FILENAME,
      CARDS_REL_PATH,
      validateCardCollection(collection)
    );
  }

  upsertCard(
    input: BookCardUpsertInput
  ): FileWriteSnapshot & { card: BookCard; collection: BookCardCollection } {
    const res = upsertBookCard(this.bookRoot, input);
    return { ...res.snapshot, card: res.card, collection: res.collection };
  }

  deleteCard(id: string): FileWriteSnapshot & { deleted: boolean; collection: BookCardCollection } {
    const res = deleteBookCard(this.bookRoot, id);
    if (res.snapshot) {
      return { ...res.snapshot, deleted: res.deleted, collection: res.collection };
    }
    return {
      relPath: CARDS_REL_PATH,
      existedBefore: false,
      beforeContent: "",
      afterContent: "",
      addedLines: 0,
      removedLines: 0,
      diffLines: [],
      deleted: false,
      collection: res.collection
    };
  }

  readOrder(): BookOrderConfig {
    const targetAbs = resolveBookConfigFile(this.bookRoot, ORDER_CONFIG_FILENAME);
    if (!existsSync(targetAbs)) return createEmptyOrder();
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "order.json 路径越界");
    }
    return validateOrderConfig(parseJsonConfigFile(realTarget, "order.json"));
  }

  writeOrder(order: unknown): FileWriteSnapshot {
    return writeBookConfigJson(
      this.bookRoot,
      ORDER_CONFIG_FILENAME,
      `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`,
      validateOrderConfig(order)
    );
  }

  readBookPrefs(): BookPreferences {
    const targetAbs = resolveBookConfigFile(this.bookRoot, BOOK_PREFS_FILENAME);
    if (!existsSync(targetAbs)) return createDefaultBookPrefs();
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(this.bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "book.json 路径越界");
    }
    return validateBookPrefs(parseJsonConfigFile(realTarget, "book.json"));
  }

  writeBookPrefs(prefs: unknown): FileWriteSnapshot {
    return writeBookConfigJson(
      this.bookRoot,
      BOOK_PREFS_FILENAME,
      `${BOOK_CONFIG_DIR}/${BOOK_PREFS_FILENAME}`,
      validateBookPrefs(prefs)
    );
  }

  private restoreConfigJsonSnapshot(
    input: RestoreSnapshotInput,
    filename: string,
    relPath: string,
    validator: (parsed: unknown) => unknown
  ): { relPath: string; restored: boolean; existedBefore: boolean } {
    const targetAbs = resolveBookConfigFile(this.bookRoot, filename);
    resolveCanonicalBookRelPath(this.bookRoot, targetAbs, {
      allowManuscript: false,
      allowConfigJson: true
    });
    if (!input.existedBefore) {
      try {
        const lst = lstatSync(targetAbs);
        if (lst.isSymbolicLink()) {
          throw new SandboxError("SYMLINK_FORBIDDEN", "禁止删除符号链接目标");
        }
        const realTarget = realpathSync(targetAbs);
        if (!isStrictlyInside(this.bookRoot, realTarget)) {
          throw new SandboxError("PATH_TRAVERSAL", `${filename} 路径越界`);
        }
        rmSync(targetAbs, { force: true });
      } catch (err) {
        if (err instanceof SandboxError) throw err;
        if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) {
          throw err;
        }
      }
      return { relPath, restored: true, existedBefore: false };
    }

    const beforeContent = input.beforeContent ?? "";
    if (typeof beforeContent !== "string" || beforeContent.includes("\0")) {
      throw new SandboxError("INVALID_SNAPSHOT", `${filename} 快照内容无效，无法恢复`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(beforeContent) as unknown;
    } catch {
      throw new BookConfigValidationError("INVALID_JSON", `${filename} 快照不是合法 JSON`);
    }
    const normalizedJson = `${JSON.stringify(validator(parsed), null, 2)}\n`;
    atomicWriteInsideRoot(this.bookRoot, targetAbs, normalizedJson);
    return { relPath, restored: true, existedBefore: true };
  }

  resolveBookPath(
    relPath: string,
    options: { allowManuscript?: boolean; allowConfigJson?: boolean } = {}
  ): { normalizedRel: string; targetAbs: string; canonicalRel: string } {
    assertSafePathInput(relPath, "作品文件");
    if (isAbsolute(relPath)) {
      throw new SandboxError("INVALID_PATH", "文件路径必须为相对路径");
    }
    const parts = relPath.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) {
      throw new SandboxError("INVALID_PATH", "文件路径为空");
    }
    const candidateAbs = resolve(this.bookRoot, ...parts);
    const { canonicalAbs, canonicalRel } = resolveCanonicalBookRelPath(this.bookRoot, candidateAbs, options);
    return {
      normalizedRel: parts.join("/"),
      targetAbs: canonicalAbs,
      canonicalRel
    };
  }

  private resolveWritableTarget(relPath: string): { normalizedRel: string; targetAbs: string } {
    assertSafePathInput(relPath, "写入文件");
    if (isAbsolute(relPath)) {
      throw new SandboxError("INVALID_PATH", "写入文件路径必须为相对路径");
    }
    const parts = relPath.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) {
      throw new SandboxError("INVALID_PATH", "写入文件路径为空");
    }
    if (parts.some((p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase())) {
      throw new SandboxError(
        "FORBIDDEN_MANUSCRIPT_WRITE",
        "禁止写入正文目录（正文/ 严格只读，请由作者在编辑器中亲自撰写修改）"
      );
    }
    if (parts.some((p) => p.startsWith("."))) {
      throw new SandboxError("FORBIDDEN_PATH", "禁止写入隐藏目录或系统目录");
    }
    if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
      throw new SandboxError("INVALID_EXTENSION", "仅允许写入 Markdown (.md) 文件");
    }

    const isMetaDoc = parts.length === 1 && (parts[0] === AGENTS_FILENAME || parts[0] === CREATION_LOG_FILENAME);
    const isMaterial = parts.length >= 2 && this.materialFolders.has(parts[0]);
    if (!isMetaDoc && !isMaterial) {
      throw new SandboxError("FORBIDDEN_WRITE_PATH", "仅允许写入设定/人物/大纲目录、AGENTS.md 或 创作日志.md");
    }

    const { targetAbs, canonicalRel } = this.resolveBookPath(parts.join("/"), {
      allowManuscript: false,
      allowConfigJson: false
    });
    const canonParts = canonicalRel.split("/").filter(Boolean);
    const canonIsMeta =
      canonParts.length === 1 && (canonParts[0] === AGENTS_FILENAME || canonParts[0] === CREATION_LOG_FILENAME);
    const canonIsMaterial = canonParts.length >= 2 && this.materialFolders.has(canonParts[0]);
    if (!canonIsMeta && !canonIsMaterial) {
      throw new SandboxError("FORBIDDEN_WRITE_PATH", "规范化后路径不在允许写入的设定或记忆范围内");
    }

    return { normalizedRel: canonicalRel, targetAbs };
  }
}
