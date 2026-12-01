import { useState } from "react";
import {
  AlertTriangle,
  Globe,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2
} from "lucide-react";
import {
  CLI_DEFAULT_MODEL_ID,
  getChannelSafetyBadge,
  type CliInstanceInfo,
  type CustomCliConfig
} from "../../shared/types";
import { ChannelModelPicker } from "../components/ChannelModelPicker";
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

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCli, setEditingCli] = useState<CustomCliConfig | null>(null);

  const assistantTarget = appSettings?.assistantTarget;
  const expansionTarget = appSettings?.expansionTarget;
  const webSearchEnabled = appSettings?.webSearchEnabled ?? true;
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
            <h4>双模块独立通道配置</h4>
            <p>
              底层共享 API 密钥池与本机 CLI 注册表；「创作助手」与「AI 原位扩写」分别独立记忆所选渠道与模型，互不覆盖。
            </p>
          </div>
        </div>

        <div className="ns-field-row-2">
          <div className="ns-field">
            <span className="ns-field-label">创作助手默认通道</span>
            <ChannelModelPicker slot="assistant" placement="down" />
          </div>

          <div className="ns-field">
            <span className="ns-field-label">AI 原位扩写默认通道</span>
            <ChannelModelPicker slot="expansion" placement="down" />
          </div>
        </div>

        <div
          className={`ns-safety-banner ${safety.tier === "external-cli" ? "is-warning" : "is-strict"}`}
        >
          {safety.tier === "external-cli" ? (
            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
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
          <h4>本机与自定义外部 CLI 注册表</h4>
          <p>支持自动探测本机 CLI 与用户导入自定义 ACP / headless CLI（如 CodeBuddy、Kiro）。</p>
        </div>
        <div style={{ display: "inline-flex", gap: 6 }}>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void refreshClis(true)}
          >
            <RefreshCw size={12} />
            <span>重新扫描</span>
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
            <span>添加自定义 CLI</span>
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
                  <span className="ns-badge">{cli.protocol}</span>
                  {cli.source === "custom" && <span className="ns-badge is-accent">自定义</span>}
                </span>
                <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span className={`ns-badge ${statusClass}`}>{statusLabel}</span>
                  {isAsstSelected && <span className="ns-badge is-accent">助手使用中</span>}
                  {isExpSelected && <span className="ns-badge is-accent">扩写使用中</span>}
                </div>
              </div>

              <div className="ns-harness-desc">{cli.description}</div>

              {cli.commandPath && (
                <div className="ns-harness-path">
                  {cli.commandPath}
                  {cli.probe.version ? ` · ${cli.probe.version}` : ""}
                </div>
              )}

              {status === "auth_required" && cli.probe.authHint && (
                <div className="ns-channel-auth-hint">
                  <AlertTriangle size={12} />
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
                    <Loader2 size={11} className="ns-spin" />
                  ) : (
                    <RefreshCw size={11} />
                  )}
                  <span>检测连接与模型</span>
                </button>

                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={!cli.available}
                  onClick={() => applyCliToSlot("assistant", cli)}
                >
                  设为助手通道
                </button>

                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={!cli.available}
                  onClick={() => applyCliToSlot("expansion", cli)}
                >
                  设为扩写通道
                </button>

                {cli.source === "custom" && cli.customConfig && (
                  <>
                    <button
                      type="button"
                      className="ns-icon-btn"
                      title="编辑自定义 CLI"
                      onClick={() => {
                        setEditingCli(cli.customConfig!);
                        setEditorOpen(true);
                      }}
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      className="ns-icon-btn"
                      title="删除自定义 CLI"
                      onClick={() => void deleteCustomCli(cli.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="ns-settings-form-card" style={{ marginTop: 12 }}>
        <label className="ns-toggle-row">
          <div className="ns-toggle-text">
            <span className="ns-toggle-title">
              <Globe size={13} /> 允许助手受控联网搜索（web_search）
            </span>
            <span className="ns-toggle-sub">
              开启后，AI 可调用受控 web_search 工具检索公开百科与现实资料（仅发送概括搜索词，绝不发送书稿原文）。
            </span>
          </div>
          <input
            type="checkbox"
            checked={webSearchEnabled}
            onChange={(e) => void setWebSearchEnabled(e.target.checked)}
          />
        </label>
      </div>
    </div>
  );
}
