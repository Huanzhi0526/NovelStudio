import { useCallback, useEffect, useRef, useState } from "react";
import { Database, Plug } from "lucide-react";
import type {
  KbConnectorKind,
  KbConnectorOverview,
  KbConnectorStatus
} from "../../shared/types";
import { KbConnectorCard } from "./KbConnectorCard";
import { ExternalServiceConnectorForm, LocalDataConnectorForm } from "./KbConnectorForms";

export interface KbConnectorSectionProps {
  bookKey: string | null;
  activeBookTitle?: string | null;
}

type ActiveFormTab = "none" | "local-data" | "external-svc";

function splitCommandArgs(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

export function KbConnectorSection({ bookKey, activeBookTitle }: KbConnectorSectionProps) {
  const [overview, setOverview] = useState<KbConnectorOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [formTab, setFormTab] = useState<ActiveFormTab>("none");
  const [submitting, setSubmitting] = useState(false);
  const [onboardingId, setOnboardingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [localName, setLocalName] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [localDefaultEnabled, setLocalDefaultEnabled] = useState(true);

  const [svcKind, setSvcKind] = useState<Exclude<KbConnectorKind, "local-data">>("mcp-http");
  const [svcName, setSvcName] = useState("");
  const [svcEndpointUrl, setSvcEndpointUrl] = useState("");
  const [svcAuthHeaderName, setSvcAuthHeaderName] = useState("Authorization");
  const [svcAuthToken, setSvcAuthToken] = useState("");
  const [svcMethod, setSvcMethod] = useState<"GET" | "POST">("POST");
  const [svcQueryParam, setSvcQueryParam] = useState("query");
  const [svcBodyTemplate, setSvcBodyTemplate] = useState('{"query": "{{query}}"}');
  const [svcCommand, setSvcCommand] = useState("");
  const [svcArgs, setSvcArgs] = useState("");
  const [svcCwd, setSvcCwd] = useState("");
  const [svcDefaultEnabled, setSvcDefaultEnabled] = useState(true);

  const [expandedProfileId, setExpandedProfileId] = useState<string | null>(null);
  const [profileDrafts, setProfileDrafts] = useState<Record<string, string>>({});
  const [savingProfileId, setSavingProfileId] = useState<string | null>(null);

  const reqIdRef = useRef(0);

  const loadOverview = useCallback(async () => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    const reqId = ++reqIdRef.current;
    setLoading(true);
    const res = await api.kbConnector.getOverview(bookKey);
    if (reqId !== reqIdRef.current) return;
    setLoading(false);
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  }, [bookKey]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handlePickLocal = async (mode: "directory" | "sqlite-file") => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    setErrorMsg(null);
    const res = await api.kbConnector.pickLocalPath({ mode });
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setLocalPath(res.data.path);
    }
  };

  const runOnboard = async (id: string, connectorName: string) => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    setOnboardingId(id);
    setErrorMsg(null);
    const res = await api.kbConnector.onboard({ id, bookKey });
    setOnboardingId(null);
    if (!res.ok) {
      setErrorMsg(`「${connectorName}」识别适配失败：${res.error}`);
      await loadOverview();
      return;
    }
    setOverview(res.data.overview);
    setProfileDrafts((prev) => ({ ...prev, [id]: res.data.profileContent }));
    setExpandedProfileId(id);
    setStatusMsg(
      `已完成「${connectorName}」识库建档（${res.data.mode === "agent" ? "创作助手自动验证" : "结构探查生成"}），后续对话将自动注入《调用指南》。`
    );
  };

  const handleAddLocal = async () => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    if (!localPath.trim()) {
      setErrorMsg("请先选择或输入本地目录或 .sqlite/.db 数据库文件路径。");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await api.kbConnector.add({
      kind: "local-data",
      name: localName.trim() || undefined,
      rootPath: localPath.trim(),
      enabledByDefault: localDefaultEnabled,
      bookKey
    });
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    setLocalName("");
    setLocalPath("");
    setFormTab("none");
    await runOnboard(res.data.connector.id, res.data.connector.name);
  };

  const handleAddExternal = async () => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);

    const payload =
      svcKind === "mcp-stdio"
        ? {
            kind: "mcp-stdio" as const,
            name: svcName.trim() || undefined,
            command: svcCommand.trim(),
            args: splitCommandArgs(svcArgs),
            cwd: svcCwd.trim() || undefined,
            enabledByDefault: svcDefaultEnabled,
            bookKey
          }
        : svcKind === "mcp-http"
          ? {
              kind: "mcp-http" as const,
              name: svcName.trim() || undefined,
              endpointUrl: svcEndpointUrl.trim(),
              authHeaderName: svcAuthHeaderName.trim() || undefined,
              authToken: svcAuthToken.trim() || undefined,
              enabledByDefault: svcDefaultEnabled,
              bookKey
            }
          : {
              kind: "http-api" as const,
              name: svcName.trim() || undefined,
              endpointUrl: svcEndpointUrl.trim(),
              method: svcMethod,
              queryParamName: svcQueryParam.trim() || "query",
              bodyTemplateJson: svcMethod === "POST" ? svcBodyTemplate.trim() || undefined : undefined,
              authHeaderName: svcAuthHeaderName.trim() || undefined,
              authToken: svcAuthToken.trim() || undefined,
              enabledByDefault: svcDefaultEnabled,
              bookKey
            };

    const res = await api.kbConnector.add(payload);
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    setSvcName("");
    setSvcEndpointUrl("");
    setSvcAuthToken("");
    setSvcCommand("");
    setSvcArgs("");
    setSvcCwd("");
    setFormTab("none");
    await runOnboard(res.data.connector.id, res.data.connector.name);
  };

  const handleRemove = async (conn: KbConnectorStatus) => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    setErrorMsg(null);
    const res = await api.kbConnector.remove({ id: conn.id, bookKey });
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data);
    if (expandedProfileId === conn.id) setExpandedProfileId(null);
    setStatusMsg(`已移除外部知识库连接器「${conn.name}」。`);
  };

  const handleToggleDefault = async (conn: KbConnectorStatus, enabledByDefault: boolean) => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    const res = await api.kbConnector.updateScope({ id: conn.id, enabledByDefault, bookKey });
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  };

  const handleBookScopeChange = async (
    conn: KbConnectorStatus,
    mode: "inherit" | "enable" | "disable"
  ) => {
    const api = window.novelApi;
    if (!api?.kbConnector || !bookKey) return;
    const res = await api.kbConnector.updateScope({
      id: conn.id,
      bookKey,
      bookEnabled: mode === "inherit" ? null : mode === "enable"
    });
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  };

  const handleToggleProfileDrawer = async (conn: KbConnectorStatus) => {
    if (expandedProfileId === conn.id) {
      setExpandedProfileId(null);
      return;
    }
    setExpandedProfileId(conn.id);
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    const res = await api.kbConnector.readProfile({ id: conn.id });
    if (res.ok) {
      setProfileDrafts((prev) => ({ ...prev, [conn.id]: res.data.content }));
    }
  };

  const handleSaveProfile = async (conn: KbConnectorStatus) => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    setSavingProfileId(conn.id);
    setErrorMsg(null);
    const content = profileDrafts[conn.id] ?? "";
    const res = await api.kbConnector.saveProfile({ id: conn.id, content, bookKey });
    setSavingProfileId(null);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    setProfileDrafts((prev) => ({ ...prev, [conn.id]: res.data.content }));
    setStatusMsg(`已保存「${conn.name}」《知识库调用指南》。`);
  };

  const connectors = overview?.connectors ?? [];

  return (
    <div className="ns-kb-connector-block">
      <div className="ns-settings-toolbar">
        <div>
          <h4>接入已有外部知识库（助手自适应只读直连）</h4>
          <p>
            直连您的 .sqlite / .db 拆书库、资料目录或现有 MCP / HTTP 检索服务；首次接入由助手探查建档生成《调用指南》，绝不下载本地模型，全程 100% 只读。
          </p>
        </div>
        <div className="ns-kb-toolbar-btns">
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${formTab === "local-data" ? "is-active" : ""}`}
            onClick={() => setFormTab((prev) => (prev === "local-data" ? "none" : "local-data"))}
          >
            <Database size={12} />
            <span>挂载目录 / SQLite</span>
          </button>
          <button
            type="button"
            className={`ns-btn ns-btn-compact ns-btn-primary ${formTab === "external-svc" ? "is-active" : ""}`}
            onClick={() => setFormTab((prev) => (prev === "external-svc" ? "none" : "external-svc"))}
          >
            <Plug size={12} />
            <span>连接外部 MCP / HTTP</span>
          </button>
        </div>
      </div>

      {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
      {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

      {formTab === "local-data" && (
        <LocalDataConnectorForm
          name={localName}
          path={localPath}
          defaultEnabled={localDefaultEnabled}
          submitting={submitting}
          onNameChange={setLocalName}
          onPathChange={setLocalPath}
          onDefaultEnabledChange={setLocalDefaultEnabled}
          onPickLocal={(mode) => void handlePickLocal(mode)}
          onCancel={() => setFormTab("none")}
          onSubmit={() => void handleAddLocal()}
        />
      )}

      {formTab === "external-svc" && (
        <ExternalServiceConnectorForm
          svcKind={svcKind}
          name={svcName}
          endpointUrl={svcEndpointUrl}
          authHeaderName={svcAuthHeaderName}
          authToken={svcAuthToken}
          method={svcMethod}
          queryParam={svcQueryParam}
          bodyTemplate={svcBodyTemplate}
          command={svcCommand}
          args={svcArgs}
          cwd={svcCwd}
          defaultEnabled={svcDefaultEnabled}
          submitting={submitting}
          onKindChange={setSvcKind}
          onNameChange={setSvcName}
          onEndpointUrlChange={setSvcEndpointUrl}
          onAuthHeaderNameChange={setSvcAuthHeaderName}
          onAuthTokenChange={setSvcAuthToken}
          onMethodChange={setSvcMethod}
          onQueryParamChange={setSvcQueryParam}
          onBodyTemplateChange={setSvcBodyTemplate}
          onCommandChange={setSvcCommand}
          onArgsChange={setSvcArgs}
          onCwdChange={setSvcCwd}
          onDefaultEnabledChange={setSvcDefaultEnabled}
          onCancel={() => setFormTab("none")}
          onSubmit={() => void handleAddExternal()}
        />
      )}

      <div className="ns-ref-section">
        <div className="ns-ref-section-head">
          <span>
            <Plug size={13} /> 外部知识库连接器（{connectors.length}）
          </span>
          {loading && <span className="ns-muted-text">刷新中…</span>}
        </div>

        {connectors.length === 0 ? (
          <div className="ns-settings-empty-card">
            <Database size={20} className="ns-kb-empty-icon" />
            <div>尚未接入外部知识库连接器</div>
            <p>
              如果您已有自建 .sqlite 拆书库、资料文件夹或 Cherry Studio / AnythingLLM / 思源等检索服务，点击上方按钮即可只读接入。
            </p>
          </div>
        ) : (
          <div className="ns-kb-mount-list">
            {connectors.map((conn) => (
              <KbConnectorCard
                key={conn.id}
                conn={conn}
                bookKey={bookKey}
                activeBookTitle={activeBookTitle}
                isOnboarding={onboardingId === conn.id}
                isExpanded={expandedProfileId === conn.id}
                isSavingProfile={savingProfileId === conn.id}
                profileDraft={profileDrafts[conn.id] ?? ""}
                onOnboard={() => void runOnboard(conn.id, conn.name)}
                onToggleProfile={() => void handleToggleProfileDrawer(conn)}
                onProfileDraftChange={(val) =>
                  setProfileDrafts((prev) => ({ ...prev, [conn.id]: val }))
                }
                onSaveProfile={() => void handleSaveProfile(conn)}
                onCloseProfile={() => setExpandedProfileId(null)}
                onRemove={() => void handleRemove(conn)}
                onToggleDefault={(enabled) => void handleToggleDefault(conn, enabled)}
                onBookScopeChange={(mode) => void handleBookScopeChange(conn, mode)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
