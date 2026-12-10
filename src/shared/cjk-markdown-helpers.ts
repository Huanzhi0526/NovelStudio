function isIndentedCodeLine(line: string): boolean {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
    } else if (ch === "\t") {
      col += 4 - (col % 4);
    } else {
      break;
    }
    if (col >= 4) return true;
  }
  return false;
}

/**
 * Streaming Markdown helper that gently closes a trailing dangling `**` bold run
 * on the active paragraph outside fenced/indented code blocks, inline code spans,
 * and URLs so writers do not see raw `**` flicker mid-sentence while streaming CJK text.
 *
 * Strictly O(N) linear time (no backtracking regexes).
 */
export function stabilizeStreamingMarkdown(raw: string): string {
  if (!raw || !raw.includes("**")) return raw;

  const lines = raw.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  let lastParaStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (
        marker[0] === fenceChar &&
        marker.length >= fenceLen &&
        trimmed.slice(marker.length).trim() === ""
      ) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      lastParaStart = i + 1;
      continue;
    }
    if (!inFence && trimmed === "") {
      lastParaStart = i + 1;
    }
  }

  if (inFence || lastParaStart >= lines.length) return raw;

  // Do not mutate CommonMark indented code blocks (4+ columns including space+tab expansion)
  const lastLine = lines[lines.length - 1];
  const firstParaLine = lines[lastParaStart];
  if (isIndentedCodeLine(firstParaLine) || isIndentedCodeLine(lastLine)) {
    return raw;
  }

  const tailText = lines.slice(lastParaStart).join("\n");
  let inCode = false;
  let backtickLen = 0;
  let boldOpen = false;
  let openEnd = -1;

  for (let i = 0; i < tailText.length; i++) {
    const ch = tailText[i];
    if (ch === "\\" && !inCode) {
      i += 1;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < tailText.length && tailText[i + run] === "`") run += 1;
      if (!inCode) {
        inCode = true;
        backtickLen = run;
      } else if (run === backtickLen) {
        inCode = false;
        backtickLen = 0;
      }
      i += run - 1;
      continue;
    }
    if (inCode) continue;

    // Skip literal URLs (e.g. `https://example.com/**foo`) so URL asterisks are never treated as bold
    if (
      (ch === "h" || ch === "H") &&
      (tailText.startsWith("http://", i) ||
        tailText.startsWith("https://", i) ||
        /^https?:\/\//i.test(tailText.slice(i, i + 8)))
    ) {
      let j = i;
      while (j < tailText.length && !/[\s<>()\[\]"'“”「」『』《》]/.test(tailText[j])) {
        j += 1;
      }
      i = j - 1;
      continue;
    }

    if (ch === "*") {
      let run = 1;
      while (i + run < tailText.length && tailText[i + run] === "*") run += 1;
      if (run === 2) {
        const before = i > 0 ? tailText[i - 1] : "";
        const after = i + 2 < tailText.length ? tailText[i + 2] : "";
        const canClose = boldOpen && before !== "" && !/\s/.test(before);
        const canOpen = !boldOpen && after !== "" && !/\s/.test(after);
        if (canClose) {
          boldOpen = false;
          openEnd = -1;
        } else if (canOpen) {
          boldOpen = true;
          openEnd = i + 2;
        }
      }
      i += run - 1;
    }
  }

  if (inCode || !boldOpen || openEnd < 0) return raw;

  // Ensure there is visible non-whitespace text after the opening `**` (linear scan)
  let hasVisibleAfter = false;
  for (let i = openEnd; i < tailText.length; i++) {
    if (!/\s/.test(tailText[i])) {
      hasVisibleAfter = true;
      break;
    }
  }
  if (!hasVisibleAfter) return raw;

  // Linear backward scan for trailing whitespace (zero regex backtracking)
  let end = raw.length;
  while (end > 0 && /\s/.test(raw[end - 1])) {
    end -= 1;
  }
  return `${raw.slice(0, end)}**${raw.slice(end)}`;
}
