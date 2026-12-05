export type EditorHeadingLevel = 0 | 1 | 2 | 3;

export interface EditorHeadingFoldRange {
  fromLine: number;
  toLine: number;
}

const HEADING_PREFIX_RE = /^[ ]{0,3}(#{1,6})(?:[ \t]+|$)/;
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/;

/**
 * Returns normalized heading level (0=body, 1=H1, 2=H2, 3=H3..H6) for a single Markdown line.
 */
export function getLineHeadingLevel(lineText: string): EditorHeadingLevel {
  if (typeof lineText !== "string" || !lineText) return 0;
  const match = HEADING_PREFIX_RE.exec(lineText);
  if (!match) return 0;
  const hashes = match[1].length;
  if (hashes === 1) return 1;
  if (hashes === 2) return 2;
  return 3;
}

/**
 * Converts a single Markdown line to the target heading level (0..3),
 * stripping any existing ATX `#` prefix first.
 */
export function setLineHeadingLevel(lineText: string, level: EditorHeadingLevel): string {
  const safeLine = typeof lineText === "string" ? lineText : "";
  const stripped = safeLine.replace(HEADING_PREFIX_RE, "");
  if (level === 0) {
    return stripped;
  }
  const content = stripped.replace(/^[ \t]+/, "");
  return `${"#".repeat(level)} ${content}`;
}

/**
 * Computes the 0-based inclusive line fold range using an indexed line accessor,
 * avoiding full-document string allocation / `split("\n")` inside CodeMirror rope editors.
 */
export function computeHeadingFoldRangeByAccessor(
  lineCount: number,
  getLine: (index: number) => string,
  headingLineIndex: number
): EditorHeadingFoldRange | null {
  if (lineCount <= 0 || headingLineIndex < 0 || headingLineIndex >= lineCount) {
    return null;
  }

  let activeFence: { char: "`" | "~"; len: number } | null = null;
  const updateFence = (line: string) => {
    const m = FENCE_RE.exec(line);
    if (!m) return;
    const seq = m[1];
    const ch = seq[0] as "`" | "~";
    if (!activeFence) {
      activeFence = { char: ch, len: seq.length };
    } else if (activeFence.char === ch && seq.length >= activeFence.len && line.trim().length === seq.length) {
      activeFence = null;
    }
  };

  for (let i = 0; i <= headingLineIndex; i++) {
    updateFence(getLine(i));
  }
  if (activeFence) return null;

  const level = getLineHeadingLevel(getLine(headingLineIndex));
  if (level === 0) return null;

  let toLine = lineCount - 1;
  for (let i = headingLineIndex + 1; i < lineCount; i++) {
    const line = getLine(i);
    const prevFence = activeFence;
    updateFence(line);
    if (prevFence || activeFence) continue;
    const nextLevel = getLineHeadingLevel(line);
    if (nextLevel > 0 && nextLevel <= level) {
      toLine = i - 1;
      break;
    }
  }

  if (toLine <= headingLineIndex) {
    return null;
  }
  return { fromLine: headingLineIndex, toLine };
}

/**
 * Computes the 0-based inclusive line fold range for a heading line.
 * Folds downward until just before the next heading with level > 0 and <= L (or EOF).
 * Returns null if `headingLineIndex` is not a heading or has no foldable content below it.
 */
export function computeHeadingFoldRange(
  lines: readonly string[],
  headingLineIndex: number
): EditorHeadingFoldRange | null {
  if (!Array.isArray(lines)) return null;
  return computeHeadingFoldRangeByAccessor(lines.length, (idx) => lines[idx], headingLineIndex);
}
