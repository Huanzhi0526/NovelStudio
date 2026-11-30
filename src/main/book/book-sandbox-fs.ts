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
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { BOOK_CONFIG_DIR } from "../../shared/brand";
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
  const parent = dirname(targetAbs);
  assertExistingAncestorsInside(bookRoot, targetAbs);
  try {
    if (lstatSync(targetAbs).isSymbolicLink()) {
      throw new SandboxError("PATH_TRAVERSAL", "禁止写入或覆盖符号链接目标");
    }
  } catch (err) {
    if (err instanceof SandboxError) throw err;
  }
  mkdirSync(parent, { recursive: true });
  const realParent = realpathSync(parent);
  if (!isSameOrInside(bookRoot, realParent)) {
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
  const configDir = resolve(bookRoot, BOOK_CONFIG_DIR);
  if (existsSync(configDir)) {
    const realConfigDir = realpathSync(configDir);
    if (!isStrictlyInside(bookRoot, realConfigDir)) {
      throw new SandboxError("PATH_TRAVERSAL", `${BOOK_CONFIG_DIR} 目录越界`);
    }
  }
  return resolve(configDir, filename);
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
  const targetAbs = resolveBookConfigFile(bookRoot, filename);
  let existedBefore = false;
  let beforeContent = "";
  if (existsSync(targetAbs)) {
    if (!statSync(targetAbs).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${relPath}`);
    }
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
    }
    existedBefore = true;
    beforeContent = readFileSync(realTarget, "utf8");
  }

  const afterContent = `${JSON.stringify(payload, null, 2)}\n`;
  atomicWriteInsideRoot(bookRoot, targetAbs, afterContent);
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
