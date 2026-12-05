import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../../shared/brand";
import type { AcpPermissionOutcome, AcpPermissionParams } from "../acp-client";

const MUTATING_OR_SHELL_PATTERN =
  /^(?:write|edit|multiedit|multi_edit|patch|delete|remove|unlink|rm|mv|move|rename|cp|copy|create|mkdir|truncate|chmod|chown|bash|sh|shell|exec|execute|run_command|terminal|notebook_edit|fs_write|file_write)/i;

const READ_ONLY_PATTERN = /^(?:read|view|get|list|ls|glob|find|search|grep|cat|head|tail)/i;

const SHELL_OR_AMBIGUOUS_PATTERN =
  /^(?:bash|sh|shell|exec|execute|run_command|terminal|other|unknown)$/i;

export interface ManuscriptGuardResult {
  blocked: boolean;
  reason?: string;
  outcome?: AcpPermissionOutcome;
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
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

/**
 * Resolves a candidate filesystem path as far as possible via `realpathSync`
 * (walking up to the deepest existing ancestor) so symlinks pointing into `正文/`
 * cannot bypass lexical checks.
 */
function resolveRealWithAncestors(absPath: string): string {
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

export function pathTouchesManuscript(rawTarget: string, bookRoot?: string | null): boolean {
  const normalized = rawTarget.replace(/\\/g, "/");
  // Direct relative, absolute, or shell-delimited mention of 正文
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
      const manuscriptRoot = resolveRealWithAncestors(resolve(bookRoot, MANUSCRIPT_DIR_NAME));
      const lexicalCandidate = resolve(bookRoot, rawTarget);
      if (
        lexicalCandidate === manuscriptRoot ||
        lexicalCandidate.startsWith(`${manuscriptRoot}${sep}`)
      ) {
        return true;
      }
      const realCandidate = resolveRealWithAncestors(lexicalCandidate);
      if (realCandidate === manuscriptRoot || realCandidate.startsWith(`${manuscriptRoot}${sep}`)) {
        return true;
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

const MUTATING_OR_SHELL_KEY_SET = new Set([
  "command",
  "cmd",
  "script",
  "commandline",
  "shell",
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

/**
 * Recursively scans an ACP tool `rawInput` payload for mutating or shell keys.
 * Fails CLOSED (returns `true`) whenever the scan cannot be completed safely
 * (depth > 6, key budget exhausted, truncated array > 30 items, or malformed JSON string),
 * ensuring undecidable payloads never bypass manuscript guards or trigger auto-approval.
 */
export function hasMutatingOrShellRawInput(
  rawInput: unknown,
  depth = 0,
  budget = { keys: 100 }
): boolean {
  if (rawInput === null || rawInput === undefined) return false;
  if (depth > 6 || budget.keys <= 0) return true;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return hasMutatingOrShellRawInput(JSON.parse(trimmed), depth + 1, budget);
      } catch {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(rawInput)) {
    if (rawInput.length > 30) return true;
    for (const item of rawInput) {
      if (hasMutatingOrShellRawInput(item, depth + 1, budget)) return true;
    }
    return false;
  }
  if (typeof rawInput === "object") {
    for (const [k, v] of Object.entries(rawInput as Record<string, unknown>)) {
      if (budget.keys <= 0) return true;
      budget.keys -= 1;
      if (MUTATING_OR_SHELL_KEY_SET.has(k.toLowerCase()) && v !== undefined && v !== null) {
        return true;
      }
      if (hasMutatingOrShellRawInput(v, depth + 1, budget)) return true;
    }
  }
  return false;
}

/**
 * Inspects an ACP `session/request_permission` payload and immediately rejects any
 * write/edit/move/delete/shell/ambiguous operation whose target path, symlink destination,
 * or shell command touches `正文/`. Never trusts CLI self-reported tool names or read-only
 * kinds when mutating/shell payload fields are present.
 */
export function checkAcpManuscriptGuard(
  params: AcpPermissionParams,
  bookRoot?: string | null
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

  const candidates: string[] = [];
  if (title) candidates.push(title);
  for (const loc of toolCall.locations ?? []) {
    if (loc?.path) candidates.push(loc.path);
  }
  collectStrings(toolCall.rawInput, candidates);

  for (const raw of candidates) {
    if (
      pathTouchesManuscript(raw, bookRoot) ||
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
