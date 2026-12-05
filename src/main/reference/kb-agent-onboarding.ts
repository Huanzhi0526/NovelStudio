import type { StreamFn } from "@earendil-works/pi-agent-core";
import type {
  KbConnectorConfig,
  KbOnboardingResult,
  KbSqliteSchemaSummary
} from "../../shared/types";
import { runPiAssistantTurn } from "../agent/pi-assistant-runner";
import type { ApiConnectionManager } from "../llm/api-connection-manager";
import type { PiModelConnectionInput } from "../llm/pi-model-factory";
import type { ProviderManager } from "../llm/provider-presets";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import type { KbConnectorStore } from "./kb-connector-store";
import {
  listExternalKbTools,
  queryExternalKbConnector,
  redactKnownSecret,
  validateExternalKbUrl
} from "./kb-external-mcp";
import {
  buildDeterministicProfile,
  buildKbConnectorProfilesPrompt,
  buildOnboardingAgentPrompts,
  clampGuideChars,
  DEFAULT_KB_CONNECTOR_PROFILES_BUDGET,
  formatLocalDataProbeSummary,
  formatMcpToolsProbeSummary,
  MAX_KB_PROFILE_CHARS,
  type ProbeArtifacts
} from "./kb-onboarding-prompts";
import { exploreConnectorDir, inspectSqliteDatabase } from "./kb-readonly-primitives";

export const ONBOARDING_TURN_TIMEOUT_MS = 45_000;

export {
  buildKbConnectorProfilesPrompt,
  DEFAULT_KB_CONNECTOR_PROFILES_BUDGET,
  MAX_KB_PROFILE_CHARS
};

export interface OnboardKbConnectorOptions {
  connectorId: string;
  connectorStore: KbConnectorStore;
  settingsStore?: AppSettingsStore;
  apiConnectionManager?: ApiConnectionManager;
  providerManager?: ProviderManager;
  bookKey?: string | null;
  signal?: AbortSignal;
  streamFn?: StreamFn;
}

async function runDeterministicProbe(
  connector: KbConnectorConfig,
  connectorStore: KbConnectorStore,
  signal?: AbortSignal
): Promise<{ updatedConnector: KbConnectorConfig; artifacts: ProbeArtifacts }> {
  const now = new Date().toISOString();

  if (connector.kind === "local-data") {
    try {
      const explored = exploreConnectorDir(connector, undefined, 120);
      const sqliteFiles = explored.entries.filter((e) => e.kind === "file" && e.isSqlite).slice(0, 5);
      const sqliteSchemas: KbSqliteSchemaSummary[] = [];
      for (const f of sqliteFiles) {
        sqliteSchemas.push(inspectSqliteDatabase(connector, f.relPath));
      }

      const updated = connectorStore.updateProbeMetadata(
        connector.id,
        { lastProbedAt: now, lastError: null },
        { expectedUpdatedAt: connector.updatedAt }
      );
      if (!updated) {
        throw new Error("连接器在探查期间已被修改或移除，已取消本次建档");
      }

      return {
        updatedConnector: updated,
        artifacts: {
          probeSummary: formatLocalDataProbeSummary(
            connector,
            explored.entries,
            explored.truncated,
            sqliteSchemas
          ),
          dirEntries: explored.entries,
          sqliteSchemas
        }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      connectorStore.updateProbeMetadata(
        connector.id,
        { lastProbedAt: now, lastError: msg },
        { expectedUpdatedAt: connector.updatedAt }
      );
      throw err;
    }
  }

  if (connector.kind === "mcp-stdio" || connector.kind === "mcp-http") {
    const authToken = connectorStore.getAuthToken(connector.id);
    try {
      const tools = await listExternalKbTools(connector, { authToken, signal });
      const updated = connectorStore.updateProbeMetadata(
        connector.id,
        { lastProbedAt: now, lastError: null, discoveredTools: tools },
        { expectedUpdatedAt: connector.updatedAt }
      );
      if (!updated) {
        throw new Error("连接器在探查期间已被修改或移除，已取消本次建档");
      }
      return {
        updatedConnector: updated,
        artifacts: {
          probeSummary: formatMcpToolsProbeSummary(connector.kind, tools),
          dirEntries: [],
          sqliteSchemas: []
        }
      };
    } catch (err) {
      const msg = redactKnownSecret(err instanceof Error ? err.message : String(err), authToken);
      connectorStore.updateProbeMetadata(
        connector.id,
        { lastProbedAt: now, lastError: msg },
        { expectedUpdatedAt: connector.updatedAt }
      );
      throw new Error(msg);
    }
  }

  // http-api
  const authToken = connectorStore.getAuthToken(connector.id);
  try {
    const parsedUrl = validateExternalKbUrl(connector.endpointUrl ?? "");
    let probeSample = "";
    try {
      const res = await queryExternalKbConnector(connector, {
        query: "测试",
        authToken,
        signal
      });
      probeSample = redactKnownSecret(res.data, authToken).slice(0, 320);
    } catch (probeErr) {
      const msg = redactKnownSecret(
        probeErr instanceof Error ? probeErr.message : String(probeErr),
        authToken
      );
      // 400 / 422 still indicates endpoint is alive; network/auth/5xx errors should surface
      if (!/\b(400|422)\b/.test(msg)) {
        throw new Error(msg);
      }
      probeSample = `接口可达（试探返回参数提示：${msg.slice(0, 120)}）`;
    }
    const updated = connectorStore.updateProbeMetadata(
      connector.id,
      { lastProbedAt: now, lastError: null },
      { expectedUpdatedAt: connector.updatedAt }
    );
    if (!updated) {
      throw new Error("连接器在探查期间已被修改或移除，已取消本次建档");
    }
    return {
      updatedConnector: updated,
      artifacts: {
        probeSummary: `类型：http-api (${connector.method ?? "GET"} ${parsedUrl.origin}${parsedUrl.pathname})\n参数：${connector.queryParamName ?? "query"}\n探查返回示例：${probeSample}`,
        dirEntries: [],
        sqliteSchemas: []
      }
    };
  } catch (err) {
    const msg = redactKnownSecret(err instanceof Error ? err.message : String(err), authToken);
    connectorStore.updateProbeMetadata(
      connector.id,
      { lastProbedAt: now, lastError: msg },
      { expectedUpdatedAt: connector.updatedAt }
    );
    throw new Error(msg);
  }
}

function resolveBuiltinPiConnection(opts: OnboardKbConnectorOptions): PiModelConnectionInput | null {
  if (opts.streamFn) {
    if (opts.apiConnectionManager) {
      return opts.apiConnectionManager.resolveConnection();
    }
    return {
      model: "test-model",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "test-key",
      hasApiKey: true,
      apiKeyOptional: true
    };
  }

  const settings = opts.settingsStore?.load();
  if (settings?.assistantTarget?.kind === "external-cli") {
    return null;
  }

  const target = settings?.assistantTarget;
  const connIdOrProvider =
    target?.kind === "builtin-pi"
      ? target.connectionId ?? target.providerId
      : settings?.activeProviderId;
  const overrideModel = target?.kind === "builtin-pi" ? target.modelId : undefined;

  const resolved = opts.apiConnectionManager
    ? opts.apiConnectionManager.resolveConnection(connIdOrProvider, overrideModel)
    : opts.providerManager?.resolveConnection(
        (connIdOrProvider as Parameters<ProviderManager["resolveConnection"]>[0]) ?? undefined,
        overrideModel
      );

  if (!resolved) return null;
  if (!resolved.model?.trim()) return null;
  const apiKeyOptional = Boolean(
    ("apiKeyOptional" in resolved ? resolved.apiKeyOptional : false) ||
      resolved.preset?.apiKeyOptional
  );
  if (!resolved.hasApiKey && !apiKeyOptional) return null;
  return resolved;
}

export async function onboardKbConnector(
  opts: OnboardKbConnectorOptions
): Promise<KbOnboardingResult> {
  if (opts.signal?.aborted) {
    throw new Error("识库建档已取消");
  }
  const existing = opts.connectorStore.getConnector(opts.connectorId);
  if (!existing) {
    throw new Error(`找不到知识库连接器: ${opts.connectorId}`);
  }

  const { updatedConnector, artifacts } = await runDeterministicProbe(
    existing,
    opts.connectorStore,
    opts.signal
  );

  let profileContent = "";
  let mode: "agent" | "deterministic" = "deterministic";
  const piConn = resolveBuiltinPiConnection(opts);

  if (piConn) {
    const allowedToolNames =
      updatedConnector.kind === "local-data"
        ? [
            "kb_explore_dir",
            "kb_grep_files",
            "kb_read_file_slice",
            "kb_sqlite_inspect",
            "kb_sqlite_query"
          ]
        : ["kb_external_query"];

    if (opts.signal?.aborted) {
      throw new Error("识库建档已取消");
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort(new Error("识库建档超时"));
    }, ONBOARDING_TURN_TIMEOUT_MS);
    timeoutId.unref?.();
    const onParentAbort = () => controller.abort(opts.signal?.reason);
    opts.signal?.addEventListener("abort", onParentAbort, { once: true });

    try {
      const { systemPrompt, userPrompt } = buildOnboardingAgentPrompts(
        updatedConnector,
        artifacts.probeSummary
      );
      const turn = await runPiAssistantTurn({
        connection: piConn,
        systemPrompt,
        historyMessages: [],
        userPrompt,
        toolContext: {
          adapter: null,
          kbConnectorStore: opts.connectorStore,
          allowedKbConnectorId: updatedConnector.id,
          kbBookKey: opts.bookKey ?? null
        },
        signal: controller.signal,
        maxToolRounds: 6,
        allowedToolNames,
        streamFn: opts.streamFn,
        onDelta: () => {},
        onThought: () => {},
        onToolStep: () => {}
      });

      const candidate = turn.text.trim();
      if (candidate.length >= 40) {
        const withBadge = candidate.includes("生成方式：")
          ? candidate
          : `> 生成方式：创作助手自动识库验证\n\n${candidate}`;
        profileContent = clampGuideChars(withBadge, MAX_KB_PROFILE_CHARS);
        mode = "agent";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      profileContent = buildDeterministicProfile(
        updatedConnector,
        artifacts,
        `内置模型调用失败已自动降级：${msg.slice(0, 48)}`
      );
      mode = "deterministic";
    } finally {
      clearTimeout(timeoutId);
      opts.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  if (!profileContent) {
    profileContent = buildDeterministicProfile(updatedConnector, artifacts);
    mode = "deterministic";
  }

  const saved = opts.connectorStore.writeProfile(updatedConnector.id, profileContent, {
    expectedUpdatedAt: updatedConnector.updatedAt
  });
  const finalStatus =
    opts.connectorStore.listConnectors(opts.bookKey).find((c) => c.id === updatedConnector.id) ??
    ({
      ...updatedConnector,
      effectiveEnabled: updatedConnector.enabledByDefault,
      currentBookOverride: null,
      hasProfile: true,
      profilePreview: saved.slice(0, 240)
    });

  return {
    connector: finalStatus,
    profileContent: saved,
    mode,
    probeSummary: artifacts.probeSummary
  };
}
