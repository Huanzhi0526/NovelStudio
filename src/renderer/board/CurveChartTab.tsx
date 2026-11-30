import {
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from "react";
import type {
  BookContextInfo,
  BookVisualBoard,
  CurvePoint,
  CurveSeries,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import {
  BOARD_PALETTE_COLORS,
  collectBookMdChoices,
  createBoardItemId,
  openBoardLinkedFile
} from "./board-utils";
import { CurvePointInspector, CurveToolbar } from "./CurveInspectorBar";
import {
  CURVE_CHART_HEIGHT,
  CURVE_PAD_LEFT,
  CURVE_PAD_RIGHT,
  CURVE_PAD_TOP,
  CURVE_PLOT_HEIGHT,
  CURVE_POINT_STEP_X,
  CurveSvgPlot
} from "./CurveSvgPlot";

export interface CurveChartTabProps {
  board: BookVisualBoard;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  activeRelPath: string | null;
  isPopout?: boolean;
}

export function CurveChartTab({
  board,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false
}: CurveChartTabProps) {
  const patchBoard = useBoardStore((s) => s.patchBoard);

  const [smooth, setSmooth] = useState(true);
  const [activeSeriesId, setActiveSeriesId] = useState<string>(
    board.curveChart.series[0]?.id ?? ""
  );
  const [selectedPoint, setSelectedPoint] = useState<{ seriesId: string; pointId: string } | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    seriesId: string;
    pointId: string;
    value: number;
  } | null>(null);
  const [hoveredInfo, setHoveredInfo] = useState<{
    seriesName: string;
    point: CurvePoint;
    x: number;
    y: number;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragMetaRef = useRef<{
    seriesId: string;
    pointId: string;
    startClientY: number;
    moved: boolean;
    latestValue: number;
  } | null>(null);

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const { yMin, yMax, series } = board.curveChart;
  const resolvedSeriesId = series.some((s) => s.id === activeSeriesId)
    ? activeSeriesId
    : (series[0]?.id ?? "");

  const maxPoints = useMemo(() => {
    let max = 4;
    for (const s of series) {
      if (s.points.length > max) max = s.points.length;
    }
    return max;
  }, [series]);

  const svgWidth = Math.max(
    560,
    CURVE_PAD_LEFT + CURVE_PAD_RIGHT + Math.max(1, maxPoints - 1) * CURVE_POINT_STEP_X + 40
  );

  const valueToY = (val: number): number => {
    const span = Math.max(0.0001, yMax - yMin);
    const clamped = Math.min(1, Math.max(0, (val - yMin) / span));
    return CURVE_PAD_TOP + (1 - clamped) * CURVE_PLOT_HEIGHT;
  };

  const clientYToValue = (clientY: number): number => {
    const svg = svgRef.current;
    if (!svg) return yMin;
    const rect = svg.getBoundingClientRect();
    const scaleY = rect.height > 0 ? CURVE_CHART_HEIGHT / rect.height : 1;
    const localY = (clientY - rect.top) * scaleY;
    const ratio = 1 - (localY - CURVE_PAD_TOP) / CURVE_PLOT_HEIGHT;
    const rawVal = yMin + Math.min(1, Math.max(0, ratio)) * (yMax - yMin);
    return Math.round(rawVal * 10) / 10;
  };

  const yTicks = useMemo(() => {
    const ticks: number[] = [];
    for (let i = 0; i <= 5; i++) {
      ticks.push(Math.round((yMin + ((yMax - yMin) * i) / 5) * 10) / 10);
    }
    return ticks;
  }, [yMin, yMax]);

  const handleAddSeries = () => {
    if (series.length >= 4) return;
    const idx = series.length;
    const color = BOARD_PALETTE_COLORS[idx % BOARD_PALETTE_COLORS.length].color;
    const mid = Math.round(((yMin + yMax) / 2) * 10) / 10;
    const newSeries: CurveSeries = {
      id: createBoardItemId("series"),
      name: idx === 0 ? "主线张力" : `剧情线 ${idx + 1}`,
      color,
      visible: true,
      points: [
        { id: createBoardItemId("pt"), order: 0, label: "开篇", value: mid },
        { id: createBoardItemId("pt"), order: 1, label: "转折", value: Math.min(yMax, mid + 2) }
      ]
    };
    setActiveSeriesId(newSeries.id);
    void patchBoard([{ op: "upsertSeries", series: newSeries }], (prev) => ({
      ...prev,
      curveChart: { ...prev.curveChart, series: [...prev.curveChart.series, newSeries] }
    }));
  };

  const handleToggleSeriesVisible = (target: CurveSeries) => {
    const updated: CurveSeries = { ...target, visible: !target.visible };
    void patchBoard([{ op: "upsertSeries", series: updated }], (prev) => ({
      ...prev,
      curveChart: {
        ...prev.curveChart,
        series: prev.curveChart.series.map((s) => (s.id === target.id ? updated : s))
      }
    }));
  };

  const handleDeleteSeries = (seriesId: string) => {
    if (selectedPoint?.seriesId === seriesId) setSelectedPoint(null);
    void patchBoard([{ op: "deleteSeries", id: seriesId }], (prev) => ({
      ...prev,
      curveChart: {
        ...prev.curveChart,
        series: prev.curveChart.series.filter((s) => s.id !== seriesId)
      }
    }));
  };

  const handleRangeChange = (nextMin: number, nextMax: number) => {
    if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax) || nextMin >= nextMax) return;
    void patchBoard([{ op: "setCurveRange", yMin: nextMin, yMax: nextMax }], (prev) => ({
      ...prev,
      curveChart: { ...prev.curveChart, yMin: nextMin, yMax: nextMax }
    }));
  };

  const handleInsertPoint = (targetSeries: CurveSeries, insertAfterIdx: number) => {
    const sorted = [...targetSeries.points].sort((a, b) => a.order - b.order);
    const prevPt = sorted[insertAfterIdx];
    const nextPt = sorted[insertAfterIdx + 1];
    const interpVal =
      prevPt && nextPt
        ? Math.round(((prevPt.value + nextPt.value) / 2) * 10) / 10
        : (prevPt?.value ?? Math.round(((yMin + yMax) / 2) * 10) / 10);

    const newPt: CurvePoint = {
      id: createBoardItemId("pt"),
      order: 0,
      label: `节点 ${sorted.length + 1}`,
      value: interpVal
    };
    const nextPoints = [
      ...sorted.slice(0, insertAfterIdx + 1),
      newPt,
      ...sorted.slice(insertAfterIdx + 1)
    ].map((pt, idx) => ({ ...pt, order: idx }));

    const updatedSeries: CurveSeries = { ...targetSeries, points: nextPoints };
    setSelectedPoint({ seriesId: targetSeries.id, pointId: newPt.id });
    void patchBoard([{ op: "upsertSeries", series: updatedSeries }], (prev) => ({
      ...prev,
      curveChart: {
        ...prev.curveChart,
        series: prev.curveChart.series.map((s) => (s.id === targetSeries.id ? updatedSeries : s))
      }
    }));
  };

  const handleAppendPoint = () => {
    const target = series.find((s) => s.id === resolvedSeriesId);
    if (!target) {
      handleAddSeries();
      return;
    }
    handleInsertPoint(target, target.points.length - 1);
  };

  const handlePointPointerDown = (
    e: ReactPointerEvent<SVGCircleElement>,
    seriesId: string,
    pt: CurvePoint
  ) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragMetaRef.current = {
      seriesId,
      pointId: pt.id,
      startClientY: e.clientY,
      moved: false,
      latestValue: pt.value
    };
    setActiveSeriesId(seriesId);
    setSelectedPoint({ seriesId, pointId: pt.id });
  };

  const handlePointPointerMove = (e: ReactPointerEvent<SVGCircleElement>) => {
    const meta = dragMetaRef.current;
    if (!meta) return;
    if (Math.abs(e.clientY - meta.startClientY) > 3) meta.moved = true;
    if (!meta.moved) return;
    const nextVal = clientYToValue(e.clientY);
    meta.latestValue = nextVal;
    setDragPreview({ seriesId: meta.seriesId, pointId: meta.pointId, value: nextVal });
  };

  const handlePointPointerUp = (
    e: ReactPointerEvent<SVGCircleElement>,
    targetSeries: CurveSeries,
    pt: CurvePoint
  ) => {
    const meta = dragMetaRef.current;
    dragMetaRef.current = null;
    setDragPreview(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!meta) return;

    if (meta.moved) {
      const updatedPoint: CurvePoint = { ...pt, value: meta.latestValue };
      void patchBoard([{ op: "upsertPoint", seriesId: targetSeries.id, point: updatedPoint }], (prev) => ({
        ...prev,
        curveChart: {
          ...prev.curveChart,
          series: prev.curveChart.series.map((s) =>
            s.id === targetSeries.id
              ? { ...s, points: s.points.map((p) => (p.id === pt.id ? updatedPoint : p)) }
              : s
          )
        }
      }));
      return;
    }
    if (pt.linkedRelPath) {
      void openBoardLinkedFile(activeBook, snapshot.mode, pt.linkedRelPath, isPopout);
    }
  };

  const activeEditSeries = selectedPoint
    ? series.find((s) => s.id === selectedPoint.seriesId) ?? null
    : null;
  const activeEditPoint =
    activeEditSeries && selectedPoint
      ? activeEditSeries.points.find((p) => p.id === selectedPoint.pointId) ?? null
      : null;

  const updatePoint = (sId: string, nextPoint: CurvePoint) => {
    void patchBoard([{ op: "upsertPoint", seriesId: sId, point: nextPoint }], (prev) => ({
      ...prev,
      curveChart: {
        ...prev.curveChart,
        series: prev.curveChart.series.map((s) =>
          s.id === sId
            ? { ...s, points: s.points.map((p) => (p.id === nextPoint.id ? nextPoint : p)) }
            : s
        )
      }
    }));
  };

  const deletePoint = (sId: string, pointId: string) => {
    setSelectedPoint(null);
    void patchBoard([{ op: "deletePoint", seriesId: sId, pointId }], (prev) => ({
      ...prev,
      curveChart: {
        ...prev.curveChart,
        series: prev.curveChart.series.map((s) =>
          s.id === sId ? { ...s, points: s.points.filter((p) => p.id !== pointId) } : s
        )
      }
    }));
  };

  return (
    <div className="ns-board-view">
      <CurveToolbar
        series={series}
        resolvedSeriesId={resolvedSeriesId}
        smooth={smooth}
        yMin={yMin}
        yMax={yMax}
        onSelectSeries={setActiveSeriesId}
        onToggleVisible={handleToggleSeriesVisible}
        onDeleteSeries={handleDeleteSeries}
        onAddSeries={handleAddSeries}
        onAppendPoint={handleAppendPoint}
        onToggleSmooth={() => setSmooth((v) => !v)}
        onRangeChange={handleRangeChange}
      />

      <div className="ns-curve-scroll">
        {series.length === 0 ? (
          <div className="ns-board-empty">
            暂无节奏折线，点击上方「新增曲线」开始规划主线张力或感情温度起伏
          </div>
        ) : (
          <CurveSvgPlot
            svgRef={svgRef}
            svgWidth={svgWidth}
            yTicks={yTicks}
            series={series}
            resolvedSeriesId={resolvedSeriesId}
            smooth={smooth}
            activeBook={activeBook}
            mode={snapshot.mode}
            activeRelPath={activeRelPath}
            selectedPoint={selectedPoint}
            dragPreview={dragPreview}
            hoveredInfo={hoveredInfo}
            valueToY={valueToY}
            onInsertPoint={handleInsertPoint}
            onPointPointerDown={handlePointPointerDown}
            onPointPointerMove={handlePointPointerMove}
            onPointPointerUp={handlePointPointerUp}
            onHoverPoint={setHoveredInfo}
          />
        )}
      </div>

      {activeEditSeries && activeEditPoint && (
        <CurvePointInspector
          series={activeEditSeries}
          point={activeEditPoint}
          mdChoices={mdChoices}
          onUpdatePoint={updatePoint}
          onDeletePoint={deletePoint}
          onOpenFile={(rel) => void openBoardLinkedFile(activeBook, snapshot.mode, rel, isPopout)}
        />
      )}
    </div>
  );
}
