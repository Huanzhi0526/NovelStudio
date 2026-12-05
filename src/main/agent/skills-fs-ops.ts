import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { MAX_SKILL_ENTRY_BYTES, MAX_SKILL_TOTAL_BYTES } from "./skills-archive-importer";
import {
  MAX_SKILL_LIST_FILES,
  MAX_SKILL_WALK_DEPTH,
  MAX_SKILL_WALK_NODES
} from "./skills-security";

export function assertNoSymlinkPath(baseDir: string, segments: readonly string[]): void {
  let cur = resolve(baseDir);
  if (existsSync(cur) && lstatSync(cur).isSymbolicLink()) {
    throw new Error(`禁止使用符号链接目录: ${cur}`);
  }
  for (const seg of segments) {
    cur = join(cur, seg);
    if (existsSync(cur)) {
      const lst = lstatSync(cur);
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new Error(`目标目录路径包含符号链接或非目录条目: ${seg}`);
      }
    }
  }
}

export function copySkillTreeStrict(
  srcDir: string,
  dstDir: string,
  budget = {
    files: MAX_SKILL_LIST_FILES,
    nodes: MAX_SKILL_WALK_NODES,
    bytes: MAX_SKILL_TOTAL_BYTES
  },
  depth = 0
): void {
  if (
    !existsSync(srcDir) ||
    lstatSync(srcDir).isSymbolicLink() ||
    depth > MAX_SKILL_WALK_DEPTH ||
    budget.files <= 0 ||
    budget.nodes <= 0 ||
    budget.bytes <= 0
  ) {
    return;
  }
  mkdirSync(dstDir, { recursive: true });
  const handle = opendirSync(srcDir);
  try {
    let entry = handle.readSync();
    while (entry !== null && budget.files > 0 && budget.nodes > 0 && budget.bytes > 0) {
      if (!entry.name.startsWith(".")) {
        budget.nodes -= 1;
        const srcPath = join(srcDir, entry.name);
        const dstPath = join(dstDir, entry.name);
        const lst = lstatSync(srcPath);
        if (!lst.isSymbolicLink()) {
          if (lst.isDirectory()) {
            copySkillTreeStrict(srcPath, dstPath, budget, depth + 1);
          } else if (lst.isFile() && lst.size <= MAX_SKILL_ENTRY_BYTES && lst.size <= budget.bytes) {
            budget.files -= 1;
            budget.bytes -= lst.size;
            copyFileSync(srcPath, dstPath);
            try {
              utimesSync(dstPath, lst.atime, lst.mtime);
            } catch {
              // ignore mtime preservation failure
            }
          }
        }
      }
      entry = handle.readSync();
    }
  } finally {
    handle.closeSync();
  }
}

export function stagePresetSkillDir(
  realSkillsDir: string,
  skillId: string,
  files: Readonly<Record<string, string>>
): string {
  const stagingDir = join(realSkillsDir, `.staging-${skillId}-${randomUUID()}`);
  try {
    mkdirSync(stagingDir, { recursive: true });
    for (const [relPath, content] of Object.entries(files)) {
      const target = resolve(stagingDir, ...relPath.split("/").filter(Boolean));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
    return stagingDir;
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}

export function swapStagedDirSafe(
  realParentDir: string,
  stagingDir: string,
  destDir: string,
  label: string,
  presetBackupDir?: string
): { backupDir: string | null } {
  const backupDir = presetBackupDir ?? join(realParentDir, `.backup-${label}-${randomUUID()}`);
  let movedExisting = false;
  let published = false;
  try {
    if (existsSync(destDir)) {
      const lst = lstatSync(destDir);
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new Error(`目标路径异常: ${label}`);
      }
      renameSync(destDir, backupDir);
      movedExisting = true;
    }
    renameSync(stagingDir, destDir);
    published = true;
    return { backupDir: movedExisting ? backupDir : null };
  } catch (err) {
    if (movedExisting && !existsSync(destDir) && existsSync(backupDir)) {
      try {
        renameSync(backupDir, destDir);
        movedExisting = false;
      } catch {
        // Keep backupDir intact on disk when rollback rename fails
      }
    }
    throw err;
  } finally {
    if (!published) rmSync(stagingDir, { recursive: true, force: true });
  }
}

export interface PresetMigrationJournalEntry {
  skillId: string;
  destName: string;
  stagingName: string;
  backupName: string;
}

const MIGRATION_JOURNAL_FILE = ".preset-migration-journal.json";

function isDirectChildName(name: unknown): name is string {
  return typeof name === "string" && Boolean(name) && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

export function writePresetMigrationJournal(
  realSkillsDir: string,
  entries: readonly PresetMigrationJournalEntry[]
): string {
  const journalPath = join(realSkillsDir, MIGRATION_JOURNAL_FILE);
  const tmp = `${journalPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, journalPath);
    return journalPath;
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function clearPresetMigrationJournal(realSkillsDir: string): void {
  const journalPath = join(realSkillsDir, MIGRATION_JOURNAL_FILE);
  if (existsSync(journalPath) && !lstatSync(journalPath).isSymbolicLink()) {
    rmSync(journalPath, { force: true });
  }
}

export function recoverInterruptedPresetMigration(skillsDir: string): void {
  if (!existsSync(skillsDir) || lstatSync(skillsDir).isSymbolicLink()) return;
  const realSkillsDir = realpathSync(skillsDir);
  const journalPath = join(realSkillsDir, MIGRATION_JOURNAL_FILE);
  if (!existsSync(journalPath)) return;
  const jLst = lstatSync(journalPath);
  if (jLst.isSymbolicLink() || !jLst.isFile()) return;

  try {
    const parsed = JSON.parse(readFileSync(journalPath, "utf8")) as { version?: unknown; entries?: unknown };
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return;
    let fullyRecovered = true;
    for (const raw of parsed.entries) {
      if (!raw || typeof raw !== "object") continue;
      const e = raw as Partial<PresetMigrationJournalEntry>;
      if (!isDirectChildName(e.destName) || !isDirectChildName(e.backupName) || !isDirectChildName(e.stagingName)) {
        continue;
      }
      const destDir = join(realSkillsDir, e.destName);
      const backupDir = join(realSkillsDir, e.backupName);
      const stagingDir = join(realSkillsDir, e.stagingName);
      const isSafeChild = (p: string) => {
        const rel = relative(realSkillsDir, p);
        return Boolean(rel) && !rel.startsWith("..") && basename(p) === rel;
      };
      if (!isSafeChild(destDir) || !isSafeChild(backupDir) || !isSafeChild(stagingDir)) continue;

      if (!existsSync(destDir) && existsSync(backupDir) && !lstatSync(backupDir).isSymbolicLink()) {
        try {
          renameSync(backupDir, destDir);
        } catch {
          fullyRecovered = false;
        }
      }
      if (existsSync(destDir) && existsSync(backupDir) && !lstatSync(backupDir).isSymbolicLink()) {
        try {
          rmSync(backupDir, { recursive: true, force: true });
        } catch {
          fullyRecovered = false;
        }
      }
      if (existsSync(stagingDir) && !lstatSync(stagingDir).isSymbolicLink()) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          fullyRecovered = false;
        }
      }
    }
    if (fullyRecovered) rmSync(journalPath, { force: true });
  } catch {
    // Keep journal intact for manual inspection on unexpected parse error
  }
}

export interface SkillsConfigFile {
  version: 1;
  builtinSeedVersion?: number;
  disabledGlobal: string[];
  bookOverrides: Record<string, Record<string, boolean>>;
  seededBuiltins: string[];
}

export function loadSkillsConfigStrict(
  configPath: string
): { config: SkillsConfigFile; state: "absent" | "valid" | "corrupt" } {
  const empty: SkillsConfigFile = { version: 1, disabledGlobal: [], bookOverrides: {}, seededBuiltins: [] };
  if (!existsSync(configPath)) return { config: empty, state: "absent" };
  const lst = lstatSync(configPath);
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`技能配置文件路径异常（禁止符号链接）: ${configPath}`);
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Partial<SkillsConfigFile>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.version !== 1) {
      return { config: empty, state: "corrupt" };
    }
    return {
      state: "valid",
      config: {
        version: 1,
        ...(typeof raw.builtinSeedVersion === "number" && Number.isFinite(raw.builtinSeedVersion)
          ? { builtinSeedVersion: raw.builtinSeedVersion }
          : {}),
        disabledGlobal: Array.isArray(raw.disabledGlobal)
          ? raw.disabledGlobal.filter((x): x is string => typeof x === "string")
          : [],
        bookOverrides:
          raw.bookOverrides && typeof raw.bookOverrides === "object" && !Array.isArray(raw.bookOverrides)
            ? raw.bookOverrides
            : {},
        seededBuiltins: Array.isArray(raw.seededBuiltins)
          ? raw.seededBuiltins.filter((x): x is string => typeof x === "string")
          : []
      }
    };
  } catch {
    return { config: empty, state: "corrupt" };
  }
}

export function saveSkillsConfigStrict(configPath: string, cfg: SkillsConfigFile): void {
  if (existsSync(configPath) && lstatSync(configPath).isSymbolicLink()) {
    throw new Error(`技能配置文件为符号链接，已拒绝写入: ${configPath}`);
  }
  const tmp = `${configPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, configPath);
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

export function writePresetSkillAtomic(
  realSkillsDir: string,
  destDir: string,
  skillId: string,
  files: Readonly<Record<string, string>>
): void {
  const stagingDir = stagePresetSkillDir(realSkillsDir, skillId, files);
  const { backupDir } = swapStagedDirSafe(realSkillsDir, stagingDir, destDir, skillId);
  if (backupDir && existsSync(backupDir)) {
    rmSync(backupDir, { recursive: true, force: true });
  }
}
