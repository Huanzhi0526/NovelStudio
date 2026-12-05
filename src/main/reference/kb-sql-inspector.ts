import type {
  KbConnectorConfig,
  KbSqliteColumnInfo,
  KbSqliteQueryResult,
  KbSqliteSchemaSummary,
  KbSqliteTableInfo
} from "../../shared/types";
import {
  MAX_SQL_BYTES,
  MAX_SQL_ROWS,
  MAX_SQLITE_QUERY_TEXT_CHARS,
  MAX_SQLITE_SAMPLE_TEXT_CHARS,
  openReadOnlySqlite,
  quoteSqliteIdent,
  resolveSqliteTargetPath,
  sanitizeSqliteRow,
  validateReadOnlySql
} from "./kb-sql-query-guard";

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
      let rowJsonBytes =
        Buffer.byteLength(JSON.stringify(cleanRow), "utf8") + (rows.length > 0 ? 1 : 0);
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
