import type { markdown } from "@codemirror/lang-markdown";

type MarkdownExtensionConfig = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>["extensions"]
>;

interface NativeDelimiterProbeResult {
  asteriskType: unknown | null;
  strikeType: unknown | null;
}

const UNICODE_PUNCT_RE = /[\p{P}\p{S}]/u;
const CJK_CHAR_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
const CJK_FULLWIDTH_PUNCT_RE =
  /[“”‘’「」『』《》〈〉（）【】〔〕［］｛｝？！。，、；：—…·～＂＇]/;
const WHITESPACE_OR_EDGE_RE = /^\s*$/;

const FALLBACK_STRIKE_DELIM = { resolve: "Strikethrough", mark: "StrikethroughMark" };
const parserDelimiterCache = new WeakMap<object, NativeDelimiterProbeResult>();

function computeCjkFlanking(before: string, after: string): {
  stdOpen: boolean;
  stdClose: boolean;
  cjkOpen: boolean;
  cjkClose: boolean;
} {
  const sBefore = WHITESPACE_OR_EDGE_RE.test(before);
  const sAfter = WHITESPACE_OR_EDGE_RE.test(after);
  const pBefore = !sBefore && UNICODE_PUNCT_RE.test(before);
  const pAfter = !sAfter && UNICODE_PUNCT_RE.test(after);

  const stdOpen = !sAfter && (!pAfter || sBefore || pBefore);
  const stdClose = !sBefore && (!pBefore || sAfter || pAfter);

  const cjkBefore = !sBefore && CJK_CHAR_RE.test(before);
  const cjkAfter = !sAfter && CJK_CHAR_RE.test(after);
  const fwPunctBefore = !sBefore && CJK_FULLWIDTH_PUNCT_RE.test(before);
  const fwPunctAfter = !sAfter && CJK_FULLWIDTH_PUNCT_RE.test(after);

  const cjkOpen = stdOpen || (!sAfter && cjkBefore && fwPunctAfter);
  const cjkClose = stdClose || (!sBefore && fwPunctBefore && cjkAfter);
  return { stdOpen, stdClose, cjkOpen, cjkClose };
}

function resolveNativeDelimiterTypes(parser: unknown): NativeDelimiterProbeResult {
  if (!parser || typeof parser !== "object") {
    return { asteriskType: null, strikeType: null };
  }
  const cached = parserDelimiterCache.get(parser);
  if (cached) return cached;

  let asteriskType: unknown | null = null;
  let strikeType: unknown | null = null;
  const p = parser as {
    inlineNames?: string[];
    inlineParsers?: Array<((cx: unknown, next: number, start: number) => number) | undefined>;
  };

  if (Array.isArray(p.inlineNames) && Array.isArray(p.inlineParsers)) {
    const empIdx = p.inlineNames.indexOf("Emphasis");
    const empFn = empIdx >= 0 ? p.inlineParsers[empIdx] : undefined;
    if (typeof empFn === "function") {
      try {
        empFn(
          {
            char: (pos: number) => (pos === 0 ? 42 : -1),
            slice: () => "a",
            append: (delim: { type?: unknown; to?: number }) => {
              asteriskType = delim?.type ?? null;
              return delim?.to ?? 1;
            }
          },
          42,
          0
        );
      } catch {
        asteriskType = null;
      }
    }

    const strikeIdx = p.inlineNames.indexOf("Strikethrough");
    const strikeFn = strikeIdx >= 0 ? p.inlineParsers[strikeIdx] : undefined;
    if (typeof strikeFn === "function") {
      try {
        strikeFn(
          {
            char: (pos: number) => (pos === 0 || pos === 1 ? 126 : -1),
            slice: () => "a",
            addDelimiter: (type: unknown, _from: number, to: number) => {
              strikeType = type;
              return to;
            },
            append: (delim: { type?: unknown; to?: number }) => {
              strikeType = delim?.type ?? null;
              return delim?.to ?? 2;
            }
          },
          126,
          0
        );
      } catch {
        strikeType = null;
      }
    }
  }

  const res = { asteriskType, strikeType };
  parserDelimiterCache.set(parser, res);
  return res;
}

/**
 * Zero-dependency `@codemirror/lang-markdown` inline parser extension that relaxes only
 * CJK fullwidth-punctuation flanking classification for `*` emphasis and `~~` strikethrough
 * while preserving Lezer's native `EmphasisAsterisk` / `Strikethrough` delimiter resolution
 * (keeping `*italic **and bold***`, `**bold *and italic***`, triple runs, and CommonMark
 * rule-of-3 pairing 100% intact).
 */
export const cjkEmphasisMarkdownExtension: MarkdownExtensionConfig = {
  parseInline: [
    {
      name: "CjkFriendlyAsteriskEmphasis",
      before: "Emphasis",
      parse(cx, next, start) {
        if (next !== 42 /* '*' */) return -1;
        let pos = start + 1;
        while (cx.char(pos) === 42) pos += 1;

        const before = start > cx.offset ? cx.slice(start - 1, start) : "";
        const after = pos < cx.end ? cx.slice(pos, pos + 1) : "";
        const { stdOpen, stdClose, cjkOpen, cjkClose } = computeCjkFlanking(before, after);

        // Only intervene when CJK fullwidth punctuation actually changes flanking;
        // otherwise delegate untouched to Lezer's native `Emphasis` parser.
        if (cjkOpen === stdOpen && cjkClose === stdClose) {
          return -1;
        }

        const { asteriskType } = resolveNativeDelimiterTypes(
          (cx as unknown as { parser?: unknown }).parser
        );
        if (!asteriskType) return -1;

        return cx.addDelimiter(
          asteriskType as Parameters<typeof cx.addDelimiter>[0],
          start,
          pos,
          cjkOpen,
          cjkClose
        );
      }
    },
    {
      name: "CjkFriendlyStrikethrough",
      before: "Strikethrough",
      parse(cx, next, start) {
        if (next !== 126 /* '~' */ || cx.char(start + 1) !== 126 || cx.char(start + 2) === 126) {
          return -1;
        }
        const pos = start + 2;
        const before = start > cx.offset ? cx.slice(start - 1, start) : "";
        const after = pos < cx.end ? cx.slice(pos, pos + 1) : "";
        const { stdOpen, stdClose, cjkOpen, cjkClose } = computeCjkFlanking(before, after);
        if (cjkOpen === stdOpen && cjkClose === stdClose) {
          return -1;
        }

        const { strikeType } = resolveNativeDelimiterTypes(
          (cx as unknown as { parser?: unknown }).parser
        );
        return cx.addDelimiter(
          (strikeType ?? FALLBACK_STRIKE_DELIM) as Parameters<typeof cx.addDelimiter>[0],
          start,
          pos,
          cjkOpen,
          cjkClose
        );
      }
    }
  ]
};
