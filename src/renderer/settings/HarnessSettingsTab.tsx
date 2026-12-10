import { useState } from "react";
import {
  Warning,
  CircleNotch,
  PencilSimple,
  Plus,
  ArrowsClockwise,
  ShieldCheck,
  Terminal,
  Trash
} from "@phosphor-icons/react";
import {
  ACP_TOOL_PERMISSION_OPTIONS,
  ACP_TOOL_PERMISSION_SECTION_LABEL
} from "../../shared/acp-permission-labels";
import {
  CLI_DEFAULT_MODEL_ID,
  getChannelSafetyBadge,
  normalizeAcpToolPermissionMode,
  type CliInstanceInfo,
  type CustomCliConfig
} from "../../shared/types";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { FlatSelect, SwitchToggle } from "../components/ui";
import { useSettingsStore } from "../stores/settings-store";
import { CustomCliEditor } from "./CustomCliEditor";

export function HarnessSettingsTab() {
  const appSettings = useSettingsStore((s) => s.appSettings);
  const clis = useSettingsStore((s) => s.clis);
  const probingCliIds = useSettingsStore((s) => s.probingCliIds);
  const refreshClis = useSettingsStore((s) => s.refreshClis);
  const probeCli = useSettingsStore((s) => s.probeCli);
  const setChannelTarget = useSettingsStore((s) => s.setChannelTarget);
  const saveCustomCli = useSettingsStore((s) => s.saveCustomCli);
  const deleteCustomCli = useSettingsStore((s) => s.deleteCustomCli);
  const setWebSearchEnabled = useSettingsStore((s) => s.setWebSearchEnabled);
  const setAcpToolPermissionMode = useSettingsStore((s) => s.setAcpToolPermissionMode);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCli, setEditingCli] = useState<CustomCliConfig | null>(null);

  const assistantTarget = appSettings?.assistantTarget;
  const expansionTarget = appSettings?.expansionTarget;
  const webSearchEnabled = appSettings?.webSearchEnabled ?? true;
  const acpToolPermissionMode = normalizeAcpToolPermissionMode(appSettings?.acpToolPermissionMode);
  const activeCliProtocol =
    assistantTarget?.kind === "external-cli"
      ? clis.find((c) => c.id === assistantTarget.cliInstanceId)?.protocol
      : undefined;
  const safety = getChannelSafetyBadge(assistantTarget, activeCliProtocol);

  const applyCliToSlot = (slot: "assistant" | "expansion", cli: CliInstanceInfo) => {
    const modelMap =
      (slot === "assistant"
        ? appSettings?.assistantModelByChannel
        : appSettings?.expansionModelByChannel) ?? {};
    const remembered = modelMap[`external-cli:${cli.id}`];
    void setChannelTarget(slot, {
      kind: "external-cli",
      cliInstanceId: cli.id,
      modelId: remembered || CLI_DEFAULT_MODEL_ID
    });
  };

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>默认模型分配</h4>
            <p>为创作助手与正文扩写分别设置默认使用的接口、模型与思考强度。</p>
          </div>
        </div>

        <div className="ns-field">
          <span className="ns-field-label">创作助手</span>
          <ChannelTargetControls slot="assistant" placement="down" />
        </div>

        <div className="ns-field">
          <span className="ns-field-label">正文扩写</span>
          <ChannelTargetControls slot="expansion" placement="down" />
        </div>

        <div
          className={`ns-safety-banner ${safety.tier === "external-cli" ? "is-warning" : "is-strict"}`}
        >
          {safety.tier === "external-cli" ? (
            <Warning size={14} style={{ flexShrink: 0 }} />
          ) : (
            <ShieldCheck size={14} style={{ flexShrink: 0 }} />
          )}
          <div className="ns-safety-banner-text">
            <strong>{safety.badgeLabel}</strong>
            <span>{safety.detail}</span>
          </div>
        </div>
      </div>

      <div className="ns-settings-toolbar" style={{ marginTop: 4 }}>
        <div>
          <h4>本机 AI 工具</h4>
          <p>自动识别本机已登录的常用工具，也可添加其他自定义工具。</p>
        </div>
        <div style={{ display: "inline-flex", gap: 6 }}>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void refreshClis(true)}
          >
            <ArrowsClockwise size={12} />
            <span>重新检测</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={() => {
              setEditingCli(null);
              setEditorOpen(true);
            }}
          >
            <Plus size={12} />
            <span>添加工具</span>
          </button>
        </div>
      </div>

      {editorOpen && (
        <CustomCliEditor
          key={editingCli?.id ?? "__new__"}
          initial={editingCli}
          onCancel={() => {
            setEditorOpen(false);
            setEditingCli(null);
          }}
          onSave={saveCustomCli}
        />
      )}

      <div className="ns-harness-list">
        {clis.map((cli) => {
          const isAsstSelected =
            assistantTarget?.kind === "external-cli" &&
            assistantTarget.cliInstanceId === cli.id;
          const isExpSelected =
            expansionTarget?.kind === "external-cli" &&
            expansionTarget.cliInstanceId === cli.id;
          const isProbing = Boolean(probingCliIds[cli.id]);
          const status = cli.probe.status;
          const statusLabel =
            status === "ready"
              ? cli.probe.models.length > 0
                ? `已就绪 · ${cli.probe.models.length} 个模型`
                : "已就绪"
              : status === "auth_required"
                ? "已安装未登录"
                : status === "not_installed"
                  ? "未检测到"
                  : "探测异常";
          const statusClass =
            status === "ready"
              ? "is-success"
              : status === "auth_required"
                ? "is-warning"
                : status === "error"
                  ? "is-danger"
                  : "is-muted";

          return (
            <div
              key={cli.id}
              className={`ns-harness-card ${isAsstSelected || isExpSelected ? "is-selected" : ""}`}
            >
              <div className="ns-harness-card-head">
                <span className="ns-harness-title">
                  <Terminal size={13} />
                  <span>{cli.name}</span>
                  {cli.source === "custom" && <span className="ns-badge is-accent">自定义</span>}
                </span>
                <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span className={`ns-badge ${statusClass}`}>{statusLabel}</span>
                  {isAsstSelected && <span className="ns-badge is-accent">助手使用中</span>}
                  {isExpSelected && <span className="ns-badge is-accent">扩写使用中</span>}
                </div>
              </div>

              <div className="ns-harness-desc">{cli.description}</div>

              {status === "auth_required" && cli.probe.authHint && (
                <div className="ns-channel-auth-hint">
                  <Warning size={12} />
                  <span>{cli.probe.authHint}</span>
                </div>
              )}

              {status === "error" && cli.probe.message && (
                <div className="ns-channel-auth-hint is-error">
                  <span>{cli.probe.message}</span>
                </div>
              )}

              <div className="ns-cli-card-actions">
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={!cli.available || isProbing}
                  onClick={() => void probeCli(cli.id)}
                >
                  {isProbing ? (
                    <CircleNotch size={11} className="ns-spin" />
                  ) : (
                    <ArrowsClockwise size={11} />
                  )}
                  <span>刷新模型</span>
                </button>

                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={!cli.available}
                  onClick={() => applyCliToSlot("assistant", cli)}
                >
                  用于创作助手
                </button>

                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={!cli.available}
                  onClick={() => applyCliToSlot("expansion", cli)}
                >
                  用于正文扩写
                </button>

                {cli.source === "custom" && cli.customConfig && (
                  <>
                    <button
                      type="button"
                      className="ns-icon-btn"
                      title="编辑自定义工具"
                      onClick={() => {
                        setEditingCli(cli.customConfig!);
                        setEditorOpen(true);
                      }}
                    >
                      <PencilSimple size={12} />
                    </button>
                    <button
                      type="button"
                      className="ns-icon-btn"
                      title="删除自定义工具"
                      onClick={() => void deleteCustomCli(cli.id)}
                    >
                      <Trash size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="ns-settings-form-card" style={{ marginTop: 12 }}>
        <div className="ns-field">
          <span className="ns-field-label">{ACP_TOOL_PERMISSION_SECTION_LABEL}</span>
          <FlatSelect
            ariaLabel={ACP_TOOL_PERMISSION_SECTION_LABEL}
            value={acpToolPermissionMode}
            options={ACP_TOOL_PERMISSION_OPTIONS}
            onChange={(val) =>
              void setAcpToolPermissionMode(normalizeAcpToolPermissionMode(val))
            }
          />
          <span className="ns-muted-text" style={{ fontSize: "var(--fs-xs)", lineHeight: 1.45 }}>
            控制 Antigravity、Gemini 等外部 AI 工具调用知识库与本地能力时的确认方式（「正文」目录在所有档位均严格受控保护）。
          </span>
        </div>

        <SwitchToggle
          checked={webSearchEnabled}
          onChange={(checked) => void setWebSearchEnabled(checked)}
          label="允许助手联网搜索资料"
          description="开启后，助手可检索公开百科与现实资料，仅发送关键词，不会上传书稿原文。"
        />
      </div>
    </div>
  );
}
