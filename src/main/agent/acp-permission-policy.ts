import { randomUUID } from "node:crypto";
import {
  normalizeAcpToolPermissionMode,
  type AcpToolPermissionMode,
  type AssistantPermissionOption,
  type AssistantPermissionPrompt,
  type AssistantStreamEvent
} from "../../shared/types";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import type { AcpPermissionOutcome, AcpPermissionParams } from "./acp-client";
import {
  canonicalizeSingleTarget,
  collectCandidatePaths,
  isVerifiedNovelStudioMcpToolCall,
  isVerifiedReadOnlyOrSearchCall,
  resolveMatchedAllowedRoot,
  verifyNovelStudioMcpToolCall
} from "./acp-mcp-schema-validator";
import type { BookEntry } from "./assistant-types";
import {
  checkAcpManuscriptGuard,
  collectStrings,
  collectTargetPathStrings,
  hasMutatingOrShellRawInput,
  isOpaqueShellOrTerminalCall,
  pathTouchesManuscript,
  pathTouchesSensitiveAppData,
  selectRejectOutcome
} from "./cli-drivers/acp-permission-guard";
import { isSkillToolCallAutoApproved } from "./skills-manager";

export { isVerifiedNovelStudioMcpToolCall, isVerifiedReadOnlyOrSearchCall, pathTouchesSensitiveAppData };

export interface AcpPermissionPolicyContext {
  settingsStore?: Pick<AppSettingsStore, "load">;
  mode?: AcpToolPermissionMode;
  webSearchEnabled?: boolean;
  userDataDir?: string | null;
  allowedReadRoots?: readonly string[];
  /** True when the entry's app-owned authenticated HTTP MCP server is live for this turn. */
  mcpServerActive?: boolean;
  /** True only when the external CLI runs inside OS/process-level write+shell isolation. */
  executionIsolated?: boolean;
  /** Optional liveness predicate rejecting late/orphaned RPCs after turn or client teardown. */
  isCallStillActive?: () => boolean;
}

const MUTATING_OR_SHELL_WORD_RE =
  /(?:write|edit|multiedit|multi_edit|patch|delete|remove|unlink|rm|mv|move|rename|cp|copy|create|mkdir|truncate|chmod|chown|bash|sh|shell|terminal|exec|execute|run_command|spawn)/i;
const DESTRUCTIVE_STRUCTURAL_RE =
  /(?:delete|remove|unlink|rm|mv|move|rename|chmod|chown|truncate)/i;
const STRUCTURED_EDIT_RE =
  /^(?:write|edit|multiedit|multi_edit|patch|create|fs_write|file_write|write_file|edit_file|replace_file_content)$/i;

/**
 * Computes a tightly-scoped, epoch-bound session approval key for verifiable non-shell tools.
 * Returns `null` for opaque shell/terminal commands, destructive container operations, or
 * tools whose canonical targets cannot be verified — preventing over-broad reuse.
 */
export function buildSessionToolApprovalKey(
  toolCall: AcpPermissionParams["toolCall"],
  entry?: Pick<BookEntry, "bookRoot" | "store" | "acpPolicyEpoch">,
  ctx?: Pick<
    AcpPermissionPolicyContext,
    "webSearchEnabled" | "allowedReadRoots" | "userDataDir" | "mcpServerActive"
  >
): string | null {
  if (!toolCall || typeof toolCall !== "object") return null;
  if (isOpaqueShellOrTerminalCall(toolCall)) return null;

  const epoch = entry?.acpPolicyEpoch ?? 0;
  const kind = (toolCall.kind ?? "").trim().toLowerCase() || "unknown";
  const name = (toolCall.name ?? "").trim().toLowerCase();

  if (DESTRUCTIVE_STRUCTURAL_RE.test(`${kind} ${name} ${toolCall.title ?? ""}`)) return null;

  const mcp = verifyNovelStudioMcpToolCall(toolCall, { mcpServerActive: ctx?.mcpServerActive });
  if (mcp.verified && mcp.toolName) {
    if (DESTRUCTIVE_STRUCTURAL_RE.test(mcp.toolName)) return null;
    if (mcp.readOnly) return `e${epoch}|mcp:${mcp.toolName}:ro`;
    const target =
      typeof mcp.parsedInput?.path === "string"
        ? mcp.parsedInput.path.replace(/\\/g, "/").trim()
        : "";
    return target ? `e${epoch}|mcp:${mcp.toolName}:${target}` : null;
  }

  if (
    entry &&
    isVerifiedReadOnlyOrSearchCall(
      entry as BookEntry,
      toolCall,
      ctx?.webSearchEnabled ?? true,
      ctx?.allowedReadRoots ?? [],
      ctx?.userDataDir
    )
  ) {
    const paths = collectCandidatePaths(toolCall);
    if (!paths || paths.length === 0) return `e${epoch}|web:${kind}:${name}`;
    const roots = [
      entry.store.sessionDir,
      ...(entry.bookRoot ? [entry.bookRoot] : []),
      ...(ctx?.allowedReadRoots ?? [])
    ].filter(Boolean);
    const matchedRoots = new Set<string>();
    for (const p of paths) {
      const r = resolveMatchedAllowedRoot(p, roots, entry.store.sessionDir, entry.bookRoot);
      if (!r) return null;
      matchedRoots.add(r);
    }
    return `e${epoch}|ro:${kind}:${name}:${Array.from(matchedRoots).sort().join("|")}`;
  }

  if (STRUCTURED_EDIT_RE.test(kind) || STRUCTURED_EDIT_RE.test(name)) {
    const paths = collectCandidatePaths(toolCall);
    if (!paths || paths.length === 0 || !entry) return null;
    const canonTargets: string[] = [];
    for (const p of paths) {
      const c = canonicalizeSingleTarget(p, entry.store.sessionDir, entry.bookRoot);
      if (!c) return null;
      canonTargets.push(c);
    }
    return `e${epoch}|edit:${kind}:${name}:${Array.from(new Set(canonTargets)).sort().join("|")}`;
  }

  return null;
}

function selectAllowOnceOutcome(
  options?: Array<{ optionId: string; name: string; kind: string }>
): AcpPermissionOutcome | null {
  const allowOpt = options?.find((o) => o.kind === "allow_once");
  return allowOpt ? { outcome: "selected", optionId: allowOpt.optionId } : null;
}

function requestTouchesPaths(
  params: AcpPermissionParams,
  entry: BookEntry,
  userDataDir?: string | null,
  includeAncestors = false
): { sensitive: boolean; manuscript: boolean } {
  const pathStrings: string[] = [];
  collectTargetPathStrings(params.toolCall, pathStrings);
  const allStrings: string[] = [];
  if (params.toolCall?.title) allStrings.push(params.toolCall.title);
  for (const p of pathStrings) allStrings.push(p);
  collectStrings(params.toolCall?.rawInput, allStrings);

  let sensitive = false;
  let manuscript = false;
  const bases = [entry.store.sessionDir, entry.bookRoot];

  if (includeAncestors) {
    for (const raw of pathStrings) {
      if (!sensitive && pathTouchesSensitiveAppData(raw, userDataDir, bases, { includeAncestors: true })) {
        sensitive = true;
      }
      if (!manuscript && pathTouchesManuscript(raw, entry.bookRoot, { includeAncestors: true, baseDirs: bases })) {
        manuscript = true;
      }
      if (sensitive && manuscript) return { sensitive, manuscript };
    }
  }

  for (const raw of allStrings) {
    if (!sensitive && pathTouchesSensitiveAppData(raw, userDataDir, bases, { includeAncestors: false })) {
      sensitive = true;
    }
    if (!manuscript && pathTouchesManuscript(raw, entry.bookRoot, { includeAncestors: false, baseDirs: bases })) {
      manuscript = true;
    }
    if (sensitive && manuscript) break;
  }
  return { sensitive, manuscript };
}

export function evaluateAcpPermission(
  entry: BookEntry,
  params: AcpPermissionParams,
  emit: (event: AssistantStreamEvent) => void,
  ctx?: AcpPermissionPolicyContext
): Promise<AcpPermissionOutcome> {
  if (ctx?.isCallStillActive && !ctx.isCallStillActive()) {
    return Promise.resolve({ outcome: "cancelled" });
  }

  const bases = [entry.store.sessionDir, entry.bookRoot];
  const manuscriptGuard = checkAcpManuscriptGuard(params, entry.bookRoot, bases);
  if (manuscriptGuard.blocked) {
    return Promise.resolve(manuscriptGuard.outcome ?? selectRejectOutcome(params.options));
  }

  const settings = ctx?.settingsStore?.load();
  const mode = ctx?.mode ?? normalizeAcpToolPermissionMode(settings?.acpToolPermissionMode);
  const webSearchEnabled = ctx?.webSearchEnabled ?? settings?.webSearchEnabled ?? true;
  const allowOutcome = selectAllowOnceOutcome(params.options);
  const opaqueShell = isOpaqueShellOrTerminalCall(params.toolCall);
  const isReadOnlyShape =
    !opaqueShell &&
    !hasMutatingOrShellRawInput(params.toolCall?.rawInput) &&
    !MUTATING_OR_SHELL_WORD_RE.test(
      `${params.toolCall?.kind ?? ""} ${params.toolCall?.name ?? ""} ${params.toolCall?.title ?? ""}`
    );
  const touched = requestTouchesPaths(params, entry, ctx?.userDataDir, !isReadOnlyShape);

  // P0-1: Unconditionally hard-reject mutations/shell targeting protected credentials or their ancestors
  if (touched.sensitive && !isReadOnlyShape) {
    return Promise.resolve(selectRejectOutcome(params.options));
  }

  const approvalKey =
    touched.sensitive || touched.manuscript
      ? null
      : buildSessionToolApprovalKey(params.toolCall, entry, {
          webSearchEnabled,
          allowedReadRoots: ctx?.allowedReadRoots,
          userDataDir: ctx?.userDataDir,
          mcpServerActive: ctx?.mcpServerActive
        });

    const allowedWriteRoots = [
      entry.store.sessionDir,
      ...(entry.bookRoot ? [entry.bookRoot] : [])
    ].filter(Boolean);
    const isVerifiedStructuredBookEdit = (): boolean => {
      if (isOpaqueShellOrTerminalCall(params.toolCall)) return false;
      const kind = (params.toolCall?.kind ?? "").trim().toLowerCase();
      const name = (params.toolCall?.name ?? "").trim().toLowerCase();
      if (DESTRUCTIVE_STRUCTURAL_RE.test(`${kind} ${name} ${params.toolCall?.title ?? ""}`)) {
        return false;
      }
      if (!STRUCTURED_EDIT_RE.test(kind) && !STRUCTURED_EDIT_RE.test(name)) return false;
      const paths = collectCandidatePaths(params.toolCall);
      if (!paths || paths.length === 0) return false;
      return paths.every(
        (p) => resolveMatchedAllowedRoot(p, allowedWriteRoots, entry.store.sessionDir, entry.bookRoot) !== null
      );
    };

    const mcp = verifyNovelStudioMcpToolCall(params.toolCall, { mcpServerActive: ctx?.mcpServerActive });
    const mcpEligible = mcp.verified && Boolean(mcp.readOnly);

    if (
      allowOutcome &&
      !touched.sensitive &&
      !touched.manuscript &&
      approvalKey &&
      (mode === "balanced" || mode === "strict") &&
      entry.sessionApprovedToolKeys?.has(approvalKey)
    ) {
      return Promise.resolve(allowOutcome);
    }

    if (
      allowOutcome &&
      !touched.sensitive &&
      !touched.manuscript &&
      mode === "autonomous" &&
      (ctx?.executionIsolated === true ||
        (!opaqueShell &&
          (mcp.verified ||
            isVerifiedReadOnlyOrSearchCall(
              entry,
              params.toolCall,
              webSearchEnabled,
              ctx?.allowedReadRoots ?? [],
              ctx?.userDataDir
            ) ||
            isVerifiedStructuredBookEdit())))
    ) {
      return Promise.resolve(allowOutcome);
    }

    if (allowOutcome && !touched.sensitive && !touched.manuscript && mode === "balanced") {
      if (mcpEligible) {
        return Promise.resolve(allowOutcome);
      }
      if (
        isVerifiedReadOnlyOrSearchCall(
          entry,
          params.toolCall,
          webSearchEnabled,
          ctx?.allowedReadRoots ?? [],
          ctx?.userDataDir
        )
      ) {
        return Promise.resolve(allowOutcome);
      }
    }

  if (
    allowOutcome &&
    !touched.sensitive &&
    !touched.manuscript &&
    mode === "strict" &&
    !hasMutatingOrShellRawInput(params.toolCall?.rawInput) &&
    isSkillToolCallAutoApproved(entry.store.sessionDir, params.toolCall)
  ) {
    return Promise.resolve(allowOutcome);
  }

  const toolName = (params.toolCall?.name ?? "").trim();
  const capturedEpoch = entry.acpPolicyEpoch ?? 0;
  const capturedRequestId = entry.requestId;
  return new Promise((resolvePromise) => {
    const id = randomUUID();
    const options: AssistantPermissionOption[] = (params.options ?? []).map((o) => ({
      optionId: o.optionId,
      name: o.name,
      kind: o.kind
    }));
    const prompt: AssistantPermissionPrompt = {
      id,
      title: params.toolCall?.title || toolName || "工具执行权限请求",
      toolName: toolName || undefined,
      targetPath: params.toolCall?.locations?.[0]?.path,
      inputPreview: params.toolCall?.rawInput
        ? JSON.stringify(params.toolCall.rawInput).slice(0, 260)
        : undefined,
      canRememberForSession: Boolean(approvalKey),
      options
    };
    entry.pendingPermissions.set(id, {
      prompt,
      options,
      resolve: resolvePromise,
      approvalKey,
      policyEpoch: capturedEpoch,
      turnRequestId: capturedRequestId,
      capturedMode: mode
    });
    emit({
      bookKey: entry.bookKey,
      type: "permission",
      permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt)
    });
  });
}

export function resolvePendingPermissionResponse(
  entry: BookEntry,
  id: string,
  optionId: string,
  rememberForSession: boolean,
  emit: (event: AssistantStreamEvent) => void,
  currentMode?: AcpToolPermissionMode
): { ok: boolean } {
  const item = entry.pendingPermissions.get(id);
  if (!item) return { ok: false };
  entry.pendingPermissions.delete(id);

  const currentEpoch = entry.acpPolicyEpoch ?? 0;
  const epochMatches = (item.policyEpoch ?? 0) === currentEpoch;
  const turnMatches = !item.turnRequestId || item.turnRequestId === entry.requestId;
  const modeMatches = !currentMode || !item.capturedMode || item.capturedMode === currentMode;
  const matched = item.options.find((o) => o.optionId === optionId);

  if (!epochMatches || !turnMatches || !modeMatches || !matched) {
    item.resolve({ outcome: "cancelled" });
  } else if (String(matched.kind).startsWith("reject")) {
    item.resolve({ outcome: "selected", optionId: matched.optionId });
  } else {
    // Strictly require `allow_once` when forwarding approval to the external ACP driver
    // so `allow_always` can never escape Novel Studio's app-managed policy boundary.
    const driverAllowOutcome = selectAllowOnceOutcome(item.options);
    if (!driverAllowOutcome) {
      item.resolve({ outcome: "cancelled" });
    } else {
      item.resolve(driverAllowOutcome);
      if (rememberForSession && item.approvalKey) {
        (entry.sessionApprovedToolKeys ??= new Set()).add(item.approvalKey);
      }
    }
  }

  emit({
    bookKey: entry.bookKey,
    type: "permission",
    permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt)
  });
  return { ok: true };
}
