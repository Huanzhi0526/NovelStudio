const ZH_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

const ZH_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000
};

const UNIT_RANK: Record<string, number> = {
  部: 0,
  卷: 1,
  篇: 2,
  集: 3,
  章: 4,
  回: 5,
  节: 6,
  幕: 7
};

const PROLOGUE_RE = /^(?:序卷|序章|楔子|引子|前言)(?:$|\s|[_：:·\-—.])/u;
const EPILOGUE_RE = /^(?:番外|后记|尾声|终章|附录)(?:$|\s|[_：:·\-—.])/u;
const ORDINAL_PREFIX_RE =
  /^(第)?([0-9]+|[零〇一二两三四五六七八九十百千万]+)([卷章回节集部篇幕])(.*)$/u;
const UNIT_FIRST_RE =
  /^([卷章回节集部篇幕])\s*([0-9]+|[零〇一二两三四五六七八九十百千万]+)(.*)$/u;

const ZH_COLLATOR = new Intl.Collator("zh-CN", { numeric: true });

/**
 * Parses an Arabic or Chinese numeral token (e.g. `"12"`, `"十二"`, `"一百零五"`, `"一〇二"`)
 * into a safe non-negative integer, or returns `null` when invalid or overflowing.
 */
export function parseZhOrArabicNumber(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;
  if (/^\d+$/.test(token)) {
    if (token.length > 16) return null;
    const n = Number.parseInt(token, 10);
    return Number.isSafeInteger(n) ? n : null;
  }

  let hasUnit = false;
  for (const ch of token) {
    if (ch in ZH_UNITS) {
      hasUnit = true;
    } else if (!(ch in ZH_DIGITS)) {
      return null;
    }
  }

  // Digit-by-digit form without units (e.g. `一〇一` -> 101)
  if (!hasUnit) {
    if (token.length > 15) return null;
    let val = 0;
    for (const ch of token) {
      val = val * 10 + ZH_DIGITS[ch];
      if (!Number.isSafeInteger(val)) return null;
    }
    return val;
  }

  let total = 0;
  let section = 0;
  let currentDigit = 0;
  let hasDigit = false;

  for (const ch of token) {
    if (ch in ZH_DIGITS) {
      currentDigit = ZH_DIGITS[ch];
      hasDigit = true;
      continue;
    }
    const unit = ZH_UNITS[ch];
    if (unit === 10000) {
      section = (section + (hasDigit ? currentDigit : 0)) || 1;
      total += section * 10000;
      if (!Number.isSafeInteger(total)) return null;
      section = 0;
      currentDigit = 0;
      hasDigit = false;
    } else {
      const multiplier = hasDigit ? currentDigit : unit === 10 ? 1 : 0;
      section += multiplier * unit;
      if (!Number.isSafeInteger(section)) return null;
      currentDigit = 0;
      hasDigit = false;
    }
  }

  const result = total + section + (hasDigit ? currentDigit : 0);
  return Number.isSafeInteger(result) ? result : null;
}

interface SortKeyTuple {
  /** 0 = prologue, 1 = ordinal-prefixed, 2 = plain text, 3 = epilogue/extras */
  group: number;
  unitRank: number;
  num: number;
  rest: string;
}

function buildNaturalZhSortKey(name: string): SortKeyTuple {
  const trimmed = name.trim();
  if (PROLOGUE_RE.test(trimmed)) {
    return { group: 0, unitRank: 0, num: 0, rest: trimmed };
  }

  const m1 = ORDINAL_PREFIX_RE.exec(trimmed);
  if (m1) {
    const num = parseZhOrArabicNumber(m1[2]);
    if (num !== null) {
      return {
        group: 1,
        unitRank: UNIT_RANK[m1[3]] ?? 99,
        num,
        rest: m1[4]
      };
    }
  }

  const m2 = UNIT_FIRST_RE.exec(trimmed);
  if (m2) {
    const num = parseZhOrArabicNumber(m2[2]);
    if (num !== null) {
      return {
        group: 1,
        unitRank: UNIT_RANK[m2[1]] ?? 99,
        num,
        rest: m2[3]
      };
    }
  }

  if (EPILOGUE_RE.test(trimmed)) {
    return { group: 3, unitRank: 0, num: 0, rest: trimmed };
  }
  return { group: 2, unitRank: 0, num: 0, rest: trimmed };
}

/**
 * Total-order natural Chinese/Arabic filename comparator.
 * Compares deterministic sort-key tuples so reflexivity, antisymmetry, and transitivity
 * always hold across mixed unit types (`第一卷 < 第二卷 < 第一章 < 第二章`) and plain names.
 */
export function compareNaturalZhNames(a: string, b: string): number {
  const ka = buildNaturalZhSortKey(a);
  const kb = buildNaturalZhSortKey(b);
  if (ka.group !== kb.group) return ka.group - kb.group;
  if (ka.unitRank !== kb.unitRank) return ka.unitRank - kb.unitRank;
  if (ka.num !== kb.num) return ka.num - kb.num;
  const restCmp = ZH_COLLATOR.compare(ka.rest, kb.rest);
  if (restCmp !== 0) return restCmp;
  const rawCmp = ZH_COLLATOR.compare(a, b);
  if (rawCmp !== 0) return rawCmp;
  return a < b ? -1 : a > b ? 1 : 0;
}
