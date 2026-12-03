import poster01 from "../assets/default-covers/poster-01.webp";
import poster02 from "../assets/default-covers/poster-02.webp";
import poster03 from "../assets/default-covers/poster-03.webp";
import poster04 from "../assets/default-covers/poster-04.webp";
import poster05 from "../assets/default-covers/poster-05.webp";
import poster06 from "../assets/default-covers/poster-06.webp";
import poster07 from "../assets/default-covers/poster-07.webp";
import poster08 from "../assets/default-covers/poster-08.webp";

export interface DefaultCoverPreset {
  id: string;
  label: string;
  src: string;
}

export const DEFAULT_COVER_PRESETS: readonly DefaultCoverPreset[] = [
  { id: "poster-01", label: "星夜灯塔", src: poster01 },
  { id: "poster-02", label: "晨雾青峦", src: poster02 },
  { id: "poster-03", label: "落日铁桥", src: poster03 },
  { id: "poster-04", label: "林间光影", src: poster04 },
  { id: "poster-05", label: "枫亭晚霞", src: poster05 },
  { id: "poster-06", label: "穹顶星环", src: poster06 },
  { id: "poster-07", label: "暖阳窗纱", src: poster07 },
  { id: "poster-08", label: "沙海新月", src: poster08 }
] as const;

export function resolveDefaultCoverPreset(
  coverPresetId?: string,
  coverColorIndex = 0
): DefaultCoverPreset {
  const normalizedId = typeof coverPresetId === "string" ? coverPresetId.trim().toLowerCase() : "";
  if (normalizedId) {
    const matched = DEFAULT_COVER_PRESETS.find((preset) => preset.id === normalizedId);
    if (matched) {
      return matched;
    }
  }
  const safeIndex = Number.isFinite(coverColorIndex) ? Math.trunc(coverColorIndex) : 0;
  const len = DEFAULT_COVER_PRESETS.length;
  return DEFAULT_COVER_PRESETS[((safeIndex % len) + len) % len];
}
