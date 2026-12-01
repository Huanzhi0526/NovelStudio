export type EditorHeadingLevel = 0 | 1 | 2 | 3;

export const EDITOR_MARK_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple"
] as const;

export type EditorMarkColor = (typeof EDITOR_MARK_COLORS)[number];

export interface EditorHeadingFoldRange {
  fromLine: number;
  toLine: number;
}

export interface ApplyInlineColorResult {
  doc: string;
  from: number;
  to: number;
  changed: boolean;
}

const HEADING_PREFIX_RE = /^[ ]{0,3}(#{1,6})(?:[ \t]+|$)/;
const HEADING_VISUAL_PREFIX_RE = /^([ ]{0,3}#{1,6}[ \t]+)/;
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/;
const SPAN_TAG_EVENT_RE =
  /<span(?:\s+data-ns-color="(red|orange|yellow|green|blue|purple)"|\s[^>]*)?>|<\/span>/gi;
const COLOR_CLOSE_TAG = "</span>";

const BRACKET_CLOSE_FOR: Record<string, string> = {
  "(": ")",
  "（": "）"
};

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
 * Computes the 0-based inclusive line fold range for a heading line.
 * Folds downward until just before the next heading with level > 0 and <= L (or EOF).
 * Returns null if `headingLineIndex` is not a heading or has no foldable content below it.
 */
export function computeHeadingFoldRange(
  lines: readonly string[],
  headingLineIndex: number
): EditorHeadingFoldRange | null {
  if (!Array.isArray(lines) || headingLineIndex < 0 || headingLineIndex >= lines.length) {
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
    updateFence(lines[i]);
  }
  if (activeFence) return null;

  const level = getLineHeadingLevel(lines[headingLineIndex]);
  if (level === 0) return null;

  let toLine = lines.length - 1;
  for (let i = headingLineIndex + 1; i < lines.length; i++) {
    const prevFence = activeFence;
    updateFence(lines[i]);
    if (prevFence || activeFence) continue;
    const nextLevel = getLineHeadingLevel(lines[i]);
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
 * Finds all balanced controlled `<span data-ns-color="...">...</span>` pairs in `text`,
 * respecting nested plain `<span>...</span>` tags so inner plain spans never mis-pair closing tags.
 */
function findBalancedColorSpans(text: string): Array<{
  openFrom: number;
  openTo: number;
  closeFrom: number;
  closeTo: number;
  color: EditorMarkColor;
}> {
  const paired: Array<{
    openFrom: number;
    openTo: number;
    closeFrom: number;
    closeTo: number;
    color: EditorMarkColor;
  }> = [];
  const stack: Array<
    | { kind: "color"; pos: number; end: number; color: EditorMarkColor }
    | { kind: "other" }
  > = [];

  SPAN_TAG_EVENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SPAN_TAG_EVENT_RE.exec(text)) !== null) {
    const raw = m[0];
    if (raw.startsWith("</")) {
      const top = stack.pop();
      if (top && top.kind === "color") {
        paired.push({
          openFrom: top.pos,
          openTo: top.end,
          closeFrom: m.index,
          closeTo: m.index + raw.length,
          color: top.color
        });
      }
      continue;
    }
    const color = m[1] as EditorMarkColor | undefined;
    if (color && raw.startsWith("<span ")) {
      stack.push({
        kind: "color",
        pos: m.index,
        end: m.index + raw.length,
        color
      });
    } else {
      stack.push({ kind: "other" });
    }
  }

  paired.sort((a, b) => a.openFrom - b.openFrom);
  return paired;
}

/**
 * Strips only controlled `<span data-ns-color="...">...</span>` open/close tag pairs,
 * preserving inner text and any nested plain `<span>...</span>` tags intact.
 */
export function stripInlineColorTags(text: string): string {
  if (!text || typeof text !== "string") return "";
  if (!text.includes("data-ns-color=")) return text;

  const spans = findBalancedColorSpans(text);
  if (spans.length === 0) return text;

  const removals: Array<{ from: number; to: number }> = [];
  for (const s of spans) {
    removals.push({ from: s.openFrom, to: s.openTo });
    removals.push({ from: s.closeFrom, to: s.closeTo });
  }
  removals.sort((a, b) => a.from - b.from);

  let out = "";
  let cursor = 0;
  for (const r of removals) {
    if (r.from < cursor) continue;
    out += text.slice(cursor, r.from);
    cursor = r.to;
  }
  out += text.slice(cursor);
  return out;
}

export interface ParsedColorSpan {
  rawFrom: number;
  rawTo: number;
  innerFrom: number;
  innerTo: number;
  color: EditorMarkColor;
}

interface LineToken {
  rawFrom: number;
  rawTo: number;
  kind: "char" | "open" | "close";
  ch?: string;
  color?: EditorMarkColor;
}

/**
 * Finds outermost balanced `<span data-ns-color="...">...</span>` intervals on a single line.
 * Nested color spans inside an outer span are still handled without losing characters.
 */
export function findLineColorTagRanges(lineText: string): Array<{
  openFrom: number;
  openTo: number;
  closeFrom: number;
  closeTo: number;
  color: EditorMarkColor;
}> {
  if (!lineText || !lineText.includes("data-ns-color=")) return [];
  return findBalancedColorSpans(lineText);
}

function tokenizeLineWithColorTags(lineText: string): {
  tokens: LineToken[];
  visChars: Array<{ ch: string; color: EditorMarkColor | null }>;
  rawToVis: (rawOffset: number) => number;
} {
  const paired = findLineColorTagRanges(lineText);
  const tagKindAt = new Map<number, LineToken>();
  for (const span of paired) {
    tagKindAt.set(span.openFrom, {
      rawFrom: span.openFrom,
      rawTo: span.openTo,
      kind: "open",
      color: span.color
    });
    tagKindAt.set(span.closeFrom, {
      rawFrom: span.closeFrom,
      rawTo: span.closeTo,
      kind: "close"
    });
  }

  const tokens: LineToken[] = [];
  const visChars: Array<{ ch: string; color: EditorMarkColor | null }> = [];
  const colorStack: EditorMarkColor[] = [];
  const rawIndexToVisBoundary = new Array<number>(lineText.length + 1).fill(0);

  let i = 0;
  while (i < lineText.length) {
    const tag = tagKindAt.get(i);
    if (tag) {
      for (let k = tag.rawFrom; k <= tag.rawTo; k++) {
        rawIndexToVisBoundary[k] = visChars.length;
      }
      tokens.push(tag);
      if (tag.kind === "open" && tag.color) {
        colorStack.push(tag.color);
      } else if (tag.kind === "close" && colorStack.length > 0) {
        colorStack.pop();
      }
      i = tag.rawTo;
      continue;
    }
    rawIndexToVisBoundary[i] = visChars.length;
    const ch = lineText[i];
    tokens.push({ rawFrom: i, rawTo: i + 1, kind: "char", ch });
    visChars.push({
      ch,
      color: colorStack.length > 0 ? colorStack[colorStack.length - 1] : null
    });
    i += 1;
  }
  rawIndexToVisBoundary[lineText.length] = visChars.length;

  return {
    tokens,
    visChars,
    rawToVis: (rawOffset: number) => {
      const clamped = Math.max(0, Math.min(lineText.length, rawOffset));
      return rawIndexToVisBoundary[clamped];
    }
  };
}

function buildLineFromVisChars(
  visChars: ReadonlyArray<{ ch: string; color: EditorMarkColor | null }>,
  visStart: number,
  visEnd: number
): { text: string; newSelFrom: number; newSelTo: number } {
  if (visChars.length === 0) {
    return { text: "", newSelFrom: 0, newSelTo: 0 };
  }

  let text = "";
  let activeColor: EditorMarkColor | null = null;
  let newSelFrom = 0;
  let newSelTo = 0;
  let recordedStart = false;
  let recordedEnd = false;

  for (let idx = 0; idx < visChars.length; idx++) {
    const { ch, color } = visChars[idx];
    if (color !== activeColor) {
      if (activeColor !== null) {
        text += COLOR_CLOSE_TAG;
      }
      if (idx === visStart && !recordedStart) {
        newSelFrom = text.length;
        recordedStart = true;
      }
      if (idx === visEnd && !recordedEnd) {
        newSelTo = text.length;
        recordedEnd = true;
      }
      if (color !== null) {
        text += `<span data-ns-color="${color}">`;
      }
      activeColor = color;
    }

    if (idx === visStart && !recordedStart) {
      newSelFrom = text.length;
      recordedStart = true;
    }
    if (idx === visEnd && !recordedEnd) {
      newSelTo = text.length;
      recordedEnd = true;
    }
    text += ch;
  }

  if (!recordedStart) {
    newSelFrom = text.length;
  }
  if (!recordedEnd) {
    newSelTo = text.length;
  }
  if (activeColor !== null) {
    text += COLOR_CLOSE_TAG;
  }

  return { text, newSelFrom, newSelTo };
}

/**
 * Safely applies or clears an inline color mark across `[from, to]`.
 * Processes line-by-line to preserve document structure, splits/merges adjacent spans cleanly,
 * and never creates nested `<span data-ns-color>` tags.
 */
export function applyInlineColorToRange(
  doc: string,
  from: number,
  to: number,
  color: EditorMarkColor | null
): ApplyInlineColorResult {
  const safeDoc = typeof doc === "string" ? doc : "";
  const start = Math.max(0, Math.min(safeDoc.length, Math.min(from, to)));
  const end = Math.max(0, Math.min(safeDoc.length, Math.max(from, to)));
  if (start >= end) {
    return { doc: safeDoc, from: start, to: end, changed: false };
  }

  const lines = safeDoc.split("\n");
  let frontmatterEndLine = -1;
  if (lines.length >= 2 && lines[0].trim() === "---") {
    const maxScan = Math.min(lines.length, 80);
    for (let k = 1; k < maxScan; k++) {
      if (lines[k].trim() === "---") {
        frontmatterEndLine = k;
        break;
      }
    }
  }

  const rebuiltLines: string[] = [];
  let lineStartOffset = 0;
  let newDocOffset = 0;
  let outFrom = start;
  let outTo = end;
  let recordedFirst = false;

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const lineEndOffset = lineStartOffset + lineText.length;

    const intersects = start < lineEndOffset && end > lineStartOffset;
    if (!intersects || lineText.length === 0 || i <= frontmatterEndLine) {
      rebuiltLines.push(lineText);
      newDocOffset += lineText.length + (i < lines.length - 1 ? 1 : 0);
      lineStartOffset = lineEndOffset + 1;
      continue;
    }

    const headingPrefixMatch = HEADING_VISUAL_PREFIX_RE.exec(lineText);
    const prefix = headingPrefixMatch ? headingPrefixMatch[1] : "";
    const bodyText = prefix ? lineText.slice(prefix.length) : lineText;
    const rawLocalStart = Math.max(0, start - lineStartOffset);
    const rawLocalEnd = Math.min(lineText.length, end - lineStartOffset);
    const localStart = Math.max(0, rawLocalStart - prefix.length);
    const localEnd = Math.max(0, rawLocalEnd - prefix.length);

    if (bodyText.length === 0 || localStart >= localEnd) {
      rebuiltLines.push(lineText);
      newDocOffset += lineText.length + (i < lines.length - 1 ? 1 : 0);
      lineStartOffset = lineEndOffset + 1;
      continue;
    }

    const { visChars, rawToVis } = tokenizeLineWithColorTags(bodyText);
    const visStart = rawToVis(localStart);
    const visEnd = rawToVis(localEnd);

    if (visStart < visEnd) {
      for (let v = visStart; v < visEnd; v++) {
        visChars[v].color = color;
      }
    }

    const built = buildLineFromVisChars(visChars, visStart, visEnd);
    const fullRebuiltLine = prefix + built.text;
    rebuiltLines.push(fullRebuiltLine);

    if (!recordedFirst) {
      outFrom = newDocOffset + prefix.length + built.newSelFrom;
      recordedFirst = true;
    }
    outTo = newDocOffset + prefix.length + built.newSelTo;

    newDocOffset += fullRebuiltLine.length + (i < lines.length - 1 ? 1 : 0);
    lineStartOffset = lineEndOffset + 1;
  }

  const nextDoc = rebuiltLines.join("\n");
  return {
    doc: nextDoc,
    from: recordedFirst ? outFrom : start,
    to: recordedFirst ? outTo : end,
    changed: nextDoc !== safeDoc
  };
}

function isSingleOuterBracketPair(trimmed: string): boolean {
  if (trimmed.length < 3) return false;
  const expectedClose = BRACKET_CLOSE_FOR[trimmed[0]];
  if (!expectedClose || trimmed[trimmed.length - 1] !== expectedClose) {
    return false;
  }

  const stack: string[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (BRACKET_CLOSE_FOR[ch]) {
      stack.push(BRACKET_CLOSE_FOR[ch]);
    } else if (ch === ")" || ch === "）") {
      if (stack.pop() !== ch) return false;
      if (stack.length === 0 && i < trimmed.length - 1) {
        return false;
      }
    }
  }
  return stack.length === 0;
}

/**
 * Returns true if the trimmed text is enclosed in a single matching `(...)` or `（...）`
 * bracket pair (including double brackets) and has non-empty substantial content inside.
 */
export function isBracketedExpansionSelection(text: string): boolean {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!isSingleOuterBracketPair(trimmed)) return false;

  const innerContent = trimmed.slice(1, -1).replace(/[()（）\s]/g, "");
  return innerContent.length > 0;
}
