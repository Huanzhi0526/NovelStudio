import { FileText, GitBranch, Warning } from "@phosphor-icons/react";
import type { BookCardOrigin } from "../../shared/types";
import { PathToken } from "../components/ui";
import {
  formatSparklineSvgPoints,
  getFileDisplayName,
  projectSparklinePoints
} from "./sticky-card-helpers";

export interface StickyStoryCardFooterProps {
  origin: BookCardOrigin;
  isBrokenLink?: boolean;
  onOpenFile: (relPath: string) => void;
  onBrokenLinkClick: (e: React.MouseEvent) => void;
  onFocusBoardTarget: (pageId: string, nodeIds: string[]) => void;
}

export function StickyStoryCardFooter({
  origin,
  isBrokenLink,
  onOpenFile,
  onBrokenLinkClick,
  onFocusBoardTarget
}: StickyStoryCardFooterProps) {
  const isDocOrigin = origin.kind === "doc-excerpt" || origin.kind === "doc-whole";
  const isStoryExport = origin.kind === "storyline-export";
  if (!isDocOrigin && !isStoryExport) return null;

  const sparkPoints = isStoryExport ? projectSparklinePoints(origin.sparklinePoints ?? []) : [];

  return (
    <div className="ns-sticky-card-footer nodrag">
      {isDocOrigin && (
        <button
          type="button"
          className={`ns-sticky-origin-link ${isBrokenLink ? "is-broken" : ""}`}
          title={
            isBrokenLink ? `原文档不存在：${origin.relPath}` : `打开来源文档：${origin.relPath}`
          }
          onClick={(e) => {
            e.stopPropagation();
            if (isBrokenLink) {
              onBrokenLinkClick(e);
            } else {
              onOpenFile(origin.relPath);
            }
          }}
        >
          {isBrokenLink ? (
            <Warning size={11} className="ns-sticky-origin-icon" />
          ) : (
            <FileText size={11} className="ns-sticky-origin-icon" />
          )}
          <PathToken className="ns-sticky-origin-token">
            {isBrokenLink ? "断链 · 点击重绑" : getFileDisplayName(origin.relPath)}
          </PathToken>
        </button>
      )}

      {isStoryExport && (
        <div className="ns-sticky-export-footer">
          {sparkPoints.length > 0 && (
            <svg
              className="ns-sticky-sparkline-svg"
              viewBox="0 0 188 36"
              preserveAspectRatio="none"
              aria-label="导出折线微缩走势"
            >
              <line x1="6" y1="18" x2="182" y2="18" className="ns-sparkline-baseline" />
              {sparkPoints.length > 1 && (
                <polyline
                  fill="none"
                  className="ns-sticky-sparkline-line"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={formatSparklineSvgPoints(sparkPoints)}
                />
              )}
              {sparkPoints.map((pt, idx) => (
                <circle
                  key={idx}
                  cx={pt.x}
                  cy={pt.y}
                  r="2.4"
                  className="ns-sticky-sparkline-dot"
                />
              ))}
            </svg>
          )}
          <button
            type="button"
            className="ns-sticky-export-badge"
            title={`跳转到画布「${origin.pageName}」并高亮 ${origin.nodeIds.length} 个源节点`}
            onClick={(e) => {
              e.stopPropagation();
              onFocusBoardTarget(origin.pageId, origin.nodeIds);
            }}
          >
            <GitBranch size={11} />
            <span className="ns-ellipsis">源自 {origin.nodeIds.length} 个节点 ↗</span>
          </button>
        </div>
      )}
    </div>
  );
}
