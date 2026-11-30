import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import { BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type { BookWritingStats } from "../../shared/types";
import { createDefaultBookPrefs, validateBookPrefs } from "./book-config-schema";
import {
  isSameOrInside,
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  walkMarkdownFiles
} from "./book-sandbox-fs";
import { resolveExistingDir } from "./workspace-scope";

const DAILY_STATS_FILENAME = "daily-stats.json";

interface DailyBookStatRecord {
  date: string;
  baselineWords: number;
  lastWords: number;
}

interface DailyStatsFileSchema {
  version: 1;
  books: Record<string, DailyBookStatRecord>;
}

export interface GetBookWritingStatsOptions {
  workspaceRoot: string;
  bookRoot: string;
  bookId: string;
  statsDir: string;
  date?: string;
}

export function formatLocalDateYmd(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function readDailyWordGoal(realBookRoot: string): number {
  const defaultGoal = createDefaultBookPrefs().dailyWordGoal;
  try {
    const prefsPath = resolveBookConfigFile(realBookRoot, BOOK_PREFS_FILENAME);
    if (!existsSync(prefsPath)) return defaultGoal;
    const realPrefs = realpathSync(prefsPath);
    if (!isStrictlyInside(realBookRoot, realPrefs)) return defaultGoal;
    const prefs = validateBookPrefs(parseJsonConfigFile(realPrefs, BOOK_PREFS_FILENAME));
    return prefs.dailyWordGoal;
  } catch {
    return defaultGoal;
  }
}

export function countBookManuscriptWords(realBookRoot: string): number {
  const manuscriptDir = join(realBookRoot, MANUSCRIPT_DIR_NAME);
  if (!existsSync(manuscriptDir) || !statSync(manuscriptDir).isDirectory()) {
    return 0;
  }
  const realManuscript = realpathSync(manuscriptDir);
  if (!isStrictlyInside(realBookRoot, realManuscript)) {
    return 0;
  }

  let total = 0;
  const emptySkip = new Set<string>();
  walkMarkdownFiles(realBookRoot, realManuscript, MANUSCRIPT_DIR_NAME, emptySkip, (realFile) => {
    try {
      const raw = readFileSync(realFile, "utf8");
      total += countNovelNetWords(raw);
    } catch {
      // ignore unreadable file
    }
  });
  return total;
}

function loadDailyStatsFile(statsPath: string): DailyStatsFileSchema {
  if (!existsSync(statsPath)) {
    return { version: 1, books: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(statsPath, "utf8")) as Partial<DailyStatsFileSchema>;
    if (!parsed || typeof parsed !== "object" || !parsed.books || typeof parsed.books !== "object") {
      return { version: 1, books: {} };
    }
    const cleanBooks: Record<string, DailyBookStatRecord> = {};
    for (const [k, v] of Object.entries(parsed.books)) {
      if (
        v &&
        typeof v === "object" &&
        typeof v.date === "string" &&
        typeof v.baselineWords === "number" &&
        Number.isFinite(v.baselineWords)
      ) {
        cleanBooks[k] = {
          date: v.date,
          baselineWords: v.baselineWords,
          lastWords: typeof v.lastWords === "number" && Number.isFinite(v.lastWords) ? v.lastWords : v.baselineWords
        };
      }
    }
    return { version: 1, books: cleanBooks };
  } catch {
    return { version: 1, books: {} };
  }
}

function saveDailyStatsFile(statsPath: string, data: DailyStatsFileSchema): void {
  const dir = resolve(statsPath, "..");
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${statsPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx"
    });
    renameSync(tmpPath, statsPath);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

/**
 * Computes total net words across 正文/** /*.md, today's word delta, and goal progress.
 * Persists daily baseline per book inside `<statsDir>/daily-stats.json`.
 */
export function getBookWritingStats(options: GetBookWritingStatsOptions): BookWritingStats {
  const realWorkspaceRoot = resolveExistingDir(options.workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(options.bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const today = options.date ?? formatLocalDateYmd();
  const totalManuscriptWords = countBookManuscriptWords(realBookRoot);
  const dailyWordGoal = readDailyWordGoal(realBookRoot);

  const statsPath = join(resolve(options.statsDir), DAILY_STATS_FILENAME);
  const store = loadDailyStatsFile(statsPath);
  const existing = store.books[realBookRoot];

  let baselineWords: number;
  if (!existing || existing.date !== today) {
    baselineWords = totalManuscriptWords;
  } else {
    baselineWords = existing.baselineWords;
  }

  const todayDelta = Math.max(0, totalManuscriptWords - baselineWords);
  store.books[realBookRoot] = {
    date: today,
    baselineWords,
    lastWords: totalManuscriptWords
  };
  saveDailyStatsFile(statsPath, store);

  const progressPercent =
    dailyWordGoal > 0 ? Math.min(999, Math.round((todayDelta / dailyWordGoal) * 100)) : 0;

  return {
    bookId: options.bookId,
    totalManuscriptWords,
    todayDelta,
    dailyWordGoal,
    progressPercent,
    date: today
  };
}

export function getBookConfigRelInfo(): string {
  return `${BOOK_CONFIG_DIR}/${BOOK_PREFS_FILENAME}`;
}
