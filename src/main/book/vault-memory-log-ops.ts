import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
  CREATION_LOG_FILENAME,
  DEFAULT_LOG_TEMPLATE,
  DEFAULT_MEMORY_TEMPLATE
} from "../../shared/brand";
import type { FileWriteSnapshot } from "../../shared/types";
import {
  assertNoSymlinkInChain,
  atomicWriteInsideRoot,
  formatLocalTimestamp,
  isStrictlyInside,
  type LogEntryItem,
  parseLogEntries,
  resolveCanonicalBookRelPath,
  SandboxError
} from "./book-sandbox-fs";

const MAX_MEMORY_CHARS = 60_000;

export function readVaultMemory(bookRoot: string, agentsMdPath: string): string {
  assertNoSymlinkInChain(bookRoot, agentsMdPath);
  if (!existsSync(agentsMdPath)) return DEFAULT_MEMORY_TEMPLATE;
  const realTarget = realpathSync(agentsMdPath);
  if (!isStrictlyInside(bookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "AGENTS.md 路径越界");
  }
  return readFileSync(realTarget, "utf8");
}

export function writeVaultMemory(bookRoot: string, agentsMdPath: string, text: string): string {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_MEMORY_CHARS || text.includes("\0")) {
    throw new SandboxError("INVALID_CONTENT", "记忆内容无效或超过60000字");
  }
  resolveCanonicalBookRelPath(bookRoot, agentsMdPath, {
    allowManuscript: false,
    allowConfigJson: false
  });
  atomicWriteInsideRoot(bookRoot, agentsMdPath, text);
  return agentsMdPath;
}

export function readVaultLog(
  bookRoot: string,
  logMdPath: string,
  opts: { limitEntries?: number } = {}
): {
  path: string;
  existed: boolean;
  text: string;
  entries: LogEntryItem[];
  totalEntries: number;
} {
  assertNoSymlinkInChain(bookRoot, logMdPath);
  if (!existsSync(logMdPath)) {
    return { path: CREATION_LOG_FILENAME, existed: false, text: DEFAULT_LOG_TEMPLATE, entries: [], totalEntries: 0 };
  }
  const realTarget = realpathSync(logMdPath);
  if (!isStrictlyInside(bookRoot, realTarget)) {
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

export function appendVaultLog(
  bookRoot: string,
  logMdPath: string,
  writeFileFn: (relPath: string, content: string) => FileWriteSnapshot,
  opts: { title: string; content: string; timestamp?: string }
): FileWriteSnapshot & { entry: LogEntryItem } {
  const cleanTitle = String(opts.title ?? "").trim();
  const cleanContent = String(opts.content ?? "").trim();
  if (!cleanTitle || !cleanContent) {
    throw new SandboxError("INVALID_LOG_ENTRY", "创作日志标题和内容不能为空");
  }
  const ts = typeof opts.timestamp === "string" && opts.timestamp.trim() ? opts.timestamp.trim() : formatLocalTimestamp();
  const entryText = `### ${ts} · ${cleanTitle}\n${cleanContent}`;
  const current = existsSync(logMdPath) ? readVaultLog(bookRoot, logMdPath).text : DEFAULT_LOG_TEMPLATE;
  const nextContent = `${current.replace(/\s+$/, "")}\n\n${entryText}\n`;
  const writeResult = writeFileFn(CREATION_LOG_FILENAME, nextContent);
  return { ...writeResult, entry: { header: `${ts} · ${cleanTitle}`, title: cleanTitle, body: cleanContent, raw: entryText } };
}
