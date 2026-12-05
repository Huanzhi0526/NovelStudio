import { PencilSimpleLine, ShieldWarning } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { AssistantManuscriptPermissionScope } from "../../shared/types";
import { MinimalCheck } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";

export interface ManuscriptPermissionModalProps {
  open: boolean;
  bookTitle: string;
  onClose: () => void;
  onConfirm: (scope: AssistantManuscriptPermissionScope) => Promise<void>;
}

export function ManuscriptPermissionModal({
  open,
  bookTitle,
  onClose,
  onConfirm
}: ManuscriptPermissionModalProps) {
  const [rememberForBook, setRememberForBook] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setRememberForBook(false);
      setSubmitting(false);
    }
  }, [open]);

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(rememberForBook ? "book" : "session");
    } finally {
      setSubmitting(false);
    }
  };

  const displayTitle = bookTitle || "当前作品";

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="开启创作助手编辑正文权限"
      subtitle={`授权作品：《${displayTitle}》`}
      icon={<PencilSimpleLine size={16} weight="duotone" style={{ color: "var(--color-warning)" }} />}
      size="sm"
      footer={
        <>
          <button
            type="button"
            className="ns-btn"
            data-autofocus="true"
            disabled={submitting}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-warning"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            <PencilSimpleLine size={14} aria-hidden="true" />
            <span>{submitting ? "正在开启…" : "确认开启编辑正文"}</span>
          </button>
        </>
      }
    >
      <div className="ns-perm-modal-body">
        <div className="ns-perm-alert">
          <ShieldWarning size={16} weight="duotone" aria-hidden="true" />
          <span>开启后，创作助手可直接改写或新建正文目录章节，并始终受以下 3 条安全护栏约束：</span>
        </div>

        <ol className="ns-perm-guard-list">
          <li>
            仅允许经受控工具局部润色、修补或新建 <code>正文/</code> 章节，
            <strong>严禁删除章节文件</strong>；
          </li>
          <li>
            每次改写已有章节前自动在「历史快照（时光机）」记录 <code>AI 改稿前备份</code>{" "}
            并生成对话内一键撤回 Diff 卡片；
          </li>
          <li>发送消息前会自动保存未落盘的章节修改避免冲突；</li>
        </ol>

        <div className="ns-perm-scope-box">
          <div className="ns-perm-scope-default">
            默认仅本次会话生效（新建会话或重启自动回到正文只读）
          </div>
          <MinimalCheck
            checked={rememberForBook}
            disabled={submitting}
            onChange={setRememberForBook}
            label={`为《${displayTitle}》长期记住开启状态`}
          />
        </div>
      </div>
    </ModalShell>
  );
}
