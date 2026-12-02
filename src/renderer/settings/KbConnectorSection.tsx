import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  FolderOpen,
  Globe,
  Plug,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2
} from "lucide-react";
import type {
  KbConnectorKind,
  KbConnectorOverview,
  KbConnectorStatus
} from "../../shared/types";

export interface KbConnectorSectionProps {
  bookKey: string | null;
  activeBookTitle?: string | null;
}

type ActiveFormTab = "none" | "local-data" | "external-svc";

function kindLabel(conn: KbConnectorStatus): string {
  switch (conn.kind) {
    case "local-data":
      return conn.rootType === "sqlite-file" ? "SQLite 数据库" : "本地数据目录";
    case "mcp-stdio":
      return "MCP stdio";
    case "mcp-http":
      return "MCP HTTP";
    case "http-api":
      return "HTTP 检索接口";
  }
}

function connectorSummaryTarget(conn: KbConnectorStatus): string {
  if (conn.kind === "local-data") return conn.rootPath ?? "";
  if (conn.kind === "mcp-stdio") {
    const argsStr = conn.args?.length ? ` ${conn.args.join(" ")}` : "";
    return `${conn.command ?? ""}${argsStr}`;
  }
  return conn.endpointUrl ?? "";
}

function splitCommandArgs(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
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

  // Local data form state
  const [localName, setLocalName] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [localDefaultEnabled, setLocalDefaultEnabled] = useState(true);

  // External service form state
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

  // Profile drawer state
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
    const res = await api.kbConnector.updateScope({
      id: conn.id,
      enabledByDefault,
      bookKey
    });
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
          <h4>接入已有外部知识库（Agent 自适应直连）</h4>
          <p>
            直连您的个人 .sqlite / .db 拆书库、资料目录或现有 MCP / HTTP 向量检索服务；绝不下载本地模型，100% 只读零侵入。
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

      <div className="ns-kb-safety-note">
        <ShieldCheck size={13} />
        <span>
          首次接入后可由助手自动探查表结构与接口，生成精炼《知识库调用指南》；日常写作对话将直接按指南一步精准检索。
        </span>
      </div>

      {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
      {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

      {formTab === "local-data" && (
        <div className="ns-settings-form-card">
          <div className="ns-settings-form-head">
            <div>
              <h4>① 挂载本地数据目录或 .sqlite / .db 数据库</h4>
              <p>支持任意自定义表结构的 SQLite 拆书库与多级资料目录，绝不执行目录内任何脚本。</p>
            </div>
          </div>

          <div className="ns-field">
            <label className="ns-field-label">连接器名称（可选）</label>
            <input
              type="text"
              className="ns-input"
              placeholder="例如：个人拆书 SQLite 库 / 设定资料仓"
              value={localName}
              onChange={(e) => setLocalName(e.target.value)}
            />
          </div>

          <div className="ns-field">
            <label className="ns-field-label">本地路径（目录或 .sqlite / .db / .sqlite3 文件）</label>
            <div className="ns-field-input-row">
              <input
                type="text"
                className="ns-input"
                placeholder="选择或粘贴本地文件夹或数据库文件绝对路径"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
              />
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickLocal("directory")}
              >
                <FolderOpen size={12} />
                <span>选目录</span>
              </button>
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickLocal("sqlite-file")}
              >
                <Database size={12} />
                <span>选数据库</span>
              </button>
            </div>
          </div>

          <label className="ns-checkbox-label">
            <input
              type="checkbox"
              checked={localDefaultEnabled}
              onChange={(e) => setLocalDefaultEnabled(e.target.checked)}
            />
            <span>对所有作品默认启用</span>
          </label>

          <div className="ns-settings-form-actions">
            <button type="button" className="ns-btn ns-btn-compact" onClick={() => setFormTab("none")}>
              取消
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={submitting}
              onClick={() => void handleAddLocal()}
            >
              <Sparkles size={12} />
              <span>{submitting ? "添加中…" : "添加并识别适配"}</span>
            </button>
          </div>
        </div>
      )}

      {formTab === "external-svc" && (
        <div className="ns-settings-form-card">
          <div className="ns-settings-form-head">
            <div>
              <h4>② 连接外部知识库 MCP Server 或 HTTP 检索接口</h4>
              <p>原汁原味调用外部向量检索服务（如 Cherry Studio / AnythingLLM / 思源笔记或自建检索端）；Token 加密存于 SecretVault。</p>
            </div>
          </div>

          <div className="ns-field-row-2">
            <div className="ns-field">
              <label className="ns-field-label">接口协议类型</label>
              <select
                className="ns-select"
                value={svcKind}
                onChange={(e) =>
                  setSvcKind(e.target.value as Exclude<KbConnectorKind, "local-data">)
                }
              >
                <option value="mcp-http">MCP HTTP（Streamable HTTP / JSON-RPC）</option>
                <option value="mcp-stdio">MCP stdio（本地只读子进程）</option>
                <option value="http-api">标准只读 HTTP 检索接口（GET / POST）</option>
              </select>
            </div>
            <div className="ns-field">
              <label className="ns-field-label">连接器名称（可选）</label>
              <input
                type="text"
                className="ns-input"
                placeholder="例如：思源笔记知识库 / 本地向量检索"
                value={svcName}
                onChange={(e) => setSvcName(e.target.value)}
              />
            </div>
          </div>

          {svcKind === "mcp-stdio" ? (
            <>
              <div className="ns-field-row-2">
                <div className="ns-field">
                  <label className="ns-field-label">启动命令（Executable）</label>
                  <input
                    type="text"
                    className="ns-input"
                    placeholder="例如：node 或 uvx"
                    value={svcCommand}
                    onChange={(e) => setSvcCommand(e.target.value)}
                  />
                </div>
                <div className="ns-field">
                  <label className="ns-field-label">命令参数（空格分隔）</label>
                  <input
                    type="text"
                    className="ns-input"
                    placeholder="例如：/path/to/kb-mcp-server.js --readonly"
                    value={svcArgs}
                    onChange={(e) => setSvcArgs(e.target.value)}
                  />
                </div>
              </div>
              <div className="ns-field">
                <label className="ns-field-label">工作目录（可选）</label>
                <input
                  type="text"
                  className="ns-input"
                  placeholder="留空则使用系统主目录"
                  value={svcCwd}
                  onChange={(e) => setSvcCwd(e.target.value)}
                />
              </div>
            </>
          ) : (
            <>
              <div className="ns-field">
                <label className="ns-field-label">服务端点 URL（远程须 https://，本机环回允许 http://127.0.0.1 / localhost）</label>
                <input
                  type="text"
                  className="ns-input"
                  placeholder="例如：http://127.0.0.1:3001/mcp 或 https://kb.example.com/search"
                  value={svcEndpointUrl}
                  onChange={(e) => setSvcEndpointUrl(e.target.value)}
                />
              </div>

              {svcKind === "http-api" && (
                <div className="ns-field-row-2">
                  <div className="ns-field">
                    <label className="ns-field-label">请求方法</label>
                    <select
                      className="ns-select"
                      value={svcMethod}
                      onChange={(e) => setSvcMethod(e.target.value as "GET" | "POST")}
                    >
                      <option value="POST">POST (JSON)</option>
                      <option value="GET">GET (Query)</option>
                    </select>
                  </div>
                  <div className="ns-field">
                    <label className="ns-field-label">检索参数名</label>
                    <input
                      type="text"
                      className="ns-input"
                      placeholder="query"
                      value={svcQueryParam}
                      onChange={(e) => setSvcQueryParam(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {svcKind === "http-api" && svcMethod === "POST" && (
                <div className="ns-field">
                  <label className="ns-field-label">POST 请求体模板（支持 {`{{query}}`} 占位符）</label>
                  <input
                    type="text"
                    className="ns-input"
                    value={svcBodyTemplate}
                    onChange={(e) => setSvcBodyTemplate(e.target.value)}
                  />
                </div>
              )}

              <div className="ns-field-row-2">
                <div className="ns-field">
                  <label className="ns-field-label">鉴权请求头名称（可选）</label>
                  <input
                    type="text"
                    className="ns-input"
                    placeholder="Authorization"
                    value={svcAuthHeaderName}
                    onChange={(e) => setSvcAuthHeaderName(e.target.value)}
                  />
                </div>
                <div className="ns-field">
                  <label className="ns-field-label">鉴权 Token（可选，加密保存）</label>
                  <input
                    type="password"
                    className="ns-input"
                    placeholder="留空表示无需鉴权"
                    value={svcAuthToken}
                    onChange={(e) => setSvcAuthToken(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          <label className="ns-checkbox-label">
            <input
              type="checkbox"
              checked={svcDefaultEnabled}
              onChange={(e) => setSvcDefaultEnabled(e.target.checked)}
            />
            <span>对所有作品默认启用</span>
          </label>

          <div className="ns-settings-form-actions">
            <button type="button" className="ns-btn ns-btn-compact" onClick={() => setFormTab("none")}>
              取消
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={submitting}
              onClick={() => void handleAddExternal()}
            >
              <Sparkles size={12} />
              <span>{submitting ? "连接中…" : "连接并识别适配"}</span>
            </button>
          </div>
        </div>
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
              如果您已有自建 .sqlite 拆书库、异构资料文件夹或 Cherry Studio / AnythingLLM / 思源等检索服务，点击上方按钮即可只读接入。
            </p>
          </div>
        ) : (
          <div className="ns-kb-mount-list">
            {connectors.map((conn) => {
              const isOnboarding = onboardingId === conn.id;
              const isExpanded = expandedProfileId === conn.id;
              const bookMode =
                !bookKey
                  ? "inherit"
                  : conn.currentBookOverride === true
                    ? "enable"
                    : conn.currentBookOverride === false
                      ? "disable"
                      : "inherit";
              const draft = profileDrafts[conn.id] ?? "";

              return (
                <div key={conn.id} className="ns-kb-mount-card">
                  <div className="ns-kb-mount-top">
                    <div className="ns-kb-mount-info">
                      <div className="ns-ref-work-title">
                        {conn.kind === "local-data" ? (
                          <Database size={13} />
                        ) : conn.kind === "mcp-stdio" ? (
                          <Terminal size={13} />
                        ) : (
                          <Globe size={13} />
                        )}
                        <span>{conn.name}</span>
                        <span className="ns-badge">{kindLabel(conn)}</span>
                        <span className={`ns-badge ${conn.effectiveEnabled ? "is-success" : "is-muted"}`}>
                          {conn.effectiveEnabled ? "当前作品生效" : "当前作品未启用"}
                        </span>
                        <span className={`ns-badge ${conn.hasProfile ? "is-accent" : ""}`}>
                          {conn.hasProfile ? "已生成调用指南" : "待识别适配"}
                        </span>
                        {conn.hasAuthToken && <span className="ns-badge">已加密存 Token</span>}
                        {conn.discoveredTools && conn.discoveredTools.length > 0 && (
                          <span className="ns-badge">{conn.discoveredTools.length} 个只读工具</span>
                        )}
                      </div>

                      <code className="ns-ref-path">{connectorSummaryTarget(conn)}</code>

                      <div className="ns-ref-work-sub">
                        {conn.lastProbedAt
                          ? `最近探查：${new Date(conn.lastProbedAt).toLocaleString("zh-CN")}`
                          : "尚未执行识库探查"}
                        {conn.lastError ? ` · 错误：${conn.lastError}` : ""}
                      </div>
                    </div>

                    <div className="ns-kb-mount-actions">
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact"
                        disabled={isOnboarding}
                        onClick={() => void runOnboard(conn.id, conn.name)}
                        title="由助手自动探查结构或工具并生成《知识库调用指南》"
                      >
                        {isOnboarding ? (
                          <RefreshCw size={12} className="ns-spin" />
                        ) : (
                          <Sparkles size={12} />
                        )}
                        <span>
                          {isOnboarding
                            ? "识别中…"
                            : conn.hasProfile
                              ? "重新识别"
                              : "让助手识别适配"}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact"
                        onClick={() => void handleToggleProfileDrawer(conn)}
                        title="查看或微调《知识库调用指南》"
                      >
                        <FileText size={12} />
                        <span>调用指南</span>
                        {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>
                      <button
                        type="button"
                        className="ns-icon-btn"
                        title="移除此连接器"
                        onClick={() => void handleRemove(conn)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="ns-kb-mount-scopes">
                    <label className="ns-checkbox-label">
                      <input
                        type="checkbox"
                        checked={conn.enabledByDefault}
                        onChange={(e) => void handleToggleDefault(conn, e.target.checked)}
                      />
                      <span>全局默认启用</span>
                    </label>

                    {bookKey && activeBookTitle && (
                      <div className="ns-kb-book-scope">
                        <span className="ns-muted-text">《{activeBookTitle}》独立开关：</span>
                        <select
                          aria-label={`${conn.name} 本书启用策略`}
                          className="ns-select-compact"
                          value={bookMode}
                          onChange={(e) =>
                            void handleBookScopeChange(
                              conn,
                              e.target.value as "inherit" | "enable" | "disable"
                            )
                          }
                        >
                          <option value="inherit">
                            跟随全局（{conn.enabledByDefault ? "启用" : "停用"}）
                          </option>
                          <option value="enable">仅本书强制启用</option>
                          <option value="disable">仅本书停用</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {isExpanded && (
                    <div className="ns-kb-profile-drawer">
                      <div className="ns-kb-profile-head">
                        <span>《知识库调用指南》（注入对话上下文，建议 ≤ 1,200 字）</span>
                        <span className="ns-muted-text">{draft.length} 字</span>
                      </div>
                      <textarea
                        className="ns-kb-profile-textarea"
                        rows={8}
                        value={draft}
                        placeholder="点击「让助手识别适配」自动生成，也可在此手动微调补充库表与检索技巧…"
                        onChange={(e) =>
                          setProfileDrafts((prev) => ({ ...prev, [conn.id]: e.target.value }))
                        }
                      />
                      <div className="ns-kb-profile-actions">
                        <button
                          type="button"
                          className="ns-btn ns-btn-compact"
                          onClick={() => setExpandedProfileId(null)}
                        >
                          收起
                        </button>
                        <button
                          type="button"
                          className="ns-btn ns-btn-compact ns-btn-primary"
                          disabled={savingProfileId === conn.id}
                          onClick={() => void handleSaveProfile(conn)}
                        >
                          <Save size={12} />
                          <span>{savingProfileId === conn.id ? "保存中…" : "保存指南"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
