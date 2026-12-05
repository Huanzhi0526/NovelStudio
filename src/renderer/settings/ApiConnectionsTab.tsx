import { useMemo, useState } from "react";
import { Key, PencilSimple, Plus, Sparkle, Trash } from "@phosphor-icons/react";
import type { ApiConnectionState, ApiProtocolKind } from "../../shared/types";
import { useSettingsStore } from "../stores/settings-store";
import { ApiConnectionForm } from "./ApiConnectionForm";

const PROTOCOL_LABEL: Record<ApiProtocolKind, string> = {
  openai: "OpenAI 兼容",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  ollama: "本地 Ollama"
};

export function ApiConnectionsTab() {
  const apiConnections = useSettingsStore((s) => s.apiConnections);
  const appSettings = useSettingsStore((s) => s.appSettings);
  const fetchingApiModels = useSettingsStore((s) => s.fetchingApiModels);
  const testingApiConnection = useSettingsStore((s) => s.testingApiConnection);
  const savingApiConnection = useSettingsStore((s) => s.savingApiConnection);
  const lastApiTestResult = useSettingsStore((s) => s.lastApiTestResult);
  const saveApiConnection = useSettingsStore((s) => s.saveApiConnection);
  const deleteApiConnection = useSettingsStore((s) => s.deleteApiConnection);
  const fetchApiModels = useSettingsStore((s) => s.fetchApiModels);
  const testAndSaveApiConnection = useSettingsStore((s) => s.testAndSaveApiConnection);
  const setChannelTarget = useSettingsStore((s) => s.setChannelTarget);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const editingConn: ApiConnectionState | undefined = useMemo(
    () => (editingId ? apiConnections.find((c) => c.id === editingId) : undefined),
    [apiConnections, editingId]
  );

  const openCreateForm = () => {
    setEditingId(null);
    setFormOpen(true);
  };

  const openEditForm = (conn: ApiConnectionState) => {
    setEditingId(conn.id);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
  };

  const handleDelete = async (id: string) => {
    const ok = await deleteApiConnection(id);
    if (ok && editingId === id) {
      closeForm();
    }
  };

  const asstConnId =
    appSettings?.assistantTarget?.kind === "builtin-pi"
      ? appSettings.assistantTarget.connectionId ?? appSettings.assistantTarget.providerId
      : undefined;
  const expConnId =
    appSettings?.expansionTarget?.kind === "builtin-pi"
      ? appSettings.expansionTarget.connectionId ?? appSettings.expansionTarget.providerId
      : undefined;

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-toolbar">
        <div>
          <h4>已添加的 API 接口</h4>
          <p>添加常用模型服务接口后，即可在创作助手与正文扩写中直接选用。</p>
        </div>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={openCreateForm}
        >
          <Plus size={13} />
          <span>添加 API 接口</span>
        </button>
      </div>

      {apiConnections.length === 0 && !formOpen ? (
        <div className="ns-settings-empty-card">
          <Key size={22} style={{ color: "var(--accent-primary)" }} />
          <strong>尚未添加 API 接口</strong>
          <p>
            点击右上角「添加 API 接口」，选择接口协议并填写地址与密钥，即可获取可用模型列表。
          </p>
          <button
            type="button"
            className="ns-btn ns-btn-primary"
            style={{ marginTop: 4 }}
            onClick={openCreateForm}
          >
            <Plus size={13} />
            <span>立即添加</span>
          </button>
        </div>
      ) : (
        <div className="ns-harness-list">
          {apiConnections.map((conn) => {
            const isAsst = asstConnId === conn.id;
            const isExp = expConnId === conn.id;
            return (
              <div
                key={conn.id}
                className={`ns-api-card ${isAsst || isExp ? "is-selected" : ""}`}
              >
                <div className="ns-harness-card-head">
                  <span className="ns-harness-title">
                    <Sparkle size={13} style={{ color: "var(--accent-primary)" }} />
                    <span>{conn.name}</span>
                    <span className="ns-badge">{PROTOCOL_LABEL[conn.protocol]}</span>
                  </span>
                  <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                    {conn.hasApiKey ? (
                      <span className="ns-badge is-success">已配密钥 · {conn.maskedApiKey}</span>
                    ) : conn.apiKeyOptional ? (
                      <span className="ns-badge">本地免密钥</span>
                    ) : (
                      <span className="ns-badge is-warning">未填密钥</span>
                    )}
                    {isAsst && <span className="ns-badge is-accent">助手默认</span>}
                    {isExp && <span className="ns-badge is-accent">扩写默认</span>}
                  </div>
                </div>

                <div className="ns-api-card-meta">
                  <span className="ns-ellipsis" title={conn.baseUrl}>
                    {conn.baseUrl}
                  </span>
                  <span>
                    默认模型：{conn.defaultModel || "未设置"} · 已启用 {conn.enabledModels.length} 个模型
                  </span>
                </div>

                <div className="ns-cli-card-actions">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() => openEditForm(conn)}
                  >
                    <PencilSimple size={11} />
                    <span>编辑</span>
                  </button>
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() =>
                      void setChannelTarget("assistant", {
                        kind: "builtin-pi",
                        connectionId: conn.id,
                        modelId: conn.defaultModel || conn.enabledModels[0] || ""
                      })
                    }
                  >
                    用于创作助手
                  </button>
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() =>
                      void setChannelTarget("expansion", {
                        kind: "builtin-pi",
                        connectionId: conn.id,
                        modelId: conn.defaultModel || conn.enabledModels[0] || ""
                      })
                    }
                  >
                    用于正文扩写
                  </button>
                  <button
                    type="button"
                    className="ns-icon-btn"
                    title="删除此接口"
                    aria-label={`删除 ${conn.name}`}
                    onClick={() => void handleDelete(conn.id)}
                  >
                    <Trash size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {formOpen && (
        <ApiConnectionForm
          key={editingConn?.id ?? "__new__"}
          editingConn={editingConn}
          fetchingApiModels={fetchingApiModels}
          testingApiConnection={testingApiConnection}
          savingApiConnection={savingApiConnection}
          lastApiTestResult={lastApiTestResult}
          onFetchModels={fetchApiModels}
          onSave={saveApiConnection}
          onTestAndSave={testAndSaveApiConnection}
          onDelete={handleDelete}
          onCancel={closeForm}
        />
      )}
    </div>
  );
}
