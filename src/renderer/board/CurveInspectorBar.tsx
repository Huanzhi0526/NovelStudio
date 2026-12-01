import { Eye, EyeOff, FileText, Plus, Spline, Trash2, X } from "lucide-react";
import type { CurvePoint, CurveSeries } from "../../shared/types";
import { isBrokenBoardLink, type BookMdChoice } from "./board-utils";
import { CommitInput } from "./CommitInput";

export interface CurveToolbarProps {
  series: ReadonlyArray<CurveSeries>;
  resolvedSeriesId: string;
  smooth: boolean;
  yMin: number;
  yMax: number;
  onSelectSeries: (id: string) => void;
  onToggleVisible: (series: CurveSeries) => void;
  onDeleteSeries: (id: string) => void;
  onAddSeries: () => void;
  onAppendPoint: () => void;
  onToggleSmooth: () => void;
  onRangeChange: (yMin: number, yMax: number) => void;
}

export function CurveToolbar({
  series,
  resolvedSeriesId,
  smooth,
  yMin,
  yMax,
  onSelectSeries,
  onToggleVisible,
  onDeleteSeries,
  onAddSeries,
  onAppendPoint,
  onToggleSmooth,
  onRangeChange
}: CurveToolbarProps) {
  return (
    <div className="ns-board-toolbar">
      <div className="ns-series-pills">
        {series.map((s) => (
          <div
            key={s.id}
            className={`ns-series-pill ${resolvedSeriesId === s.id ? "is-active" : ""}`}
            style={{ borderColor: s.color }}
          >
            <button
              type="button"
              className="ns-series-select-btn"
              onClick={() => onSelectSeries(s.id)}
            >
              <span className="ns-lane-dot" style={{ backgroundColor: s.color }} />
              <span>{s.name}</span>
            </button>
            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn"
              title={s.visible ? "隐藏该曲线" : "显示该曲线"}
              onClick={() => onToggleVisible(s)}
            >
              {s.visible ? <Eye size={11} /> : <EyeOff size={11} />}
            </button>
            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn"
              title="删除该曲线"
              onClick={() => onDeleteSeries(s.id)}
            >
              <X size={11} />
            </button>
          </div>
        ))}
      </div>

      {series.length < 4 && (
        <button type="button" className="ns-btn ns-btn-compact" onClick={onAddSeries}>
          <Plus size={12} />
          <span>新增曲线</span>
        </button>
      )}

      <button type="button" className="ns-btn ns-btn-compact ns-btn-primary" onClick={onAppendPoint}>
        <Plus size={12} />
        <span>添加剧情点</span>
      </button>

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${smooth ? "is-active" : ""}`}
        onClick={onToggleSmooth}
      >
        <Spline size={12} />
        <span>{smooth ? "平滑曲线" : "直线折线"}</span>
      </button>

      <div className="ns-flex-spacer" />

      <div className="ns-range-inputs">
        <span>纵轴</span>
        <input
          type="number"
          className="ns-input-num"
          value={yMin}
          onChange={(e) => onRangeChange(Number(e.target.value), yMax)}
          aria-label="纵轴最小值"
        />
        <span>~</span>
        <input
          type="number"
          className="ns-input-num"
          value={yMax}
          onChange={(e) => onRangeChange(yMin, Number(e.target.value))}
          aria-label="纵轴最大值"
        />
      </div>
    </div>
  );
}

export function buildSmoothCurvePath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
  let d = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x} ${p2.y}`;
  }
  return d;
}

export function buildLinearCurvePath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  return coords.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x} ${pt.y}`).join(" ");
}

export interface CurvePointInspectorProps {
  series: CurveSeries;
  point: CurvePoint;
  mdChoices: ReadonlyArray<BookMdChoice>;
  onUpdatePoint: (seriesId: string, point: CurvePoint) => void;
  onDeletePoint: (seriesId: string, pointId: string) => void;
  onOpenFile: (bookRelPath: string) => void;
}

export function CurvePointInspector({
  series,
  point,
  mdChoices,
  onUpdatePoint,
  onDeletePoint,
  onOpenFile
}: CurvePointInspectorProps) {
  return (
    <div className="ns-inspector-bar">
      <div className="ns-inspector-field">
        <label>节点名</label>
        <CommitInput
          key={`${point.id}-label`}
          value={point.label}
          required
          onCommit={(v) => onUpdatePoint(series.id, { ...point, label: v })}
        />
      </div>

      <div className="ns-inspector-field">
        <label>数值</label>
        <input
          type="number"
          step="0.5"
          className="ns-input-num"
          value={point.value}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) {
              onUpdatePoint(series.id, { ...point, value: v });
            }
          }}
        />
      </div>

      <div className="ns-inspector-field is-wide">
        <label>备注</label>
        <CommitInput
          key={`${point.id}-note`}
          placeholder="剧情节奏简注…"
          value={point.note ?? ""}
          onCommit={(v) =>
            onUpdatePoint(series.id, { ...point, note: v.trim() || undefined })
          }
        />
      </div>

      <div className="ns-inspector-field is-wide">
        <label>绑定 .md</label>
        <select
          className="ns-select-compact"
          value={point.linkedRelPath ?? ""}
          onChange={(e) =>
            onUpdatePoint(series.id, { ...point, linkedRelPath: e.target.value || undefined })
          }
        >
          <option value="">（不绑定文件）</option>
          {point.linkedRelPath && isBrokenBoardLink(point.linkedRelPath, mdChoices) && (
            <option value={point.linkedRelPath}>[链接已失效] {point.linkedRelPath}</option>
          )}
          {mdChoices.map((ch) => (
            <option key={ch.bookRelPath} value={ch.bookRelPath}>
              {ch.label}
            </option>
          ))}
        </select>
      </div>

      {point.linkedRelPath && (
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => onOpenFile(point.linkedRelPath!)}
        >
          <FileText size={12} />
          <span>打开</span>
        </button>
      )}

      <button
        type="button"
        className="ns-icon-btn is-danger"
        title="删除该剧情点"
        onClick={() => onDeletePoint(series.id, point.id)}
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}
