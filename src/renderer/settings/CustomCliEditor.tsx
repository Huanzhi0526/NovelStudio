import { useState } from "react";
import type { CliProtocol, CustomCliConfig } from "../../shared/types";

export interface CustomCliEditorProps {
  initial?: CustomCliConfig | null;
  onCancel: () => void;
  onSave: (config: CustomCliConfig) => Promise<boolean>;
}

function splitArgTokens(raw: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        cur += raw[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function formatArgTokens(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return "";
  return args
    .map((a) => (/\s/.test(a) ? `"${a.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : a))
    .join(" ");
}

function parseEnvLines(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1);
    if (k) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function CustomCliEditor({ initial, onCancel, onSave }: CustomCliEditorProps) {
  const [id, setId] = useState(initial?.id ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [protocol, setProtocol] = useState<CliProtocol>(initial?.protocol ?? "acp-stdio");
  const [argsText, setArgsText] = useState(formatArgTokens(initial?.args));
  const [expArgsText, setExpArgsText] = useState(formatArgTokens(initial?.expansionArgs));
  const [modelsText, setModelsText] = useState((initial?.customModels ?? []).join(", "));
  const [defaultModel, setDefaultModel] = useState(initial?.defaultModel ?? "");
  const [envText, setEnvText] = useState(
    initial?.envVars
      ? Object.entries(initial.envVars)
          .map(([k, v]) => `${k}=${v}`)
          .join("\n")
      : ""
  );
  const [description, setDescription] = useState(initial?.description ?? "");
  const [saving, setSaving] = useState(false);

  const handleSubmit = async () => {
    const cleanId = id.trim().toLowerCase();
    const cleanName = name.trim();
    const cleanCmd = command.trim();
    if (!cleanId || !cleanName || !cleanCmd) return;

    setSaving(true);
    const customModels = Array.from(
      new Set(
        modelsText
          .split(/[,，\r\n]/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
    const ok = await onSave({
      id: cleanId,
      name: cleanName,
      command: cleanCmd,
      protocol,
      args: splitArgTokens(argsText),
      ...(expArgsText.trim() ? { expansionArgs: splitArgTokens(expArgsText) } : {}),
      ...(parseEnvLines(envText) ? { envVars: parseEnvLines(envText) } : {}),
      customModels,
      ...(defaultModel.trim() ? { defaultModel: defaultModel.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {})
    });
    setSaving(false);
    if (ok) onCancel();
  };

  return (
    <div className="ns-settings-form-card" style={{ marginTop: 10 }}>
      <div className="ns-settings-form-head">
        <div>
          <h4>{initial ? `编辑自定义 CLI：${initial.name}` : "添加自定义外部 CLI"}</h4>
          <p>
            支持标准 ACP stdio 协议或非交互流式模板（headless-cli，参数支持 {"{{prompt}}"} /{" "}
            {"{{model}}"} 占位符，安全起见绝不经过 shell）。
          </p>
        </div>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">唯一 ID（小写字母/数字/-/_）</span>
          <input
            type="text"
            className="ns-input"
            disabled={Boolean(initial)}
            placeholder="例如：codebuddy 或 kiro"
            value={id}
            onChange={(e) => setId(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">显示名称</span>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：CodeBuddy CLI"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">可执行命令名或绝对路径</span>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：codebuddy 或 /usr/local/bin/kiro"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">接入协议</span>
          <select
            className="ns-input"
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as CliProtocol)}
          >
            <option value="acp-stdio">ACP stdio（推荐，支持双向工具与模型探测）</option>
            <option value="headless-cli">非交互命令行模板（headless-cli）</option>
          </select>
        </label>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">对话启动参数（空格分隔）</span>
          <input
            type="text"
            className="ns-input"
            placeholder={
              protocol === "acp-stdio"
                ? "例如：--acp"
                : "例如：-p {{prompt}} --model {{model}}"
            }
            value={argsText}
            onChange={(e) => setArgsText(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">扩写专用参数（可选，留空沿用上方参数）</span>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：-p {{prompt}} --model {{model}}"
            value={expArgsText}
            onChange={(e) => setExpArgsText(e.target.value)}
          />
        </label>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">自定义模型列表（逗号分隔）</span>
          <input
            type="text"
            className="ns-input"
            placeholder="例如：deepseek-v3, claude-sonnet-4"
            value={modelsText}
            onChange={(e) => setModelsText(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">默认模型 ID（可选）</span>
          <input
            type="text"
            className="ns-input"
            placeholder="留空则使用 CLI 默认"
            value={defaultModel}
            onChange={(e) => setDefaultModel(e.target.value)}
          />
        </label>
      </div>

      <div className="ns-field-row-2">
        <label className="ns-field">
          <span className="ns-field-label">附加环境变量（可选，每行 KEY=VALUE）</span>
          <textarea
            className="ns-exp-textarea"
            rows={2}
            placeholder="例如：CLI_PROFILE=novel"
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
          />
        </label>

        <label className="ns-field">
          <span className="ns-field-label">备注说明（可选）</span>
          <input
            type="text"
            className="ns-input"
            placeholder="简短描述该 CLI 用途"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>

      <div className="ns-settings-form-actions">
        <button type="button" className="ns-btn" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-primary"
          disabled={saving || !id.trim() || !name.trim() || !command.trim()}
          onClick={() => void handleSubmit()}
        >
          保存自定义 CLI
        </button>
      </div>
    </div>
  );
}
