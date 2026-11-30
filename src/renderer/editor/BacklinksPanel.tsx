import { ChevronDown, ChevronRight, FileText, Link2 } from "lucide-react";
import type { BacklinkHit } from "../../shared/types";

export interface BacklinksPanelProps {
  open: boolean;
  backlinks: ReadonlyArray<BacklinkHit>;
  onToggle: () => void;
  onOpenNote: (relPath: string, splitRight: boolean) => void;
}

export function BacklinksPanel({
  open,
  backlinks,
  onToggle,
  onOpenNote
}: BacklinksPanelProps) {
  return (
    <section className="ns-backlinks-panel" aria-label="反向链接面板">
      <button type="button" className="ns-backlinks-header" onClick={onToggle}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Link2 size={13} />
        <span>反向链接</span>
        <span className="ns-count-badge">{backlinks.length}</span>
      </button>

      {open && (
        <div className="ns-backlinks-body">
          {backlinks.length === 0 ? (
            <div className="ns-backlinks-empty">当前笔记暂无其他文档通过 [[双链]] 引用。</div>
          ) : (
            <div className="ns-backlinks-list">
              {backlinks.map((hit, idx) => (
                <button
                  key={`${hit.sourceRelPath}:${hit.lineNumber}:${idx}`}
                  type="button"
                  className="ns-backlink-item"
                  onClick={(e) => onOpenNote(hit.sourceRelPath, e.ctrlKey || e.metaKey)}
                  title={`${hit.sourceRelPath} 第 ${hit.lineNumber} 行（Ctrl/Cmd+点击分屏打开）`}
                >
                  <div className="ns-backlink-item-top">
                    <FileText size={12} />
                    <span className="ns-backlink-title">{hit.sourceTitle}</span>
                    <span className="ns-backlink-line">L{hit.lineNumber}</span>
                  </div>
                  <div className="ns-backlink-snippet">{hit.snippet}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
