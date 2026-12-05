import { basename, extname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { KbConnectorConfig } from "../../shared/types";
import {
  listSqliteFilesInDir,
  resolveContainedPath,
  SQLITE_FILE_EXTS,
  verifyPinnedLocalRoot
} from "./kb-fs-guard";

export const MAX_SQL_LENGTH = 4000;
export const MAX_SQL_ROWS = 50;
export const MAX_SQL_BYTES = 24_000;
export const MAX_SQLITE_SAMPLE_TEXT_CHARS = 200;
export const MAX_SQLITE_QUERY_TEXT_CHARS = 1000;
export const MAX_SQLITE_BLOB_INLINE_BYTES = 64;

const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(?:INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|EXPLAIN|LOAD_EXTENSION)\b/i;

export function quoteSqliteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

export function resolveSqliteTargetPath(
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
  const sqliteFiles = listSqliteFilesInDir(realRoot, 120);
  if (sqliteFiles.length === 1) {
    const { realTarget, relPosix } = resolveContainedPath(realRoot, sqliteFiles[0], "file");
    return { realDbPath: realTarget, relPosix };
  }
  if (sqliteFiles.length === 0) {
    throw new Error("挂载目录中未发现 .sqlite / .db / .sqlite3 数据库文件");
  }
  throw new Error(
    `挂载目录中存在多个数据库文件，请通过 relPath 指定其一: ${sqliteFiles.join(", ")}`
  );
}

export function sanitizeSqliteValue(val: unknown, maxTextChars: number): unknown {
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

export function sanitizeSqliteRow(
  row: Record<string, unknown>,
  maxTextChars: number
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = sanitizeSqliteValue(v, maxTextChars);
  }
  return out;
}

export function openReadOnlySqlite(realDbPath: string): DatabaseSync {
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
