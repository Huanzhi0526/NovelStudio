import type {
  ExpansionMatch,
  ExpansionSyntaxOptions,
  ExpansionTriggerSyntax
} from "./types";

export const MAX_EXPANSION_PROMPT_LENGTH = 1200;

const CLOSE_FOR: Record<string, string> = {
  "(": ")",
  "（": "）"
};

function isWellFormedString(value: string): boolean {
  const candidate = value as string & { isWellFormed?: () => boolean };
  return typeof candidate.isWellFormed === "function" ? candidate.isWellFormed() : true;
}

function isBalancedText(text: string): boolean {
  const stack: string[] = [];
  for (const ch of text) {
    if (CLOSE_FOR[ch]) {
      stack.push(CLOSE_FOR[ch]);
    } else if ((ch === ")" || ch === "）") && stack.pop() !== ch) {
      return false;
    }
  }
  return stack.length === 0;
}

function isSingleOuterPair(text: string): boolean {
  if (text.length < 3) return false;
  const expectedClose = CLOSE_FOR[text[0]];
  if (!expectedClose || text[text.length - 1] !== expectedClose) return false;

  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (CLOSE_FOR[ch]) {
      stack.push(CLOSE_FOR[ch]);
    } else if (ch === ")" || ch === "）") {
      if (stack.pop() !== ch) return false;
      if (stack.length === 0 && i < text.length - 1) {
        return false;
      }
    }
  }
  return stack.length === 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildPrefixRegex(options?: ExpansionSyntaxOptions): RegExp | null {
  if (options?.syntax !== "prefixed") return null;
  const prefix = (options?.prefix ?? "AI").trim() || "AI";
  return new RegExp(`^${escapeRegExp(prefix)}\\s*[:：]\\s*([\\s\\S]+)$`, "i");
}

function trimRange(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return { start: s, end: e };
}

function parseBalancedSpan(
  text: string,
  from: number,
  to: number,
  options: ExpansionSyntaxOptions | undefined,
  prefixRe: RegExp | null,
  matchedCloseByOpen: Map<number, number>
): ExpansionMatch | null {
  if (to - from < 3) return null;
  const syntax: ExpansionTriggerSyntax = options?.syntax ?? "paren";
  let { start, end } = trimRange(text, from + 1, to - 1);
  if (start >= end) return null;

  if (syntax === "double") {
    if (end - start < 3 || matchedCloseByOpen.get(start) !== end) return null;
    const innerTrimmed = trimRange(text, start + 1, end - 1);
    start = innerTrimmed.start;
    end = innerTrimmed.end;
    if (start >= end || end - start > MAX_EXPANSION_PROMPT_LENGTH) return null;
    const prompt = text.slice(start, end);
    if (!isWellFormedString(prompt)) return null;
    return { from, to, prompt };
  }

  if (syntax === "prefixed") {
    const prefix = (options?.prefix ?? "AI").trim() || "AI";
    // Quick upper-bound check before slicing & regex matching
    if (end - start > MAX_EXPANSION_PROMPT_LENGTH + prefix.length + 64) {
      const candidate = text.slice(start, end);
      const re = prefixRe ?? buildPrefixRegex(options)!;
      const match = candidate.match(re);
      if (!match) return null;
      const prompt = match[1].trim();
      if (!prompt || prompt.length > MAX_EXPANSION_PROMPT_LENGTH || !isWellFormedString(prompt)) {
        return null;
      }
      return { from, to, prompt };
    }
    const re = prefixRe ?? buildPrefixRegex(options)!;
    const match = text.slice(start, end).match(re);
    if (!match) return null;
    const prompt = match[1].trim();
    if (!prompt || prompt.length > MAX_EXPANSION_PROMPT_LENGTH || !isWellFormedString(prompt)) {
      return null;
    }
    return { from, to, prompt };
  }

  if (end - start > MAX_EXPANSION_PROMPT_LENGTH) return null;
  const prompt = text.slice(start, end);
  if (!isWellFormedString(prompt)) return null;
  return { from, to, prompt };
}

function parsePair(
  text: string,
  from: number,
  to: number,
  options?: ExpansionSyntaxOptions
): ExpansionMatch | null {
  const close = CLOSE_FOR[text[from]];
  if (!close || to - from < 3 || text[to - 1] !== close) return null;

  const rawInner = text.slice(from + 1, to - 1);
  if (!isBalancedText(rawInner)) return null;

  const syntax: ExpansionTriggerSyntax = options?.syntax ?? "paren";
  let prompt = rawInner.trim();

  if (syntax === "double") {
    if (!isSingleOuterPair(prompt)) return null;
    prompt = prompt.slice(1, -1).trim();
  } else if (syntax === "prefixed") {
    const prefix = (options?.prefix ?? "AI").trim() || "AI";
    const re = new RegExp(`^${escapeRegExp(prefix)}\\s*[:：]\\s*([\\s\\S]+)$`, "i");
    const match = prompt.match(re);
    if (!match) return null;
    prompt = match[1].trim();
  }

  if (!prompt || prompt.length > MAX_EXPANSION_PROMPT_LENGTH || !isWellFormedString(prompt)) {
    return null;
  }

  return { from, to, prompt };
}

export function expansionSelection(
  text: string,
  from: number,
  to: number,
  options?: ExpansionSyntaxOptions
): ExpansionMatch | null {
  if (
    typeof text !== "string" ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    from >= to ||
    to > text.length
  ) {
    return null;
  }

  const selected = parsePair(text, from, to, options);
  if (selected) return selected;

  if (from > 0 && to < text.length) {
    const oneOut = parsePair(text, from - 1, to + 1, options);
    if (oneOut) return oneOut;
  }

  if (options?.syntax === "double" && from >= 2 && to + 2 <= text.length) {
    return parsePair(text, from - 2, to + 2, options);
  }

  return null;
}

function splitsSurrogate(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const prev = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

export function enclosingExpansionPair(
  lineText: string,
  offset: number,
  options?: ExpansionSyntaxOptions
): ExpansionMatch | null {
  if (
    typeof lineText !== "string" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > lineText.length ||
    splitsSurrogate(lineText, offset)
  ) {
    return null;
  }

  const prefixRe = buildPrefixRegex(options);
  const matchedCloseByOpen = new Map<number, number>();
  const stack: Array<{ from: number; close: string; unbalancedInside: boolean }> = [];
  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (CLOSE_FOR[ch]) {
      stack.push({ from: i, close: CLOSE_FOR[ch], unbalancedInside: false });
    } else if (ch === ")" || ch === "）") {
      let matchIndex = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].close === ch) {
          matchIndex = k;
          break;
        }
      }
      if (matchIndex < 0) {
        stack.length = 0;
        continue;
      }
      const frame = stack[matchIndex];
      const hasUnclosedBetween = matchIndex < stack.length - 1;
      stack.length = matchIndex;
      if (hasUnclosedBetween || frame.unbalancedInside) {
        if (matchIndex > 0) {
          stack[matchIndex - 1].unbalancedInside = true;
        }
        continue;
      }
      const to = i + 1;
      matchedCloseByOpen.set(frame.from, to);
      if (frame.from + 1 <= offset && offset <= i) {
        const match = parseBalancedSpan(
          lineText,
          frame.from,
          to,
          options,
          prefixRe,
          matchedCloseByOpen
        );
        if (match) return match;
      }
    }
  }
  return null;
}

function scanLineExpansionMatchesWithRegex(
  lineText: string,
  options: ExpansionSyntaxOptions | undefined,
  prefixRe: RegExp | null
): ExpansionMatch[] {
  if (typeof lineText !== "string" || !lineText) return [];
  const candidates: ExpansionMatch[] = [];
  const matchedCloseByOpen = new Map<number, number>();
  const stack: Array<{ from: number; close: string; unbalancedInside: boolean }> = [];

  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (CLOSE_FOR[ch]) {
      stack.push({ from: i, close: CLOSE_FOR[ch], unbalancedInside: false });
    } else if (ch === ")" || ch === "）") {
      let matchIndex = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].close === ch) {
          matchIndex = k;
          break;
        }
      }
      if (matchIndex < 0) {
        stack.length = 0;
        continue;
      }
      const frame = stack[matchIndex];
      const hasUnclosedBetween = matchIndex < stack.length - 1;
      stack.length = matchIndex;
      if (hasUnclosedBetween || frame.unbalancedInside) {
        if (matchIndex > 0) {
          stack[matchIndex - 1].unbalancedInside = true;
        }
        continue;
      }
      const to = i + 1;
      matchedCloseByOpen.set(frame.from, to);
      const match = parseBalancedSpan(
        lineText,
        frame.from,
        to,
        options,
        prefixRe,
        matchedCloseByOpen
      );
      if (match) {
        candidates.push(match);
      }
    }
  }

  candidates.sort((a, b) => (a.from !== b.from ? a.from - b.from : b.to - a.to));
  const result: ExpansionMatch[] = [];
  let lastEnd = -1;
  for (const item of candidates) {
    if (item.from >= lastEnd) {
      result.push(item);
      lastEnd = item.to;
    }
  }
  return result;
}

export function scanLineExpansionMatches(
  lineText: string,
  options?: ExpansionSyntaxOptions
): ExpansionMatch[] {
  return scanLineExpansionMatchesWithRegex(lineText, options, buildPrefixRegex(options));
}

export function findAllExpansionMatches(
  text: string,
  options?: ExpansionSyntaxOptions
): ExpansionMatch[] {
  if (typeof text !== "string" || !text) return [];
  const prefixRe = buildPrefixRegex(options);
  const matches: ExpansionMatch[] = [];
  const lines = text.split("\n");
  let lineStart = 0;

  for (const lineText of lines) {
    const lineMatches = scanLineExpansionMatchesWithRegex(lineText, options, prefixRe);
    for (const m of lineMatches) {
      matches.push({
        from: lineStart + m.from,
        to: lineStart + m.to,
        prompt: m.prompt
      });
    }
    lineStart += lineText.length + 1;
  }

  return matches;
}

export function findNextExpansionMatch(
  text: string,
  cursorOffset: number,
  options?: ExpansionSyntaxOptions
): ExpansionMatch | null {
  const matches = findAllExpansionMatches(text, options);
  if (matches.length === 0) return null;
  const after = matches.find((m) => m.from > cursorOffset);
  return after ?? matches[0];
}

/**
 * Strips un-adopted expansion prompt brackets from text while preserving prose.
 * Lines that contained only expansion prompts are omitted so blank lines stay clean.
 */
export function stripExpansionPrompts(
  text: string,
  options?: ExpansionSyntaxOptions
): string {
  if (typeof text !== "string" || !text) return "";
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const outLines: string[] = [];

  for (const line of lines) {
    const matches = scanLineExpansionMatches(line, options);
    if (matches.length === 0) {
      outLines.push(line);
      continue;
    }

    let stripped = "";
    let cursor = 0;
    for (const m of matches) {
      stripped += line.slice(cursor, m.from);
      cursor = m.to;
    }
    stripped += line.slice(cursor);

    if (line.trim().length > 0 && stripped.trim().length === 0) {
      continue;
    }
    outLines.push(stripped);
  }

  return outLines.join("\n").replace(/\n{3,}/g, "\n\n");
}
