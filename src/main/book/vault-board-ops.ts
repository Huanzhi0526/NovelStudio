import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync
} from "node:fs";
import { join } from "node:path";
import {
  BOARD_CONFIG_FILENAME,
  BOARD_LEGACY_BACKUP_FILENAME,
  BOOK_CONFIG_DIR,
  CARDS_CONFIG_FILENAME,
  FORESHADOWS_CONFIG_FILENAME,
  ORDER_CONFIG_FILENAME
} from "../../shared/brand";
import type {
  BoardPatchOp,
  BookCardCollection,
  BookVisualBoard,
  FileWriteSnapshot
} from "../../shared/types";
import {
  importLegacyCanvasFilesIntoBoard,
  migrateBoardV1ToV2,
  migrateBoardV2ToV3
} from "./board-migration";
import {
  applyBoardPatch,
  BookConfigValidationError,
  createEmptyBoard,
  validateBoardV1,
  validateBoardV2,
  validateBoardV3,
  validateOrderConfig
} from "./book-config-schema";
import {
  atomicWriteInsideRoot,
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  resolveCanonicalBookRelPath,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";
import { CARDS_REL_PATH, readBookCards, validateCardCollection } from "./card-store";
import { validateForeshadowStore } from "./foreshadow-store";
import { resolveVaultWritableTarget, type RestoreSnapshotInput, type VaultWriteOptions } from "./vault-path-ops";

export const BOARD_REL_PATH = `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`;
const legacyCanvasCheckedStampByBookRoot = new Map<string, string>();

function computeLegacyCanvasDirStamp(bookRoot: string): string | null {
  const legacyCanvasDir = join(bookRoot, "白板");
  if (!existsSync(legacyCanvasDir)) return null;
  try {
    const dirLst = lstatSync(legacyCanvasDir);
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return null;
    const entries = readdirSync(legacyCanvasDir, { withFileTypes: true });
    const parts: string[] = [`dir:${dirLst.mtimeMs}`];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".canvas")) {
        continue;
      }
      try {
        const st = lstatSync(join(legacyCanvasDir, entry.name));
        parts.push(
          `${entry.name}:${st.isSymbolicLink() ? "sym" : st.size}:${st.mtimeMs}:${st.ctimeMs}`
        );
      } catch {
        parts.push(`${entry.name}:err`);
      }
    }
    parts.sort();
    return parts.join("|");
  } catch {
    return null;
  }
}

export function migrateAndPersistLegacyBoard(
  bookRoot: string,
  legacyRec: Record<string, unknown>,
  options?: { saveBackupIfMissing?: boolean; rawLegacyJson?: string }
): { board: BookVisualBoard; snapshot: FileWriteSnapshot } {
  const v2 =
    legacyRec.version === 1
      ? migrateBoardV1ToV2(validateBoardV1(legacyRec))
      : validateBoardV2(legacyRec);
  const existingCards = readBookCards(bookRoot);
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
    const backupAbs = resolveBookConfigFile(bookRoot, BOARD_LEGACY_BACKUP_FILENAME);
    if (!existsSync(backupAbs)) {
      const backupText =
        options.rawLegacyJson ?? `${JSON.stringify(legacyRec, null, 2)}\n`;
      atomicWriteInsideRoot(bookRoot, backupAbs, backupText);
    }
  }

  if (nextCollection) {
    writeBookConfigJson(
      bookRoot,
      CARDS_CONFIG_FILENAME,
      CARDS_REL_PATH,
      nextCollection
    );
  }
  const snapshot = writeBookConfigJson(
    bookRoot,
    BOARD_CONFIG_FILENAME,
    BOARD_REL_PATH,
    validatedV3
  );
  return { board: validatedV3, snapshot };
}

export function restoreConfigJsonSnapshot(
  bookRoot: string,
  input: RestoreSnapshotInput,
  filename: string,
  relPath: string,
  validator: (parsed: unknown) => unknown
): { relPath: string; restored: boolean; existedBefore: boolean } {
  const targetAbs = resolveBookConfigFile(bookRoot, filename);
  resolveCanonicalBookRelPath(bookRoot, targetAbs, {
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
      if (!isStrictlyInside(bookRoot, realTarget)) {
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
  atomicWriteInsideRoot(bookRoot, targetAbs, normalizedJson);
  return { relPath, restored: true, existedBefore: true };
}

export function restoreBoardSnapshot(
  bookRoot: string,
  input: RestoreSnapshotInput
): { relPath: string; restored: boolean; existedBefore: boolean } {
  const targetAbs = resolveBookConfigFile(bookRoot, BOARD_CONFIG_FILENAME);
  resolveCanonicalBookRelPath(bookRoot, targetAbs, {
    allowManuscript: false,
    allowConfigJson: true
  });
  if (!input.existedBefore) {
    return restoreConfigJsonSnapshot(
      bookRoot,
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
      migrateAndPersistLegacyBoard(bookRoot, rec, {
        saveBackupIfMissing: true,
        rawLegacyJson: beforeContent
      });
      return { relPath: BOARD_REL_PATH, restored: true, existedBefore: true };
    }
  }
  const normalizedJson = `${JSON.stringify(validateBoardV3(parsed), null, 2)}\n`;
  atomicWriteInsideRoot(bookRoot, targetAbs, normalizedJson);
  return { relPath: BOARD_REL_PATH, restored: true, existedBefore: true };
}

export function readVaultBoard(bookRoot: string): BookVisualBoard {
  const targetAbs = resolveBookConfigFile(bookRoot, BOARD_CONFIG_FILENAME);
  let board: BookVisualBoard;

  if (!existsSync(targetAbs)) {
    board = createEmptyBoard();
  } else {
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(bookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "board.json 路径越界");
    }
    const parsed = parseJsonConfigFile(realTarget, "board.json");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (rec.version === 1 || rec.version === 2) {
        const rawLegacyJson = readFileSync(realTarget, "utf8");
        board = migrateAndPersistLegacyBoard(bookRoot, rec, {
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

  const legacyStamp = computeLegacyCanvasDirStamp(bookRoot);
  if (legacyStamp === null) {
    legacyCanvasCheckedStampByBookRoot.delete(bookRoot);
  } else if (legacyCanvasCheckedStampByBookRoot.get(bookRoot) !== legacyStamp) {
    try {
      const existingCards = readBookCards(bookRoot);
      const canvasImport = importLegacyCanvasFilesIntoBoard(
        bookRoot,
        board,
        existingCards
      );
      if (canvasImport.skippedFiles.length > 0) {
        console.warn(
          "[NovelStudio] Skipped legacy .canvas files during import:",
          canvasImport.skippedFiles
        );
      }
      let nextBoard = board;
      if (canvasImport.changed) {
        const validatedBoard = validateBoardV3(canvasImport.board);
        const validatedCards =
          canvasImport.newCards.length > 0
            ? validateCardCollection(canvasImport.cards)
            : null;
        if (validatedCards) {
          writeBookConfigJson(
            bookRoot,
            CARDS_CONFIG_FILENAME,
            CARDS_REL_PATH,
            validatedCards
          );
        }
        writeBookConfigJson(
          bookRoot,
          BOARD_CONFIG_FILENAME,
          BOARD_REL_PATH,
          validatedBoard
        );
        nextBoard = validatedBoard;
      }
      if (!canvasImport.hasMoreBudgetFiles) {
        legacyCanvasCheckedStampByBookRoot.set(bookRoot, legacyStamp);
      } else {
        legacyCanvasCheckedStampByBookRoot.delete(bookRoot);
      }
      return nextBoard;
    } catch (err) {
      legacyCanvasCheckedStampByBookRoot.delete(bookRoot);
      // Non-fatal: never block reading an otherwise valid board.json due to legacy .canvas import errors.
      console.warn("[NovelStudio] Legacy .canvas auto-import skipped due to error:", err);
    }
  }

  return board;
}

export function writeVaultBoard(bookRoot: string, board: unknown): FileWriteSnapshot {
  if (board && typeof board === "object" && !Array.isArray(board)) {
    const rec = board as Record<string, unknown>;
    if (rec.version === 1 || rec.version === 2) {
      return migrateAndPersistLegacyBoard(bookRoot, rec).snapshot;
    }
  }
  return writeBookConfigJson(
    bookRoot,
    BOARD_CONFIG_FILENAME,
    BOARD_REL_PATH,
    validateBoardV3(board)
  );
}

export function patchVaultBoard(
  bookRoot: string,
  ops: ReadonlyArray<BoardPatchOp>
): FileWriteSnapshot & { board: BookVisualBoard } {
  const nextBoard = applyBoardPatch(readVaultBoard(bookRoot), ops);
  const snapshot = writeBookConfigJson(bookRoot, BOARD_CONFIG_FILENAME, BOARD_REL_PATH, nextBoard);
  return { ...snapshot, board: nextBoard };
}

/**
 * Preflight-validates that a snapshot restore target is inside the pinned book sandbox
 * and (for config JSONs) parses & passes schema validation without mutating disk.
 */
export function preflightValidateSnapshotRestore(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  input: RestoreSnapshotInput,
  options: VaultWriteOptions = {}
): void {
  const normRel = input.relPath.split(/[\\/]+/).filter(Boolean).join("/");
  const orderRel = `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`;
  const foreshadowsRel = `${BOOK_CONFIG_DIR}/${FORESHADOWS_CONFIG_FILENAME}`;
  const isConfig =
    normRel === BOARD_REL_PATH ||
    normRel === CARDS_REL_PATH ||
    normRel === orderRel ||
    normRel === foreshadowsRel;

  if (isConfig) {
    const filename =
      normRel === CARDS_REL_PATH
        ? CARDS_CONFIG_FILENAME
        : normRel === orderRel
          ? ORDER_CONFIG_FILENAME
          : normRel === foreshadowsRel
            ? FORESHADOWS_CONFIG_FILENAME
            : BOARD_CONFIG_FILENAME;
    const targetAbs = resolveBookConfigFile(bookRoot, filename);
    resolveCanonicalBookRelPath(bookRoot, targetAbs, { allowManuscript: false, allowConfigJson: true });
    if (!input.existedBefore) return;
    const raw = input.beforeContent ?? "";
    if (typeof raw !== "string" || raw.includes("\0")) {
      throw new SandboxError("INVALID_SNAPSHOT", `${filename} 快照内容无效，无法恢复`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new BookConfigValidationError("INVALID_JSON", `${filename} 快照不是合法 JSON`);
    }
    if (normRel === CARDS_REL_PATH) validateCardCollection(parsed);
    else if (normRel === orderRel) validateOrderConfig(parsed);
    else if (normRel === foreshadowsRel) validateForeshadowStore(parsed);
    else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (rec.version === 1) validateBoardV1(rec);
      else if (rec.version === 2) validateBoardV2(rec);
      else validateBoardV3(parsed);
    } else {
      validateBoardV3(parsed);
    }
    return;
  }

  resolveVaultWritableTarget(bookRoot, materialFolders, input.relPath, options);
  if (input.existedBefore) {
    const raw = input.beforeContent ?? "";
    if (typeof raw !== "string" || raw.includes("\0")) {
      throw new SandboxError("INVALID_SNAPSHOT", "快照内容无效，无法恢复");
    }
  }
}
