import { ArrowsClockwise, Check, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import {
  inferSupportedEfforts,
  inferSupportedEffortsForApi,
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
import { FlatSelect, type FlatSelectGroup, type FlatSelectOption } from "./ui";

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
    if (currentTarget.kind === "builtin-pi") {
      return inferSupportedEffortsForApi(baseModelId || currentTarget.modelId || "");
    }
    const channelId = activeCli?.id ?? currentTarget.cliInstanceId ?? "";
    if (baseModelId === CLI_DEFAULT_MODEL_ID) {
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
  }, [activeCli, baseModelId, currentTarget, normalizedModels]);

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
    const nextEfforts =
      currentTarget.kind === "builtin-pi"
        ? inferSupportedEffortsForApi(cleanModel)
        : (normalizedModels.find((m) => m.id === cleanModel)?.supportedEfforts ??
          inferSupportedEfforts(activeCli?.id ?? currentTarget.cliInstanceId ?? "", cleanModel));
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

  const channelGroups = useMemo<FlatSelectGroup[]>(() => {
    const groups: FlatSelectGroup[] = [];
    if (showUnconfiguredOption) {
      groups.push({
        label: "",
        options: [
          {
            value: UNCONFIGURED_CHANNEL_VALUE,
            label: apiConnections.length === 0 ? "未配置 API 接口" : "未选择渠道"
          }
        ]
      });
    }
    if (apiConnections.length > 0) {
      groups.push({
        label: "API 接口",
        options: apiConnections.map((conn) => ({
          value: `api:${conn.id}`,
          label: conn.name
        }))
      });
    }
    if (installedClis.length > 0) {
      groups.push({
        label: "本机工具",
        options: installedClis.map((cli) => ({
          value: `cli:${cli.id}`,
          label: `${cli.name}${cli.probe.status === "auth_required" ? "（需登录）" : ""}`,
          disabled: !cli.available
        }))
      });
    }
    return groups;
  }, [apiConnections, installedClis, showUnconfiguredOption]);

  const modelOptions = useMemo<FlatSelectOption[]>(() => {
    if (showUnconfiguredOption) {
      return [{ value: "", label: "请先添加 API 接口" }];
    }
    const opts: FlatSelectOption[] = [];
    if (currentTarget.kind === "external-cli") {
      opts.push({ value: CLI_DEFAULT_MODEL_ID, label: defaultCliModelLabel });
    } else if (normalizedModels.length === 0 && !hasUnknownModelOption) {
      opts.push({ value: "", label: "请先添加模型" });
    }
    for (const m of normalizedModels) {
      opts.push({ value: m.id, label: m.name || m.id });
    }
    if (hasUnknownModelOption) {
      opts.push({ value: baseModelId, label: baseModelId });
    }
    opts.push({ value: CUSTOM_MODEL_SENTINEL, label: "手动输入模型…" });
    return opts;
  }, [
    baseModelId,
    currentTarget.kind,
    defaultCliModelLabel,
    hasUnknownModelOption,
    normalizedModels,
    showUnconfiguredOption
  ]);

  const effortOptions = useMemo<FlatSelectOption[]>(
    () => [
      { value: "default", label: compact ? "思考：默认" : "默认" },
      ...supportedEfforts.map((lvl) => ({
        value: lvl,
        label: compact ? `思考：${REASONING_EFFORT_LABELS[lvl]}` : REASONING_EFFORT_LABELS[lvl]
      }))
    ],
    [compact, supportedEfforts]
  );

  return (
    <div className={`ns-target-controls ${compact ? "is-compact" : "is-full"}`}>
      <div className="ns-target-cell">
        {!compact && <span className="ns-target-sublabel">渠道</span>}
        <FlatSelect
          compact={compact}
          ariaLabel={slot === "assistant" ? "助手渠道" : "扩写渠道"}
          className="ns-target-select"
          value={channelSelectValue}
          groups={channelGroups}
          disabled={disabled}
          onChange={handleChannelChange}
        />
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
            <FlatSelect
              compact={compact}
              ariaLabel={slot === "assistant" ? "助手模型" : "扩写模型"}
              className="ns-target-select"
              value={
                currentTarget.kind === "external-cli"
                  ? baseModelId || CLI_DEFAULT_MODEL_ID
                  : baseModelId || ""
              }
              options={modelOptions}
              disabled={disabled || showUnconfiguredOption}
              onChange={handleModelChange}
            />

            {currentTarget.kind === "external-cli" && activeCli && (
              <button
                type="button"
                className="ns-icon-btn ns-target-refresh-btn"
                disabled={disabled || isProbingActiveCli || !activeCli.available}
                onClick={() => void probeCli(activeCli.id)}
                title="刷新可用模型列表"
                aria-label="刷新可用模型列表"
              >
                <ArrowsClockwise size={12} className={isProbingActiveCli ? "ns-spin" : ""} />
              </button>
            )}
          </div>
        )}
      </div>

      {(!compact || supportedEfforts.length > 0) && (
        <div className="ns-target-cell ns-target-effort-cell">
          {!compact && <span className="ns-target-sublabel">思考强度</span>}
          <FlatSelect
            compact={compact}
            ariaLabel={slot === "assistant" ? "助手思考强度" : "扩写思考强度"}
            className="ns-target-select"
            disabled={disabled || supportedEfforts.length === 0}
            value={supportedEfforts.includes(effort) ? effort : "default"}
            options={effortOptions}
            onChange={(val) => handleEffortChange(val as ReasoningEffortLevel)}
          />
        </div>
      )}
    </div>
  );
}
