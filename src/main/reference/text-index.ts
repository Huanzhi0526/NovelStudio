import { Converter } from "./t2cn.mjs";

let simplifyConverter: ((input: string) => string) | null = null;
function getSimplifyConverter(): (input: string) => string {
  if (!simplifyConverter) {
    simplifyConverter = Converter({ from: "t", to: "cn" });
  }
  return simplifyConverter;
}
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const WORD_PATTERN = /[\p{L}\p{N}]+/gu;
const HAN_RUN_PATTERN = /\p{Script=Han}{2,}/gu;

const QUESTION_FRAMING_PATTERN =
  /^(?:请问|帮我找一下|帮我找|找一下|想找一下|我想找|我想看|我想参考|想参考|能不能找|有没有|有哪些|有什么|哪些|哪位|什么|怎样|怎么|如何)+/u;
const TRAILING_META_PATTERN =
  /(?:的)?(?:情节|桥段|场景|片段|案例|例子|人设|角色|人物|设定|资料|内容|参考|写法|描写|设计)+$/u;

const STOP_TOKENS = new Set([
  "的",
  "了",
  "是",
  "有",
  "在",
  "和",
  "与",
  "或",
  "被",
  "把",
  "将",
  "会",
  "能",
  "可以",
  "谁",
  "怎么",
  "什么",
  "哪些",
  "哪位",
  "为何",
  "如何",
  "是否",
  "为什么",
  "请问",
  "一下",
  "这个",
  "那个",
  "一些",
  "一点",
  "之类",
  "相关",
  "关于",
  "比如",
  "例如",
  "作品",
  "小说",
  "书中",
  "故事",
  "情节",
  "桥段",
  "人物",
  "角色",
  "人设",
  "设定",
  "参考"
]);

export function normalizeTextV2(text: string): string {
  if (typeof text !== "string") return "";
  return getSimplifyConverter()(text.normalize("NFKC").toLowerCase())
    .replace(/\s+/g, " ")
    .trim();
}

export function extractQueryCore(rawQuery: string): string {
  const norm = normalizeTextV2(rawQuery)
    .replace(/[？?！!。，、；：""''（）()【】[\]]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return "";
  let stripped = norm.replace(QUESTION_FRAMING_PATTERN, "").trim();
  const withoutTrailing = stripped.replace(TRAILING_META_PATTERN, "").trim();
  if (withoutTrailing.length >= 2) {
    stripped = withoutTrailing;
  }
  return stripped || norm;
}

/**
 * Hybrid CJK tokenizer for FTS5 indexing:
 * emits Intl.Segmenter multi-char words plus overlapping CJK 2-char bigrams.
 */
export function tokenizeForIndex(text: string): string[] {
  const norm = normalizeTextV2(text);
  if (!norm) return [];
  const tokens = new Set<string>();

  for (const part of segmenter.segment(norm)) {
    const matches = part.segment.match(WORD_PATTERN);
    if (!matches) continue;
    for (const word of matches) {
      if (word.length >= 2 && word.length <= 24) {
        tokens.add(word);
      } else if (/^[a-z0-9]+$/u.test(word) && word.length >= 1) {
        tokens.add(word);
      }
    }
  }

  for (const match of norm.matchAll(HAN_RUN_PATTERN)) {
    const run = match[0];
    for (let i = 0; i <= run.length - 2; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return [...tokens];
}

export function extractSearchTermsV2(rawQuery: string, extraKeywords: string[] = []): string[] {
  const core = extractQueryCore(rawQuery);
  const sources = [core, ...extraKeywords.map((k) => normalizeTextV2(k))].filter(Boolean);
  const terms = new Set<string>();

  for (const src of sources) {
    for (const part of segmenter.segment(src)) {
      const matches = part.segment.match(WORD_PATTERN);
      if (!matches) continue;
      for (const word of matches) {
        if (word.length >= 2 && !STOP_TOKENS.has(word)) {
          terms.add(word);
        } else if (/^[a-z0-9]+$/u.test(word) && word.length >= 2) {
          terms.add(word);
        }
      }
    }
    for (const match of src.matchAll(HAN_RUN_PATTERN)) {
      const run = match[0];
      for (let i = 0; i <= run.length - 2; i++) {
        const bg = run.slice(i, i + 2);
        if (
          !STOP_TOKENS.has(bg) &&
          !bg.includes("的") &&
          !bg.includes("了") &&
          !bg.includes("有") &&
          !bg.includes("是")
        ) {
          terms.add(bg);
        }
      }
    }
  }

  return [...terms].slice(0, 36);
}

export function buildFtsMatchExpression(terms: readonly string[]): string | null {
  const safe = terms
    .map((t) => t.replace(/"/g, "").trim())
    .filter((t) => t.length >= 2 || /^[a-z0-9]{2,}$/u.test(t));
  if (safe.length === 0) return null;
  return safe.map((t) => `"${t}"`).join(" OR ");
}

export function parseOrdinalInput(val?: string | number | null): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    const n = Math.trunc(val);
    return n >= 1 ? n : null;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^\d+$/u.test(trimmed)) {
      const n = Number(trimmed);
      return n >= 1 ? n : null;
    }
    const pMatch = /^p0*(\d+)$/i.exec(trimmed);
    if (pMatch) {
      const n = Number(pMatch[1]);
      return n >= 1 ? n : null;
    }
  }
  return null;
}

export function buildExcerptSnippet(rawText: string, terms: readonly string[], maxLen = 220): string {
  const clean = rawText.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const normClean = normalizeTextV2(clean);
  let bestIdx = -1;
  for (const term of terms) {
    const idx = normClean.indexOf(term);
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }
  if (bestIdx <= 0) {
    return `${clean.slice(0, maxLen).trimEnd()}…`;
  }
  const start = Math.max(0, bestIdx - 48);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}
