import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type {
  ExpansionSyntaxOptions,
  FileTreeNode,
  WorkspaceRenamedPair,
  WorkspaceSnapshot
} from "../../shared/types";
import type { OpenFileBuffer, WorkspaceState } from "./workspace-state-types";

export function resolveBookIdForRelPath(
  snapshot: WorkspaceSnapshot | null,
  relPath: string
): string | null {
  if (!snapshot) return null;
  if (snapshot.mode === "single-book") {
    return snapshot.books[0]?.id ?? ".";
  }
  const topSegment = relPath.split("/")[0];
  const matched = snapshot.books.find((b) => b.id === topSegment);
  return matched ? matched.id : null;
}

export function pickInitialBookId(
  snapshot: WorkspaceSnapshot | null,
  currentBookId: string | null
): string | null {
  if (!snapshot || snapshot.books.length === 0) return null;
  if (currentBookId && snapshot.books.some((b) => b.id === currentBookId)) {
    return currentBookId;
  }
  return snapshot.books[0].id;
}

export function flattenWorkspaceFiles(nodes: readonly FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  const walk = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "file") {
        out.push(node);
      } else if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function getActiveFileNetWords(
  state: Pick<WorkspaceState, "openFiles" | "activeRelPath">,
  expansionOptions?: ExpansionSyntaxOptions
): number {
  if (!state.activeRelPath) return 0;
  const buf = state.openFiles[state.activeRelPath];
  if (!buf || buf.extension !== ".md") return 0;
  return countNovelNetWords(buf.content, expansionOptions);
}

function applyBatchRenamePairs(relPath: string, pairs: ReadonlyArray<WorkspaceRenamedPair>): string {
  for (const pair of pairs) {
    if (relPath === pair.from) return pair.to;
    if (relPath.startsWith(`${pair.from}/`)) {
      return `${pair.to}${relPath.slice(pair.from.length)}`;
    }
  }
  return relPath;
}

function allocatePreservedDraftKey(
  baseRelPath: string,
  occupied: ReadonlySet<string>
): string {
  const slashIdx = baseRelPath.lastIndexOf("/");
  const dir = slashIdx >= 0 ? baseRelPath.slice(0, slashIdx) : "";
  const fileName = slashIdx >= 0 ? baseRelPath.slice(slashIdx + 1) : baseRelPath;
  const dotIdx = fileName.lastIndexOf(".");
  const stem = dotIdx >= 0 ? fileName.slice(0, dotIdx) : fileName;
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx) : "";

  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? "（未保存草稿）" : `（未保存草稿_${i}）`;
    const candidateName = `${stem}${suffix}${ext}`;
    const candidateRel = dir ? `${dir}/${candidateName}` : candidateName;
    if (!occupied.has(candidateRel)) return candidateRel;
  }
  return `${baseRelPath}.unsaved-${Date.now()}`;
}

export function shiftOpenBuffersBatch(
  openFiles: Record<string, OpenFileBuffer>,
  activeRelPath: string | null,
  pairs: ReadonlyArray<WorkspaceRenamedPair>
): {
  openFiles: Record<string, OpenFileBuffer>;
  activeRelPath: string | null;
  preservedDraftPaths: string[];
} {
  if (pairs.length === 0) {
    return { openFiles, activeRelPath, preservedDraftPaths: [] };
  }

  const moved: Array<{ oldKey: string; target: string; buf: OpenFileBuffer }> = [];
  const unmoved: Array<{ key: string; buf: OpenFileBuffer }> = [];

  for (const [k, buf] of Object.entries(openFiles)) {
    const target = applyBatchRenamePairs(k, pairs);
    if (target !== k) {
      moved.push({ oldKey: k, target, buf });
    } else {
      unmoved.push({ key: k, buf });
    }
  }

  const nextOpen: Record<string, OpenFileBuffer> = {};
  const occupied = new Set<string>();
  const preservedDraftPaths: string[] = [];

  for (const item of moved) {
    const updatedName = item.target.split("/").pop() ?? item.target;
    nextOpen[item.target] = {
      ...item.buf,
      relPath: item.target,
      name: updatedName,
      saving: false
    };
    occupied.add(item.target);
  }

  for (const item of unmoved) {
    if (!nextOpen[item.key]) {
      nextOpen[item.key] = item.buf;
      occupied.add(item.key);
    } else if (item.buf.dirty) {
      const preservedKey = allocatePreservedDraftKey(item.key, occupied);
      occupied.add(preservedKey);
      const preservedName = preservedKey.split("/").pop() ?? preservedKey;
      nextOpen[preservedKey] = {
        ...item.buf,
        relPath: preservedKey,
        name: preservedName,
        savedContent: "",
        contentHash: undefined,
        dirty: true,
        saving: false
      };
      preservedDraftPaths.push(preservedKey);
    }
  }

  const nextActive = activeRelPath ? applyBatchRenamePairs(activeRelPath, pairs) : null;
  return { openFiles: nextOpen, activeRelPath: nextActive, preservedDraftPaths };
}

export function shiftOpenBuffersOnRename(
  openFiles: Record<string, OpenFileBuffer>,
  activeRelPath: string | null,
  oldRelPath: string,
  newRelPath: string
): {
  openFiles: Record<string, OpenFileBuffer>;
  activeRelPath: string | null;
  preservedDraftPaths: string[];
} {
  return shiftOpenBuffersBatch(openFiles, activeRelPath, [{ from: oldRelPath, to: newRelPath }]);
}

export function sameWorkspacePath(
  a: string | null | undefined,
  b: string | null | undefined,
  platform?: NodeJS.Platform
): boolean {
  const norm = (v: string | null | undefined) =>
    String(v ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  return platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function findFirstChapterRelPath(
  snapshot: WorkspaceSnapshot,
  bookId: string
): string | null {
  const files = flattenWorkspaceFiles(snapshot.tree).filter((f) => {
    if ((f.extension ?? "").toLowerCase() !== ".md") return false;
    if (snapshot.mode === "single-book" || bookId === ".") return true;
    return f.relPath.startsWith(`${bookId}/`);
  });
  if (files.length === 0) return null;
  const manuscriptPrefix =
    snapshot.mode === "single-book" || bookId === "."
      ? `${MANUSCRIPT_DIR_NAME}/`
      : `${bookId}/${MANUSCRIPT_DIR_NAME}/`;
  const chapter = files.find((f) => f.relPath.startsWith(manuscriptPrefix));
  return (chapter ?? files[0]).relPath;
}
