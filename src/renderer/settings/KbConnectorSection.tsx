import { Database, Plug, UploadSimple } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  KbConnectorKind,
  KbConnectorOverview,
  KbConnectorStatus
} from "../../shared/types";
import { DropZoneBox } from "../components/ui";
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
  const [localDefaultEnabled, setLocalDefaultEnabled] = useState(false);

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
  const [svcDefaultEnabled, setSvcDefaultEnabled] = useState(false);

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

  const handleDropLocalPaths = (paths: string[]) => {
    if (paths.length === 0) return;
    setErrorMsg(null);
    setLocalPath(paths[0]);
    setFormTab("local-data");
    setStatusMsg("已读取拖入的本地路径，确认后点击「添加并识别适配」。");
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
      `已完成「${connectorName}」识库建档（${res.data.mode === "agent" ? "创作助手自动验证" : "结构探查生成"}）。`
    );
  };

  const handleAddLocal = async () => {
    const api = window.novelApi;
    if (!api?.kbConnector) return;
    if (!localPath.trim()) {
      setErrorMsg("请先选择或拖入本地目录或 .sqlite / .db 文件。");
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
    setLocalDefaultEnabled(false);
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
    setSvcDefaultEnabled(false);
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
    setStatusMsg(`已移除连接器「${conn.name}」。`);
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
    setStatusMsg(`已保存「${conn.name}」《调用指南》。`);
  };

  const connectors = overview?.connectors ?? [];

  return (
    <div className="ns-kb-connector-block">
      <div className="ns-settings-toolbar">
        <div>
          <h4>外部知识库直连</h4>
          <p>
            只读接入本地目录、.sqlite / .db 数据库或外部 MCP / HTTP 服务。新接入默认进入全局资源池，在每本书的助手栏或参考书架中可随时单独勾选挂载。
          </p>
        </div>
        <div className="ns-kb-toolbar-btns">
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${formTab === "local-data" ? "ns-btn-primary" : ""}`}
            aria-pressed={formTab === "local-data"}
            onClick={() => setFormTab((prev) => (prev === "local-data" ? "none" : "local-data"))}
          >
            <Database size={13} />
            <span>挂载目录 / SQLite</span>
          </button>
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${formTab === "external-svc" ? "ns-btn-primary" : ""}`}
            aria-pressed={formTab === "external-svc"}
            onClick={() => setFormTab((prev) => (prev === "external-svc" ? "none" : "external-svc"))}
          >
            <Plug size={13} />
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
          onMissingDropPaths={() =>
            setErrorMsg("当前拖拽未提供本地文件路径，请点击「选目录」或「选数据库」按钮。")
          }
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

      <div className="ns-kb-section-header">
        <span className="ns-kb-section-header-title">
          <Plug size={14} />
          <span>已接入连接器（{connectors.length}）</span>
        </span>
        {loading && <span className="ns-muted-text">刷新中…</span>}
      </div>

      {connectors.length === 0 ? (
        <DropZoneBox
          onDropPaths={handleDropLocalPaths}
          onMissingPaths={() =>
            setErrorMsg("未读取到本地路径，请点击右上角「挂载目录 / SQLite」选择。")
          }
          onClick={() => setFormTab("local-data")}
          ariaLabel="拖入本地文件夹或 SQLite 数据库以接入"
        >
          <UploadSimple size={20} className="ns-kb-empty-icon" />
          <div className="ns-settings-empty-card-title">尚未接入外部知识库</div>
          <p className="ns-ui-empty-plain-desc">
            拖入资料文件夹或 .sqlite / .db 文件即可快速接入，或点击上方按钮配置外部 MCP / HTTP。
          </p>
        </DropZoneBox>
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
  );
}
