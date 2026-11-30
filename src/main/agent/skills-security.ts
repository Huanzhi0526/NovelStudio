import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AcpPermissionParams } from "./acp-types";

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

/**
 * Verifies with realpathSync that a read-only filePath resolves strictly inside one of allowedSkillRoots.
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
    const canonicalRoot = resolveCanonicalPath(resolve(root));
    if (isInsideCanonicalRoot(canonicalRoot, canonicalCandidate)) {
      return true;
    }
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
