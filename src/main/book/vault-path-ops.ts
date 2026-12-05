import { lstatSync, realpathSync, rmSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  CREATION_LOG_FILENAME,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import type { MaterialKind } from "../../shared/types";
import {
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  resolveCanonicalBookRelPath,
  SandboxError
} from "./book-sandbox-fs";

export const FORBIDDEN_TOP_FOLDERS = new Set([MANUSCRIPT_DIR_NAME, ".obsidian", ".trash", ".git"]);

export interface MaterialEntry {
  id: string;
  docId: string;
  title: string;
  kind: MaterialKind;
  aliases: string[];
  path: string;
}

export interface ChapterEntry {
  path: string;
  title: string;
}

export interface ReadMaterialResult {
  id: string;
  docId: string;
  title: string;
  kind: MaterialKind;
  text: string;
  truncated: boolean;
}

export interface ReadBookFileResult {
  path: string;
  title: string;
  kind: MaterialKind | "memory" | "log" | "chapter";
  content: string;
  text: string;
  existed: boolean;
  truncated: boolean;
}

export interface RestoreSnapshotInput {
  relPath: string;
  existedBefore: boolean;
  beforeContent?: string;
}

export interface VaultBeforeWriteInfo {
  relPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
}

export interface VaultWriteOptions {
  allowManuscriptWrite?: boolean;
  onBeforeWrite?: (info: VaultBeforeWriteInfo) => void;
}

export function resolveVaultBookPath(
  bookRoot: string,
  relPath: string,
  options: { allowManuscript?: boolean; allowConfigJson?: boolean } = {}
): { normalizedRel: string; targetAbs: string; canonicalRel: string } {
  assertSafePathInput(relPath, "作品文件");
  if (isAbsolute(relPath)) {
    throw new SandboxError("INVALID_PATH", "文件路径必须为相对路径");
  }
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) {
    throw new SandboxError("INVALID_PATH", "文件路径为空");
  }
  const candidateAbs = resolve(bookRoot, ...parts);
  const { canonicalAbs, canonicalRel } = resolveCanonicalBookRelPath(bookRoot, candidateAbs, options);
  return {
    normalizedRel: parts.join("/"),
    targetAbs: canonicalAbs,
    canonicalRel
  };
}

export function resolveVaultWritableTarget(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  relPath: string,
  options: VaultWriteOptions = {}
): { normalizedRel: string; targetAbs: string } {
  const allowManuscript = Boolean(options.allowManuscriptWrite);
  assertSafePathInput(relPath, "写入文件");
  if (isAbsolute(relPath)) {
    throw new SandboxError("INVALID_PATH", "写入文件路径必须为相对路径");
  }
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) {
    throw new SandboxError("INVALID_PATH", "写入文件路径为空");
  }
  if (!allowManuscript && parts.some((p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase())) {
    throw new SandboxError(
      "FORBIDDEN_MANUSCRIPT_WRITE",
      "禁止写入正文目录（正文/ 严格只读，请由作者在编辑器中亲自撰写修改）"
    );
  }
  if (parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止写入隐藏目录或系统目录");
  }
  if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new SandboxError("INVALID_EXTENSION", "仅允许写入 Markdown (.md) 文件");
  }

  const isMetaDoc = parts.length === 1 && (parts[0] === AGENTS_FILENAME || parts[0] === CREATION_LOG_FILENAME);
  const isMaterial = parts.length >= 2 && materialFolders.has(parts[0]);
  const isManuscript = allowManuscript && parts.length >= 2 && parts[0] === MANUSCRIPT_DIR_NAME;
  if (!isMetaDoc && !isMaterial && !isManuscript) {
    throw new SandboxError(
      "FORBIDDEN_WRITE_PATH",
      allowManuscript
        ? "仅允许写入设定/人物/大纲目录、正文/**/*.md、AGENTS.md 或 创作日志.md"
        : "仅允许写入设定/人物/大纲目录、AGENTS.md 或 创作日志.md"
    );
  }

  const { targetAbs, canonicalRel } = resolveVaultBookPath(bookRoot, parts.join("/"), {
    allowManuscript: isManuscript,
    allowConfigJson: false
  });
  const canonParts = canonicalRel.split("/").filter(Boolean);
  const canonIsMeta =
    canonParts.length === 1 && (canonParts[0] === AGENTS_FILENAME || canonParts[0] === CREATION_LOG_FILENAME);
  const canonIsMaterial = canonParts.length >= 2 && materialFolders.has(canonParts[0]);
  const canonIsManuscript = allowManuscript && canonParts.length >= 2 && canonParts[0] === MANUSCRIPT_DIR_NAME;
  if (!canonIsMeta && !canonIsMaterial && !canonIsManuscript) {
    throw new SandboxError("FORBIDDEN_WRITE_PATH", "规范化后路径不在允许写入的设定或记忆范围内");
  }

  return { normalizedRel: canonicalRel, targetAbs };
}

export function restoreVaultMaterialSnapshot(
  bookRoot: string,
  materialFolders: ReadonlySet<string>,
  input: RestoreSnapshotInput,
  options: VaultWriteOptions = {}
): { relPath: string; restored: boolean; existedBefore: boolean } {
  const { normalizedRel, targetAbs } = resolveVaultWritableTarget(
    bookRoot,
    materialFolders,
    input.relPath,
    options
  );
  if (!input.existedBefore) {
    try {
      const lst = lstatSync(targetAbs);
      if (lst.isSymbolicLink()) {
        throw new SandboxError("SYMLINK_FORBIDDEN", "禁止删除符号链接目标");
      }
      if (lst.isDirectory()) {
        throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
      }
      const realTarget = realpathSync(targetAbs);
      if (!isStrictlyInside(bookRoot, realTarget)) {
        throw new SandboxError("PATH_TRAVERSAL", "目标文件路径越界");
      }
      rmSync(targetAbs, { force: true });
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) {
        throw err;
      }
    }
    return { relPath: normalizedRel, restored: true, existedBefore: false };
  }

  const beforeContent = input.beforeContent ?? "";
  if (typeof beforeContent !== "string" || beforeContent.includes("\0")) {
    throw new SandboxError("INVALID_SNAPSHOT", "快照内容无效，无法恢复");
  }
  atomicWriteInsideRoot(bookRoot, targetAbs, beforeContent);
  return { relPath: normalizedRel, restored: true, existedBefore: true };
}
