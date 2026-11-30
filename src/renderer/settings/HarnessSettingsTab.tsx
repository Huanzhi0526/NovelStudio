import { AlertTriangle, CheckCircle2, Globe, RefreshCw, Terminal } from "lucide-react";
import type { HarnessId } from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";

const EXTERNAL_CLI_IDS = new Set<HarnessId>(["opencode-system", "gemini", "claude", "codex", "agy"]);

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
  const isExternalSelected = EXTERNAL_CLI_IDS.has(selected);

  const choose = (id: HarnessId) => {
    void setActiveHarness(id);
  };

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-toolbar">
        <div>
          <h4>多通道 Agent Harness</h4>
          <p>
            当前实际运行通道：<strong>{resolved}</strong>（智能自动模式优先使用内置直连 16 工具沙盒或已固定版本的内置 OpenCode ACP）。
          </p>
        </div>
        <button type="button" className="ns-btn ns-btn-compact" onClick={() => void refreshHarnesses()}>
          <RefreshCw size={12} />
          <span>重新扫描本机 CLI</span>
        </button>
      </div>

      {isExternalSelected && (
        <div className="ns-ref-banner is-error" style={{ marginBottom: 10 }}>
          <AlertTriangle size={14} />
          <span>
            安全提示：当前手动选择了外部/非内置 CLI（{selected}）。外部 CLI 版本与环境不可控（或具备自身文件与终端权限），若需严格版本校验与「正文/ 绝对只读」隔离，请切换回「内置直连引擎」或「OpenCode（内置引擎）」。
          </span>
        </div>
      )}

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
            已配置 API Key（或 Ollama 等免 Key 平台）时优先使用内置直连引擎（16 工具受控沙盒）；未配 Key 时仅尝试已校验版本的内置 OpenCode ACP，绝不自动拉起本机外部 CLI。
          </div>
        </button>

        {list.map((h) => {
          const isSelected = selected === h.id;
          const isExternal = EXTERNAL_CLI_IDS.has(h.id);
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
                  {isExternal && <span className="ns-badge is-warning">外部非内置 CLI</span>}
                  <span className={`ns-badge ${h.available ? "is-success" : "is-muted"}`}>
                    {h.available ? "可用" : "未检测到"}
                  </span>
                  {isSelected && <span className="ns-badge is-accent">当前选中</span>}
                </div>
              </div>
              <div className="ns-harness-desc">
                {h.description}
                {isExternal ? "（外部非内置 CLI，需显式手动启用并自行确认权限/版本）" : ""}
              </div>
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
