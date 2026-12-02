import { useViewport } from "@xyflow/react";

export interface PacingGuideBackdropProps {
  visible: boolean;
}

const PACING_BANDS: ReadonlyArray<{
  id: string;
  label: string;
  yStart: number;
  height: number;
  toneClass: string;
}> = [
  { id: "climax", label: "高潮", yStart: 0, height: 120, toneClass: "is-climax" },
  { id: "rising", label: "推进", yStart: 120, height: 120, toneClass: "is-rising" },
  { id: "setup", label: "铺垫", yStart: 240, height: 120, toneClass: "is-setup" },
  { id: "trough", label: "低谷", yStart: 360, height: 120, toneClass: "is-trough" }
];

/**
 * Toggleable pacing guide backdrop rendering 4 restrained horizontal tension bands
 * (高潮 / 推进 / 铺垫 / 低谷) locked to canvas world Y coordinates via ReactFlow viewport.
 */
export function PacingGuideBackdrop({ visible }: PacingGuideBackdropProps) {
  const { y: viewportY, zoom } = useViewport();

  if (!visible) return null;

  return (
    <div className="ns-pacing-backdrop" aria-hidden="true">
      {PACING_BANDS.map((band) => {
        const topPx = band.yStart * zoom + viewportY;
        const heightPx = band.height * zoom;
        return (
          <div
            key={band.id}
            className={`ns-pacing-band ${band.toneClass}`}
            style={{
              top: `${topPx}px`,
              height: `${heightPx}px`
            }}
          >
            <span className="ns-pacing-band-label">{band.label}</span>
          </div>
        );
      })}
    </div>
  );
}
