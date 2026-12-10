import { ShieldWarning } from "@phosphor-icons/react";
import type { AssistantPermissionPrompt } from "../../shared/types";

export interface PermissionPromptCardProps {
  prompt: AssistantPermissionPrompt;
  onRespond: (id: string, optionId: string, rememberForSession?: boolean) => void;
}

export function PermissionPromptCard({ prompt, onRespond }: PermissionPromptCardProps) {
  const allowOnceOption = prompt.options.find((o) => o.kind === "allow_once");
  const rejectOption =
    prompt.options.find((o) => o.kind === "reject_once") ??
    prompt.options.find((o) => o.kind.startsWith("reject"));
  const canRemember = Boolean(prompt.canRememberForSession && allowOnceOption);

  return (
    <div className="ns-asst-perm-card" role="alertdialog" aria-label="Agent 权限确认">
      <div className="ns-asst-perm-header">
        <ShieldWarning size={14} style={{ color: "var(--color-warning)" }} />
        <span>工具权限请求：{prompt.title}</span>
      </div>
      {prompt.targetPath && <div className="ns-asst-perm-path">目标路径：{prompt.targetPath}</div>}
      {prompt.inputPreview && <pre className="ns-asst-perm-preview">{prompt.inputPreview}</pre>}
      <div className="ns-asst-perm-actions">
        {allowOnceOption && (
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={() => onRespond(prompt.id, allowOnceOption.optionId, false)}
          >
            允许一次
          </button>
        )}
        {canRemember && allowOnceOption && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => onRespond(prompt.id, allowOnceOption.optionId, true)}
          >
            本会话始终允许
          </button>
        )}
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => onRespond(prompt.id, rejectOption?.optionId ?? "", false)}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}
