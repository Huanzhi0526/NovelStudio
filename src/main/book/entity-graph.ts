import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type {
  EntityDictionaryItem,
  EntityGraphData,
  EntityGraphLink,
  EntityGraphNode,
  ExpansionSyntaxOptions,
  WorkspaceMode
} from "../../shared/types";
import {
  compileEntityMatcher,
  findFirstEntityOccurrencesInText,
  isGenericEntityTerm
} from "../../shared/entity-matcher";
import {
  cleanMarkdownForPrompt,
  extractAliasesFromFrontmatter,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import { classifyMaterialKind } from "../../shared/materials-rank";
import { isSameOrInside, isStrictlyInside, SandboxError } from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

const ENTITY_CORE_FOLDERS = new Set(["人物", "人设", "角色", "设定", "世界观", "资料"]);
const OUTLINE_FOLDERS = new Set(["大纲"]);
const SKIP_DIRS = new Set([".git", ".obsidian", ".trash", ".novel-studio", "node_modules", "正文"]);

interface ParsedYamlRelation {
  target: string;
  label?: string;
}

interface ParsedEntityFile {
  node: EntityGraphNode;
  raw: string;
  body: string;
  name: string;
}

function toPosixRel(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).split(/[\\/]+/).join("/");
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "").trim();
}

function normalizeTargetToken(rawTarget: string): string {
  let clean = stripQuotes(rawTarget);
  const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(clean);
  if (wikiMatch) {
    clean = wikiMatch[1];
  }
  const pipeIdx = clean.indexOf("|");
  if (pipeIdx >= 0) {
    clean = clean.slice(0, pipeIdx);
  }
  const hashIdx = clean.indexOf("#");
  if (hashIdx >= 0) {
    clean = clean.slice(0, hashIdx);
  }
  return clean.trim().replace(/\\/g, "/");
}

function summarizeCard(raw: string, maxChars = 180): string {
  const cleaned = cleanMarkdownForPrompt(raw, { stripFrontmatter: true })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  let end = maxChars - 1;
  if (end > 0 && cleaned.charCodeAt(end - 1) >= 0xd800 && cleaned.charCodeAt(end - 1) <= 0xdbff) {
    end--;
  }
  return `${cleaned.slice(0, Math.max(0, end)).trimEnd()}…`;
}

/**
 * Extracts YAML frontmatter `relations:` entries supporting both quoted wikilinks and plain names.
 */
export function parseYamlFrontmatterRelations(raw: string): ParsedYamlRelation[] {
  if (!raw || typeof raw !== "string") return [];
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!fmMatch) return [];

  const lines = fmMatch[1].split("\n");
  const relations: ParsedYamlRelation[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!/^relations\s*:\s*(?:#.*)?$/i.test(lines[i].trim())) continue;

    let current: ParsedYamlRelation | null = null;
    const flushCurrent = () => {
      if (current && current.target.trim()) {
        relations.push({
          target: current.target.trim(),
          ...(current.label?.trim() ? { label: current.label.trim() } : {})
        });
      }
      current = null;
    };

    for (let j = i + 1; j < lines.length; j++) {
      const sub = lines[j];
      if (!sub.trim() || /^\s*#/.test(sub)) {
        i = j;
        continue;
      }
      if (!/^\s/.test(sub)) {
        break;
      }
      i = j;

      const listItemMatch = /^\s+-\s*(.*)$/.exec(sub);
      if (listItemMatch) {
        flushCurrent();
        const rest = listItemMatch[1].trim();
        const inlineKv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rest);
        if (inlineKv) {
          const k = inlineKv[1].toLowerCase();
          const v = stripQuotes(inlineKv[2]);
          current = { target: k === "target" ? v : "", ...(k === "label" && v ? { label: v } : {}) };
        } else if (rest) {
          current = { target: stripQuotes(rest) };
        } else {
          current = { target: "" };
        }
        continue;
      }

      const propMatch = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(sub);
      if (propMatch && current) {
        const key = propMatch[1].toLowerCase();
        const val = stripQuotes(propMatch[2]);
        if (key === "target") {
          current.target = val;
        } else if (key === "label" && val) {
          current.label = val;
        }
      }
    }

    flushCurrent();
  }

  return relations;
}

/**
 * Extracts `[[target]]` wikilinks and optional trailing parenthetical relation labels,
 * such as `[[林晚]]（师妹）` or `[[寒霜剑]](本命法宝)`.
 */
export function extractBodyWikiLinkRelations(body: string): Array<{ target: string; label?: string }> {
  if (!body || typeof body !== "string") return [];
  const results: Array<{ target: string; label?: string }> = [];
  const re = /\[\[([^\]]+)\]\](?:[ \t]*[（(]([^）)\r\n]{1,36})[）)])?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    if (match.index > 0 && body[match.index - 1] === "!") continue;
    const inner = match[1];
    const pipeIdx = inner.indexOf("|");
    const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).split("#")[0].trim();
    if (!target) continue;
    const label = match[2]?.trim();
    results.push({ target, ...(label ? { label } : {}) });
  }
  return results;
}

function collectEntityFiles(
  realWorkspaceRoot: string,
  realBookRoot: string,
  includeOutline: boolean
): ParsedEntityFile[] {
  const allowedTopFolders = new Set(ENTITY_CORE_FOLDERS);
  if (includeOutline) {
    for (const f of OUTLINE_FOLDERS) allowedTopFolders.add(f);
  }

  const collected: ParsedEntityFile[] = [];
  const topEntries = readdirSync(realBookRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );

  const walkFolder = (dirReal: string) => {
    const entries = readdirSync(dirReal, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
      const fullPath = join(dirReal, entry.name);
      let realEntry: string;
      let st;
      try {
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isStrictlyInside(realBookRoot, realEntry)) continue;
      if (st.isDirectory()) {
        walkFolder(realEntry);
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        let raw = "";
        try {
          raw = readFileSync(realEntry, "utf8");
        } catch {
          continue;
        }
        const bookRelPath = toPosixRel(realBookRoot, realEntry);
        const workspaceRelPath = toPosixRel(realWorkspaceRoot, realEntry);
        const { frontmatter, body } = parseSimpleFrontmatter(raw);
        const name = basename(entry.name, ".md");
        const title =
          typeof frontmatter.title === "string" && frontmatter.title.trim()
            ? frontmatter.title.trim()
            : name;
        const aliases = extractAliasesFromFrontmatter(frontmatter);
        const kind = classifyMaterialKind(bookRelPath, frontmatter.kind);
        if (!includeOutline && kind === "outline" && OUTLINE_FOLDERS.has(bookRelPath.split("/")[0] ?? "")) {
          continue;
        }
        collected.push({
          node: {
            id: bookRelPath,
            title,
            bookRelPath,
            workspaceRelPath,
            kind,
            aliases,
            summary: summarizeCard(body, 180),
            degree: 0
          },
          raw,
          body,
          name
        });
      }
    }
  };

  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    if (!allowedTopFolders.has(entry.name)) continue;
    let realFolder: string;
    try {
      realFolder = realpathSync(join(realBookRoot, entry.name));
    } catch {
      continue;
    }
    if (!isStrictlyInside(realBookRoot, realFolder)) continue;
    walkFolder(realFolder);
  }

  return collected;
}

/**
 * Builds the lightweight entity relationship graph for one novel book.
 * Defaults to 人物/ and 设定/ cards only, optionally including 大纲/ when `includeOutline` is true.
 */
export function buildBookEntityGraph(
  workspaceRoot: string,
  bookRoot: string,
  _mode: WorkspaceMode,
  bookId: string,
  opts: { includeOutline?: boolean; expansionOptions?: ExpansionSyntaxOptions } = {}
): EntityGraphData {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const includeOutline = Boolean(opts.includeOutline);
  const parsedFiles = collectEntityFiles(realWorkspaceRoot, realBookRoot, includeOutline);

  const byBookRelNoExt = new Map<string, EntityGraphNode>();
  const byWorkspaceRelNoExt = new Map<string, EntityGraphNode>();
  const byTermLower = new Map<string, EntityGraphNode[]>();

  const addTerm = (term: string, node: EntityGraphNode) => {
    const key = term.trim().toLowerCase();
    if (!key) return;
    const list = byTermLower.get(key) ?? [];
    if (!list.includes(node)) {
      list.push(node);
      byTermLower.set(key, list);
    }
  };

  for (const item of parsedFiles) {
    const { node, name } = item;
    byBookRelNoExt.set(node.bookRelPath.replace(/\.md$/i, "").toLowerCase(), node);
    byWorkspaceRelNoExt.set(node.workspaceRelPath.replace(/\.md$/i, "").toLowerCase(), node);
    addTerm(name, node);
    addTerm(node.title, node);
    for (const alias of node.aliases) {
      addTerm(alias, node);
    }
  }

  const resolveTargets = (rawTarget: string): EntityGraphNode[] => {
    const clean = normalizeTargetToken(rawTarget);
    if (!clean) return [];
    const noExt = clean.replace(/\.md$/i, "").replace(/^\/+/, "").toLowerCase();
    const exactBook = byBookRelNoExt.get(noExt);
    if (exactBook) return [exactBook];
    const exactWs = byWorkspaceRelNoExt.get(noExt);
    if (exactWs) return [exactWs];
    const slashIdx = noExt.lastIndexOf("/");
    const base = (slashIdx >= 0 ? noExt.slice(slashIdx + 1) : noExt).trim();
    return base ? (byTermLower.get(base) ?? []) : [];
  };

  interface MergedLinkAcc {
    id: string;
    source: string;
    target: string;
    origin: "yaml_relation" | "wikilink";
    labels: string[];
  }

  const linkMap = new Map<string, MergedLinkAcc>();

  const recordEdge = (
    sourceId: string,
    targetId: string,
    origin: "yaml_relation" | "wikilink",
    label?: string
  ) => {
    if (sourceId === targetId) return;
    const key = `${sourceId}-->${targetId}`;
    let acc = linkMap.get(key);
    if (!acc) {
      acc = {
        id: key,
        source: sourceId,
        target: targetId,
        origin,
        labels: []
      };
      linkMap.set(key, acc);
    } else if (origin === "yaml_relation") {
      acc.origin = "yaml_relation";
    }
    const cleanLabel = label?.trim();
    if (cleanLabel && !acc.labels.includes(cleanLabel)) {
      if (origin === "yaml_relation") {
        acc.labels.unshift(cleanLabel);
      } else {
        acc.labels.push(cleanLabel);
      }
    }
  };

  const byEntityTermLower = new Map<string, EntityDictionaryItem>();
  for (const item of parsedFiles) {
    const candidates = [item.name, item.node.title, ...item.node.aliases];
    for (const rawTerm of candidates) {
      const term = rawTerm.trim();
      if (term.length < 2 || isGenericEntityTerm(term)) continue;
      const key = term.toLowerCase();
      if (!byEntityTermLower.has(key)) {
        byEntityTermLower.set(key, {
          term,
          relPath: item.node.id,
          bookRelPath: item.node.bookRelPath,
          title: item.node.title,
          kind: item.node.kind,
          summary: item.node.summary,
          aliases: item.node.aliases
        });
      }
    }
  }
  const graphEntities = Array.from(byEntityTermLower.values()).sort(
    (a, b) => b.term.length - a.term.length || a.term.localeCompare(b.term, "zh-CN")
  );
  const compiledMatcher = compileEntityMatcher(graphEntities);

  for (const item of parsedFiles) {
    const yamlRelations = parseYamlFrontmatterRelations(item.raw);
    for (const rel of yamlRelations) {
      for (const targetNode of resolveTargets(rel.target)) {
        recordEdge(item.node.id, targetNode.id, "yaml_relation", rel.label);
      }
    }

    const bodyLinks = extractBodyWikiLinkRelations(item.body);
    for (const rel of bodyLinks) {
      for (const targetNode of resolveTargets(rel.target)) {
        recordEdge(item.node.id, targetNode.id, "wikilink", rel.label);
      }
    }

    const autoMentions = findFirstEntityOccurrencesInText(item.raw, graphEntities, {
      selfRelPath: item.node.id,
      compiledMatcher,
      expansionOptions: opts.expansionOptions
    });
    for (const mention of autoMentions) {
      recordEdge(item.node.id, mention.entity.relPath, "wikilink");
    }
  }

  const links: EntityGraphLink[] = Array.from(linkMap.values()).map((acc) => ({
    id: acc.id,
    source: acc.source,
    target: acc.target,
    origin: acc.origin,
    ...(acc.labels.length > 0 ? { label: acc.labels.join(" / ") } : {})
  }));

  const degreeMap = new Map<string, number>();
  for (const link of links) {
    degreeMap.set(link.source, (degreeMap.get(link.source) ?? 0) + 1);
    degreeMap.set(link.target, (degreeMap.get(link.target) ?? 0) + 1);
  }

  const nodes = parsedFiles.map((item) => ({
    ...item.node,
    degree: degreeMap.get(item.node.id) ?? 0
  }));

  return {
    bookId,
    includeOutline,
    nodes,
    links
  };
}
