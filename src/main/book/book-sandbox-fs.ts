import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  BOARD_CONFIG_FILENAME,
  BOARD_LEGACY_BACKUP_FILENAME,
  BOOK_CONFIG_DIR,
  BOOK_PREFS_FILENAME,
  CARDS_CONFIG_FILENAME,
  FORESHADOWS_CONFIG_FILENAME,
  MANUSCRIPT_DIR_NAME,
  ORDER_CONFIG_FILENAME
} from "../../shared/brand";
import { computeLineDiff } from "../../shared/diff";
import type { FileWriteSnapshot } from "../../shared/types";
import { BookConfigValidationError } from "./book-config-schema";

export class SandboxError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SandboxError";
    this.code = code;
  }
}

export interface LogEntryItem {
  header: string;
  title: string;
  body: string;
  raw: string;
}

export function assertSafePathInput(raw: string, label: string): void {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new SandboxError("INVALID_PATH", `${label}路径无效`);
  }
  const segments = raw.split(/[\\/]+/).filter(Boolean);
  if (segments.includes("..")) {
    throw new SandboxError("PATH_TRAVERSAL", `${label}路径不允许包含上级目录跳转 (..)`);
  }
}

export function isStrictlyInside(parentReal: string, childReal: string): boolean {
  const rel = relative(parentReal, childReal);
  return Boolean(rel) && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel);
}

export function isSameOrInside(parentReal: string, targetReal: string): boolean {
  return targetReal === parentReal || isStrictlyInside(parentReal, targetReal);
}

export function assertNoSymlinkInChain(realRoot: string, targetAbs: string): void {
  const normRoot = resolve(realRoot);
  const normTarget = resolve(targetAbs);
  if (!isSameOrInside(normRoot, normTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标路径越界");
  }
  try {
    if (lstatSync(normRoot).isSymbolicLink()) {
      throw new SandboxError("SYMLINK_FORBIDDEN", "根目录不能为符号链接");
    }
  } catch (err) {
    if (err instanceof SandboxError) throw err;
  }

  const rel = relative(normRoot, normTarget);
  if (!rel || rel === ".") return;

  const segments = rel.split(/[\\/]+/).filter(Boolean);
  let cur = normRoot;
  for (const seg of segments) {
    cur = join(cur, seg);
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        throw new SandboxError("SYMLINK_FORBIDDEN", `禁止通过符号链接访问路径: ${rel}`);
      }
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        break;
      }
      throw err;
    }
  }
}

export function resolveCanonicalBookRelPath(
  realBookRoot: string,
  targetAbs: string,
  options: { allowManuscript?: boolean; allowConfigJson?: boolean } = {}
): { canonicalAbs: string; canonicalRel: string } {
  const normRoot = resolve(realBookRoot);
  assertNoSymlinkInChain(normRoot, targetAbs);

  const tail: string[] = [];
  let cur = resolve(targetAbs);
  while (!existsSync(cur)) {
    const next = dirname(cur);
    if (next === cur) break;
    tail.unshift(basename(cur));
    cur = next;
  }
  if (!existsSync(cur)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标路径祖先目录不存在或越界");
  }
  const realAncestor = realpathSync(cur);
  if (!isSameOrInside(normRoot, realAncestor)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标路径越界");
  }

  const canonicalAbs = tail.length > 0 ? resolve(realAncestor, ...tail) : realAncestor;
  if (!isStrictlyInside(normRoot, canonicalAbs)) {
    throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
  }

  const canonicalRel = relative(normRoot, canonicalAbs).split(sep).join("/");
  const canonParts = canonicalRel.split("/").filter(Boolean);
  const isAllowedConfig =
    Boolean(options.allowConfigJson) &&
    canonParts.length === 2 &&
    canonParts[0] === BOOK_CONFIG_DIR &&
    (canonParts[1] === BOARD_CONFIG_FILENAME ||
      canonParts[1] === BOARD_LEGACY_BACKUP_FILENAME ||
      canonParts[1] === ORDER_CONFIG_FILENAME ||
      canonParts[1] === BOOK_PREFS_FILENAME ||
      canonParts[1] === FORESHADOWS_CONFIG_FILENAME ||
      canonParts[1] === CARDS_CONFIG_FILENAME);

  if (!isAllowedConfig && canonParts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止访问隐藏目录或系统目录");
  }
  if (
    !options.allowManuscript &&
    canonParts.some((p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase())
  ) {
    throw new SandboxError(
      "FORBIDDEN_MANUSCRIPT_WRITE",
      "禁止写入正文目录（正文/ 严格只读，请由作者在编辑器中亲自撰写修改）"
    );
  }

  return { canonicalAbs, canonicalRel };
}

export function assertExistingAncestorsInside(bookRoot: string, targetAbs: string): void {
  let cur = dirname(targetAbs);
  while (!existsSync(cur)) {
    const next = dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  if (existsSync(cur)) {
    const realAncestor = realpathSync(cur);
    if (!isSameOrInside(bookRoot, realAncestor)) {
      throw new SandboxError("PATH_TRAVERSAL", "目标路径越界");
    }
  }
}

export function atomicWriteInsideRoot(bookRoot: string, targetAbs: string, content: string): void {
  const realRoot = realpathSync(resolve(bookRoot));
  const parent = dirname(targetAbs);
  assertNoSymlinkInChain(realRoot, targetAbs);
  assertExistingAncestorsInside(realRoot, targetAbs);
  mkdirSync(parent, { recursive: true });
  assertNoSymlinkInChain(realRoot, targetAbs);
  const realParent = realpathSync(parent);
  if (!isSameOrInside(realRoot, realParent)) {
    throw new SandboxError("PATH_TRAVERSAL", "写入父目录越界");
  }
  const tmp = `${targetAbs}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, targetAbs);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

export function resolveBookConfigFile(bookRoot: string, filename: string): string {
  const realRoot = realpathSync(resolve(bookRoot));
  const targetAbs = resolve(realRoot, BOOK_CONFIG_DIR, filename);
  resolveCanonicalBookRelPath(realRoot, targetAbs, {
    allowManuscript: false,
    allowConfigJson: true
  });
  return targetAbs;
}

export function parseJsonConfigFile(realPath: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(realPath, "utf8")) as unknown;
  } catch {
    throw new BookConfigValidationError("INVALID_JSON", `${label} 不是合法的 JSON`);
  }
}

export function writeBookConfigJson(
  bookRoot: string,
  filename: string,
  relPath: string,
  payload: unknown
): FileWriteSnapshot {
  const realRoot = realpathSync(resolve(bookRoot));
  const targetAbs = resolveBookConfigFile(realRoot, filename);
  resolveCanonicalBookRelPath(realRoot, targetAbs, {
    allowManuscript: false,
    allowConfigJson: true
  });
  let existedBefore = false;
  let beforeContent = "";
  if (existsSync(targetAbs)) {
    if (!statSync(targetAbs).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${relPath}`);
    }
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(realRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
    }
    existedBefore = true;
    beforeContent = readFileSync(realTarget, "utf8");
  }

  const afterContent = `${JSON.stringify(payload, null, 2)}\n`;
  atomicWriteInsideRoot(realRoot, targetAbs, afterContent);
  const diff = computeLineDiff(beforeContent, afterContent);
  return {
    relPath,
    existedBefore,
    beforeContent,
    afterContent,
    ...diff
  };
}

export function walkMarkdownFiles(
  bookRoot: string,
  folderPath: string,
  relPrefix: string,
  skipDirNames: ReadonlySet<string>,
  onFile: (realFile: string, relPosix: string, filename: string) => void
): void {
  const entries = readdirSync(folderPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(folderPath, entry.name);
    const relPosix = `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (skipDirNames.has(entry.name)) continue;
      const realDir = realpathSync(fullPath);
      if (!isStrictlyInside(bookRoot, realDir)) continue;
      walkMarkdownFiles(bookRoot, realDir, relPosix, skipDirNames, onFile);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      const realFile = realpathSync(fullPath);
      if (!isStrictlyInside(bookRoot, realFile)) continue;
      onFile(realFile, relPosix, entry.name);
    }
  }
}

export function formatLocalTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseLogEntries(raw: string): LogEntryItem[] {
  const normalized = String(raw ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const entries: Array<{ header: string; title: string; lines: string[] }> = [];
  let current: { header: string; title: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (line.startsWith("### ")) {
      if (current) entries.push(current);
      const header = line.slice(4).trim();
      const sepIdx = header.indexOf(" · ");
      const title = sepIdx >= 0 ? header.slice(sepIdx + 3).trim() : header;
      current = { header, title, lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) entries.push(current);

  return entries.map((e) => ({
    header: e.header,
    title: e.title,
    body: e.lines.slice(1).join("\n").trim(),
    raw: e.lines.join("\n").trim()
  }));
}
