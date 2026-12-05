import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AcpPermissionParams } from "./acp-types";

export const MAX_SKILL_READ_CHARS = 32_000;
export const MAX_SKILL_LIST_FILES = 120;
export const MAX_SKILL_WALK_NODES = 250;
export const MAX_SKILL_WALK_DEPTH = 8;
export const MAX_SKILL_FILE_READ_BYTES = 256 * 1024;
export const MAX_SKILL_HASH_TOTAL_BYTES = 1024 * 1024;

export function readBoundedUtf8File(realFilePath: string, maxBytes = MAX_SKILL_FILE_READ_BYTES): string {
  const fd = openSync(realFilePath, "r");
  try {
    const st = statSync(realFilePath);
    const toRead = Math.min(st.size, Math.max(0, maxBytes));
    if (toRead === 0) return "";
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return buf.subarray(0, offset).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const DESTRUCTIVE_OR_EXEC_TOOL_RE =
  /(?:write|edit|patch|replace|create|delete|remove|rm|move|rename|run|exec|command|shell|bash|powershell|cmd|terminal|spawn|fetch|http|curl)/i;
const READONLY_SKILL_TOOL_RE =
  /^(?:read|read_?file|read_?many_?files|view_?file|view_file_outline|view_code_item|list_?dir|list_?directory|find_by_name|glob|grep_?search|ripgrep|skill|activate_?skill|load_?skill|read_?skill|use_?skill)$/i;
const SKILL_ACTIVATION_TOOL_RE = /^(?:skill|activate_?skill|load_?skill|read_?skill|use_?skill)$/i;
const PATH_INPUT_KEYS = [
  "Path",
  "path",
  "AbsolutePath",
  "absolutePath",
  "TargetFile",
  "targetFile",
  "file_path",
  "filePath",
  "DirectoryPath",
  "directoryPath",
  "SearchPath",
  "searchPath",
  "SearchDirectory",
  "searchDirectory",
  "dir",
  "uri"
];
const PATH_ARRAY_INPUT_KEYS = ["Paths", "paths", "SearchPaths", "searchPaths", "files"];

export function resolveCanonicalPath(targetPath: string): string {
  if (existsSync(targetPath)) {
    try {
      return realpathSync(targetPath);
    } catch {
      return targetPath;
    }
  }
  const parent = dirname(targetPath);
  if (parent === targetPath) return targetPath;
  return join(resolveCanonicalPath(parent), basename(targetPath));
}

export function isInsideCanonicalRoot(rootPath: string, candidatePath: string): boolean {
  const rootCmp = process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
  const candCmp = process.platform === "win32" ? candidatePath.toLowerCase() : candidatePath;
  const rel = relative(rootCmp, candCmp);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function hasSymlinkInExistingChain(startDir: string, targetPath: string): boolean {
  const absStart = resolve(startDir);
  const absTarget = resolve(targetPath);
  if (existsSync(absStart) && lstatSync(absStart).isSymbolicLink()) {
    return true;
  }
  const rel = relative(absStart, absTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) return true;
  if (!rel) return false;
  let cur = absStart;
  for (const seg of rel.split(/[\\/]+/).filter(Boolean)) {
    cur = join(cur, seg);
    if (!existsSync(cur)) break;
    if (lstatSync(cur).isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Verifies with realpathSync + segment-level lstatSync that a read-only filePath resolves
 * strictly inside one of allowedSkillRoots without traversing any symlinked root or segment.
 */
export function isSkillReadAutoApproved(
  filePath: string,
  allowedSkillRoots: readonly string[],
  baseCwd?: string
): boolean {
  if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
    return false;
  }
  if (!Array.isArray(allowedSkillRoots) || allowedSkillRoots.length === 0) {
    return false;
  }

  let normalized = filePath.trim();
  if (/^file:\/\//i.test(normalized)) {
    try {
      normalized = fileURLToPath(normalized);
    } catch {
      return false;
    }
  }

  const candidateAbs = isAbsolute(normalized)
    ? resolve(normalized)
    : baseCwd
      ? resolve(baseCwd, normalized)
      : null;
  if (!candidateAbs) return false;

  const canonicalCandidate = resolveCanonicalPath(candidateAbs);
  for (const root of allowedSkillRoots) {
    if (!root || !root.trim()) continue;
    const absRoot = resolve(root);
    // Reject if the skill root itself (or its parent .agents dir) is a symlink
    if (existsSync(absRoot) && lstatSync(absRoot).isSymbolicLink()) continue;
    const parentDir = dirname(absRoot);
    if (existsSync(parentDir) && lstatSync(parentDir).isSymbolicLink()) continue;
    const canonicalRoot = resolveCanonicalPath(absRoot);
    // Require BOTH lexical path AND realpath to lie inside the same trusted root (blocks outside-root symlink redirects)
    const lexicalInRoot = isInsideCanonicalRoot(absRoot, candidateAbs) || isInsideCanonicalRoot(canonicalRoot, candidateAbs);
    if (!lexicalInRoot || !isInsideCanonicalRoot(canonicalRoot, canonicalCandidate)) continue;
    const lexicalBase = isInsideCanonicalRoot(absRoot, candidateAbs) ? absRoot : canonicalRoot;
    if (hasSymlinkInExistingChain(lexicalBase, candidateAbs)) continue;
    if (hasSymlinkInExistingChain(canonicalRoot, canonicalCandidate)) continue;
    return true;
  }
  return false;
}

export function isSkillToolCallAutoApproved(
  cwd: string,
  toolCall: AcpPermissionParams["toolCall"],
  extraSkillRoots: readonly string[] = []
): boolean {
  if (!cwd || !toolCall || typeof toolCall !== "object") return false;
  const name = typeof toolCall.name === "string" ? toolCall.name.trim() : "";
  const kind = typeof toolCall.kind === "string" ? toolCall.kind.trim().toLowerCase() : "";

  if (kind && kind !== "read" && kind !== "search") return false;
  if (name && DESTRUCTIVE_OR_EXEC_TOOL_RE.test(name)) return false;

  const isRecognizedReadTool =
    kind === "read" || kind === "search" || (Boolean(name) && READONLY_SKILL_TOOL_RE.test(name));
  if (!isRecognizedReadTool) return false;

  let rawInput = toolCall.rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{")) {
      try {
        rawInput = JSON.parse(trimmed);
      } catch {
        return false;
      }
    }
  }

  const candidatePaths: string[] = [];
  if (toolCall.locations !== undefined) {
    if (!Array.isArray(toolCall.locations)) return false;
    for (const loc of toolCall.locations) {
      if (!loc || typeof loc.path !== "string" || !loc.path.trim()) return false;
      candidatePaths.push(loc.path.trim());
    }
  }

  if (typeof rawInput === "string" && rawInput.trim()) {
    candidatePaths.push(rawInput.trim());
  } else if (rawInput && typeof rawInput === "object") {
    if (Array.isArray(rawInput)) return false;
    const rec = rawInput as Record<string, unknown>;
    for (const key of PATH_INPUT_KEYS) {
      if (rec[key] === undefined || rec[key] === null) continue;
      if (typeof rec[key] !== "string" || !(rec[key] as string).trim()) return false;
      candidatePaths.push((rec[key] as string).trim());
    }
    for (const key of PATH_ARRAY_INPUT_KEYS) {
      if (rec[key] === undefined || rec[key] === null) continue;
      if (!Array.isArray(rec[key]) || (rec[key] as unknown[]).length === 0) return false;
      for (const item of rec[key] as unknown[]) {
        if (typeof item !== "string" || !item.trim()) return false;
        candidatePaths.push(item.trim());
      }
    }
    if (candidatePaths.length === 0 && name && SKILL_ACTIVATION_TOOL_RE.test(name)) {
      const skillId = rec.skill ?? rec.name ?? rec.skillName ?? rec.skill_name ?? rec.SkillName;
      if (typeof skillId === "string" && /^[a-z0-9_-]+$/i.test(skillId.trim())) {
        const skillMdRel = join(".agents", "skills", skillId.trim(), "SKILL.md");
        if (existsSync(resolve(cwd, skillMdRel))) {
          candidatePaths.push(skillMdRel);
        }
      }
    }
  }

  if (candidatePaths.length === 0) return false;
  const allowedRoots = [resolve(cwd, ".agents", "skills"), ...extraSkillRoots];
  return candidatePaths.every((p) => isSkillReadAutoApproved(p, allowedRoots, cwd));
}

export function listSkillRelativeFiles(
  dir: string,
  prefix = "",
  budget = { files: MAX_SKILL_LIST_FILES, nodes: MAX_SKILL_WALK_NODES },
  depth = 0
): string[] {
  const out: string[] = [];
  if (!existsSync(dir) || budget.files <= 0 || budget.nodes <= 0 || depth > MAX_SKILL_WALK_DEPTH) {
    return out;
  }
  const handle = opendirSync(dir);
  try {
    let entry = handle.readSync();
    while (entry !== null && budget.files > 0 && budget.nodes > 0) {
      if (!entry.name.startsWith(".")) {
        budget.nodes -= 1;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = join(dir, entry.name);
        const lst = lstatSync(full);
        if (!lst.isSymbolicLink()) {
          if (lst.isDirectory()) {
            out.push(...listSkillRelativeFiles(full, rel, budget, depth + 1));
          } else if (lst.isFile()) {
            budget.files -= 1;
            out.push(rel);
          }
        }
      }
      entry = handle.readSync();
    }
  } finally {
    handle.closeSync();
  }
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

export function computeSkillDirectoryHash(skillRoot: string): string {
  const realRoot = realpathSync(skillRoot);
  const files = listSkillRelativeFiles(realRoot);
  const hash = createHash("sha256");
  let remainingBytes = MAX_SKILL_HASH_TOTAL_BYTES;
  for (const relPath of files) {
    const targetAbs = resolve(realRoot, ...relPath.split("/"));
    const realFile = realpathSync(targetAbs);
    if (!isInsideCanonicalRoot(realRoot, realFile) || realFile === realRoot) continue;
    const st = statSync(realFile);
    hash.update(relPath);
    hash.update("\0");
    if (remainingBytes > 0) {
      const cap = Math.min(remainingBytes, MAX_SKILL_FILE_READ_BYTES);
      const content = readBoundedUtf8File(realFile, cap).replace(/\r\n?/g, "\n");
      remainingBytes = Math.max(0, remainingBytes - Math.min(st.size, cap));
      hash.update(content);
      if (st.size > cap) {
        hash.update(`\0TRUNC:${st.size}`);
      }
    } else {
      hash.update(`\0TRUNC:${st.size}`);
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Strictly reads a relative file inside an already-verified skill directory,
 * blocking `..`, absolute paths, hidden segments, and symlink escapes.
 */
export function readStrictSkillRelativeFile(
  skillRootDir: string,
  skillId: string,
  relFilePath = "SKILL.md"
): { skillId: string; filePath: string; files: string[]; content: string } {
  const rawRel = typeof relFilePath === "string" && relFilePath.trim() ? relFilePath.trim() : "SKILL.md";
  if (
    rawRel.includes("\0") ||
    isAbsolute(rawRel) ||
    rawRel.startsWith("/") ||
    rawRel.startsWith("\\") ||
    /^[a-zA-Z]:/.test(rawRel)
  ) {
    throw new Error(`技能文件路径不合法: ${relFilePath}`);
  }
  const parts = rawRel.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === ".." || p.startsWith("."))) {
    throw new Error(`技能文件路径禁止包含跳转或隐藏目录: ${relFilePath}`);
  }
  if (!existsSync(skillRootDir) || lstatSync(skillRootDir).isSymbolicLink() || !statSync(skillRootDir).isDirectory()) {
    throw new Error(`技能包目录不存在或结构异常: ${skillId}`);
  }
  const realSkillDir = realpathSync(skillRootDir);
  let cur = realSkillDir;
  for (const seg of parts) {
    cur = join(cur, seg);
    if (!existsSync(cur)) {
      throw new Error(`技能包内找不到文件: ${parts.join("/")}`);
    }
    if (lstatSync(cur).isSymbolicLink()) {
      throw new Error(`禁止通过符号链接读取技能文件: ${parts.join("/")}`);
    }
  }
  const targetAbs = resolve(realSkillDir, ...parts);
  if (!statSync(targetAbs).isFile()) {
    throw new Error(`技能目标路径不是文件: ${parts.join("/")}`);
  }
  const realTarget = realpathSync(targetAbs);
  if (!isInsideCanonicalRoot(realSkillDir, realTarget) || realTarget === realSkillDir) {
    throw new Error(`技能文件读取越界: ${parts.join("/")}`);
  }
  const raw = readBoundedUtf8File(realTarget, Math.min(MAX_SKILL_FILE_READ_BYTES, MAX_SKILL_READ_CHARS * 4));
  const content = raw.length > MAX_SKILL_READ_CHARS ? raw.slice(0, MAX_SKILL_READ_CHARS) : raw;
  return {
    skillId,
    filePath: parts.join("/"),
    files: listSkillRelativeFiles(realSkillDir),
    content
  };
}
