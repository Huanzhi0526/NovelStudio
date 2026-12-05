import { stripInlineColorTags } from "./editor-formatting";
import { stripExpansionPrompts } from "./expansion-selection";
import type { ExpansionSyntaxOptions } from "./types";

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const OBSIDIAN_COMMENT_RE = /%%[\s\S]*?%%/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const EMBED_RE = /!\[\[[^\]]*\]\]/g;
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;
const ASCII_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export interface CleanMarkdownOptions {
  stripFrontmatter?: boolean;
}

export type FrontmatterValue = string | string[];

export interface ParsedFrontmatterResult {
  frontmatter: Record<string, FrontmatterValue>;
  body: string;
}

function normalizeNoteBasename(target: string): string {
  const withoutHeading = target.split("#")[0].trim();
  const slashIdx = Math.max(withoutHeading.lastIndexOf("/"), withoutHeading.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? withoutHeading.slice(slashIdx + 1) : withoutHeading;
  return base.replace(/\.md$/i, "").trim();
}

function replaceWikiLinks(text: string): string {
  return text.replace(WIKILINK_RE, (_full, inner: string) => {
    const pipeIdx = inner.indexOf("|");
    if (pipeIdx >= 0) {
      const display = inner.slice(pipeIdx + 1).trim();
      if (display) return display;
      return normalizeNoteBasename(inner.slice(0, pipeIdx));
    }
    return normalizeNoteBasename(inner);
  });
}

export function parseSimpleFrontmatter(raw: string): ParsedFrontmatterResult {
  if (!raw || typeof raw !== "string") {
    return { frontmatter: {}, body: "" };
  }
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return { frontmatter: {}, body: normalized };

  const fmText = match[1];
  const body = normalized.slice(match[0].length);
  const frontmatter: Record<string, FrontmatterValue> = {};
  const lines = fmText.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i].trim());
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (val.startsWith("[") && val.endsWith("]")) {
      frontmatter[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
    } else if (val) {
      frontmatter[key] = val.replace(/^['"]|['"]$/g, "");
    } else {
      const listItems: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const sub = lines[j];
        const listMatch = /^\s+-\s+(.*)$/.exec(sub);
        if (listMatch) {
          const cleaned = listMatch[1].trim().replace(/^['"]|['"]$/g, "");
          if (cleaned) listItems.push(cleaned);
          i = j;
        } else if (sub.trim() === "" || /^\s*#/.test(sub)) {
          i = j;
        } else {
          break;
        }
      }
      frontmatter[key] = listItems.length > 0 ? listItems : "";
    }
  }

  return { frontmatter, body };
}

export function extractAliasesFromFrontmatter(
  frontmatter: Readonly<Record<string, FrontmatterValue>>
): string[] {
  const aliases: string[] = [];
  for (const key of ["aliases", "alias"] as const) {
    const val = frontmatter[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        const cleaned = item.trim();
        if (cleaned) aliases.push(cleaned);
      }
    } else if (typeof val === "string") {
      const cleaned = val.trim();
      if (cleaned) aliases.push(cleaned);
    }
  }
  return Array.from(new Set(aliases));
}

export function parseFrontmatterAliases(raw: string): string[] {
  if (!raw || typeof raw !== "string") return [];
  const match = raw.replace(/^\uFEFF/, "").match(FRONTMATTER_RE);
  if (!match) return [];
  const yamlMatch = match[0].match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!yamlMatch) return [];

  const lines = yamlMatch[1].split(/\r?\n/);
  const aliases: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inlineMatch = line.match(/^(?:aliases|alias)\s*:\s*(.*)$/i);
    if (!inlineMatch) continue;
    const rest = inlineMatch[1].trim();
    if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1);
      for (const item of inner.split(",")) {
        const cleaned = item.trim().replace(/^["']|["']$/g, "");
        if (cleaned) aliases.push(cleaned);
      }
    } else if (rest) {
      const cleaned = rest.replace(/^["']|["']$/g, "");
      if (cleaned) aliases.push(cleaned);
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const sub = lines[j];
        const listMatch = sub.match(/^\s+-\s+(.*)$/);
        if (listMatch) {
          const cleaned = listMatch[1].trim().replace(/^["']|["']$/g, "");
          if (cleaned) aliases.push(cleaned);
        } else if (sub.trim() === "" || /^\s*#/.test(sub)) {
          continue;
        } else {
          break;
        }
      }
    }
  }

  return Array.from(new Set(aliases));
}

export function extractWikiLinks(raw: string): string[] {
  if (!raw || typeof raw !== "string") return [];
  const results: string[] = [];
  const seen = new Set<string>();
  const re = /\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > 0 && raw[m.index - 1] === "!") continue;
    const inner = m[1];
    const pipeIdx = inner.indexOf("|");
    const target = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner;
    const base = normalizeNoteBasename(target);
    if (base && !seen.has(base)) {
      seen.add(base);
      results.push(base);
    }
  }
  return results;
}

export function cleanMarkdownForPrompt(
  raw: string,
  options: CleanMarkdownOptions = {}
): string {
  if (!raw || typeof raw !== "string") return "";
  const { stripFrontmatter = true } = options;

  let text = raw.replace(/^\uFEFF/, "");
  if (stripFrontmatter) {
    text = text.replace(FRONTMATTER_RE, "");
  }
  text = text.replace(OBSIDIAN_COMMENT_RE, "");
  text = text.replace(HTML_COMMENT_RE, "");
  text = stripInlineColorTags(text);
  text = text.replace(EMBED_RE, "");
  text = replaceWikiLinks(text);

  text = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

function stripInlineMarkdownFormatting(line: string): string {
  let out = line;
  // Markdown images and links
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Inline code
  out = out.replace(/`([^`\n]+)`/g, "$1");
  // Bold / italic / strikethrough / highlight
  out = out.replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1");
  out = out.replace(/___([^_\n]+)___/g, "$1");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "$1");
  out = out.replace(/__([^_\n]+)__/g, "$1");
  out = out.replace(/~~([^~\n]+)~~/g, "$1");
  out = out.replace(/==([^=\n]+)==/g, "$1");
  out = out.replace(/\*([^*\n]+)\*/g, "$1");
  out = out.replace(/(^|[^\w])_([^_\n]+)_([^\w]|$)/g, "$1$2$3");
  return out;
}

const DEFAULT_PURE_COPY_EXPANSION_OPTIONS: ExpansionSyntaxOptions = {
  syntax: "prefixed",
  prefix: "AI"
};

/**
 * Cleans chapter Markdown into pure web-novel prose suitable for one-click copy
 * and net word counting: removes frontmatter, headings `#`, formatting markers,
 * wikilink syntax (keeping display text), comments, embeds, and un-adopted expansion brackets.
 * Defaults to stripping prefixed prompts (`(AI: ...)`) so ordinary parenthetical prose is preserved.
 */
export function cleanMarkdownForPureCopy(
  raw: string,
  expansionOptions: ExpansionSyntaxOptions = DEFAULT_PURE_COPY_EXPANSION_OPTIONS
): string {
  if (!raw || typeof raw !== "string") return "";

  let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  text = text.replace(FRONTMATTER_RE, "");
  text = text.replace(OBSIDIAN_COMMENT_RE, "");
  text = text.replace(HTML_COMMENT_RE, "");
  text = stripInlineColorTags(text);
  text = text.replace(EMBED_RE, "");
  text = stripExpansionPrompts(text, expansionOptions);
  text = replaceWikiLinks(text);

  const cleanedLines: string[] = [];
  for (const rawLine of text.split("\n")) {
    if (/^[ \t]*(?:```|~~~)/.test(rawLine)) {
      continue;
    }
    if (/^[ \t]*(?:[-*_][ \t]*){3,}$/.test(rawLine)) {
      continue;
    }
    let line = rawLine.replace(/^[ \t]*#{1,6}[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "");
    line = line.replace(/^[ \t]*(?:>[ \t]?)+/, "");
    line = stripInlineMarkdownFormatting(line);
    line = line.replace(/[ \t]+$/, "");
    cleanedLines.push(line);
  }

  return cleanedLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function countGapCharacters(segment: string): number {
  let count = 0;
  for (const ch of segment) {
    if (!/\s/u.test(ch)) {
      count++;
    }
  }
  return count;
}

/**
 * Counts net novel words after stripping Markdown formatting, comments, embeds,
 * and un-adopted expansion prompt brackets.
 * Each CJK / non-ASCII character or punctuation mark counts as 1;
 * each contiguous ASCII alphanumeric word counts as 1.
 */
export function countNovelNetWords(
  raw: string,
  expansionOptions?: ExpansionSyntaxOptions
): number {
  const pure = cleanMarkdownForPureCopy(raw, expansionOptions);
  if (!pure) return 0;

  let count = 0;
  let lastIndex = 0;
  ASCII_WORD_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ASCII_WORD_RE.exec(pure)) !== null) {
    if (match.index > lastIndex) {
      count += countGapCharacters(pure.slice(lastIndex, match.index));
    }
    count += 1;
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < pure.length) {
    count += countGapCharacters(pure.slice(lastIndex));
  }

  return count;
}
