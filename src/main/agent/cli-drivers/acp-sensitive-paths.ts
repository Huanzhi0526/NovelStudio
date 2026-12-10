import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SENSITIVE_HOME_REL_DIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".docker",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  join(".config", "gh")
];

const SENSITIVE_BASENAME_RE =
  /(?:^|[\\/\s"'`=])(?:\.env(?:\.[a-z0-9_-]+)?|manuscript-permissions\.json(?:\.[a-z0-9_-]+)?|secrets\.vault|assistant-checkpoints)(?:$|[\s"'/`<>;&|)\]},])/i;
const SENSITIVE_HOME_TOKEN_RE =
  /(?:^|[\\/\s"'`=])(?:~|\$HOME|%USERPROFILE%)[\\/]+(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config[\\/]gh|\.git-credentials|\.netrc|\.npmrc)(?:$|[\\/\s"'`<>;&|)\]},])/i;
const SENSITIVE_HOME_DIR_TOKEN_RE =
  /(?:^|[\s"'`=])(?:~|\$HOME|%USERPROFILE%|\$APPDATA|%APPDATA%)(?:[\\/]?)(?:$|[\s"'`<>;&|)\]},])/i;
const SENSITIVE_SYS_TOKEN_RE =
  /(?:^|[\s"'`=])\/etc\/(?:shadow|sudoers|gshadow)(?:$|[\s"'`<>;&|)\]},])/i;

/**
 * Resolves a candidate filesystem path as far as possible via `realpathSync`
 * (walking up to the deepest existing ancestor) so symlinks pointing into protected
 * roots cannot bypass lexical checks.
 */
export function resolveRealWithAncestors(absPath: string): string {
  const stack: string[] = [];
  let cur = resolve(absPath);
  for (let i = 0; i < 64; i++) {
    if (existsSync(cur)) {
      try {
        const real = realpathSync(cur);
        return stack.length > 0 ? resolve(real, ...stack.reverse()) : real;
      } catch {
        return absPath;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    const base = cur.slice(parent.length).replace(/^[\\/]+/, "");
    if (base) stack.push(base);
    cur = parent;
  }
  return absPath;
}

export function isInsideCanonicalRoot(rootPath: string, candidatePath: string): boolean {
  const rootCmp = process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
  const candCmp = process.platform === "win32" ? candidatePath.toLowerCase() : candidatePath;
  const rel = relative(rootCmp, candCmp);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function hasSymlinkSegment(startDir: string, targetPath: string): boolean {
  const absStart = resolve(startDir);
  const absTarget = resolve(targetPath);
  if (existsSync(absStart) && lstatSync(absStart).isSymbolicLink()) return true;
  const rel = relative(absStart, absTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) return true;
  let cur = absStart;
  for (const seg of rel.split(/[\\/]+/).filter(Boolean)) {
    cur = join(cur, seg);
    if (!existsSync(cur)) break;
    if (lstatSync(cur).isSymbolicLink()) return true;
  }
  return false;
}

export function normalizeFileUriCandidate(raw: string): string {
  const trimmed = raw.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function pathTouchesOrContainsTarget(
  candidateAbs: string,
  targetAbs: string,
  includeAncestors: boolean
): boolean {
  const realTarget = resolveRealWithAncestors(targetAbs);
  const realCand = resolveRealWithAncestors(candidateAbs);
  if (
    isInsideCanonicalRoot(targetAbs, candidateAbs) ||
    isInsideCanonicalRoot(realTarget, candidateAbs) ||
    isInsideCanonicalRoot(realTarget, realCand)
  ) {
    return true;
  }
  if (includeAncestors) {
    if (
      isInsideCanonicalRoot(candidateAbs, targetAbs) ||
      isInsideCanonicalRoot(candidateAbs, realTarget) ||
      isInsideCanonicalRoot(realCand, realTarget)
    ) {
      return true;
    }
  }
  return false;
}

function checkResolvedSensitivePath(
  candidateAbs: string,
  userDataDir?: string | null,
  includeAncestors = false
): boolean {
  const realCand = resolveRealWithAncestors(candidateAbs);
  const home = homedir();
  for (const rel of SENSITIVE_HOME_REL_DIRS) {
    const absSens = resolve(home, rel);
    if (pathTouchesOrContainsTarget(candidateAbs, absSens, includeAncestors)) {
      return true;
    }
  }
  if (userDataDir && userDataDir.trim()) {
    const absUserData = resolve(userDataDir);
    const realUserData = resolveRealWithAncestors(absUserData);
    if (
      includeAncestors &&
      (isInsideCanonicalRoot(candidateAbs, absUserData) ||
        isInsideCanonicalRoot(candidateAbs, realUserData) ||
        isInsideCanonicalRoot(realCand, realUserData))
    ) {
      return true;
    }
    const matchesProtectedChild = (base: string, target: string): boolean => {
      if (!isInsideCanonicalRoot(base, target)) return false;
      const rel = relative(
        process.platform === "win32" ? base.toLowerCase() : base,
        process.platform === "win32" ? target.toLowerCase() : target
      );
      const firstSeg = rel.split(/[\\/]+/).filter(Boolean)[0] ?? "";
      return (
        firstSeg.startsWith("secrets") ||
        firstSeg.startsWith("manuscript-permissions.json") ||
        firstSeg === "assistant-checkpoints"
      );
    };
    if (
      matchesProtectedChild(absUserData, candidateAbs) ||
      matchesProtectedChild(realUserData, candidateAbs) ||
      matchesProtectedChild(realUserData, realCand)
    ) {
      return true;
    }
  }
  return false;
}

export function pathTouchesSensitiveAppData(
  rawTarget: string,
  userDataDir?: string | null,
  baseDirs: readonly (string | null | undefined)[] = [],
  opts?: { includeAncestors?: boolean }
): boolean {
  if (!rawTarget || typeof rawTarget !== "string") return false;
  if (rawTarget.includes("\0")) return true;
  const includeAncestors = Boolean(opts?.includeAncestors);
  const cleaned = normalizeFileUriCandidate(rawTarget);
  const slashNorm = cleaned.replace(/\\/g, "/");
  if (
    SENSITIVE_BASENAME_RE.test(slashNorm) ||
    SENSITIVE_HOME_TOKEN_RE.test(slashNorm) ||
    SENSITIVE_SYS_TOKEN_RE.test(slashNorm) ||
    (includeAncestors && SENSITIVE_HOME_DIR_TOKEN_RE.test(slashNorm))
  ) {
    return true;
  }
  const tokens = [cleaned, ...cleaned.split(/[\s"'`;|&<>()]+/).filter(Boolean)];
  for (const tok of tokens) {
    const normTok = normalizeFileUriCandidate(tok);
    if (!normTok) continue;
    if (isAbsolute(normTok)) {
      if (checkResolvedSensitivePath(resolve(normTok), userDataDir, includeAncestors)) return true;
    } else {
      for (const base of baseDirs) {
        if (
          base &&
          base.trim() &&
          checkResolvedSensitivePath(resolve(base, normTok), userDataDir, includeAncestors)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}
