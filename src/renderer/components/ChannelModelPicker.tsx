import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Terminal,
  AlertTriangle
} from "lucide-react";
import {
  CLI_DEFAULT_MODEL_ID,
  getDefaultModelForProvider,
  makeChannelKey,
  type AiChannelSlot,
  type AiChannelTarget,
  type CliInstanceInfo,
  type ProviderPresetId
} from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";

export interface ChannelModelPickerProps {
  slot: AiChannelSlot;
  compact?: boolean;
  placement?: "up" | "down" | "inline";
  disabled?: boolean;
  labelPrefix?: string;
}

export function ChannelModelPicker({
  slot,
  compact = false,
  placement = "down",
  disabled = false,
  labelPrefix
}: ChannelModelPickerProps) {
  const appSettings = useSettingsStore((s) => s.appSettings);
  const providers = useSettingsStore((s) => s.providers);
  const clis = useSettingsStore((s) => s.clis);
  const probingCliIds = useSettingsStore((s) => s.probingCliIds);
  const ensureChannelsLoaded = useSettingsStore((s) => s.ensureChannelsLoaded);
  const setChannelTarget = useSettingsStore((s) => s.setChannelTarget);
  const probeCli = useSettingsStore((s) => s.probeCli);

  const [open, setOpen] = useState(false);
  const [customModelDraft, setCustomModelDraft] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    void ensureChannelsLoaded();
  }, [ensureChannelsLoaded]);

  useEffect(() => {
    if (!open || placement === "inline") return;
    const onPointerDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, placement]);

  const fallbackProvider: ProviderPresetId = appSettings?.activeProviderId ?? "deepseek";
  const currentTarget: AiChannelTarget = useMemo(() => {
    const raw = slot === "assistant" ? appSettings?.assistantTarget : appSettings?.expansionTarget;
    if (raw) return raw;
    return {
      kind: "builtin-pi",
      providerId: fallbackProvider,
      modelId: getDefaultModelForProvider(fallbackProvider)
    };
  }, [appSettings, fallbackProvider, slot]);

  const modelMemory =
    (slot === "assistant"
      ? appSettings?.assistantModelByChannel
      : appSettings?.expansionModelByChannel) ?? {};

  const activeProvider = useMemo(
    () =>
      providers.find((p) => p.id === (currentTarget.providerId ?? fallbackProvider)) ?? providers[0],
    [currentTarget.providerId, fallbackProvider, providers]
  );

  const activeCli: CliInstanceInfo | undefined = useMemo(
    () =>
      currentTarget.kind === "external-cli"
        ? clis.find((c) => c.id === currentTarget.cliInstanceId)
        : undefined,
    [clis, currentTarget]
  );

  useEffect(() => {
    if (!open) return;
    setCustomModelDraft(
      currentTarget.modelId === CLI_DEFAULT_MODEL_ID ? "" : currentTarget.modelId
    );
  }, [open, currentTarget.kind, currentTarget.providerId, currentTarget.cliInstanceId, currentTarget.modelId]);

  const channelDisplayName =
    currentTarget.kind === "external-cli"
      ? activeCli?.name ?? currentTarget.cliInstanceId ?? "外部 CLI"
      : activeProvider?.name ?? currentTarget.providerId ?? "内置 Pi";

  const modelDisplayName =
    currentTarget.kind === "external-cli" && currentTarget.modelId === CLI_DEFAULT_MODEL_ID
      ? activeCli?.probe.defaultModelId
        ? `CLI 默认 (${activeCli.probe.defaultModelId})`
        : "CLI 默认模型"
      : currentTarget.modelId;

  const selectBuiltinProvider = (providerId: ProviderPresetId) => {
    const key = makeChannelKey({ kind: "builtin-pi", providerId });
    const prof = providers.find((p) => p.id === providerId);
    const nextModel =
      modelMemory[key] || prof?.model || getDefaultModelForProvider(providerId);
    void setChannelTarget(slot, {
      kind: "builtin-pi",
      providerId,
      modelId: nextModel
    });
  };

  const selectExternalCli = (cli: CliInstanceInfo) => {
    const key = makeChannelKey({ kind: "external-cli", cliInstanceId: cli.id });
    const nextModel = modelMemory[key] || CLI_DEFAULT_MODEL_ID;
    void setChannelTarget(slot, {
      kind: "external-cli",
      cliInstanceId: cli.id,
      modelId: nextModel
    });
  };

  const selectModel = (modelId: string) => {
    if (currentTarget.kind === "external-cli") {
      void setChannelTarget(slot, {
        kind: "external-cli",
        cliInstanceId: currentTarget.cliInstanceId,
        modelId
      });
    } else {
      void setChannelTarget(slot, {
        kind: "builtin-pi",
        providerId: currentTarget.providerId ?? fallbackProvider,
        modelId
      });
    }
    if (placement !== "inline") {
      setOpen(false);
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const applyCustomModel = () => {
    const clean = customModelDraft.trim();
    if (!clean) return;
    selectModel(clean);
  };

  const menuBody = (
    <div
      className={`ns-channel-popover ${placement === "up" ? "is-up" : placement === "inline" ? "is-inline" : "is-down"}`}
      role="dialog"
      aria-label={slot === "assistant" ? "选择创作助手渠道与模型" : "选择 AI 扩写渠道与模型"}
    >
      <div className="ns-channel-cols">
        <div className="ns-channel-col">
          <div className="ns-channel-section-title">
            <KeyRound size={11} />
            <span>内置 Pi 引擎（API 池）</span>
          </div>
          <div className="ns-channel-list">
            {providers.map((p) => {
              const selected =
                currentTarget.kind === "builtin-pi" &&
                (currentTarget.providerId ?? fallbackProvider) === p.id;
              const ready = p.hasApiKey || p.apiKeyOptional;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`ns-channel-item ${selected ? "is-selected" : ""}`}
                  onClick={() => selectBuiltinProvider(p.id)}
                >
                  <span className="ns-ellipsis">{p.name}</span>
                  <span className={`ns-badge ${ready ? "is-success" : "is-muted"}`}>
                    {ready ? "已配" : "未配"}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="ns-channel-section-title" style={{ marginTop: 8 }}>
            <Terminal size={11} />
            <span>本机与自定义外部 CLI</span>
          </div>
          <div className="ns-channel-list">
            {clis.map((cli) => {
              const selected =
                currentTarget.kind === "external-cli" &&
                currentTarget.cliInstanceId === cli.id;
              const statusTone =
                cli.probe.status === "ready"
                  ? "is-success"
                  : cli.probe.status === "auth_required"
                    ? "is-warning"
                    : "is-muted";
              const statusText =
                cli.probe.status === "ready"
                  ? "就绪"
                  : cli.probe.status === "auth_required"
                    ? "需登录"
                    : cli.available
                      ? "异常"
                      : "未装";
              return (
                <button
                  key={cli.id}
                  type="button"
                  disabled={!cli.available}
                  className={`ns-channel-item ${selected ? "is-selected" : ""}`}
                  onClick={() => selectExternalCli(cli)}
                  title={cli.commandPath ?? cli.description}
                >
                  <span className="ns-ellipsis">{cli.name}</span>
                  <span className={`ns-badge ${statusTone}`}>{statusText}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="ns-channel-col ns-channel-models-col">
          <div className="ns-channel-models-head">
            <span className="ns-channel-section-title">{channelDisplayName} · 模型</span>
            {currentTarget.kind === "external-cli" && activeCli && (
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                disabled={Boolean(probingCliIds[activeCli.id])}
                onClick={() => void probeCli(activeCli.id)}
                title="探测该 CLI 最新可用模型与登录状态"
              >
                {probingCliIds[activeCli.id] ? (
                  <Loader2 size={11} className="ns-spin" />
                ) : (
                  <RefreshCw size={11} />
                )}
                <span>刷新模型</span>
              </button>
            )}
          </div>

          {currentTarget.kind === "external-cli" &&
            activeCli?.probe.status === "auth_required" &&
            activeCli.probe.authHint && (
              <div className="ns-channel-auth-hint">
                <AlertTriangle size={12} />
                <span>{activeCli.probe.authHint}</span>
              </div>
            )}

          <div className="ns-channel-list">
            {currentTarget.kind === "builtin-pi" ? (
              (activeProvider?.suggestedModels ?? []).map((m) => {
                const selected = currentTarget.modelId === m;
                return (
                  <button
                    key={m}
                    type="button"
                    className={`ns-channel-item ${selected ? "is-selected" : ""}`}
                    onClick={() => selectModel(m)}
                  >
                    <span className="ns-ellipsis">{m}</span>
                    {selected && <Check size={12} />}
                  </button>
                );
              })
            ) : (
              <>
                <button
                  type="button"
                  className={`ns-channel-item ${currentTarget.modelId === CLI_DEFAULT_MODEL_ID ? "is-selected" : ""}`}
                  onClick={() => selectModel(CLI_DEFAULT_MODEL_ID)}
                >
                  <span className="ns-ellipsis">
                    {activeCli?.probe.defaultModelId
                      ? `使用 CLI 默认 (${activeCli.probe.defaultModelId})`
                      : "使用 CLI 默认模型"}
                  </span>
                  {currentTarget.modelId === CLI_DEFAULT_MODEL_ID && <Check size={12} />}
                </button>
                {(activeCli?.probe.models ?? []).map((m) => {
                  const selected = currentTarget.modelId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`ns-channel-item ${selected ? "is-selected" : ""}`}
                      onClick={() => selectModel(m.id)}
                      title={m.description || m.id}
                    >
                      <span className="ns-ellipsis">{m.name || m.id}</span>
                      {selected && <Check size={12} />}
                    </button>
                  );
                })}
              </>
            )}
          </div>

          <div className="ns-channel-custom-row">
            <input
              type="text"
              className="ns-input ns-input-compact"
              placeholder="手动输入模型 ID…"
              value={customModelDraft}
              onChange={(e) => setCustomModelDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  applyCustomModel();
                }
              }}
            />
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              disabled={!customModelDraft.trim()}
              onClick={applyCustomModel}
            >
              应用
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div ref={rootRef} className={`ns-channel-picker ${compact ? "is-compact" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={compact ? "ns-asst-model-pill" : "ns-btn ns-channel-trigger"}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${channelDisplayName} · ${modelDisplayName}`}
      >
        {currentTarget.kind === "external-cli" ? <Terminal size={12} /> : <Cpu size={12} />}
        <span className="ns-ellipsis">
          {labelPrefix ? `${labelPrefix}：` : ""}
          {channelDisplayName} · {modelDisplayName}
        </span>
        <ChevronDown size={12} style={{ flexShrink: 0 }} />
      </button>

      {open && menuBody}
    </div>
  );
}
