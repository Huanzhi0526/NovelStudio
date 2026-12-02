import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, RefreshCw, X } from "lucide-react";
import {
  inferSupportedEfforts,
  normalizeCliModels,
  REASONING_EFFORT_LABELS,
  resolveNormalizedSelectionForUi
} from "../../shared/model-normalizer";
import {
  CLI_DEFAULT_MODEL_ID,
  makeChannelKey,
  type AiChannelSlot,
  type AiChannelTarget,
  type CliInstanceInfo,
  type CliModelOption,
  type NormalizedModelOption,
  type ReasoningEffortLevel
} from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";

export interface ChannelTargetControlsProps {
  slot: AiChannelSlot;
  compact?: boolean;
  placement?: "up" | "down" | "inline";
  disabled?: boolean;
}

const CUSTOM_MODEL_SENTINEL = "__ns_custom_model__";
const UNCONFIGURED_CHANNEL_VALUE = "__ns_unconfigured__";

export function ChannelTargetControls({
  slot,
  compact = false,
  disabled = false
}: ChannelTargetControlsProps) {
  const appSettings = useSettingsStore((s) => s.appSettings);
  const apiConnections = useSettingsStore((s) => s.apiConnections);
  const clis = useSettingsStore((s) => s.clis);
  const probingCliIds = useSettingsStore((s) => s.probingCliIds);
  const ensureChannelsLoaded = useSettingsStore((s) => s.ensureChannelsLoaded);
  const setChannelTarget = useSettingsStore((s) => s.setChannelTarget);
  const probeCli = useSettingsStore((s) => s.probeCli);

  const [customEditing, setCustomEditing] = useState(false);
  const [customDraft, setCustomDraft] = useState("");

  useEffect(() => {
    void ensureChannelsLoaded();
  }, [ensureChannelsLoaded]);

  const currentTarget: AiChannelTarget = useMemo(() => {
    const raw = slot === "assistant" ? appSettings?.assistantTarget : appSettings?.expansionTarget;
    if (raw) return raw;
    const firstConn = apiConnections[0];
    if (firstConn) {
      return {
        kind: "builtin-pi",
        connectionId: firstConn.id,
        modelId: firstConn.defaultModel || firstConn.enabledModels[0] || ""
      };
    }
    return {
      kind: "builtin-pi",
      providerId: appSettings?.activeProviderId ?? "deepseek",
      modelId: ""
    };
  }, [apiConnections, appSettings, slot]);

  const modelMemory =
    (slot === "assistant"
      ? appSettings?.assistantModelByChannel
      : appSettings?.expansionModelByChannel) ?? {};

  const activeConn = useMemo(() => {
    if (currentTarget.kind !== "builtin-pi") return undefined;
    const lookupId = currentTarget.connectionId ?? currentTarget.providerId;
    return apiConnections.find((c) => c.id === lookupId);
  }, [apiConnections, currentTarget]);

  const activeCli: CliInstanceInfo | undefined = useMemo(
    () =>
      currentTarget.kind === "external-cli"
        ? clis.find((c) => c.id === currentTarget.cliInstanceId)
        : undefined,
    [clis, currentTarget]
  );

  const installedClis = useMemo(
    () =>
      clis.filter(
        (c) =>
          c.available ||
          (currentTarget.kind === "external-cli" && currentTarget.cliInstanceId === c.id)
      ),
    [clis, currentTarget]
  );

  const channelSelectValue = useMemo(() => {
    if (currentTarget.kind === "external-cli") {
      return `cli:${currentTarget.cliInstanceId ?? "agy"}`;
    }
    if (activeConn) {
      return `api:${activeConn.id}`;
    }
    return UNCONFIGURED_CHANNEL_VALUE;
  }, [activeConn, currentTarget]);

  const normalizedModels: NormalizedModelOption[] = useMemo(() => {
    if (currentTarget.kind === "external-cli") {
      return normalizeCliModels(
        activeCli?.id ?? currentTarget.cliInstanceId ?? "",
        activeCli?.probe.models ?? []
      );
    }
    const rawList: CliModelOption[] = (activeConn?.enabledModels ?? []).map((id) => ({
      id,
      name: id,
      source: "curated"
    }));
    const currentModel = currentTarget.modelId?.trim();
    if (currentModel && !rawList.some((m) => m.id === currentModel)) {
      rawList.push({ id: currentModel, name: currentModel, source: "custom" });
    }
    return normalizeCliModels(activeConn?.id ?? "builtin-pi", rawList);
  }, [activeCli, activeConn, currentTarget]);

  const { baseModelId, effort } = useMemo(
    () =>
      resolveNormalizedSelectionForUi(
        normalizedModels,
        currentTarget.modelId,
        currentTarget.reasoningEffort
      ),
    [currentTarget.modelId, currentTarget.reasoningEffort, normalizedModels]
  );

  const supportedEfforts: ReasoningEffortLevel[] = useMemo(() => {
    const channelId =
      currentTarget.kind === "external-cli"
        ? activeCli?.id ?? currentTarget.cliInstanceId ?? ""
        : activeConn?.id ?? "builtin-pi";
    if (currentTarget.kind === "external-cli" && baseModelId === CLI_DEFAULT_MODEL_ID) {
      const defRaw = activeCli?.probe.defaultModelId;
      if (defRaw) {
        const defBase = resolveNormalizedSelectionForUi(normalizedModels, defRaw).baseModelId;
        const matchedDef = normalizedModels.find((m) => m.id === defBase);
        if (matchedDef?.supportedEfforts !== undefined) return matchedDef.supportedEfforts;
        return inferSupportedEfforts(channelId, defBase);
      }
      return inferSupportedEfforts(channelId, CLI_DEFAULT_MODEL_ID);
    }
    const matched = normalizedModels.find((m) => m.id === baseModelId);
    if (matched?.supportedEfforts !== undefined) return matched.supportedEfforts;
    return inferSupportedEfforts(channelId, baseModelId);
  }, [activeCli, activeConn, baseModelId, currentTarget, normalizedModels]);

  const defaultCliModelLabel = useMemo(() => {
    const rawDefault = activeCli?.probe.defaultModelId;
    if (!rawDefault) return "默认 (CLI 当前模型)";
    const resolved = resolveNormalizedSelectionForUi(normalizedModels, rawDefault);
    const matched = normalizedModels.find((m) => m.id === resolved.baseModelId);
    return `默认 (${matched?.name ?? resolved.baseModelId})`;
  }, [activeCli?.probe.defaultModelId, normalizedModels]);

  const handleChannelChange = (val: string) => {
    setCustomEditing(false);
    if (val.startsWith("api:")) {
      const connId = val.slice(4);
      const conn = apiConnections.find((c) => c.id === connId);
      const key = makeChannelKey({ kind: "builtin-pi", connectionId: connId });
      const remembered = modelMemory[key];
      const nextModel = remembered || conn?.defaultModel || conn?.enabledModels[0] || "";
      void setChannelTarget(slot, {
        kind: "builtin-pi",
        connectionId: connId,
        modelId: nextModel
      });
      return;
    }
    if (val.startsWith("cli:")) {
      const cliId = val.slice(4);
      const key = makeChannelKey({ kind: "external-cli", cliInstanceId: cliId });
      const remembered = modelMemory[key];
      void setChannelTarget(slot, {
        kind: "external-cli",
        cliInstanceId: cliId,
        modelId: remembered || CLI_DEFAULT_MODEL_ID
      });
    }
  };

  const applyModelSelection = (nextModelId: string) => {
    const cleanModel = nextModelId.trim();
    if (!cleanModel) return;
    const channelId =
      currentTarget.kind === "external-cli"
        ? activeCli?.id ?? currentTarget.cliInstanceId ?? ""
        : activeConn?.id ?? "builtin-pi";
    const nextOption = normalizedModels.find((m) => m.id === cleanModel);
    const nextEfforts = nextOption?.supportedEfforts ?? inferSupportedEfforts(channelId, cleanModel);
    const keepEffort =
      effort !== "default" && nextEfforts.includes(effort) ? effort : undefined;

    if (currentTarget.kind === "external-cli") {
      void setChannelTarget(slot, {
        kind: "external-cli",
        cliInstanceId: currentTarget.cliInstanceId,
        modelId: cleanModel,
        ...(keepEffort ? { reasoningEffort: keepEffort } : {})
      });
    } else {
      void setChannelTarget(slot, {
        kind: "builtin-pi",
        ...(currentTarget.connectionId ? { connectionId: currentTarget.connectionId } : {}),
        ...(currentTarget.providerId ? { providerId: currentTarget.providerId } : {}),
        modelId: cleanModel,
        ...(keepEffort ? { reasoningEffort: keepEffort } : {})
      });
    }
  };

  const handleModelChange = (val: string) => {
    if (val === CUSTOM_MODEL_SENTINEL) {
      setCustomDraft(baseModelId === CLI_DEFAULT_MODEL_ID ? "" : baseModelId);
      setCustomEditing(true);
      return;
    }
    applyModelSelection(val);
  };

  const commitCustomModel = () => {
    const clean = customDraft.trim();
    setCustomEditing(false);
    if (!clean) return;
    applyModelSelection(clean);
  };

  const handleEffortChange = (nextEffort: ReasoningEffortLevel) => {
    const effectiveEffort = nextEffort !== "default" ? nextEffort : undefined;
    if (currentTarget.kind === "external-cli") {
      void setChannelTarget(slot, {
        kind: "external-cli",
        cliInstanceId: currentTarget.cliInstanceId,
        modelId: baseModelId || CLI_DEFAULT_MODEL_ID,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {})
      });
    } else {
      void setChannelTarget(slot, {
        kind: "builtin-pi",
        ...(currentTarget.connectionId ? { connectionId: currentTarget.connectionId } : {}),
        ...(currentTarget.providerId ? { providerId: currentTarget.providerId } : {}),
        modelId: baseModelId || currentTarget.modelId,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {})
      });
    }
  };

  const isProbingActiveCli = Boolean(activeCli && probingCliIds[activeCli.id]);
  const showUnconfiguredOption = channelSelectValue === UNCONFIGURED_CHANNEL_VALUE;
  const hasUnknownModelOption =
    Boolean(baseModelId) &&
    baseModelId !== CLI_DEFAULT_MODEL_ID &&
    !normalizedModels.some((m) => m.id === baseModelId);

  return (
    <div className={`ns-target-controls ${compact ? "is-compact" : "is-full"}`}>
      <div className="ns-target-cell">
        {!compact && <span className="ns-target-sublabel">渠道</span>}
        <select
          aria-label={slot === "assistant" ? "助手渠道" : "扩写渠道"}
          className={compact ? "ns-select-compact ns-target-pill-select" : "ns-input ns-target-select"}
          value={channelSelectValue}
          disabled={disabled}
          onChange={(e) => handleChannelChange(e.target.value)}
        >
          {showUnconfiguredOption && (
            <option value={UNCONFIGURED_CHANNEL_VALUE}>
              {apiConnections.length === 0 ? "未配置 API 接口" : "未选择渠道"}
            </option>
          )}
          {apiConnections.length > 0 && (
            <optgroup label="API 接口">
              {apiConnections.map((conn) => (
                <option key={conn.id} value={`api:${conn.id}`}>
                  {conn.name}
                </option>
              ))}
            </optgroup>
          )}
          {installedClis.length > 0 && (
            <optgroup label="本机工具">
              {installedClis.map((cli) => (
                <option key={cli.id} value={`cli:${cli.id}`} disabled={!cli.available}>
                  {cli.name}
                  {cli.probe.status === "auth_required" ? "（需登录）" : ""}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>

      <div className="ns-target-cell">
        {!compact && <span className="ns-target-sublabel">模型</span>}
        {customEditing ? (
          <div className="ns-target-custom-model">
            <input
              type="text"
              autoFocus
              className={compact ? "ns-input ns-input-compact" : "ns-input"}
              placeholder="输入模型 ID…"
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  commitCustomModel();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setCustomEditing(false);
                }
              }}
            />
            <button
              type="button"
              className="ns-icon-btn"
              onClick={commitCustomModel}
              title="应用模型"
              aria-label="应用模型"
            >
              <Check size={12} />
            </button>
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => setCustomEditing(false)}
              title="取消"
              aria-label="取消"
            >
              <X size={12} />
            </button>
          </div>
        ) : (
          <div className="ns-target-model-row">
            <select
              aria-label={slot === "assistant" ? "助手模型" : "扩写模型"}
              className={
                compact ? "ns-select-compact ns-target-pill-select" : "ns-input ns-target-select"
              }
              value={
                currentTarget.kind === "external-cli"
                  ? baseModelId || CLI_DEFAULT_MODEL_ID
                  : baseModelId || ""
              }
              disabled={disabled || showUnconfiguredOption}
              onChange={(e) => handleModelChange(e.target.value)}
            >
              {showUnconfiguredOption && <option value="">请先添加 API 接口</option>}
              {!showUnconfiguredOption && currentTarget.kind === "external-cli" && (
                <option value={CLI_DEFAULT_MODEL_ID}>{defaultCliModelLabel}</option>
              )}
              {!showUnconfiguredOption &&
                currentTarget.kind === "builtin-pi" &&
                normalizedModels.length === 0 &&
                !hasUnknownModelOption && <option value="">请先添加模型</option>}
              {!showUnconfiguredOption &&
                normalizedModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.id}
                  </option>
                ))}
              {!showUnconfiguredOption && hasUnknownModelOption && (
                <option value={baseModelId}>{baseModelId}</option>
              )}
              {!showUnconfiguredOption && <option value={CUSTOM_MODEL_SENTINEL}>手动输入模型…</option>}
            </select>

            {currentTarget.kind === "external-cli" && activeCli && (
              <button
                type="button"
                className="ns-icon-btn ns-target-refresh-btn"
                disabled={disabled || isProbingActiveCli || !activeCli.available}
                onClick={() => void probeCli(activeCli.id)}
                title="刷新可用模型列表"
                aria-label="刷新可用模型列表"
              >
                {isProbingActiveCli ? (
                  <Loader2 size={12} className="ns-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {(!compact || supportedEfforts.length > 0) && (
        <div className="ns-target-cell ns-target-effort-cell">
          {!compact && <span className="ns-target-sublabel">思考强度</span>}
          <select
            aria-label={slot === "assistant" ? "助手思考强度" : "扩写思考强度"}
            className={
              compact
                ? "ns-select-compact ns-target-pill-select ns-target-effort-select"
                : "ns-input ns-target-select"
            }
            disabled={disabled || supportedEfforts.length === 0}
            value={supportedEfforts.includes(effort) ? effort : "default"}
            title={
              supportedEfforts.length === 0
                ? "当前模型不支持调节思考强度"
                : "选择推理思考强度"
            }
            onChange={(e) => handleEffortChange(e.target.value as ReasoningEffortLevel)}
          >
            <option value="default">{compact ? "思考：默认" : "默认"}</option>
            {supportedEfforts.map((lvl) => (
              <option key={lvl} value={lvl}>
                {compact ? `思考：${REASONING_EFFORT_LABELS[lvl]}` : REASONING_EFFORT_LABELS[lvl]}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
