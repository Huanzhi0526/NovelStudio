import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  KbConnectorConfig,
  KbDirEntry,
  KbGrepMatch,
  KbSqliteColumnInfo,
  KbSqliteQueryResult,
  KbSqliteSchemaSummary,
  KbSqliteTableInfo
} from "../../shared/types";
import { assertNoSymlinkInChain, isSameOrInside, isStrictlyInside } from "../book/book-sandbox-fs";
import { computeFileIdentity, SQLITE_FILE_EXTS } from "./kb-connector-store";
import { hasHiddenOrSkippedSegment, verifyPinnedMountRoot } from "./kb-folder-scanner";

export const MAX_EXPLORE_ENTRIES = 120;
export const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_GREP_SCAN_FILES = 400;
export const MAX_GREP_MATCHES = 40;
export const MAX_GREP_LINE_CHARS = 240;
export const MAX_SLICE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_SLICE_LINES = 200;
export const MAX_SLICE_BYTES = 16 * 1024;
export const MAX_SQL_LENGTH = 4000;
export const MAX_SQL_ROWS = 50;
export const MAX_SQL_BYTES = 24_000;
export const MAX_SQLITE_SAMPLE_TEXT_CHARS = 200;
export const MAX_SQLITE_QUERY_TEXT_CHARS = 1000;
export const MAX_SQLITE_BLOB_INLINE_BYTES = 64;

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

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "__macosx",
  ".git",
  ".obsidian",
  ".trash"
]);

const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(?:INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|EXPLAIN|LOAD_EXTENSION)\b/i;

function sameResolvedPath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function quoteSqliteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

/**
 * Verifies a pinned `local-data` connector root (directory or single SQLite file)
 * has not been swapped with a symlink or replaced on disk.
 */
export function verifyPinnedLocalRoot(connector: KbConnectorConfig): {
  realRoot: string;
  rootType: "directory" | "sqlite-file";
} {
  if (connector.kind !== "local-data" || !connector.rootPath) {
    throw new Error("该连接器不是本地数据/数据库类型");
  }
  const abs = resolve(connector.rootPath);
  if (connector.rootType === "sqlite-file") {
    const lst = lstatSync(abs);
    if (lst.isSymbolicLink()) {
      throw new Error("已挂载的数据库文件已被替换为符号链接，出于安全原因已拒绝访问");
    }
    if (!lst.isFile()) {
      throw new Error(`已挂载的数据库文件不可用: ${abs}`);
    }
    const real = realpathSync(abs);
    if (!sameResolvedPath(real, abs)) {
      throw new Error("已挂载的数据库文件路径边界发生变化，请重新挂载确认");
    }
    if (!SQLITE_FILE_EXTS.has(extname(real).toLowerCase())) {
      throw new Error("已挂载文件不是受支持的 SQLite 数据库后缀");
    }
    if (connector.dirIdentity) {
      const currentId = computeFileIdentity(real);
      if (currentId && currentId !== connector.dirIdentity) {
        throw new Error("已挂载的数据库文件身份已变更，请移除后重新挂载确认");
      }
    }
    return { realRoot: realpathSync.native(real), rootType: "sqlite-file" };
  }

  const realDir = verifyPinnedMountRoot(connector.rootPath, connector.dirIdentity);
  return { realRoot: realDir, rootType: "directory" };
}

function assertSafeRelSubPath(relPath: string): string {
  if (typeof relPath !== "string" || relPath.includes("\0")) {
    throw new Error("相对路径格式无效");
  }
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();
  if (!normalized) return "";
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) {
      throw new Error(`非法或受隐藏策略限制的相对路径: ${relPath}`);
    }
    if (SKIP_DIR_NAMES.has(part.toLowerCase())) {
      throw new Error(`禁止访问受忽略目录: ${relPath}`);
    }
  }
  return parts.join("/");
}

function resolveContainedPath(
  realRoot: string,
  relPath: string,
  expectedKind: "file" | "dir" | "any"
): { realTarget: string; relPosix: string } {
  const cleanRel = assertSafeRelSubPath(relPath);
  if (!cleanRel) {
    if (expectedKind === "file") {
      throw new Error("请提供有效的文件相对路径");
    }
    return { realTarget: realRoot, relPosix: "" };
  }

  const candidate = resolve(realRoot, ...cleanRel.split("/"));
  assertNoSymlinkInChain(realRoot, candidate);
  const lst = lstatSync(candidate);
  if (lst.isSymbolicLink()) {
    throw new Error(`禁止通过符号链接访问外部路径: ${cleanRel}`);
  }
  const realTarget = realpathSync.native(candidate);
  if (!isStrictlyInside(realRoot, realTarget)) {
    throw new Error(`路径越界逃逸挂载边界: ${cleanRel}`);
  }
  const resolvedRel = relative(realRoot, realTarget).replace(/\\/g, "/");
  if (hasHiddenOrSkippedSegment(resolvedRel)) {
    throw new Error(`路径指向隐藏或受忽略目录: ${cleanRel}`);
  }
  const st = statSync(realTarget);
  if (expectedKind === "file" && !st.isFile()) {
    throw new Error(`目标不是普通文件: ${cleanRel}`);
  }
  if (expectedKind === "dir" && !st.isDirectory()) {
    throw new Error(`目标不是文件夹: ${cleanRel}`);
  }
  return { realTarget, relPosix: resolvedRel };
}

function readBoundedFileHandle(
  realFile: string,
  maxBytes: number
): { buf: Buffer; size: number } {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const fd = openSync(realFile, fsConstants.O_RDONLY | noFollow);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error("目标不是普通文件");
    }
    if (st.size > maxBytes) {
      throw new Error(`文件体积超过安全读取上限 (${maxBytes} bytes)`);
    }
    if (st.size === 0) {
      return { buf: Buffer.alloc(0), size: 0 };
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkSize = 64 * 1024;
    const scratch = Buffer.allocUnsafe(chunkSize);
    while (true) {
      const remaining = maxBytes - total + 1;
      const toRead = Math.min(chunkSize, remaining);
      const n = readSync(fd, scratch, 0, toRead, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) {
        throw new Error(`读取体积超过安全上限 (${maxBytes} bytes)`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, n)));
    }
    return { buf: Buffer.concat(chunks, total), size: total };
  } finally {
    closeSync(fd);
  }
}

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
  const visitedDirs = new Set<string>([realTarget]);
  const queue: Array<{ dirReal: string; relPrefix: string }> = [
    { dirReal: realTarget, relPrefix: relPosix }
  ];

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    const dirEntries = readdirSync(current.dirReal, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );

    for (const ent of dirEntries) {
      if (entries.length >= cap) {
        truncated = true;
        break;
      }
      const name = ent.name;
      if (!name || name.startsWith(".") || SKIP_DIR_NAMES.has(name.toLowerCase())) {
        continue;
      }
      const childAbs = join(current.dirReal, name);
      let lst;
      let childReal: string;
      let st;
      try {
        lst = lstatSync(childAbs);
        if (lst.isSymbolicLink()) continue;
        childReal = realpathSync.native(childAbs);
        if (!isSameOrInside(realRoot, childReal)) continue;
        const relFromRoot = relative(realRoot, childReal).replace(/\\/g, "/");
        if (hasHiddenOrSkippedSegment(relFromRoot)) continue;
        st = statSync(childReal);
      } catch {
        continue;
      }

      const relPath = current.relPrefix ? `${current.relPrefix}/${name}` : name;
      if (st.isDirectory()) {
        entries.push({
          relPath,
          name,
          kind: "dir",
          sizeBytes: 0
        });
        if (!visitedDirs.has(childReal)) {
          visitedDirs.add(childReal);
          queue.push({ dirReal: childReal, relPrefix: relPath });
        }
      } else if (st.isFile()) {
        const ext = extname(name).toLowerCase();
        entries.push({
          relPath,
          name,
          kind: "file",
          ...(ext ? { ext } : {}),
          sizeBytes: st.size,
          ...(SQLITE_FILE_EXTS.has(ext) ? { isSqlite: true } : {})
        });
      }
    }
  }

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

  let matcher: ((line: string) => boolean);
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
  const visitedDirs = new Set<string>([realTarget]);
  const queue: Array<{ dirReal: string; relPrefix: string }> = [
    { dirReal: realTarget, relPrefix: relPosix }
  ];

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    const dirEntries = readdirSync(current.dirReal, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );

    for (const ent of dirEntries) {
      if (scannedFiles >= MAX_GREP_SCAN_FILES || matches.length >= maxMatches) {
        truncated = true;
        break;
      }
      const name = ent.name;
      if (!name || name.startsWith(".") || SKIP_DIR_NAMES.has(name.toLowerCase())) {
        continue;
      }
      const childAbs = join(current.dirReal, name);
      let childReal: string;
      let st;
      try {
        if (lstatSync(childAbs).isSymbolicLink()) continue;
        childReal = realpathSync.native(childAbs);
        if (!isSameOrInside(realRoot, childReal)) continue;
        const relFromRoot = relative(realRoot, childReal).replace(/\\/g, "/");
        if (hasHiddenOrSkippedSegment(relFromRoot)) continue;
        st = statSync(childReal);
      } catch {
        continue;
      }

      const relPath = current.relPrefix ? `${current.relPrefix}/${name}` : name;
      if (st.isDirectory()) {
        if (!visitedDirs.has(childReal)) {
          visitedDirs.add(childReal);
          queue.push({ dirReal: childReal, relPrefix: relPath });
        }
        continue;
      }
      if (!st.isFile() || st.size <= 0 || st.size > MAX_GREP_FILE_BYTES) continue;
      if (!TEXT_GREP_EXTS.has(extname(name).toLowerCase())) continue;

      scannedFiles += 1;
      try {
        const { buf } = readBoundedFileHandle(childReal, MAX_GREP_FILE_BYTES);
        if (buf.includes(0)) continue;
        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (matcher(line)) {
            matches.push({
              relPath,
              line: i + 1,
              text: line.trim().slice(0, MAX_GREP_LINE_CHARS)
            });
            if (matches.length >= maxMatches) {
              truncated = true;
              break;
            }
          }
        }
      } catch {
        // skip unreadable file
      }
    }
  }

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

function resolveSqliteTargetPath(
  connector: KbConnectorConfig,
  relPath?: string
): { realDbPath: string; relPosix: string } {
  const { realRoot, rootType } = verifyPinnedLocalRoot(connector);
  if (rootType === "sqlite-file") {
    const dbName = basename(realRoot);
    if (relPath && relPath.trim()) {
      const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
      if (clean !== "." && clean !== dbName) {
        throw new Error(`当前连接器直接指向单数据库文件「${dbName}」，不可访问其他路径: ${relPath}`);
      }
    }
    return { realDbPath: realRoot, relPosix: dbName };
  }

  if (relPath && relPath.trim()) {
    const { realTarget, relPosix } = resolveContainedPath(realRoot, relPath, "file");
    if (!SQLITE_FILE_EXTS.has(extname(realTarget).toLowerCase())) {
      throw new Error(`目标文件不是受支持的 SQLite 数据库 (.sqlite/.db/.sqlite3): ${relPosix}`);
    }
    return { realDbPath: realTarget, relPosix };
  }

  // Auto-discover if directory contains a single SQLite file
  const dir = exploreConnectorDir(connector, undefined, MAX_EXPLORE_ENTRIES);
  const sqliteFiles = dir.entries.filter((e) => e.kind === "file" && e.isSqlite);
  if (sqliteFiles.length === 1) {
    const { realTarget, relPosix } = resolveContainedPath(realRoot, sqliteFiles[0].relPath, "file");
    return { realDbPath: realTarget, relPosix };
  }
  if (sqliteFiles.length === 0) {
    throw new Error("挂载目录中未发现 .sqlite / .db / .sqlite3 数据库文件");
  }
  throw new Error(
    `挂载目录中存在多个数据库文件，请通过 relPath 指定其一: ${sqliteFiles.map((f) => f.relPath).join(", ")}`
  );
}

function sanitizeSqliteValue(val: unknown, maxTextChars: number): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === "number" || typeof val === "boolean" || typeof val === "bigint") {
    return typeof val === "bigint" ? val.toString() : val;
  }
  if (typeof val === "string") {
    return val.length > maxTextChars ? `${val.slice(0, maxTextChars)}…` : val;
  }
  if (val instanceof Uint8Array || ArrayBuffer.isView(val)) {
    const byteLength = val.byteLength;
    if (byteLength > MAX_SQLITE_BLOB_INLINE_BYTES) {
      return `<BLOB ${byteLength} bytes>`;
    }
    return `<BLOB ${byteLength} bytes>`;
  }
  return String(val).slice(0, maxTextChars);
}

function sanitizeSqliteRow(
  row: Record<string, unknown>,
  maxTextChars: number
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = sanitizeSqliteValue(v, maxTextChars);
  }
  return out;
}

function openReadOnlySqlite(realDbPath: string): DatabaseSync {
  const db = new DatabaseSync(realDbPath, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF;");
    db.exec("PRAGMA query_only = ON;");
    db.exec("PRAGMA busy_timeout = 3000;");
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore close error
    }
    throw err;
  }
}

export function inspectSqliteDatabase(
  connector: KbConnectorConfig,
  relPath?: string
): KbSqliteSchemaSummary {
  const { realDbPath, relPosix } = resolveSqliteTargetPath(connector, relPath);
  const db = openReadOnlySqlite(realDbPath);
  try {
    const masterRows = db
      .prepare(
        `SELECT name, type, sql FROM sqlite_master
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
         ORDER BY type ASC, name ASC`
      )
      .all() as Array<{ name: string; type: string; sql: string | null }>;

    const ftsShadowPrefixes = masterRows
      .filter((r) => typeof r.sql === "string" && /USING\s+fts5\b/i.test(r.sql))
      .map((r) => r.name);

    const MAX_INSPECT_TABLES = 40;
    const ROW_COUNT_SCAN_CAP = 10_001;
    const tables: KbSqliteTableInfo[] = [];
    for (const row of masterRows) {
      if (tables.length >= MAX_INSPECT_TABLES) break;
      const isShadow = ftsShadowPrefixes.some(
        (prefix) =>
          row.name !== prefix &&
          (row.name === `${prefix}_data` ||
            row.name === `${prefix}_idx` ||
            row.name === `${prefix}_content` ||
            row.name === `${prefix}_docsize` ||
            row.name === `${prefix}_config`)
      );
      if (isShadow) continue;

      const quoted = quoteSqliteIdent(row.name);
      const isFts5 = typeof row.sql === "string" && /USING\s+fts5\b/i.test(row.sql);
      const tableType: KbSqliteTableInfo["type"] = isFts5
        ? "fts5"
        : row.type === "view"
          ? "view"
          : "table";

      let columns: KbSqliteColumnInfo[] = [];
      try {
        const pragmaRows = db.prepare(`PRAGMA table_info(${quoted})`).all() as Array<{
          name: string;
          type: string;
          notnull: number;
          pk: number;
        }>;
        columns = pragmaRows.map((c) => ({
          name: c.name,
          type: c.type || "",
          ...(c.notnull ? { notnull: true } : {}),
          ...(c.pk ? { pk: true } : {})
        }));
      } catch {
        columns = [];
      }

      let rowCount: number | undefined;
      if (tableType !== "view") {
        try {
          const cnt = db
            .prepare(`SELECT COUNT(*) AS c FROM (SELECT 1 FROM ${quoted} LIMIT ${ROW_COUNT_SCAN_CAP})`)
            .get() as { c: number } | undefined;
          if (typeof cnt?.c === "number") rowCount = cnt.c;
        } catch {
          rowCount = undefined;
        }
      }

      let sampleRows: Array<Record<string, unknown>> = [];
      try {
        const rawSamples = db.prepare(`SELECT * FROM ${quoted} LIMIT 2`).all() as Array<
          Record<string, unknown>
        >;
        sampleRows = rawSamples.map((r) => sanitizeSqliteRow(r, MAX_SQLITE_SAMPLE_TEXT_CHARS));
      } catch {
        sampleRows = [];
      }

      tables.push({
        name: row.name,
        type: tableType,
        ...(row.sql ? { sql: row.sql.slice(0, 600) } : {}),
        columns,
        ...(rowCount !== undefined ? { rowCount } : {}),
        sampleRows
      });
    }

    return {
      connectorId: connector.id,
      relPath: relPosix,
      tables
    };
  } finally {
    db.close();
  }
}

/**
 * Strips SQL comments and quoted literals/identifiers safely before keyword & statement checks.
 * Rejects unclosed quotes or block comments.
 */
function stripSqlLiteralsAndComments(sql: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment --
    if (ch === "-" && next === "-") {
      out.push(" ");
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) {
        throw new Error("SQL 语句包含未闭合的块注释");
      }
      out.push(" ");
      i = end + 2;
      continue;
    }

    // Single-quoted literal '...'
    if (ch === "'") {
      out.push(" '' ");
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) throw new Error("SQL 语句包含未闭合的单引号字符串");
      continue;
    }

    // Double-quoted or backtick-quoted identifier
    if (ch === '"' || ch === "`") {
      const quote = ch;
      out.push(" ident ");
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) throw new Error("SQL 语句包含未闭合的标识符引号");
      continue;
    }

    // Bracketed identifier [...]
    if (ch === "[") {
      const end = sql.indexOf("]", i + 1);
      if (end < 0) {
        throw new Error("SQL 语句包含未闭合的方括号标识符");
      }
      out.push(" ident ");
      i = end + 1;
      continue;
    }

    out.push(ch);
    i += 1;
  }
  return out.join("");
}

/**
 * Validates that a SQL query is a single strictly read-only SELECT or WITH statement.
 * Returns normalized SQL without trailing semicolon.
 */
export function validateReadOnlySql(sql: string): string {
  if (typeof sql !== "string" || sql.includes("\0")) {
    throw new Error("SQL 查询语句无效");
  }
  const rawTrimmed = sql.trim();
  if (!rawTrimmed) {
    throw new Error("SQL 查询语句不能为空");
  }
  if (rawTrimmed.length > MAX_SQL_LENGTH) {
    throw new Error(`SQL 查询语句过长（上限 ${MAX_SQL_LENGTH} 字符）`);
  }

  const stripped = stripSqlLiteralsAndComments(rawTrimmed).trim();
  if (!stripped) {
    throw new Error("SQL 查询语句不含有效可执行内容");
  }

  const semiIdx = stripped.indexOf(";");
  if (semiIdx >= 0) {
    const afterSemi = stripped.slice(semiIdx + 1).trim();
    if (afterSemi.length > 0) {
      throw new Error("仅允许执行单条只读查询语句，禁止多语句分号拼接");
    }
  }

  const strippedNoSemi = semiIdx >= 0 ? stripped.slice(0, semiIdx).trim() : stripped;
  if (!/^(?:SELECT|WITH)\b/i.test(strippedNoSemi)) {
    throw new Error("只读 SQL 原语仅允许以 SELECT 或 WITH 开头的查询语句");
  }

  const forbidden = FORBIDDEN_SQL_KEYWORD_RE.exec(strippedNoSemi);
  if (forbidden) {
    throw new Error(`安全策略已拦截禁止的 SQL 关键字: ${forbidden[0].toUpperCase()}`);
  }

  // Strip optional trailing semicolon from original query only if it ends outside comments/strings
  return rawTrimmed.replace(/;\s*$/, "").trim();
}

export function querySqliteReadOnly(
  connector: KbConnectorConfig,
  sql: string,
  opts: { relPath?: string; limit?: number } = {}
): KbSqliteQueryResult {
  const cleanSql = validateReadOnlySql(sql);
  const { realDbPath, relPosix } = resolveSqliteTargetPath(connector, opts.relPath);
  const rowCap = Math.min(MAX_SQL_ROWS, Math.max(1, Math.trunc(opts.limit ?? MAX_SQL_ROWS)));

  const db = openReadOnlySqlite(realDbPath);
  try {
    const stmt = db.prepare(cleanSql);
    const rows: Array<Record<string, unknown>> = [];
    let columns: string[] = [];
    let truncated = false;
    let totalBytes = 64; // base envelope overhead

    for (const rawRow of stmt.iterate()) {
      const record = rawRow as Record<string, unknown>;
      if (columns.length === 0) {
        columns = Object.keys(record).slice(0, 64);
        totalBytes += Buffer.byteLength(JSON.stringify(columns), "utf8");
      }
      if (rows.length >= rowCap) {
        truncated = true;
        break;
      }
      let cleanRow = sanitizeSqliteRow(record, MAX_SQLITE_QUERY_TEXT_CHARS);
      let rowJsonBytes = Buffer.byteLength(JSON.stringify(cleanRow), "utf8") + (rows.length > 0 ? 1 : 0);
      if (totalBytes + rowJsonBytes > MAX_SQL_BYTES) {
        if (rows.length === 0) {
          // Retry compact cell cap so the first row never breaks the 24KB hard ceiling
          cleanRow = sanitizeSqliteRow(record, 256);
          rowJsonBytes = Buffer.byteLength(JSON.stringify(cleanRow), "utf8");
          if (totalBytes + rowJsonBytes <= MAX_SQL_BYTES) {
            rows.push(cleanRow);
            totalBytes += rowJsonBytes;
          }
        }
        truncated = true;
        break;
      }
      rows.push(cleanRow);
      totalBytes += rowJsonBytes;
    }

    return {
      connectorId: connector.id,
      relPath: relPosix,
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      byteSize: totalBytes
    };
  } finally {
    db.close();
  }
}
