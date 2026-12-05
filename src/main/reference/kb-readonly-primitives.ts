import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { KbConnectorConfig, KbDirEntry, KbGrepMatch } from "../../shared/types";
import {
  readBoundedFileHandle,
  resolveContainedPath,
  SQLITE_FILE_EXTS,
  verifyPinnedLocalRoot,
  walkContainedTree
} from "./kb-fs-guard";
import { inspectSqliteDatabase, querySqliteReadOnly } from "./kb-sql-inspector";
import {
  MAX_SQL_BYTES,
  MAX_SQL_LENGTH,
  MAX_SQL_ROWS,
  MAX_SQLITE_BLOB_INLINE_BYTES,
  MAX_SQLITE_QUERY_TEXT_CHARS,
  MAX_SQLITE_SAMPLE_TEXT_CHARS,
  quoteSqliteIdent,
  validateReadOnlySql
} from "./kb-sql-query-guard";

export const MAX_EXPLORE_ENTRIES = 120;
export const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_GREP_SCAN_FILES = 400;
export const MAX_GREP_MATCHES = 40;
export const MAX_GREP_LINE_CHARS = 240;
export const MAX_SLICE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_SLICE_LINES = 200;
export const MAX_SLICE_BYTES = 16 * 1024;

export {
  inspectSqliteDatabase,
  MAX_SQL_BYTES,
  MAX_SQL_LENGTH,
  MAX_SQL_ROWS,
  MAX_SQLITE_BLOB_INLINE_BYTES,
  MAX_SQLITE_QUERY_TEXT_CHARS,
  MAX_SQLITE_SAMPLE_TEXT_CHARS,
  querySqliteReadOnly,
  quoteSqliteIdent,
  validateReadOnlySql,
  verifyPinnedLocalRoot
};

const TEXT_GREP_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".jsonl",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml"
]);

const BINARY_SLICE_EXTS = new Set([
  ".sqlite",
  ".db",
  ".sqlite3",
  ".sqlite-wal",
  ".sqlite-shm",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".7z",
  ".rar",
  ".epub",
  ".docx",
  ".xlsx",
  ".pptx",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".bin",
  ".mp3",
  ".mp4",
  ".wav"
]);

export function exploreConnectorDir(
  connector: KbConnectorConfig,
  subPath?: string,
  maxEntries = MAX_EXPLORE_ENTRIES
): {
  connectorId: string;
  rootType: "directory" | "sqlite-file";
  basePath: string;
  entries: KbDirEntry[];
  truncated: boolean;
} {
  const { realRoot, rootType } = verifyPinnedLocalRoot(connector);
  const cap = Math.min(300, Math.max(1, Math.trunc(maxEntries || MAX_EXPLORE_ENTRIES)));

  if (rootType === "sqlite-file") {
    const name = basename(realRoot);
    const st = statSync(realRoot);
    return {
      connectorId: connector.id,
      rootType,
      basePath: ".",
      entries: [
        {
          relPath: name,
          name,
          kind: "file",
          ext: extname(name).toLowerCase(),
          sizeBytes: st.size,
          isSqlite: true
        }
      ],
      truncated: false
    };
  }

  const { realTarget, relPosix } = subPath?.trim()
    ? resolveContainedPath(realRoot, subPath, "dir")
    : { realTarget: realRoot, relPosix: "" };

  const entries: KbDirEntry[] = [];
  let truncated = false;
  walkContainedTree(realRoot, realTarget, relPosix, (entry) => {
    if (entries.length >= cap) {
      truncated = true;
      return false;
    }
    if (entry.isDir) {
      entries.push({ relPath: entry.relPath, name: entry.name, kind: "dir", sizeBytes: 0 });
    } else {
      const ext = extname(entry.name).toLowerCase();
      entries.push({
        relPath: entry.relPath,
        name: entry.name,
        kind: "file",
        ...(ext ? { ext } : {}),
        sizeBytes: entry.size,
        ...(SQLITE_FILE_EXTS.has(ext) ? { isSqlite: true } : {})
      });
    }
    return true;
  });

  return {
    connectorId: connector.id,
    rootType,
    basePath: relPosix || ".",
    entries,
    truncated
  };
}

export function grepConnectorFiles(
  connector: KbConnectorConfig,
  query: string,
  opts: {
    regex?: boolean;
    subPath?: string;
    maxMatches?: number;
  } = {}
): {
  connectorId: string;
  query: string;
  matches: KbGrepMatch[];
  scannedFiles: number;
  truncated: boolean;
} {
  const cleanQuery = typeof query === "string" ? query.trim() : "";
  if (!cleanQuery || cleanQuery.length > 200 || cleanQuery.includes("\0")) {
    throw new Error("检索词无效（需 1~200 字符）");
  }

  const { realRoot, rootType } = verifyPinnedLocalRoot(connector);
  if (rootType === "sqlite-file") {
    return {
      connectorId: connector.id,
      query: cleanQuery,
      matches: [],
      scannedFiles: 0,
      truncated: false
    };
  }

  let matcher: (line: string) => boolean;
  if (opts.regex) {
    if (
      cleanQuery.length > 100 ||
      /\((?:[^()]*[+*][^()]*)\)[+*?{]/.test(cleanQuery) ||
      /(?:\.\*){2,}|(?:\.\+){2,}/.test(cleanQuery)
    ) {
      throw new Error("正则表达式过于复杂或存在回溯风险，请简化表达式或使用关键词检索");
    }
    let re: RegExp;
    try {
      re = new RegExp(cleanQuery, "i");
    } catch {
      throw new Error("正则表达式语法无效");
    }
    matcher = (line: string) => re.test(line.slice(0, 2000));
  } else {
    const needle = cleanQuery.toLowerCase();
    matcher = (line: string) => line.toLowerCase().includes(needle);
  }

  const maxMatches = Math.min(
    MAX_GREP_MATCHES,
    Math.max(1, Math.trunc(opts.maxMatches ?? MAX_GREP_MATCHES))
  );
  const { realTarget, relPosix } = opts.subPath?.trim()
    ? resolveContainedPath(realRoot, opts.subPath, "dir")
    : { realTarget: realRoot, relPosix: "" };

  const matches: KbGrepMatch[] = [];
  let scannedFiles = 0;
  let truncated = false;

  walkContainedTree(realRoot, realTarget, relPosix, (entry) => {
      if (scannedFiles >= MAX_GREP_SCAN_FILES || matches.length >= maxMatches) {
        truncated = true;
        return false;
      }
      if (entry.isDir) return true;
      if (entry.size <= 0 || entry.size > MAX_GREP_FILE_BYTES) return true;
      if (!TEXT_GREP_EXTS.has(extname(entry.name).toLowerCase())) return true;

      scannedFiles += 1;
      try {
        const { buf } = readBoundedFileHandle(entry.realPath, MAX_GREP_FILE_BYTES);
        if (buf.includes(0)) return true;
        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (matcher(line)) {
            matches.push({
              relPath: entry.relPath,
              line: i + 1,
              text: line.trim().slice(0, MAX_GREP_LINE_CHARS)
            });
            if (matches.length >= maxMatches) {
              truncated = true;
              return false;
            }
          }
        }
      } catch {
        // skip unreadable file
      }
      return true;
    }
  );

  return {
    connectorId: connector.id,
    query: cleanQuery,
    matches,
    scannedFiles,
    truncated
  };
}

export function readConnectorFileSlice(
  connector: KbConnectorConfig,
  relPath: string,
  startLine = 1,
  lineCount = 80
): {
  connectorId: string;
  relPath: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  content: string;
  truncated: boolean;
} {
  const { realRoot, rootType } = verifyPinnedLocalRoot(connector);
  if (rootType === "sqlite-file") {
    throw new Error("单文件 SQLite 连接器不支持文本切片读取，请使用 kb_sqlite_inspect / kb_sqlite_query");
  }
  const { realTarget, relPosix } = resolveContainedPath(realRoot, relPath, "file");
  const ext = extname(realTarget).toLowerCase();
  if (BINARY_SLICE_EXTS.has(ext)) {
    throw new Error(`拒绝以文本方式读取二进制或数据库文件: ${relPosix}`);
  }

  const { buf } = readBoundedFileHandle(realTarget, MAX_SLICE_FILE_BYTES);
  const sampleCheck = buf.subarray(0, Math.min(4096, buf.length));
  if (sampleCheck.includes(0)) {
    throw new Error(`检测到二进制空字节，拒绝作为文本读取: ${relPosix}`);
  }

  const allLines = buf.toString("utf8").split(/\r?\n/);
  const safeStart = Math.max(1, Math.trunc(startLine || 1));
  const safeCount = Math.min(MAX_SLICE_LINES, Math.max(1, Math.trunc(lineCount || 80)));
  const startIdx = Math.min(allLines.length, safeStart - 1);
  const sliceLines: string[] = [];
  let byteCount = 0;
  let truncatedByBytes = false;

  for (let i = startIdx; i < allLines.length && sliceLines.length < safeCount; i++) {
    const formatted = `${i + 1}: ${allLines[i]}`;
    const lineBytes = Buffer.byteLength(formatted, "utf8") + (sliceLines.length > 0 ? 1 : 0);
    if (byteCount + lineBytes > MAX_SLICE_BYTES) {
      if (sliceLines.length === 0) {
        sliceLines.push(formatted.slice(0, MAX_SLICE_BYTES));
      }
      truncatedByBytes = true;
      break;
    }
    sliceLines.push(formatted);
    byteCount += lineBytes;
  }

  const endLine = startIdx + sliceLines.length;
  return {
    connectorId: connector.id,
    relPath: relPosix,
    startLine: startIdx + 1,
    endLine,
    totalLines: allLines.length,
    content: sliceLines.join("\n"),
    truncated: truncatedByBytes || endLine < allLines.length
  };
}
