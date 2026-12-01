import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  XCircle
} from "lucide-react";
import type {
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiProtocolKind
} from "../../shared/types";

const PROTOCOL_OPTIONS: ReadonlyArray<{
  value: ApiProtocolKind;
  label: string;
  placeholderUrl: string;
}> = [
  { value: "openai", label: "OpenAI 兼容", placeholderUrl: "https://api.openai.com/v1" },
  { value: "anthropic", label: "Anthropic", placeholderUrl: "https://api.anthropic.com" },
  {
    value: "gemini",
    label: "Google Gemini",
    placeholderUrl: "https://generativelanguage.googleapis.com/v1beta/openai"
  },
  { value: "ollama", label: "本地 Ollama", placeholderUrl: "http://127.0.0.1:11434/v1" }
];

export interface ApiConnectionFormProps {
  editingConn?: ApiConnectionState;
  fetchingApiModels: boolean;
  testingApiConnection: boolean;
  savingApiConnection: boolean;
  lastApiTestResult: ApiConnectionTestResult | null;
  onFetchModels: (payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
    apiKeyOptional?: boolean;
  }) => Promise<{ ok: true; data: { models: string[]; message?: string } } | { ok: false; error: string }>;
  onSave: (payload: ApiConnectionSavePayload) => Promise<boolean>;
  onTestAndSave: (payload: ApiConnectionSavePayload) => Promise<ApiConnectionTestResult>;
  onDelete: (id: string) => Promise<void>;
  onCancel: () => void;
}

export function ApiConnectionForm({
  editingConn,
  fetchingApiModels,
  testingApiConnection,
  savingApiConnection,
  lastApiTestResult,
  onFetchModels,
  onSave,
  onTestAndSave,
  onDelete,
  onCancel
}: ApiConnectionFormProps) {
  const [name, setName] = useState(editingConn?.name ?? "");
  const [protocol, setProtocol] = useState<ApiProtocolKind>(editingConn?.protocol ?? "openai");
  const [baseUrl, setBaseUrl] = useState(editingConn?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [enabledModels, setEnabledModels] = useState<string[]>(
    editingConn ? [...editingConn.enabledModels] : []
  );
  const [defaultModel, setDefaultModel] = useState(editingConn?.defaultModel ?? "");
  const [fetchedModels, setFetchedModels] = useState<string[]>(
    editingConn ? [...editingConn.enabledModels] : []
  );
  const [modelSearch, setModelSearch] = useState("");
  const [manualModelInput, setManualModelInput] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  void lastApiTestResult;
  const protocolSpec =
    PROTOCOL_OPTIONS.find((p) => p.value === protocol) ?? PROTOCOL_OPTIONS[0];

  const handleProtocolChange = (next: ApiProtocolKind) => {
    setProtocol(next);
    if (next === "ollama" && !baseUrl.trim()) {
      setBaseUrl("http://127.0.0.1:11434/v1");
    }
  };

  const handleFetchModels = async () => {
    setNotice(null);
    const res = await onFetchModels({
      id: editingConn?.id,
      protocol,
      baseUrl: baseUrl.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      apiKeyOptional: protocol === "ollama"
    });
    if (!res.ok) {
      setNotice({ ok: false, text: res.error });
      return;
    }
    const merged = Array.from(new Set([...res.data.models, ...enabledModels]));
    setFetchedModels(merged);
    if (enabledModels.length === 0 && res.data.models.length > 0) {
      const first = res.data.models[0];
      setEnabledModels([first]);
      setDefaultModel(first);
    }
    setNotice({ ok: true, text: res.data.message ?? `已获取 ${res.data.models.length} 个模型` });
  };

  const toggleModelEnabled = (modelId: string) => {
    setEnabledModels((prev) => {
      if (prev.includes(modelId)) {
        const next = prev.filter((m) => m !== modelId);
        if (defaultModel === modelId) {
          setDefaultModel(next[0] ?? "");
        }
        return next;
      }
      const next = [...prev, modelId];
      if (!defaultModel) setDefaultModel(modelId);
      return next;
    });
  };

  const handleAddManualModel = () => {
    const clean = manualModelInput.trim();
    if (!clean) return;
    setFetchedModels((prev) => (prev.includes(clean) ? prev : [clean, ...prev]));
    setEnabledModels((prev) => (prev.includes(clean) ? prev : [clean, ...prev]));
    if (!defaultModel) setDefaultModel(clean);
    setManualModelInput("");
  };

  const buildSavePayload = (): ApiConnectionSavePayload => {
    const cleanEnabled = Array.from(
      new Set([defaultModel.trim(), ...enabledModels].filter(Boolean))
    );
    const effectiveDefault = defaultModel.trim() || cleanEnabled[0] || "";
    return {
      ...(editingConn ? { id: editingConn.id } : {}),
      name: name.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      enabledModels: cleanEnabled,
      defaultModel: effectiveDefault,
      apiKeyOptional: protocol === "ollama"
    };
  };

  const handleSave = async () => {
    setNotice(null);
    const ok = await onSave(buildSavePayload());
    if (ok) onCancel();
  };

  const handleTestAndSave = async () => {
    setNotice(null);
    const res = await onTestAndSave(buildSavePayload());
    if (res.ok) {
      setNotice({ ok: true, text: res.message });
      onCancel();
    } else {
      setNotice({ ok: false, text: res.message });
    }
  };

  const handleClearKey = async () => {
    if (!editingConn) return;
    const payload = { ...buildSavePayload(), clearApiKey: true };
    delete payload.apiKey;
    const ok = await onSave(payload);
    if (ok) {
      setApiKey("");
      setNotice({ ok: true, text: "已清除已保存的 API 密钥" });
    }
  };

  const filteredModels = useMemo(() => {
    const pool = Array.from(new Set([...enabledModels, ...fetchedModels]));
    const q = modelSearch.trim().toLowerCase();
    return q ? pool.filter((m) => m.toLowerCase().includes(q)) : pool;
  }, [enabledModels, fetchedModels, modelSearch]);

  const endpointModified = Boolean(
    editingConn &&
      (protocol !== editingConn.protocol ||
        baseUrl.trim().replace(/\/+$/, "") !== editingConn.baseUrl.trim().replace(/\/+$/, ""))
  );

  const feedbackIsError = Boolean(notice && !notice.ok);
  const feedbackText = notice?.text ?? null;

  return (
    <div className="ns-settings-form-card">
      <div className="ns-settings-form-head">
        <div>
          <h4>{editingConn ? `编辑接口：${editingConn.name}` : "添加 API 接口"}</h4>
          <p>填写接口地址与密钥后，点击「获取模型列表」即可实时拉取并勾选常用模型。</p>
        </div>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">名称</span>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：DeepSeek / OpenRouter"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">协议</span>
          <select
            className="ns-input"
            value={protocol}
            onChange={(e) => handleProtocolChange(e.target.value as ApiProtocolKind)}
          >
            {PROTOCOL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="ns-field">
        <span className="ns-field-label">接口地址</span>
        <input
          type="text"
          className="ns-input"
          placeholder={protocolSpec.placeholderUrl}
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </label>

      <label className="ns-field">
        <span className="ns-field-label">
          API 密钥
          {editingConn?.hasApiKey
            ? endpointModified
              ? "（已改地址或协议，请重新填写密钥）"
              : `（已保存：${editingConn.maskedApiKey}，留空则沿用）`
            : protocol === "ollama"
              ? "（本地服务可选）"
              : ""}
        </span>
        <div className="ns-field-input-row">
          <input
            type={showKey ? "text" : "password"}
            className="ns-input"
            placeholder={
              editingConn?.hasApiKey
                ? "输入新密钥以覆盖，或留空沿用"
                : protocol === "ollama"
                  ? "本地服务可留空"
                  : "输入 API 密钥"
            }
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <button
            type="button"
            className="ns-icon-btn"
            onClick={() => setShowKey((v) => !v)}
            title={showKey ? "隐藏密钥" : "显示密钥"}
          >
            {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
          {editingConn?.hasApiKey && (
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => void handleClearKey()}
              title="清除已保存密钥"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </label>

      <div className="ns-api-models-box">
        <div className="ns-api-models-head">
          <span className="ns-field-label">可用模型（已启用 {enabledModels.length} 个）</span>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={fetchingApiModels || !baseUrl.trim()}
            onClick={() => void handleFetchModels()}
          >
            {fetchingApiModels ? (
              <Loader2 size={12} className="ns-spin" />
            ) : (
              <RefreshCw size={12} />
            )}
            <span>{fetchingApiModels ? "正在获取…" : "获取模型列表"}</span>
          </button>
        </div>

        {(filteredModels.length > 4 || modelSearch.trim()) && (
          <div className="ns-search-input-wrap">
            <Search size={13} className="ns-search-icon" />
            <input
              type="text"
              className="ns-search-input"
              placeholder="搜索模型名称…"
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
            />
          </div>
        )}

        {filteredModels.length > 0 && (
          <div className="ns-api-model-list">
            {filteredModels.map((m) => {
              const checked = enabledModels.includes(m);
              const isDefault = defaultModel === m;
              return (
                <div key={m} className="ns-api-model-row">
                  <label className="ns-api-model-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleModelEnabled(m)}
                    />
                    <span className="ns-ellipsis" title={m}>
                      {m}
                    </span>
                  </label>
                  {checked && (
                    <button
                      type="button"
                      className={`ns-chip-btn ${isDefault ? "is-active" : ""}`}
                      onClick={() => setDefaultModel(m)}
                    >
                      {isDefault ? "默认" : "设为默认"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="ns-field-input-row">
          <input
            type="text"
            className="ns-input ns-input-compact"
            placeholder="手动输入模型 ID 后回车添加…"
            value={manualModelInput}
            onChange={(e) => setManualModelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                handleAddManualModel();
              }
            }}
          />
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={!manualModelInput.trim()}
            onClick={handleAddManualModel}
          >
            添加
          </button>
        </div>
      </div>

      {feedbackText && (
        <div className={`ns-test-feedback ${feedbackIsError ? "is-error" : "is-ok"}`}>
          {feedbackIsError ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
          <span>{feedbackText}</span>
        </div>
      )}

      <div className="ns-settings-form-actions" style={{ flexWrap: "wrap" }}>
        <button type="button" className="ns-btn" onClick={onCancel}>
          取消
        </button>
        {editingConn && (
          <button
            type="button"
            className="ns-btn ns-btn-danger"
            disabled={savingApiConnection || testingApiConnection}
            onClick={() => void onDelete(editingConn.id)}
          >
            删除
          </button>
        )}
        <button
          type="button"
          className="ns-btn"
          disabled={savingApiConnection || testingApiConnection || !name.trim() || !baseUrl.trim()}
          onClick={() => void handleSave()}
        >
          保存
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-primary"
          disabled={savingApiConnection || testingApiConnection || !name.trim() || !baseUrl.trim()}
          onClick={() => void handleTestAndSave()}
        >
          {testingApiConnection && <Loader2 size={13} className="ns-spin" />}
          <span>{testingApiConnection ? "正在测试…" : "测试连接并保存"}</span>
        </button>
      </div>
    </div>
  );
}
