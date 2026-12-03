import { Database, FolderOpen, Sparkle } from "@phosphor-icons/react";
import type { KbConnectorKind } from "../../shared/types";
import { DropZoneBox, FlatSelect, SwitchToggle } from "../components/ui";

export interface LocalDataConnectorFormProps {
  name: string;
  path: string;
  defaultEnabled: boolean;
  submitting: boolean;
  onNameChange: (val: string) => void;
  onPathChange: (val: string) => void;
  onDefaultEnabledChange: (val: boolean) => void;
  onPickLocal: (mode: "directory" | "sqlite-file") => void;
  onMissingDropPaths?: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}

const SVC_KIND_OPTIONS = [
  { value: "mcp-http", label: "MCP HTTP（远程或本机服务）" },
  { value: "mcp-stdio", label: "MCP stdio（本机只读子进程）" },
  { value: "http-api", label: "只读 HTTP 接口（GET / POST）" }
] as const;

const HTTP_METHOD_OPTIONS = [
  { value: "POST", label: "POST (JSON)" },
  { value: "GET", label: "GET (Query)" }
] as const;

export function LocalDataConnectorForm({
  name,
  path,
  defaultEnabled,
  submitting,
  onNameChange,
  onPathChange,
  onDefaultEnabledChange,
  onPickLocal,
  onMissingDropPaths,
  onCancel,
  onSubmit
}: LocalDataConnectorFormProps) {
  return (
    <div className="ns-settings-form-card">
      <div className="ns-settings-form-head">
        <div>
          <h4>挂载本地目录或 SQLite 数据库</h4>
          <p>纯只读访问，支持直接拖入文件夹或 .sqlite / .db 文件。</p>
        </div>
      </div>

      <div className="ns-field">
        <label className="ns-field-label">连接器名称（可选）</label>
        <input
          type="text"
          className="ns-input"
          placeholder="例如：个人拆书 SQLite 库 / 设定资料仓"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
        />
      </div>

      <div className="ns-field">
        <label className="ns-field-label">本地路径</label>
        <DropZoneBox
          className="ns-kb-local-dropzone"
          onDropPaths={(paths) => {
            if (paths[0]) onPathChange(paths[0]);
          }}
          onMissingPaths={onMissingDropPaths}
          ariaLabel="拖入本地文件夹或 SQLite 数据库文件"
        >
          <div className="ns-field-input-row">
            <input
              type="text"
              className="ns-input"
              placeholder="拖入或选择文件夹、.sqlite / .db 文件路径"
              value={path}
              onChange={(e) => onPathChange(e.target.value)}
            />
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => onPickLocal("directory")}
            >
              <FolderOpen size={13} />
              <span>选目录</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => onPickLocal("sqlite-file")}
            >
              <Database size={13} />
              <span>选数据库</span>
            </button>
          </div>
          <span className="ns-kb-local-drop-hint">可直接将文件夹或 .sqlite / .db 文件拖入此框</span>
        </DropZoneBox>
      </div>

      <SwitchToggle
        size="sm"
        checked={defaultEnabled}
        onChange={onDefaultEnabledChange}
        label="新书默认自动挂载（可选）"
      />

      <div className="ns-settings-form-actions">
        <button type="button" className="ns-btn ns-btn-compact" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          disabled={submitting}
          onClick={onSubmit}
        >
          <Sparkle size={13} />
          <span>{submitting ? "添加中…" : "添加并识别适配"}</span>
        </button>
      </div>
    </div>
  );
}

export interface ExternalServiceConnectorFormProps {
  svcKind: Exclude<KbConnectorKind, "local-data">;
  name: string;
  endpointUrl: string;
  authHeaderName: string;
  authToken: string;
  method: "GET" | "POST";
  queryParam: string;
  bodyTemplate: string;
  command: string;
  args: string;
  cwd: string;
  defaultEnabled: boolean;
  submitting: boolean;
  onKindChange: (kind: Exclude<KbConnectorKind, "local-data">) => void;
  onNameChange: (val: string) => void;
  onEndpointUrlChange: (val: string) => void;
  onAuthHeaderNameChange: (val: string) => void;
  onAuthTokenChange: (val: string) => void;
  onMethodChange: (val: "GET" | "POST") => void;
  onQueryParamChange: (val: string) => void;
  onBodyTemplateChange: (val: string) => void;
  onCommandChange: (val: string) => void;
  onArgsChange: (val: string) => void;
  onCwdChange: (val: string) => void;
  onDefaultEnabledChange: (val: boolean) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

export function ExternalServiceConnectorForm({
  svcKind,
  name,
  endpointUrl,
  authHeaderName,
  authToken,
  method,
  queryParam,
  bodyTemplate,
  command,
  args,
  cwd,
  defaultEnabled,
  submitting,
  onKindChange,
  onNameChange,
  onEndpointUrlChange,
  onAuthHeaderNameChange,
  onAuthTokenChange,
  onMethodChange,
  onQueryParamChange,
  onBodyTemplateChange,
  onCommandChange,
  onArgsChange,
  onCwdChange,
  onDefaultEnabledChange,
  onCancel,
  onSubmit
}: ExternalServiceConnectorFormProps) {
  return (
    <div className="ns-settings-form-card">
      <div className="ns-settings-form-head">
        <div>
          <h4>连接外部 MCP Server 或 HTTP 检索接口</h4>
          <p>只读调用现有检索服务，访问令牌将加密保存于本机钥匙串。</p>
        </div>
      </div>

      <div className="ns-field-row-2">
        <div className="ns-field">
          <label className="ns-field-label">接入协议</label>
          <FlatSelect
            ariaLabel="接入协议"
            value={svcKind}
            options={SVC_KIND_OPTIONS}
            onChange={(val) => onKindChange(val as Exclude<KbConnectorKind, "local-data">)}
          />
        </div>
        <div className="ns-field">
          <label className="ns-field-label">连接器名称（可选）</label>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：思源笔记知识库 / 本地向量检索"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
          />
        </div>
      </div>

      {svcKind === "mcp-stdio" ? (
        <>
          <div className="ns-field-row-2">
            <div className="ns-field">
              <label className="ns-field-label">启动命令</label>
              <input
                type="text"
                className="ns-input"
                placeholder="例如：node 或 uvx"
                value={command}
                onChange={(e) => onCommandChange(e.target.value)}
              />
            </div>
            <div className="ns-field">
              <label className="ns-field-label">命令参数（空格分隔）</label>
              <input
                type="text"
                className="ns-input"
                placeholder="例如：/path/to/kb-mcp-server.js --readonly"
                value={args}
                onChange={(e) => onArgsChange(e.target.value)}
              />
            </div>
          </div>
          <div className="ns-field">
            <label className="ns-field-label">工作目录（可选）</label>
            <input
              type="text"
              className="ns-input"
              placeholder="留空则使用系统主目录"
              value={cwd}
              onChange={(e) => onCwdChange(e.target.value)}
            />
          </div>
        </>
      ) : (
        <>
          <div className="ns-field">
            <label className="ns-field-label">
              服务地址（远程须 https://，本机支持 http://127.0.0.1）
            </label>
            <input
              type="text"
              className="ns-input"
              placeholder="例如：http://127.0.0.1:3001/mcp 或 https://kb.example.com/search"
              value={endpointUrl}
              onChange={(e) => onEndpointUrlChange(e.target.value)}
            />
          </div>

          {svcKind === "http-api" && (
            <div className="ns-field-row-2">
              <div className="ns-field">
                <label className="ns-field-label">请求方式</label>
                <FlatSelect
                  ariaLabel="请求方式"
                  value={method}
                  options={HTTP_METHOD_OPTIONS}
                  onChange={(val) => onMethodChange(val as "GET" | "POST")}
                />
              </div>
              <div className="ns-field">
                <label className="ns-field-label">检索参数名</label>
                <input
                  type="text"
                  className="ns-input"
                  placeholder="query"
                  value={queryParam}
                  onChange={(e) => onQueryParamChange(e.target.value)}
                />
              </div>
            </div>
          )}

          {svcKind === "http-api" && method === "POST" && (
            <div className="ns-field">
              <label className="ns-field-label">POST 请求体模板（支持 {`{{query}}`} 占位符）</label>
              <input
                type="text"
                className="ns-input"
                value={bodyTemplate}
                onChange={(e) => onBodyTemplateChange(e.target.value)}
              />
            </div>
          )}

          <div className="ns-field-row-2">
            <div className="ns-field">
              <label className="ns-field-label">鉴权请求头（可选）</label>
              <input
                type="text"
                className="ns-input"
                placeholder="Authorization"
                value={authHeaderName}
                onChange={(e) => onAuthHeaderNameChange(e.target.value)}
              />
            </div>
            <div className="ns-field">
              <label className="ns-field-label">访问令牌（可选，加密保存）</label>
              <input
                type="password"
                className="ns-input"
                placeholder="留空表示无需鉴权"
                value={authToken}
                onChange={(e) => onAuthTokenChange(e.target.value)}
              />
            </div>
          </div>
        </>
      )}

      <SwitchToggle
        size="sm"
        checked={defaultEnabled}
        onChange={onDefaultEnabledChange}
        label="新书默认自动挂载（可选）"
      />

      <div className="ns-settings-form-actions">
        <button type="button" className="ns-btn ns-btn-compact" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          disabled={submitting}
          onClick={onSubmit}
        >
          <Sparkle size={13} />
          <span>{submitting ? "连接中…" : "连接并识别适配"}</span>
        </button>
      </div>
    </div>
  );
}
