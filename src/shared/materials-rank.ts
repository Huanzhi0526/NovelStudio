import {
  cleanMarkdownForPrompt,
  extractWikiLinks,
  parseFrontmatterAliases
} from "./markdown-clean";
import type {
  MaterialCandidate,
  MaterialKind,
  ResolvedMaterial
} from "./types";

export interface RankMaterialsOptions {
  prompt: string;
  before: string;
  after: string;
  maxTotalChars?: number;
  maxNoteChars?: number;
  maxNotes?: number;
}

export interface ChapterWindowContext {
  before: string;
  after: string;
  earlierTextOmitted: boolean;
  laterTextOmitted: boolean;
}

export interface BudgetedMaterial {
  type: string;
  title: string;
  text: string;
}

export interface MaterialBudgetItem {
  title?: string;
  name?: string;
  text?: string;
  excerpt?: string;
  type?: string;
  kind?: MaterialKind;
  selected?: boolean;
}

const CHAPTER_BUDGET = 5200;
const MATERIAL_BUDGET = 3400;
const GENERIC_NAMES = new Set([
  "大纲",
  "角色",
  "人物",
  "设定",
  "资料",
  "世界观",
  "细纲",
  "剧情",
  "索引",
  "总览"
]);
const KIND_DEFAULT_LABEL: Record<MaterialKind, string> = {
  outline: "大纲",
  character: "角色",
  setting: "设定"
};
const SENTENCE_END_RE = /[。！？；.!?;\n][”’」』"']{0,2}$/u;

export function classifyMaterialKind(
  relPath: string,
  frontmatterKind?: unknown
): MaterialKind {
  if (
    frontmatterKind === "outline" ||
    frontmatterKind === "character" ||
    frontmatterKind === "setting"
  ) {
    return frontmatterKind;
  }
  const normalized = relPath.replace(/\\/g, "/").toLowerCase();
  if (
    normalized.includes("大纲") ||
    normalized.includes("细纲") ||
    normalized.includes("剧情") ||
    normalized.includes("outline")
  ) {
    return "outline";
  }
  if (
    normalized.includes("角色") ||
    normalized.includes("人设") ||
    normalized.includes("人物") ||
    normalized.includes("character")
  ) {
    return "character";
  }
  return "setting";
}

function normalizeMatchTerm(term: string): string {
  return term.trim().toLowerCase();
}

function splitCandidateNames(name: string, aliases: string[]): string[] {
  const parts: string[] = [];
  const pushTerm = (t: string) => {
    const trimmed = t.trim();
    if (!trimmed || GENERIC_NAMES.has(trimmed)) return;
    parts.push(trimmed);
  };

  pushTerm(name);
  for (const piece of name.split(/[\s:：·（）()、/|\-—]+/u)) {
    if (piece.length >= 2 && piece.length <= 24) {
      pushTerm(piece);
    }
  }
  for (const alias of aliases) {
    pushTerm(alias);
  }
  return Array.from(new Set(parts));
}

function truncateExcerpt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
    end--;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

export function rankAndSelectMaterials(
  candidates: MaterialCandidate[],
  options: RankMaterialsOptions
): ResolvedMaterial[] {
  const {
    prompt = "",
    before = "",
    after = "",
    maxTotalChars = 3400,
    maxNoteChars = 720,
    maxNotes = 7
  } = options;

  const scene = `${before.slice(-1600)}\n${after.slice(0, 900)}`;
  const promptLinks = new Set(extractWikiLinks(prompt).map(normalizeMatchTerm));
  const sceneLinks = new Set(extractWikiLinks(scene).map(normalizeMatchTerm));
  const promptLower = prompt.toLowerCase();
  const sceneLower = scene.toLowerCase();

  const buckets: Record<MaterialKind, ResolvedMaterial[]> = {
    outline: [],
    character: [],
    setting: []
  };

  for (const item of candidates) {
    const cleaned = cleanMarkdownForPrompt(item.rawContent);
    if (!cleaned) continue;

    const kind = classifyMaterialKind(item.path, item.frontmatterKind);
    const aliases = item.aliases?.length
      ? item.aliases
      : parseFrontmatterAliases(item.rawContent);
    const matchTerms = splitCandidateNames(item.name, aliases);

    let score = 0;
    let matchedBy: ResolvedMaterial["matchedBy"] = "fallback";

    const linkTerms = [item.name, ...aliases].map(normalizeMatchTerm).filter(Boolean);
    const hasPromptLink = linkTerms.some((t) => promptLinks.has(t));
    const hasSceneLink = linkTerms.some((t) => sceneLinks.has(t));

    if (hasPromptLink) {
      score += 10;
      matchedBy = "wikilink";
    }
    if (hasSceneLink) {
      score += 10;
      matchedBy = "wikilink";
    }

    let inPromptMention = false;
    let inSceneMention = false;
    for (const term of matchTerms) {
      const lower = term.toLowerCase();
      if (lower.length < 2) continue;
      if (promptLower.includes(lower)) inPromptMention = true;
      if (sceneLower.includes(lower)) inSceneMention = true;
    }

    if (inPromptMention) {
      score += 3;
      if (matchedBy === "fallback") matchedBy = "mention";
    }
    if (inSceneMention) {
      score += 1;
      if (matchedBy === "fallback") matchedBy = "mention";
    }

    buckets[kind].push({
      path: item.path,
      name: item.name,
      kind,
      title: item.name || KIND_DEFAULT_LABEL[kind],
      excerpt: truncateExcerpt(cleaned, maxNoteChars),
      score,
      matchedBy,
      selected: false
    });
  }

  for (const kind of Object.keys(buckets) as MaterialKind[]) {
    buckets[kind].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  }

  const ordered: ResolvedMaterial[] = [];
  const pickedPaths = new Set<string>();
  for (const kind of ["outline", "character", "setting"] as MaterialKind[]) {
    const first = buckets[kind][0];
    if (first) {
      ordered.push(first);
      pickedPaths.add(first.path);
    }
  }

  const remainingAll = [
    ...buckets.outline,
    ...buckets.character,
    ...buckets.setting
  ]
    .filter((item) => !pickedPaths.has(item.path))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  for (const item of remainingAll) {
    ordered.push(item);
  }

  let budget = maxTotalChars;
  let count = 0;
  for (const item of ordered) {
    if (count >= maxNotes) break;
    const cost = item.title.length + item.excerpt.length + 20;
    if (budget - cost < 0 && count > 0) continue;
    item.selected = true;
    budget -= cost;
    count++;
  }

  return ordered;
}

/**
 * Slices `text[start..end]` without splitting UTF-16 surrogate pairs.
 */
export function excerpt(text: string, start: number, end: number): string {
  let s = Math.max(0, start);
  let e = Math.min(text.length, end);
  if (s < text.length && text.charCodeAt(s) >= 0xdc00 && text.charCodeAt(s) <= 0xdfff) {
    s++;
  }
  if (e > 0 && e < text.length && text.charCodeAt(e) >= 0xdc00 && text.charCodeAt(e) <= 0xdfff) {
    e--;
  }
  return text.slice(s, Math.max(s, e));
}

export function chapterContext(
  text: string,
  range: { from: number; to: number }
): ChapterWindowContext {
  const later = Math.max(0, text.length - range.to);
  const left = Math.min(range.from, Math.max(3400, CHAPTER_BUDGET - later));
  const right = Math.min(later, CHAPTER_BUDGET - left);
  return {
    before: excerpt(text, range.from - left, range.from),
    after: excerpt(text, range.to, range.to + right),
    earlierTextOmitted: left < range.from,
    laterTextOmitted: right < later
  };
}

function leadingClause(text: string): string {
  return text.split(/[，、,：:。！？；.!?;\n]/u, 1)[0].trim();
}

function repeatedClause(generated: string, existing: string): boolean {
  const a = leadingClause(generated);
  const b = leadingClause(existing);
  if (Math.min(a.length, b.length) < 6 || Math.max(a.length, b.length) > 80) {
    return false;
  }
  if (a === b) return true;
  const [longer, shorter] = a.length > b.length ? [a, b] : [b, a];
  if (
    longer.length - shorter.length !== 1 ||
    longer.slice(0, 2) !== shorter.slice(0, 2) ||
    longer.slice(-2) !== shorter.slice(-2)
  ) {
    return false;
  }
  let index = 2;
  while (longer[index] === shorter[index]) index++;
  return longer.slice(index + 1) === shorter.slice(index);
}

/**
 * Removes duplicated leading/trailing sentences echoed from surrounding context.
 */
export function trimRepeatedContext(
  generated: string,
  context: { before: string; after: string }
): string {
  let text = generated;
  const left = context.before.trimEnd();
  const right = context.after.trimStart();

  for (let length = Math.min(320, left.length); length >= 8; length--) {
    const start = left.length - length;
    const overlap = left.slice(start);
    if (
      SENTENCE_END_RE.test(overlap) &&
      (start === 0 || SENTENCE_END_RE.test(left.slice(Math.max(0, start - 3), start))) &&
      text.startsWith(overlap)
    ) {
      text = text.slice(length).trimStart();
      break;
    }
  }

  for (let length = Math.min(320, right.length); length >= 8; length--) {
    const overlap = right.slice(0, length);
    if (SENTENCE_END_RE.test(overlap) && text.endsWith(overlap)) {
      text = text.slice(0, -length).trimEnd();
      break;
    }
  }

  const lastSentence = text.match(
    /[^。！？；.!?;\n]+[。！？；.!?;]*[”’」』"']{0,2}$/u
  )?.[0];
  if (lastSentence && repeatedClause(lastSentence.trimStart(), right)) {
    text = text.slice(0, -lastSentence.length).trimEnd();
  }

  return text;
}

export function cleanContextSegment(
  segment: string,
  options: { stripFrontmatter?: boolean } = {}
): string {
  const { stripFrontmatter = false } = options;
  let text = String(segment ?? "").replace(/\r\n?/g, "\n");
  if (stripFrontmatter) {
    text = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "");
  }
  text = text
    .replace(/%%[\s\S]*?%%/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, "$2")
    .replace(/\[\[([^\]\n]+)\]\]/g, "$1");
  if (stripFrontmatter) {
    text = text.replace(/^\n+/, "");
  }
  return text;
}

export function budgetMaterials(
  materials: ReadonlyArray<MaterialBudgetItem> = []
): BudgetedMaterial[] {
  if (!Array.isArray(materials as unknown) || materials.length === 0) return [];
  let remaining = MATERIAL_BUDGET;
  const result: BudgetedMaterial[] = [];

  for (const item of materials) {
    if (!item || item.selected === false) continue;
    const rawTitle = String(item.title ?? item.name ?? "").trim();
    const rawBody = cleanMarkdownForPrompt(String(item.text ?? item.excerpt ?? ""), {
      stripFrontmatter: true
    });
    if (!rawBody) continue;
    const fallbackTitle = rawTitle || "参考资料";
    const title = excerpt(fallbackTitle, 0, Math.min(110, fallbackTitle.length));
    const cap = Math.min(720, remaining - title.length - 20);
    if (cap < 72) break;
    const body = excerpt(rawBody, 0, Math.min(cap, rawBody.length));
    remaining -= title.length + body.length + 20;
    const type = item.type || (item.kind ? KIND_DEFAULT_LABEL[item.kind] : undefined) || "设定";
    result.push({ type, title, text: body });
    if (result.length >= 7) break;
  }

  return result;
}
