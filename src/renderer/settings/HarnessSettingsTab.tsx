import { CheckCircle2, Globe, RefreshCw, Terminal } from "lucide-react";
import type { HarnessId } from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";

export function HarnessSettingsTab() {
  const harnesses = useSettingsStore((s) => s.harnesses);
  const appSettings = useSettingsStore((s) => s.appSettings);
  const refreshHarnesses = useSettingsStore((s) => s.refreshHarnesses);
  const setActiveHarness = useSettingsStore((s) => s.setActiveHarness);
  const setWebSearchEnabled = useSettingsStore((s) => s.setWebSearchEnabled);

  const selected = harnesses?.selectedHarness ?? "auto";
  const resolved = harnesses?.resolvedHarness ?? "direct";
  const list = harnesses?.harnesses ?? [];
  const webSearchEnabled = appSettings?.webSearchEnabled ?? true;

  const choose = (id: HarnessId) => {
    void setActiveHarness(id);
  };

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-toolbar">
        <div>
          <h4>多通道 Agent Harness</h4>
          <p>
            当前实际运行通道：<strong>{resolved}</strong>（支持内置 OpenCode ACP、本机 CLI 自动探测与零 CLI 直连保底）。
          </p>
        </div>
        <button type="button" className="ns-btn ns-btn-compact" onClick={() => void refreshHarnesses()}>
          <RefreshCw size={12} />
          <span>重新扫描本机 CLI</span>
        </button>
      </div>

      <div className="ns-harness-list">
        <button
          type="button"
          className={`ns-harness-card ${selected === "auto" ? "is-selected" : ""}`}
          onClick={() => choose("auto")}
        >
          <div className="ns-harness-card-head">
            <span className="ns-harness-title">智能自动选择（推荐）</span>
            {selected === "auto" && (
              <span className="ns-badge is-accent">
                <CheckCircle2 size={11} /> 已选中 · 当前解析为 {resolved}
              </span>
            )}
          </div>
          <div className="ns-harness-desc">
            已配置 API Key 时优先使用内置 OpenCode ACP（无二进制时自动使用内置直连引擎）；未配 Key 时自动探测本机已登录订阅 CLI。
          </div>
        </button>

        {list.map((h) => {
          const isSelected = selected === h.id;
          return (
            <button
              key={h.id}
              type="button"
              disabled={!h.available}
              className={`ns-harness-card ${isSelected ? "is-selected" : ""} ${!h.available ? "is-disabled" : ""}`}
              onClick={() => choose(h.id)}
            >
              <div className="ns-harness-card-head">
                <span className="ns-harness-title">
                  <Terminal size={13} />
                  <span>{h.name}</span>
                </span>
                <div style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <span className={`ns-badge ${h.available ? "is-success" : "is-muted"}`}>
                    {h.available ? "可用" : "未检测到"}
                  </span>
                  {isSelected && <span className="ns-badge is-accent">当前选中</span>}
                </div>
              </div>
              <div className="ns-harness-desc">{h.description}</div>
              {(h.commandPath || h.detail) && (
                <div className="ns-harness-path">{h.commandPath || h.detail}</div>
              )}
            </button>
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
