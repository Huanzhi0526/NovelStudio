import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  BOARD_CONFIG_FILENAME,
  BOOK_CONFIG_DIR,
  CARDS_CONFIG_FILENAME
} from "../../shared/brand";
import {
  CLI_DEFAULT_MODEL_ID,
  getDefaultModelForProvider,
  type AiChannelTarget,
  type AppSettings,
  type AssistantBookScopePayload,
  type AssistantRuntimeState,
  type BookCardChangedEvent,
  type CliProtocol,
  type HarnessId,
  type KbCitation,
  type ResolvedHarnessId
} from "../../shared/types";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { canonicalizePath, normalizePathKey } from "../utils/path-utils";
import {
  GLOBAL_BOOK_KEY,
  type AssistantServiceOptions,
  type BookEntry
} from "./assistant-types";
import type { CliRegistry } from "./cli-drivers/cli-registry";
import { AssistantSessionStore } from "./session-store";

export type AssistantServiceExtendedOptions = AssistantServiceOptions & {
  onCardsChanged?: (event: BookCardChangedEvent) => void;
};

export interface ResolvedAssistantTarget {
  target: AiChannelTarget;
  selectedHarness: HarnessId;
  resolvedHarness: ResolvedHarnessId;
  channelLabel: string;
  modelLabel: string;
  cliProtocol?: CliProtocol;
}

export function resolveRealBookKey(bookRoot: string | null | undefined): string {
  if (!bookRoot || !bookRoot.trim()) return GLOBAL_BOOK_KEY;
  try {
    return realpathSync(resolve(bookRoot));
  } catch {
    return resolve(bookRoot);
  }
}

export function resolveOrCreateBookEntry(params: {
  entries: Map<string, BookEntry>;
  sessionsRoot: string;
  opts: AssistantServiceExtendedOptions;
  scope?: AssistantBookScopePayload;
}): BookEntry {
  const { entries, sessionsRoot, opts, scope } = params;
  const authorizedScope = opts.resolveAuthorizedBookScope
    ? opts.resolveAuthorizedBookScope(scope)
    : scope;
  const rawRoot = authorizedScope?.bookRoot?.trim() || null;
  const candidateKey = rawRoot ? canonicalizePath(rawRoot) : GLOBAL_BOOK_KEY;
  const mapKey = rawRoot ? normalizePathKey(candidateKey) : GLOBAL_BOOK_KEY;
  const existing = entries.get(mapKey);

  if (existing) {
    if (rawRoot && (!existing.adapter || !existsSync(existing.adapter.bookRoot))) {
      existing.adapter = new VaultBookAdapter({ bookRoot: rawRoot });
      existing.bookRoot = existing.adapter.bookRoot;
    } else if (!rawRoot) {
      existing.adapter = null;
      existing.bookRoot = null;
    }
    existing.bookId =
      authorizedScope?.bookId?.trim() || (existing.adapter ? "." : "__global__");
    existing.bookTitle =
      authorizedScope?.bookTitle?.trim() ||
      (existing.adapter ? basename(existing.adapter.bookRoot) : "通用创作助手");
    return existing;
  }

  const adapter = rawRoot ? new VaultBookAdapter({ bookRoot: rawRoot }) : null;
  const bookKey = adapter ? adapter.bookRoot : GLOBAL_BOOK_KEY;
  const finalMapKey = adapter ? normalizePathKey(bookKey) : GLOBAL_BOOK_KEY;
  const bookId = authorizedScope?.bookId?.trim() || (adapter ? "." : "__global__");
  const bookTitle =
    authorizedScope?.bookTitle?.trim() || (adapter ? basename(adapter.bookRoot) : "通用创作助手");

  const hash = adapter
    ? createHash("sha256").update(finalMapKey).digest("hex").slice(0, 16)
    : "_global";
  const sessionDir = join(sessionsRoot, hash);
  mkdirSync(sessionDir, { recursive: true });

  const entry: BookEntry = {
    bookKey,
    bookId,
    bookRoot: adapter ? adapter.bookRoot : null,
    bookTitle,
    adapter,
    store: new AssistantSessionStore(sessionDir),
    mcpServer: null,
    acpClient: null,
    acpSessionId: null,
    acpHarnessId: null,
    acpLaunchFingerprint: null,
    busy: false,
    requestId: null,
    turnController: null,
    activity: "",
    partial: "",
    partialThought: "",
    liveToolSteps: [],
    liveFileChanges: [],
    liveKbCitations: [],
    pendingPermissions: new Map(),
    lastError: null,
    pendingScopeSync: false
  };
  entries.set(finalMapKey, entry);
  return entry;
}

export function resolveAssistantTarget(
  opts: AssistantServiceExtendedOptions,
  cliRegistry: CliRegistry,
  loadedSettings?: AppSettings
): ResolvedAssistantTarget {
  const settings = loadedSettings ?? opts.settingsStore.load();
  const fallbackProvider = settings.activeProviderId ?? "deepseek";
  const target: AiChannelTarget = settings.assistantTarget ?? {
    kind: "builtin-pi",
    providerId: fallbackProvider,
    modelId:
      settings.providerConfigs[fallbackProvider]?.model?.trim() ||
      getDefaultModelForProvider(fallbackProvider)
  };

  if (target.kind === "external-cli") {
    const cliId = target.cliInstanceId?.trim() || "agy";
    const instance = cliRegistry.getInstance(cliId);
    const isPreset =
      cliId === "opencode-system" ||
      cliId === "gemini" ||
      cliId === "claude" ||
      cliId === "codex" ||
      cliId === "agy" ||
      cliId === "codebuddy" ||
      cliId === "qoder";
    const resolvedHarness: ResolvedHarnessId = isPreset ? cliId : "custom-cli";
    const modelId = target.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
    const modelLabel =
      modelId === CLI_DEFAULT_MODEL_ID
        ? instance?.probe.defaultModelId
          ? `默认 (${instance.probe.defaultModelId})`
          : "CLI 默认模型"
        : modelId;

    return {
      target,
      selectedHarness: isPreset ? cliId : settings.activeHarnessId,
      resolvedHarness,
      channelLabel: instance?.name ?? cliId,
      modelLabel,
      cliProtocol: instance?.protocol
    };
  }

  const connIdOrProvider = target.connectionId ?? target.providerId ?? fallbackProvider;
  const conn = opts.apiConnectionManager
    ? opts.apiConnectionManager.resolveConnection(connIdOrProvider, target.modelId)
    : opts.providerManager.resolveConnection(target.providerId ?? fallbackProvider, target.modelId);
  const connName = "name" in conn ? conn.name : conn.preset.name;
  const resolvedConnectionId =
    target.connectionId ?? ("id" in conn ? conn.id : undefined);
  const resolvedProviderId =
    "preset" in conn && conn.preset
      ? conn.preset.id
      : target.providerId;
  return {
    target: {
      kind: "builtin-pi",
      ...(resolvedConnectionId ? { connectionId: resolvedConnectionId } : {}),
      ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
      modelId: conn.model,
      ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
      ...(target.options ? { options: target.options } : {})
    },
    selectedHarness: "builtin-pi",
    resolvedHarness: "builtin-pi",
    channelLabel: connName,
    modelLabel: conn.model
  };
}

export function buildTargetIdentity(resolved: ResolvedAssistantTarget): {
  signature: string;
  label: string;
} {
  const t = resolved.target;
  if (t.kind === "external-cli") {
    const cliId = t.cliInstanceId?.trim() || "agy";
    const modelId = t.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
    return {
      signature: `external-cli:${cliId}:${modelId}`,
      label: `${resolved.channelLabel} (${resolved.modelLabel})`
    };
  }
  const connId = t.connectionId?.trim() || t.providerId || "builtin";
  const modelId = t.modelId?.trim() || resolved.modelLabel;
  return {
    signature: `builtin-pi:${connId}:${modelId}`,
    label: `${resolved.channelLabel} (${resolved.modelLabel})`
  };
}

export function resolveCompactConnection(
  opts: AssistantServiceExtendedOptions,
  cliRegistry: CliRegistry
) {
  const resolved = resolveAssistantTarget(opts, cliRegistry);
  if (resolved.target.kind === "builtin-pi") {
    return opts.apiConnectionManager
      ? opts.apiConnectionManager.resolveConnection(
          resolved.target.connectionId ?? resolved.target.providerId,
          resolved.target.modelId
        )
      : opts.providerManager.resolveConnection(
          resolved.target.providerId,
          resolved.target.modelId
        );
  }
  return opts.apiConnectionManager
    ? opts.apiConnectionManager.resolveConnection()
    : opts.providerManager.resolveConnection();
}

export function buildBookRuntimeState(
  entry: BookEntry,
  opts: AssistantServiceExtendedOptions,
  cliRegistry: CliRegistry
): AssistantRuntimeState {
  const settings = opts.settingsStore.load();
  const info = resolveAssistantTarget(opts, cliRegistry, settings);
  const targetIdentity = buildTargetIdentity(info);
  const activeProviderId =
    info.target.kind === "builtin-pi"
      ? info.target.providerId ?? settings.activeProviderId
      : settings.activeProviderId;

  const activeMountCount = opts.kbStore
    ? opts.kbStore.listMounts(entry.bookKey).filter((m) => m.effectiveEnabled).length
    : 0;
  const activeConnectorCount = opts.kbConnectorStore
    ? opts.kbConnectorStore.listConnectors(entry.bookKey).filter((c) => c.effectiveEnabled).length
    : 0;

  return {
    bookKey: entry.bookKey,
    bookId: entry.bookId,
    bookRoot: entry.bookRoot,
    bookTitle: entry.bookTitle,
    activeThreadId: entry.store.getActiveThread().id,
    threads: [...entry.store.getThreads()],
    activeThread: {
      ...entry.store.getActiveThread(),
      messages: [...entry.store.getActiveThread().messages]
    },
    busy: entry.busy,
    requestId: entry.requestId,
    activity: entry.activity,
    partial: entry.partial,
    partialThought: entry.partialThought,
    liveToolSteps: [...entry.liveToolSteps],
    liveFileChanges: [...entry.liveFileChanges],
    permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt),
    activeHarness: info.selectedHarness,
    resolvedHarness: info.resolvedHarness,
    activeProviderId,
    activeModel: info.modelLabel,
    activeTarget: info.target,
    activeChannelLabel: info.channelLabel,
    currentTargetSignature: targetIdentity.signature,
    currentTargetLabel: targetIdentity.label,
    ...(info.cliProtocol ? { activeCliProtocol: info.cliProtocol } : {}),
    activeKbCount: activeMountCount + activeConnectorCount,
    lastError: entry.lastError,
    pendingScopeSync: entry.pendingScopeSync
  };
}

export function syncBoardOrCardsOnFileChange(
  opts: AssistantServiceExtendedOptions,
  entry: BookEntry,
  relPath: string,
  includeCardsWhenBoardChanges = false
): void {
  if (!entry.adapter) return;
  if (relPath === `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`) {
    try {
      opts.onBoardChanged?.({
        bookId: entry.bookId,
        bookRoot: entry.adapter.bookRoot,
        board: entry.adapter.readBoard()
      });
      if (includeCardsWhenBoardChanges) {
        opts.onCardsChanged?.({
          bookId: entry.bookId,
          bookRoot: entry.adapter.bookRoot,
          collection: entry.adapter.readCards()
        });
      }
    } catch {
      // ignore transient read failure
    }
  } else if (relPath === `${BOOK_CONFIG_DIR}/${CARDS_CONFIG_FILENAME}`) {
    try {
      opts.onCardsChanged?.({
        bookId: entry.bookId,
        bookRoot: entry.adapter.bookRoot,
        collection: entry.adapter.readCards()
      });
    } catch {
      // ignore transient read failure
    }
  }
}

export function recordEntryKbCitation(entry: BookEntry, citation: KbCitation): void {
  const isToolRead = citation.source === "tool_read";
  const exactIdx = entry.liveKbCitations.findIndex(
    (c) =>
      c.docId === citation.docId &&
      c.paragraphStart === citation.paragraphStart &&
      c.paragraphEnd === citation.paragraphEnd
  );
  if (exactIdx >= 0) {
    const existing = entry.liveKbCitations[exactIdx];
    if (isToolRead || existing.source !== "tool_read") {
      entry.liveKbCitations[exactIdx] = {
        ...existing,
        ...citation,
        source: isToolRead ? "tool_read" : existing.source ?? citation.source
      };
    }
    return;
  }

  if (isToolRead) {
    // Upgrade an auto-retrieved placeholder for the same document (for notes, or same-doc first read)
    const autoIdx = entry.liveKbCitations.findIndex(
      (c) => c.docId === citation.docId && c.source !== "tool_read"
    );
    if (autoIdx >= 0) {
      entry.liveKbCitations[autoIdx] = citation;
      return;
    }
    if (entry.liveKbCitations.length >= 10) {
      const evictIdx = entry.liveKbCitations.findIndex((c) => c.source !== "tool_read");
      if (evictIdx >= 0) {
        entry.liveKbCitations.splice(evictIdx, 1);
      } else {
        return;
      }
    }
    entry.liveKbCitations.push(citation);
    return;
  }

  if (
    !entry.liveKbCitations.some((c) => c.docId === citation.docId) &&
    entry.liveKbCitations.length < 8
  ) {
    entry.liveKbCitations.push(citation);
  }
}
