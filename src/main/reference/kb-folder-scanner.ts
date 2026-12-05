import { lstat as lstatAsync, readdir as readdirAsync, realpath as realpathAsync, stat as statAsync } from "node:fs/promises";
import { extname, join, posix as pathPosix, relative, sep } from "node:path";
import type { KbDocFormat } from "../../shared/types";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import {
  computeBufferSha256,
  KB_NOTE_MAX_CHARS,
  MAX_CANVAS_EDGES,
  MAX_CANVAS_OUTPUT_CHARS,
  parseKbFile,
  type ParsedKbDocument
} from "./kb-file-parsers";
import {
  computeDirIdentity,
  hasHiddenOrSkippedSegment,
  readKbFileSafelyBounded,
  resolveMountRootReadOnly,
  SKIP_DIR_NAMES,
  verifyPinnedMountRoot
} from "./kb-fs-guard";
import { MAX_REFERENCE_FILE_BYTES } from "./txt-epub-importer";

export const MAX_KB_FILES_PER_MOUNT = 10_000;
export const MAX_KB_SCAN_DEPTH = 32;

export const KB_SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".epub",
  ".docx",
  ".canvas"
]);

export {
  computeBufferSha256,
  computeDirIdentity,
  hasHiddenOrSkippedSegment,
  KB_NOTE_MAX_CHARS,
  MAX_CANVAS_EDGES,
  MAX_CANVAS_OUTPUT_CHARS,
  parseKbFile,
  type ParsedKbDocument,
  readKbFileSafelyBounded,
  resolveMountRootReadOnly,
  verifyPinnedMountRoot
};

export interface ScannedKbFileMeta {
  fullPath: string;
  relPath: string;
  folderPath: string;
  ext: string;
  format: KbDocFormat;
  size: number;
  mtimeMs: number;
}

export interface ScanKbFolderResult {
  files: ScannedKbFileMeta[];
  incompleteDirs: string[];
  skippedErrors: Array<{ relPath: string; error: string }>;
  truncatedByLimit: boolean;
}

function mapExtToFormat(ext: string): KbDocFormat | null {
  switch (ext) {
    case ".md":
    case ".markdown":
      return "md";
    case ".txt":
      return "txt";
    case ".epub":
      return "epub";
    case ".docx":
      return "docx";
    case ".canvas":
      return "canvas";
    default:
      return null;
  }
}

function yieldTick(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

/**
 * Strictly read-only async recursive folder walk with cooperative yielding.
 * Rejects hidden directories/files (including symlink targets inside hidden dirs),
 * any symlink resolving outside `realMountRoot`, and reports incomplete subtrees
 * so callers never prune valid documents on transient read errors.
 */
export async function scanKbFolderFilesAsync(
  mountRoot: string,
  options: {
    expectedIdentity?: string | null;
    isAborted?: () => boolean;
    maxFiles?: number;
  } = {}
): Promise<ScanKbFolderResult> {
  const realRoot = verifyPinnedMountRoot(mountRoot, options.expectedIdentity);
  const maxFiles = Math.max(1, options.maxFiles ?? MAX_KB_FILES_PER_MOUNT);
  const files: ScannedKbFileMeta[] = [];
  const incompleteDirs: string[] = [];
  const skippedErrors: Array<{ relPath: string; error: string }> = [];
  const visitedDirs = new Set<string>([realRoot]);
  let truncatedByLimit = false;
  let visitedEntries = 0;

  const walk = async (dirReal: string, relPrefix: string, depth: number): Promise<void> => {
    if (options.isAborted?.()) return;
    if (depth > MAX_KB_SCAN_DEPTH) {
      incompleteDirs.push(relPrefix);
      return;
    }

    let entries: import("node:fs").Dirent[];
    try {
      entries = (await readdirAsync(dirReal, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name, "zh-CN")
      );
    } catch (err) {
      incompleteDirs.push(relPrefix);
      skippedErrors.push({
        relPath: relPrefix || ".",
        error: err instanceof Error ? err.message : String(err)
      });
      return;
    }

    for (const entry of entries) {
      if (options.isAborted?.()) return;
      if (files.length >= maxFiles) {
        truncatedByLimit = true;
        incompleteDirs.push(relPrefix);
        return;
      }

      visitedEntries += 1;
      if (visitedEntries % 40 === 0) {
        await yieldTick();
        if (options.isAborted?.()) return;
      }

      const name = entry.name;
      if (!name || name.startsWith(".")) continue;
      if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;

      const fullPath = join(dirReal, name);
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;

      let resolvedReal: string;
      let st: import("node:fs").Stats;
      try {
        // Verify symlink containment and resolved hidden-component policy
        const lst = await lstatAsync(fullPath);
        resolvedReal = lst.isSymbolicLink() ? await realpathAsync(fullPath) : await realpathAsync(fullPath);
        if (!isStrictlyInside(realRoot, resolvedReal)) {
          continue;
        }
        const resolvedRel = relative(realRoot, resolvedReal);
        if (hasHiddenOrSkippedSegment(resolvedRel)) {
          continue;
        }
        st = await statAsync(resolvedReal);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") {
          skippedErrors.push({
            relPath: relPosix,
            error: err instanceof Error ? err.message : String(err)
          });
          incompleteDirs.push(relPrefix);
        }
        continue;
      }

      if (st.isDirectory()) {
        if (visitedDirs.has(resolvedReal)) continue;
        visitedDirs.add(resolvedReal);
        await walk(resolvedReal, relPosix, depth + 1);
        continue;
      }

      if (!st.isFile()) continue;
      if (st.size <= 0 || st.size > MAX_REFERENCE_FILE_BYTES) continue;

      const ext = extname(name).toLowerCase();
      const format = mapExtToFormat(ext);
      if (!format) continue;

      const folderPath = pathPosix.dirname(relPosix);
      files.push({
        fullPath: resolvedReal,
        relPath: relPosix,
        folderPath: folderPath === "." ? "" : folderPath,
        ext,
        format,
        size: st.size,
        mtimeMs: st.mtimeMs
      });
    }
  };

  await walk(realRoot, "", 0);
  return { files, incompleteDirs, skippedErrors, truncatedByLimit };
}

export function normalizeKbRelPath(p: string): string {
  return relative("", p).split(sep).join("/");
}
