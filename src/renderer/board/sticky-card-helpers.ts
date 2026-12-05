export function projectSparklinePoints(
  points: ReadonlyArray<{ x: number; y: number }>
): Array<{ x: number; y: number }> {
  const isNormalized = points.every((pt) => pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1);
  if (!isNormalized) {
    return points.map((pt) => ({ x: pt.x, y: pt.y }));
  }
  return points.map((pt) => ({
    x: Math.round((8 + pt.x * 172) * 10) / 10,
    y: Math.round((30 - pt.y * 24) * 10) / 10
  }));
}

export function formatSparklineSvgPoints(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((pt) => `${pt.x},${pt.y}`).join(" ");
}

export function getFileDisplayName(relPath: string): string {
  const leaf = relPath.split("/").pop() ?? relPath;
  return leaf.replace(/\.md$/i, "");
}

export const selectShowBody = (s: { transform: [number, number, number] }) => s.transform[2] >= 0.52;
