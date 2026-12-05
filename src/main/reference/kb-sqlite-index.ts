export {
  DEFAULT_KB_RANGE_MAX_CHARS,
  ensureKbSchemaMigrations,
  KB_SCHEMA_SQL,
  type KbMountRecord,
  loadDocFingerprintsByMount,
  makeStableKbDocId,
  MAX_KB_RANGE_SPAN,
  MAX_KB_RANGE_WINDOW,
  normalizeKbFolderPrefix,
  parseBookScopes,
  parseJsonStringArray,
  rowToMountRecord,
  type StoredKbDocFingerprint,
  toPublicMountConfig
} from "./kb-sqlite-schema";
export {
  deleteKbDocsByIds,
  upsertParsedKbDoc,
  upsertParsedKbDocsBatch
} from "./kb-sqlite-write";
export {
  queryKbFtsSearch,
  queryKbTree
} from "./kb-sqlite-query";
export {
  readKbDocById,
  readKbRangeById
} from "./kb-sqlite-read";
