import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  BOARD_CONFIG_FILENAME,
  BOOK_CONFIG_DIR,
  BOOK_PREFS_FILENAME,
  CARDS_CONFIG_FILENAME,
  CREATION_LOG_FILENAME,
  DEFAULT_MATERIAL_FOLDERS,
  FORESHADOWS_CONFIG_FILENAME,
  ORDER_CONFIG_FILENAME
} from "../../shared/brand";
import { computeLineDiff, type ComputeLineDiffOptions } from "../../shared/diff";
import type {
  BoardPatchOp,
  BookCard,
  BookCardCollection,
  BookCardUpsertInput,
  BookOrderConfig,
  BookPreferences,
  BookVisualBoard,
  FileWriteSnapshot,
  LineDiffResult
} from "../../shared/types";
import {
  createDefaultBookPrefs,
  createEmptyOrder,
  validateBookPrefs,
  validateOrderConfig
} from "./book-config-schema";
import {
  assertSafePathInput,
  isStrictlyInside,
  type LogEntryItem,
  parseJsonConfigFile,
  resolveBookConfigFile,
  resolveCanonicalBookRelPath,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";
import {
  CARDS_REL_PATH,
  deleteBookCard,
  readBookCards,
  upsertBookCard,
  validateCardCollection
} from "./card-store";
import { validateForeshadowStore } from "./foreshadow-store";
import {
  checkVaultRenameUndoCollision,
  renameVaultBookFile,
  restoreVaultRenameSnapshot,
  type VaultRenameOptions
} from "./vault-rename-ops";
import {
  BOARD_REL_PATH,
  patchVaultBoard,
  preflightValidateSnapshotRestore,
  readVaultBoard,
  restoreBoardSnapshot,
  restoreConfigJsonSnapshot,
  writeVaultBoard
} from "./vault-board-ops";
import {
  listVaultMaterials,
  listVaultWorkspaceFiles,
  patchVaultMaterialFile,
  readVaultBookFile,
  readVaultMaterial,
  writeVaultMaterialFile
} from "./vault-material-ops";
import {
  type ChapterEntry,
  FORBIDDEN_TOP_FOLDERS,
  type MaterialEntry,
  type ReadBookFileResult,
  type ReadMaterialResult,
  resolveVaultBookPath,
  resolveVaultWritableTarget,
  type RestoreSnapshotInput,
  restoreVaultMaterialSnapshot,
  type VaultWriteOptions
} from "./vault-path-ops";
import {
  appendVaultLog,
  readVaultLog,
  readVaultMemory,
  writeVaultMemory
} from "./vault-memory-log-ops";

export {
  type ChapterEntry,
  type LogEntryItem,
  type MaterialEntry,
  type ReadBookFileResult,
  type ReadMaterialResult,
  type RestoreSnapshotInput,
  type VaultRenameOptions,
  type VaultWriteOptions,
  SandboxError
};

export interface VaultBookAdapterOptions {
  bookRoot: string;
  vaultDir?: string | null;
  materialFolders?: readonly string[];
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
    return listVaultMaterials(this.bookRoot, this.materialFolders);
  }

  listWorkspaceFiles(): {
    materials: Array<Pick<MaterialEntry, "path" | "title" | "kind" | "aliases">>;
    chapters: ChapterEntry[];
  } {
    return listVaultWorkspaceFiles(this.bookRoot, this.materialFolders);
  }

  readMaterial(docId: string): ReadMaterialResult {
    return readVaultMaterial(this.bookRoot, this.materialFolders, docId);
  }

  readBookFile(relPath: string): ReadBookFileResult {
    return readVaultBookFile(
      this.bookRoot,
      this.materialFolders,
      this.agentsMdPath,
      this.logMdPath,
      relPath
    );
  }

  computeLineDiff(beforeText: string, afterText: string, opts?: ComputeLineDiffOptions): LineDiffResult {
    return computeLineDiff(beforeText, afterText, opts);
  }

  writeMaterialFile(
    relPath: string,
    content: string,
    options: VaultWriteOptions = {}
  ): FileWriteSnapshot {
    return writeVaultMaterialFile(this.bookRoot, this.materialFolders, relPath, content, options);
  }

  patchMaterialFile(
    relPath: string,
    target: string,
    replacement: string,
    options: VaultWriteOptions = {}
  ): FileWriteSnapshot {
    return patchVaultMaterialFile(
      this.bookRoot,
      this.materialFolders,
      relPath,
      target,
      replacement,
      options
    );
  }

  renameBookFile(relPath: string, newTitle: string, options: VaultRenameOptions = {}): FileWriteSnapshot {
    return renameVaultBookFile(this.bookRoot, this.materialFolders, relPath, newTitle, options);
  }

  restoreRenameSnapshot(input: { relPath: string; renamedFrom: string; beforeContent: string; tempRenamePath?: string }, options: VaultWriteOptions = {}): { relPath: string; restoredTo: string } {
    return restoreVaultRenameSnapshot(this.bookRoot, this.materialFolders, input, options);
  }

  checkRenameUndoCollision(relPath: string, renamedFrom: string, options: VaultWriteOptions = {}): { collision: boolean; caseOnlySameFile: boolean } {
    return checkVaultRenameUndoCollision(this.bookRoot, this.materialFolders, relPath, renamedFrom, options);
  }

  validateSnapshotRestore(input: RestoreSnapshotInput, options: VaultWriteOptions = {}): void {
    preflightValidateSnapshotRestore(this.bookRoot, this.materialFolders, input, options);
  }

  readCurrentFileForConflictCheck(
    relPath: string,
    options: VaultWriteOptions = {}
  ): { exists: boolean; content: string | null } {
    assertSafePathInput(relPath, "检查文件");
    const normRel = relPath.split(/[\\/]+/).filter(Boolean).join("/");
    const orderRel = `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`;
    const foreshadowsRel = `${BOOK_CONFIG_DIR}/${FORESHADOWS_CONFIG_FILENAME}`;
    if (
      normRel === BOARD_REL_PATH ||
      normRel === CARDS_REL_PATH ||
      normRel === orderRel ||
      normRel === foreshadowsRel
    ) {
      const cfgFile =
        normRel === CARDS_REL_PATH
          ? CARDS_CONFIG_FILENAME
          : normRel === orderRel
            ? ORDER_CONFIG_FILENAME
            : normRel === foreshadowsRel
              ? FORESHADOWS_CONFIG_FILENAME
              : BOARD_CONFIG_FILENAME;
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

    const { normalizedRel, targetAbs } = resolveVaultWritableTarget(
      this.bookRoot,
      this.materialFolders,
      relPath,
      options
    );
    if (!existsSync(targetAbs)) {
      return { exists: false, content: null };
    }
    if (!statSync(targetAbs).isFile()) {
      throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
    }
    return { exists: true, content: readFileSync(realpathSync(targetAbs), "utf8") };
  }

  restoreSnapshot(
    input: RestoreSnapshotInput,
    options: VaultWriteOptions = {}
  ): { relPath: string; restored: boolean; existedBefore: boolean } {
    assertSafePathInput(input.relPath, "快照路径");
    const normRel = input.relPath.split(/[\\/]+/).filter(Boolean).join("/");
    if (normRel === BOARD_REL_PATH) {
      return restoreBoardSnapshot(this.bookRoot, input);
    }
    if (normRel === CARDS_REL_PATH) {
      return restoreConfigJsonSnapshot(
        this.bookRoot,
        input,
        CARDS_CONFIG_FILENAME,
        CARDS_REL_PATH,
        validateCardCollection
      );
    }
    const orderRel = `${BOOK_CONFIG_DIR}/${ORDER_CONFIG_FILENAME}`;
    if (normRel === orderRel) {
      return restoreConfigJsonSnapshot(
        this.bookRoot,
        input,
        ORDER_CONFIG_FILENAME,
        orderRel,
        validateOrderConfig
      );
    }
    const foreshadowsRel = `${BOOK_CONFIG_DIR}/${FORESHADOWS_CONFIG_FILENAME}`;
    if (normRel === foreshadowsRel) {
      return restoreConfigJsonSnapshot(
        this.bookRoot,
        input,
        FORESHADOWS_CONFIG_FILENAME,
        foreshadowsRel,
        validateForeshadowStore
      );
    }
    return restoreVaultMaterialSnapshot(this.bookRoot, this.materialFolders, input, options);
  }

  readMemory(): string {
    return readVaultMemory(this.bookRoot, this.agentsMdPath);
  }

  writeMemory(text: string): string {
    return writeVaultMemory(this.bookRoot, this.agentsMdPath, text);
  }

  readLog(opts: { limitEntries?: number } = {}): {
    path: string;
    existed: boolean;
    text: string;
    entries: LogEntryItem[];
    totalEntries: number;
  } {
    return readVaultLog(this.bookRoot, this.logMdPath, opts);
  }

  appendLog(opts: { title: string; content: string; timestamp?: string }): FileWriteSnapshot & { entry: LogEntryItem } {
    return appendVaultLog(
      this.bookRoot,
      this.logMdPath,
      (rel, content) => this.writeMaterialFile(rel, content),
      opts
    );
  }

  readBoard(): BookVisualBoard {
    return readVaultBoard(this.bookRoot);
  }

  writeBoard(board: unknown): FileWriteSnapshot {
    return writeVaultBoard(this.bookRoot, board);
  }

  patchBoard(ops: ReadonlyArray<BoardPatchOp>): FileWriteSnapshot & { board: BookVisualBoard } {
    return patchVaultBoard(this.bookRoot, ops);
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

  resolveBookPath(
    relPath: string,
    options: { allowManuscript?: boolean; allowConfigJson?: boolean } = {}
  ): { normalizedRel: string; targetAbs: string; canonicalRel: string } {
    return resolveVaultBookPath(this.bookRoot, relPath, options);
  }
}
