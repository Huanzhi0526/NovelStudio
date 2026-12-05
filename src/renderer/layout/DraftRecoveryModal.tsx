import { useEffect, useState } from "react";
import { ClockCounterClockwise, ArrowCounterClockwise, Trash } from "@phosphor-icons/react";
import { formatRelativeTime } from "../../shared/diff";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ModalShell } from "./ModalShell";

export function DraftRecoveryModal() {
  const recoverableDrafts = useWorkspaceStore((s) => s.recoverableDrafts);
  const restoreAllRecoverableDrafts = useWorkspaceStore((s) => s.restoreAllRecoverableDrafts);
  const discardAllRecoverableDrafts = useWorkspaceStore((s) => s.discardAllRecoverableDrafts);
  const [busy, setBusy] = useState<"restore" | "discard" | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(false);
  }, [recoverableDrafts]);

  if (recoverableDrafts.length === 0 || dismissed) return null;

  const handleRestore = async () => {
    if (busy) return;
    setBusy("restore");
    try {
      await restoreAllRecoverableDrafts();
    } finally {
      setBusy(null);
    }
  };

  const handleDiscard = async () => {
    if (busy) return;
    setBusy("discard");
    try {
      await discardAllRecoverableDrafts();
    } finally {
      setBusy(null);
    }
  };

  return (
    <ModalShell
      open={recoverableDrafts.length > 0 && !dismissed}
      onClose={() => {
        if (!busy) setDismissed(true);
      }}
      title="检测到上次未保存草稿"
      subtitle="上次退出或异常中断时，系统为您保留了以下尚未写入原稿文件的草稿"
      size="md"
      icon={<ClockCounterClockwise size={16} style={{ color: "var(--color-warning)" }} />}
      footer={
        <div className="ns-unsaved-footer">
          <button
            type="button"
            className="ns-btn ns-btn-danger"
            disabled={busy !== null}
            onClick={() => void handleDiscard()}
          >
            <Trash size={13} />
            <span>{busy === "discard" ? "清理中…" : "全部丢弃"}</span>
          </button>
          <button
            type="button"
            data-autofocus="true"
            className="ns-btn ns-btn-primary"
            disabled={busy !== null}
            onClick={() => void handleRestore()}
          >
            <ArrowCounterClockwise size={13} />
            <span>
              {busy === "restore" ? "正在恢复…" : "恢复全部草稿"}
            </span>
          </button>
        </div>
      }
    >
      <div className="ns-unsaved-body">
        <ul className="ns-unsaved-file-list" aria-label="可恢复草稿列表">
          {recoverableDrafts.map((draft) => {
            const fileName = draft.relPath.split("/").pop() ?? draft.relPath;
            const timeLabel = new Date(draft.updatedAt).toLocaleString("zh-CN", {
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false
            });
            return (
              <li key={draft.relPath} className="ns-unsaved-file-item">
                <ClockCounterClockwise size={14} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
                <div className="ns-unsaved-file-meta">
                  <span className="ns-unsaved-file-name">
                    {fileName} · {draft.content.length.toLocaleString("zh-CN")} 字符
                  </span>
                  <span className="ns-unsaved-file-path">
                    {draft.relPath} · 暂存于 {timeLabel}（{formatRelativeTime(draft.updatedAt)}）
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </ModalShell>
  );
}
