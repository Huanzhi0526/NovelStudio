import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { BookContextInfo, CurvePoint, CurveSeries, WorkspaceMode } from "../../shared/types";
import { isBoardLinkActiveFile } from "./board-utils";
import { buildLinearCurvePath, buildSmoothCurvePath } from "./CurveInspectorBar";

export const CURVE_PAD_LEFT = 48;
export const CURVE_PAD_RIGHT = 40;
export const CURVE_PAD_TOP = 24;
export const CURVE_PAD_BOTTOM = 42;
export const CURVE_CHART_HEIGHT = 210;
export const CURVE_PLOT_HEIGHT = CURVE_CHART_HEIGHT - CURVE_PAD_TOP - CURVE_PAD_BOTTOM;
export const CURVE_POINT_STEP_X = 112;

export interface CurveSvgPlotProps {
  svgRef: RefObject<SVGSVGElement | null>;
  svgWidth: number;
  yTicks: ReadonlyArray<number>;
  series: ReadonlyArray<CurveSeries>;
  resolvedSeriesId: string;
  smooth: boolean;
  activeBook: BookContextInfo;
  mode: WorkspaceMode;
  activeRelPath: string | null;
  selectedPoint: { seriesId: string; pointId: string } | null;
  dragPreview: { seriesId: string; pointId: string; value: number } | null;
  hoveredInfo: { seriesName: string; point: CurvePoint; x: number; y: number } | null;
  valueToY: (val: number) => number;
  onInsertPoint: (series: CurveSeries, afterIdx: number) => void;
  onPointPointerDown: (e: ReactPointerEvent<SVGCircleElement>, seriesId: string, pt: CurvePoint) => void;
  onPointPointerMove: (e: ReactPointerEvent<SVGCircleElement>) => void;
  onPointPointerUp: (e: ReactPointerEvent<SVGCircleElement>, series: CurveSeries, pt: CurvePoint) => void;
  onHoverPoint: (info: { seriesName: string; point: CurvePoint; x: number; y: number } | null) => void;
}

export function CurveSvgPlot({
  svgRef,
  svgWidth,
  yTicks,
  series,
  resolvedSeriesId,
  smooth,
  activeBook,
  mode,
  activeRelPath,
  selectedPoint,
  dragPreview,
  hoveredInfo,
  valueToY,
  onInsertPoint,
  onPointPointerDown,
  onPointPointerMove,
  onPointPointerUp,
  onHoverPoint
}: CurveSvgPlotProps) {
  return (
    <div className="ns-curve-stage">
      <svg
        ref={svgRef}
        width={svgWidth}
        height={CURVE_CHART_HEIGHT}
        viewBox={`0 0 ${svgWidth} ${CURVE_CHART_HEIGHT}`}
        className="ns-curve-svg"
      >
        {yTicks.map((tick) => {
          const y = valueToY(tick);
          return (
            <g key={tick}>
              <line
                x1={CURVE_PAD_LEFT}
                x2={svgWidth - CURVE_PAD_RIGHT}
                y1={y}
                y2={y}
                className={tick === 0 ? "ns-curve-zero-line" : "ns-curve-grid-line"}
              />
              <text x={CURVE_PAD_LEFT - 8} y={y + 4} textAnchor="end" className="ns-curve-tick-text">
                {tick}
              </text>
            </g>
          );
        })}

        {series.map((s) => {
          if (!s.visible) return null;
          const sorted = [...s.points].sort((a, b) => a.order - b.order);
          const coords = sorted.map((pt, idx) => {
            const val =
              dragPreview && dragPreview.seriesId === s.id && dragPreview.pointId === pt.id
                ? dragPreview.value
                : pt.value;
            return { pt, val, x: CURVE_PAD_LEFT + idx * CURVE_POINT_STEP_X, y: valueToY(val) };
          });

          const pathD = smooth ? buildSmoothCurvePath(coords) : buildLinearCurvePath(coords);
          const isActiveSeries = s.id === resolvedSeriesId;

          return (
            <g key={s.id} opacity={isActiveSeries ? 1 : 0.78}>
              {pathD && (
                <path
                  d={pathD}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={isActiveSeries ? 2.6 : 2}
                  strokeLinecap="round"
                />
              )}

              {isActiveSeries &&
                coords.map((cur, idx) => {
                  if (idx >= coords.length - 1) return null;
                  const next = coords[idx + 1];
                  const midX = (cur.x + next.x) / 2;
                  const midY = (cur.y + next.y) / 2;
                  return (
                    <g
                      key={`ins-${cur.pt.id}`}
                      className="ns-curve-insert-btn"
                      onClick={() => onInsertPoint(s, idx)}
                    >
                      <circle cx={midX} cy={midY} r={8} />
                      <text x={midX} y={midY + 3.5} textAnchor="middle">
                        +
                      </text>
                    </g>
                  );
                })}

              {coords.map(({ pt, val, x, y }) => {
                const isSelected =
                  selectedPoint?.seriesId === s.id && selectedPoint?.pointId === pt.id;
                const isActiveFile = isBoardLinkActiveFile(
                  activeRelPath,
                  activeBook,
                  mode,
                  pt.linkedRelPath
                );
                return (
                  <g key={pt.id}>
                    {(isSelected || isActiveFile) && (
                      <circle
                        cx={x}
                        cy={y}
                        r={11}
                        fill="none"
                        stroke={s.color}
                        strokeOpacity={0.38}
                        strokeWidth={3}
                      />
                    )}
                    <circle
                      cx={x}
                      cy={y}
                      r={isSelected ? 6.5 : 5.5}
                      fill="var(--bg-surface)"
                      stroke={s.color}
                      strokeWidth={2.5}
                      className="ns-curve-dot"
                      onPointerDown={(e) => onPointPointerDown(e, s.id, pt)}
                      onPointerMove={onPointPointerMove}
                      onPointerUp={(e) => onPointPointerUp(e, s, pt)}
                      onMouseEnter={() =>
                        onHoverPoint({ seriesName: s.name, point: { ...pt, value: val }, x, y })
                      }
                      onMouseLeave={() => onHoverPoint(null)}
                    />
                    {isActiveSeries && (
                      <g className="ns-curve-x-label">
                        <text x={x} y={CURVE_CHART_HEIGHT - 18} textAnchor="middle">
                          {pt.label.length > 8 ? `${pt.label.slice(0, 7)}…` : pt.label}
                        </text>
                        {pt.linkedRelPath && (
                          <text x={x} y={CURVE_CHART_HEIGHT - 6} textAnchor="middle" className="ns-curve-link-hint">
                            📄 联动
                          </text>
                        )}
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>

      {hoveredInfo && (
        <div
          className="ns-curve-tooltip"
          style={{
            left: Math.min(svgWidth - 190, Math.max(8, hoveredInfo.x + 10)),
            top: Math.max(6, hoveredInfo.y - 54)
          }}
        >
          <div className="ns-curve-tooltip-title">
            {hoveredInfo.seriesName} · {hoveredInfo.point.label} (<strong>{hoveredInfo.point.value}</strong>)
          </div>
          {hoveredInfo.point.note && (
            <div className="ns-curve-tooltip-note">{hoveredInfo.point.note}</div>
          )}
          {hoveredInfo.point.linkedRelPath && (
            <div className="ns-curve-tooltip-file">单击打开：{hoveredInfo.point.linkedRelPath}</div>
          )}
        </div>
      )}
    </div>
  );
}
