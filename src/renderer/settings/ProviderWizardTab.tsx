import { useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, Trash2, XCircle } from "lucide-react";
import type { ProviderPresetId, ProviderProfileState } from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";

export function ProviderWizardTab() {
  const providers = useSettingsStore((s) => s.providers);
  const appSettings = useSettingsStore((s) => s.appSettings);
  const testingProvider = useSettingsStore((s) => s.testingProvider);
  const savingProvider = useSettingsStore((s) => s.savingProvider);
  const lastTestResult = useSettingsStore((s) => s.lastTestResult);
  const saveProvider = useSettingsStore((s) => s.saveProvider);
  const testAndSaveProvider = useSettingsStore((s) => s.testAndSaveProvider);

  const activeId: ProviderPresetId = appSettings?.activeProviderId ?? "deepseek";
  const [selectedId, setSelectedId] = useState<ProviderPresetId>(activeId);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const selectedProfile: ProviderProfileState | undefined =
    providers.find((p) => p.id === selectedId) ?? providers[0];

  useEffect(() => {
    setSelectedId(activeId);
  }, [activeId]);

  useEffect(() => {
    if (!selectedProfile) return;
    setBaseUrlInput(selectedProfile.baseUrl);
    setModelInput(selectedProfile.model);
    setApiKeyInput("");
    setSavedNotice(null);
  }, [selectedProfile?.id, selectedProfile?.baseUrl, selectedProfile?.model]);

  if (!selectedProfile) {
    return <div className="ns-settings-empty">正在加载模型平台预设…</div>;
  }

  const handleSaveOnly = async (applyTo: "none" | "assistant" | "expansion" = "none") => {
    setSavedNotice(null);
    const ok = await saveProvider({
      providerId: selectedProfile.id,
      ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      baseUrl: baseUrlInput.trim(),
      model: modelInput.trim(),
      setActive: false,
      applyTo
    });
    if (ok) {
      setApiKeyInput("");
      setSavedNotice(
        applyTo === "assistant"
          ? `已保存 ${selectedProfile.name} 并设为创作助手通道`
          : applyTo === "expansion"
            ? `已保存 ${selectedProfile.name} 并设为 AI 扩写通道`
            : `已加密保存 ${selectedProfile.name} 凭据至共享密钥池`
      );
    }
  };

  const handleTestAndSave = async () => {
    setSavedNotice(null);
    const res = await testAndSaveProvider({
      providerId: selectedProfile.id,
      ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      baseUrl: baseUrlInput.trim(),
      model: modelInput.trim(),
      setActive: false,
      applyTo: "none"
    });
    if (res.ok) {
      setApiKeyInput("");
      setSavedNotice(`连接测试通过，已加密保存至共享密钥池（可在助手或扩写通道随时选用）`);
    }
  };

  const handleClearKey = async () => {
    setSavedNotice(null);
    await saveProvider({
      providerId: selectedProfile.id,
      clearApiKey: true,
      setActive: false
    });
    setApiKeyInput("");
    setSavedNotice(`已清除 ${selectedProfile.name} 的已存密钥`);
  };

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-intro">
        <ShieldCheck size={15} style={{ color: "var(--color-success)", flexShrink: 0 }} />
        <span>
          在此集中管理各平台 API Key 共享凭据池（加密存储于本机密钥保险箱，绝不写入 settings.json）；
          <strong>创作助手</strong>与<strong>AI 原位扩写</strong>可在各自通道菜单中独立选用。
        </span>
      </div>

      <div className="ns-provider-grid">
        {providers.map((p) => {
          const isSelected = p.id === selectedProfile.id;
          const isActive = p.id === activeId;
          return (
            <button
              key={p.id}
              type="button"
              className={`ns-provider-card ${isSelected ? "is-selected" : ""} ${isActive ? "is-active" : ""}`}
              onClick={() => setSelectedId(p.id)}
            >
              <div className="ns-provider-card-top">
                <span className="ns-provider-name">{p.name}</span>
                {isActive && <span className="ns-badge is-accent">当前</span>}
              </div>
              <div className="ns-provider-sub">{p.subtitle}</div>
              <div className="ns-provider-status">
                {p.hasApiKey ? (
                  <span className="ns-badge is-success">已配 Key · {p.maskedApiKey}</span>
                ) : p.apiKeyOptional ? (
                  <span className="ns-badge">免 Key 本地服务</span>
                ) : (
                  <span className="ns-badge is-muted">未填 Key</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>{selectedProfile.name} 配置向导</h4>
            <p>{selectedProfile.docHint || selectedProfile.subtitle}</p>
          </div>
          <span className="ns-badge">
            协议：{selectedProfile.protocol === "anthropic" ? "Anthropic Messages" : "OpenAI Compatible"}
          </span>
        </div>

        <label className="ns-field">
          <span className="ns-field-label">
            <KeyRound size={12} />
            <span>
              API Key
              {selectedProfile.hasApiKey
                ? `（已保存：${selectedProfile.maskedApiKey}，留空则沿用已存密钥）`
                : selectedProfile.apiKeyOptional
                  ? "（本地服务可选）"
                  : "（必填）"}
            </span>
          </span>
          <div className="ns-field-input-row">
            <input
              type={showKey ? "text" : "password"}
              className="ns-input"
              placeholder={
                selectedProfile.hasApiKey
                  ? "输入新 Key 以覆盖，或留空保留现有密钥…"
                  : selectedProfile.apiKeyOptional
                    ? "本地服务可留空"
                    : "粘贴 sk-... API Key"
              }
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
            />
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => setShowKey((v) => !v)}
              title={showKey ? "隐藏密钥" : "显示密钥"}
            >
              {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            {selectedProfile.hasApiKey && (
              <button
                type="button"
                className="ns-icon-btn"
                onClick={() => void handleClearKey()}
                title="清除该平台已保存的 API Key"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </label>

        <div className="ns-field-row-2">
          <label className="ns-field">
            <span className="ns-field-label">接口 Base URL</span>
            <input
              type="text"
              className="ns-input"
              value={baseUrlInput}
              onChange={(e) => setBaseUrlInput(e.target.value)}
              placeholder={selectedProfile.defaultBaseUrl}
            />
          </label>

          <label className="ns-field">
            <span className="ns-field-label">模型名称（Model ID）</span>
            <input
              type="text"
              className="ns-input"
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              placeholder={selectedProfile.defaultModel}
            />
          </label>
        </div>

        <div className="ns-model-chips">
          <span className="ns-field-label" style={{ marginRight: 4 }}>常用推荐：</span>
          {selectedProfile.suggestedModels.map((m) => (
            <button
              key={m}
              type="button"
              className={`ns-chip-btn ${modelInput === m ? "is-active" : ""}`}
              onClick={() => setModelInput(m)}
            >
              {m}
            </button>
          ))}
        </div>

        {(lastTestResult || savedNotice) && (
          <div
            className={`ns-test-feedback ${
              lastTestResult && !lastTestResult.ok ? "is-error" : "is-ok"
            }`}
          >
            {lastTestResult && !lastTestResult.ok ? (
              <XCircle size={14} />
            ) : (
              <CheckCircle2 size={14} />
            )}
            <span>{savedNotice || lastTestResult?.message}</span>
          </div>
        )}

        <div className="ns-settings-form-actions" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="ns-btn"
            disabled={savingProvider || testingProvider}
            onClick={() => void handleSaveOnly("assistant")}
          >
            <span>保存并设为助手通道</span>
          </button>
          <button
            type="button"
            className="ns-btn"
            disabled={savingProvider || testingProvider}
            onClick={() => void handleSaveOnly("expansion")}
          >
            <span>保存并设为扩写通道</span>
          </button>
          <button
            type="button"
            className="ns-btn"
            disabled={savingProvider || testingProvider}
            onClick={() => void handleSaveOnly("none")}
          >
            <span>仅保存凭据</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-primary"
            disabled={savingProvider || testingProvider}
            onClick={() => void handleTestAndSave()}
          >
            {testingProvider && <Loader2 size={13} className="ns-spin" />}
            <span>{testingProvider ? "正在测试连接…" : "测试连接并保存"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
