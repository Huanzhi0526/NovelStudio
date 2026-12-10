import { isAbsolute, resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../../shared/brand";
import type { AcpPermissionOutcome, AcpPermissionParams } from "../acp-client";
import {
  hasSymlinkSegment,
  isInsideCanonicalRoot,
  normalizeFileUriCandidate,
  pathTouchesOrContainsTarget,
  pathTouchesSensitiveAppData,
  resolveRealWithAncestors
} from "./acp-sensitive-paths";

export {
  hasSymlinkSegment,
  isInsideCanonicalRoot,
  normalizeFileUriCandidate,
  pathTouchesOrContainsTarget,
  pathTouchesSensitiveAppData,
  resolveRealWithAncestors
};

const MUTATING_OR_SHELL_PATTERN =
  /^(?:write|edit|multiedit|multi_edit|patch|delete|remove|unlink|rm|mv|move|rename|cp|copy|create|mkdir|truncate|chmod|chown|bash|sh|shell|exec|execute|run_command|terminal|notebook_edit|fs_write|file_write)/i;

const READ_ONLY_PATTERN = /^(?:read|view|get|list|ls|glob|find|search|grep|cat|head|tail)/i;

const SHELL_OR_AMBIGUOUS_PATTERN =
  /^(?:bash|sh|shell|exec|execute|run_command|terminal|other|unknown)$/i;

const SHELL_EXEC_KEYS = new Set(["command", "cmd", "script", "commandline", "shell"]);

const MUTATING_OR_SHELL_KEY_SET = new Set([
  ...SHELL_EXEC_KEYS,
  "content",
  "new_str",
  "new_string",
  "newtext",
  "replacement",
  "patch",
  "diff",
  "edits",
  "write",
  "overwrite"
]);

export interface ManuscriptGuardResult {
  blocked: boolean;
  reason?: string;
  outcome?: AcpPermissionOutcome;
}

const TARGET_PATH_KEY_RE =
  /^(?:path|paths|file|files|file_?path|target|target_?file|target_?path|dest|destination|source|src|from|to|old_?path|new_?path|dir|directory|directory_?path|folder|cwd|root|uri|url|search_?path|search_?paths|search_?directory|absolute_?path|rel_?path|sub_?path|command|cmd|script|commandline|shell)$/i;

export function collectTargetPathStrings(
  toolCall: AcpPermissionParams["toolCall"],
  out: string[],
  depth = 0
): void {
  if (!toolCall || typeof toolCall !== "object") return;
  for (const loc of toolCall.locations ?? []) {
    if (loc && typeof loc.path === "string" && loc.path.trim()) out.push(loc.path.trim());
  }
  const scan = (val: unknown, d: number, keyHint?: string): void => {
    if (d > 8 || val === null || val === undefined || out.length >= 200) return;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed) return;
      if (!keyHint && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
        try {
          scan(JSON.parse(trimmed), d + 1);
          return;
        } catch {
          out.push(trimmed);
          return;
        }
      }
      if (!keyHint || TARGET_PATH_KEY_RE.test(keyHint)) out.push(trimmed);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val.slice(0, 60)) scan(item, d + 1, keyHint);
      return;
    }
    if (typeof val === "object") {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (TARGET_PATH_KEY_RE.test(k) || (v && typeof v === "object")) {
          scan(v, d + 1, TARGET_PATH_KEY_RE.test(k) ? k : undefined);
        }
      }
    }
  };
  scan(toolCall.rawInput, depth);
}

export function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 10 || value === null || value === undefined || out.length >= 200) return;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 60)) {
      collectStrings(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectStrings(v, out, depth + 1);
    }
  }
}

function hasKeyInRawInput(
  rawInput: unknown,
  keySet: ReadonlySet<string>,
  depth = 0,
  budget = { keys: 100 }
): boolean {
  if (rawInput === null || rawInput === undefined) return false;
  if (depth > 6 || budget.keys <= 0) return true;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return hasKeyInRawInput(JSON.parse(trimmed), keySet, depth + 1, budget);
      } catch {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(rawInput)) {
    if (rawInput.length > 30) return true;
    for (const item of rawInput) {
      if (hasKeyInRawInput(item, keySet, depth + 1, budget)) return true;
    }
    return false;
  }
  if (typeof rawInput === "object") {
    for (const [k, v] of Object.entries(rawInput as Record<string, unknown>)) {
      if (budget.keys <= 0) return true;
      budget.keys -= 1;
      if (keySet.has(k.toLowerCase()) && v !== undefined && v !== null) return true;
      if (hasKeyInRawInput(v, keySet, depth + 1, budget)) return true;
    }
  }
  return false;
}

export function hasMutatingOrShellRawInput(
  rawInput: unknown,
  depth = 0,
  budget = { keys: 100 }
): boolean {
  return hasKeyInRawInput(rawInput, MUTATING_OR_SHELL_KEY_SET, depth, budget);
}

export function isOpaqueShellOrTerminalCall(toolCall: AcpPermissionParams["toolCall"]): boolean {
  if (!toolCall || typeof toolCall !== "object") return true;
  const kind = (toolCall.kind ?? "").trim();
  const name = (toolCall.name ?? "").trim();
  const title = (toolCall.title ?? "").trim();
  const shellNameRe = /^(?:bash|sh|shell|exec|execute|run_command|terminal|powershell|cmd)$/i;
  if (
    shellNameRe.test(kind) ||
    shellNameRe.test(name) ||
    /\b(?:bash|sh|shell|terminal|exec|execute|run_command|powershell|cmd|spawn)\b/i.test(
      `${kind} ${name} ${title}`
    )
  ) {
    return true;
  }
  return hasKeyInRawInput(toolCall.rawInput, SHELL_EXEC_KEYS);
}

export function pathTouchesManuscript(
  rawTarget: string,
  bookRoot?: string | null,
  opts?: { includeAncestors?: boolean; baseDirs?: readonly (string | null | undefined)[] }
): boolean {
  const includeAncestors = Boolean(opts?.includeAncestors);
  const cleaned = normalizeFileUriCandidate(rawTarget);
  const normalized = cleaned.replace(/\\/g, "/");
  if (
    normalized === MANUSCRIPT_DIR_NAME ||
    normalized.startsWith(`${MANUSCRIPT_DIR_NAME}/`) ||
    normalized.includes(`/${MANUSCRIPT_DIR_NAME}/`) ||
    normalized.endsWith(`/${MANUSCRIPT_DIR_NAME}`) ||
    new RegExp(
      `(^|[\\s"'=\`:/<>;&|(\\[\\{,.])${MANUSCRIPT_DIR_NAME}([\\s"'/\`<>;&|)\\]\\},.]|$)`,
      "u"
    ).test(normalized)
  ) {
    return true;
  }

  if (bookRoot) {
    try {
      const manuscriptAbs = resolve(bookRoot, MANUSCRIPT_DIR_NAME);
      const bases = [bookRoot, ...(opts?.baseDirs ?? [])].filter(
        (b): b is string => Boolean(b && b.trim())
      );
      const tokens = [cleaned, ...cleaned.split(/[\s"'`;|&<>()]+/).filter(Boolean)];
      for (const tok of tokens) {
        const normTok = normalizeFileUriCandidate(tok);
        if (!normTok) continue;
        if (isAbsolute(normTok)) {
          if (pathTouchesOrContainsTarget(resolve(normTok), manuscriptAbs, includeAncestors)) {
            return true;
          }
        } else {
          for (const base of bases) {
            if (pathTouchesOrContainsTarget(resolve(base, normTok), manuscriptAbs, includeAncestors)) {
              return true;
            }
          }
        }
      }
    } catch {
      // ignore malformed path strings
    }
  }

  return false;
}

export function selectRejectOutcome(
  options?: Array<{ optionId: string; name: string; kind: string }>
): AcpPermissionOutcome {
  const rejectOpt =
    options?.find((o) => o.kind === "reject_always") ??
    options?.find((o) => o.kind === "reject_once");
  return rejectOpt ? { outcome: "selected", optionId: rejectOpt.optionId } : { outcome: "cancelled" };
}

/**
 * Inspects an ACP `session/request_permission` payload and immediately rejects any
 * write/edit/move/delete/shell/ambiguous operation whose target path, symlink destination,
 * parent container directory, or shell command touches or contains `正文/`.
 */
export function checkAcpManuscriptGuard(
  params: AcpPermissionParams,
  bookRoot?: string | null,
  baseDirs: readonly (string | null | undefined)[] = []
): ManuscriptGuardResult {
  const toolCall = params.toolCall;
  if (!toolCall) return { blocked: false };

  const toolName = (toolCall.name ?? "").trim();
  const kind = (toolCall.kind ?? "").trim();
  const title = (toolCall.title ?? "").trim();
  const mutatingPayload = hasMutatingOrShellRawInput(toolCall.rawInput);

  const isExplicitReadOnly =
    !mutatingPayload &&
    (READ_ONLY_PATTERN.test(kind) || READ_ONLY_PATTERN.test(toolName)) &&
    !MUTATING_OR_SHELL_PATTERN.test(kind) &&
    !MUTATING_OR_SHELL_PATTERN.test(toolName) &&
    !/write|edit|delete|move|rename|patch|shell|bash|terminal|exec/i.test(
      `${kind} ${toolName} ${title}`
    );

  if (isExplicitReadOnly) {
    return { blocked: false };
  }

  const isShellOrAmbiguous =
    mutatingPayload ||
    SHELL_OR_AMBIGUOUS_PATTERN.test(kind) ||
    SHELL_OR_AMBIGUOUS_PATTERN.test(toolName) ||
    /shell|bash|terminal|exec|run_command/i.test(`${kind} ${toolName}`);

  const isMutatingOrShell =
    isShellOrAmbiguous ||
    MUTATING_OR_SHELL_PATTERN.test(kind) ||
    MUTATING_OR_SHELL_PATTERN.test(toolName) ||
    /write|edit|delete|move|rename|copy|patch|shell|bash|terminal|exec/i.test(
      `${kind} ${toolName} ${title}`
    );

  if (!isMutatingOrShell) {
    return { blocked: false };
  }

  const pathCandidates: string[] = [];
  collectTargetPathStrings(toolCall, pathCandidates);
  const allCandidates: string[] = [];
  if (title) allCandidates.push(title);
  for (const p of pathCandidates) allCandidates.push(p);
  collectStrings(toolCall.rawInput, allCandidates);

  for (const raw of pathCandidates) {
    if (pathTouchesManuscript(raw, bookRoot, { includeAncestors: true, baseDirs })) {
      return {
        blocked: true,
        reason: `已自动拦截外部 CLI 对 ${MANUSCRIPT_DIR_NAME}/ 或其所属目录的写/改/移动/删除或命令操作`,
        outcome: selectRejectOutcome(params.options)
      };
    }
  }

  for (const raw of allCandidates) {
    if (
      pathTouchesManuscript(raw, bookRoot, { includeAncestors: false, baseDirs }) ||
      (isShellOrAmbiguous && raw.includes(MANUSCRIPT_DIR_NAME))
    ) {
      return {
        blocked: true,
        reason: `已自动拦截外部 CLI 对 ${MANUSCRIPT_DIR_NAME}/ 目录的写/改/移动/删除或命令操作`,
        outcome: selectRejectOutcome(params.options)
      };
    }
  }

  return { blocked: false };
}
