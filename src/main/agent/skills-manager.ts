import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";
import { parseSimpleFrontmatter } from "../../shared/markdown-clean";
import type { SkillPackageInfo, SkillsOverviewState } from "../../shared/types";
import {
  assertValidSafeSkillId,
  importSkillFolderArchive,
  importSkillZipArchive,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MAX_SKILL_ZIP_BYTES,
  MAX_SKILL_ZIP_ENTRIES,
  resolveStrictSkillDestDir
} from "./skills-archive-importer";
import {
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved
} from "./skills-security";

export {
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved,
  MAX_SKILL_ENTRY_BYTES,
  MAX_SKILL_TOTAL_BYTES,
  MAX_SKILL_ZIP_BYTES,
  MAX_SKILL_ZIP_ENTRIES
};

interface SkillsConfigFile {
  version: 1;
  disabledGlobal: string[];
  bookOverrides: Record<string, Record<string, boolean>>;
}

function syncDirectoryFast(srcDir: string, dstDir: string): boolean {
  if (!existsSync(srcDir)) return false;
  mkdirSync(dstDir, { recursive: true });
  const srcEntries = readdirSync(srcDir, { withFileTypes: true });
  const keepNames = new Set(srcEntries.map((entry) => entry.name));

  for (const existing of readdirSync(dstDir, { withFileTypes: true })) {
    if (!keepNames.has(existing.name)) {
      rmSync(join(dstDir, existing.name), { recursive: true, force: true });
    }
  }

  for (const entry of srcEntries) {
    if (entry.name.startsWith(".")) continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncDirectoryFast(srcPath, dstPath);
    } else if (entry.isFile()) {
      const srcStat = statSync(srcPath);
      let upToDate = false;
      if (existsSync(dstPath)) {
        try {
          const dstStat = statSync(dstPath);
          upToDate =
            dstStat.isFile() &&
            dstStat.size === srcStat.size &&
            Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 10;
        } catch {
          upToDate = false;
        }
      }
      if (!upToDate) {
        copyFileSync(srcPath, dstPath);
        try {
          utimesSync(dstPath, srcStat.atime, srcStat.mtime);
        } catch {
          // ignore
        }
      }
    }
  }
  return true;
}

function listRelativeFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

/**
 * Open SKILL.md container manager: zero bundled private skills; supports user folder & .zip import.
 */
export class SkillsManager {
  readonly skillsDir: string;
  private readonly configPath: string;

  constructor(skillsDir: string) {
    this.skillsDir = resolve(skillsDir);
    this.configPath = join(this.skillsDir, "skills-config.json");
  }

  private ensureDir(): void {
    mkdirSync(this.skillsDir, { recursive: true });
  }

  private loadConfig(): SkillsConfigFile {
    if (!existsSync(this.configPath)) {
      return { version: 1, disabledGlobal: [], bookOverrides: {} };
    }
    try {
      const raw = JSON.parse(readFileSync(this.configPath, "utf8")) as Partial<SkillsConfigFile>;
      return {
        version: 1,
        disabledGlobal: Array.isArray(raw.disabledGlobal)
          ? raw.disabledGlobal.filter((x): x is string => typeof x === "string")
          : [],
        bookOverrides:
          raw.bookOverrides && typeof raw.bookOverrides === "object" ? raw.bookOverrides : {}
      };
    } catch {
      return { version: 1, disabledGlobal: [], bookOverrides: {} };
    }
  }

  private saveConfig(cfg: SkillsConfigFile): void {
    this.ensureDir();
    const tmp = `${this.configPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      renameSync(tmp, this.configPath);
    } finally {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
    }
  }

  listSkills(bookKey?: string): SkillsOverviewState {
    this.ensureDir();
    const cfg = this.loadConfig();
    const disabledSet = new Set(cfg.disabledGlobal);
    const bookMap = bookKey ? (cfg.bookOverrides[bookKey] ?? {}) : {};
    const skills: SkillPackageInfo[] = [];

    for (const entry of readdirSync(this.skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const skillRoot = join(this.skillsDir, entry.name);
      const skillMdPath = join(skillRoot, "SKILL.md");
      if (!existsSync(skillMdPath)) continue;

      const rawMd = readFileSync(skillMdPath, "utf8");
      const { frontmatter, body } = parseSimpleFrontmatter(rawMd);
      const name =
        typeof frontmatter.name === "string" && frontmatter.name.trim()
          ? frontmatter.name.trim()
          : entry.name;
      const description =
        typeof frontmatter.description === "string" && frontmatter.description.trim()
          ? frontmatter.description.trim()
          : body.split(/\r?\n/).find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 140) ||
            "自定义 SKILL.md 技能包";

      const enabledGlobally = !disabledSet.has(entry.name);
      const hasOverride = Object.hasOwn(bookMap, entry.name);
      const enabledForBook = hasOverride ? Boolean(bookMap[entry.name]) : null;
      const effectiveEnabled = enabledForBook !== null ? enabledForBook : enabledGlobally;

      skills.push({
        id: entry.name,
        name,
        description,
        path: skillRoot,
        files: listRelativeFiles(skillRoot),
        enabledGlobally,
        enabledForBook,
        effectiveEnabled
      });
    }

    skills.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    return { skillsDir: this.skillsDir, skills };
  }

  getEnabledSkillIds(bookKey?: string): string[] {
    return this.listSkills(bookKey)
      .skills.filter((s) => s.effectiveEnabled)
      .map((s) => s.id);
  }

  importFolder(srcDir: string): SkillPackageInfo {
    this.ensureDir();
    const id = importSkillFolderArchive(this.skillsDir, srcDir);
    const skill = this.listSkills().skills.find((s) => s.id === id);
    if (!skill) {
      throw new Error("导入技能后无法读取 SKILL.md");
    }
    return skill;
  }

  async importZip(zipPath: string): Promise<SkillPackageInfo> {
    this.ensureDir();
    const id = await importSkillZipArchive(this.skillsDir, zipPath);
    const skill = this.listSkills().skills.find((s) => s.id === id);
    if (!skill) {
      throw new Error("导入压缩包后无法解析 SKILL.md");
    }
    return skill;
  }

  async importFromPath(
    targetPath: string,
    bookKey?: string
  ): Promise<{ imported: SkillPackageInfo; overview: SkillsOverviewState }> {
    const raw = typeof targetPath === "string" ? targetPath.trim() : "";
    if (!raw || raw.includes("\0")) {
      throw new Error("技能包路径无效");
    }
    const resolved = resolve(raw);
    if (!existsSync(resolved)) {
      throw new Error(`找不到指定的技能包路径: ${targetPath}`);
    }
    const lst = lstatSync(resolved);
    if (lst.isSymbolicLink()) {
      throw new Error(`禁止导入符号链接技能路径: ${targetPath}`);
    }
    if (lst.isDirectory()) {
      const imported = this.importFolder(resolved);
      return { imported, overview: this.listSkills(bookKey) };
    }
    if (lst.isFile() && resolved.toLowerCase().endsWith(".zip")) {
      const imported = await this.importZip(resolved);
      return { imported, overview: this.listSkills(bookKey) };
    }
    throw new Error("仅支持拖入或选择包含 SKILL.md 的技能文件夹或 .zip 压缩包");
  }

  deleteSkill(skillId: string): boolean {
    let cleanId: string;
    try {
      cleanId = assertValidSafeSkillId(skillId);
    } catch {
      return false;
    }
    if (!existsSync(this.skillsDir)) return false;
    const { destDir } = resolveStrictSkillDestDir(this.skillsDir, cleanId);
    if (!existsSync(destDir)) return false;
    rmSync(destDir, { recursive: true, force: true });

    const cfg = this.loadConfig();
    cfg.disabledGlobal = cfg.disabledGlobal.filter((id) => id !== cleanId);
    for (const map of Object.values(cfg.bookOverrides)) {
      delete map[cleanId];
    }
    this.saveConfig(cfg);
    return true;
  }

  setGlobalEnabled(skillId: string, enabled: boolean): void {
    const cfg = this.loadConfig();
    const set = new Set(cfg.disabledGlobal);
    if (enabled) set.delete(skillId);
    else set.add(skillId);
    cfg.disabledGlobal = Array.from(set);
    this.saveConfig(cfg);
  }

  setBookEnabled(bookKey: string, skillId: string, enabled: boolean | null): void {
    const cfg = this.loadConfig();
    const map = { ...(cfg.bookOverrides[bookKey] ?? {}) };
    if (enabled === null) delete map[skillId];
    else map[skillId] = enabled;

    if (Object.keys(map).length === 0) delete cfg.bookOverrides[bookKey];
    else cfg.bookOverrides[bookKey] = map;
    this.saveConfig(cfg);
  }

  syncWorkspaceSkills(sessionCwd: string, enabledSkillIds: readonly string[]): string[] {
    const targetRoot = join(resolve(sessionCwd), ".agents", "skills");
    mkdirSync(targetRoot, { recursive: true });
    const keep = new Set(enabledSkillIds);

    for (const existing of readdirSync(targetRoot, { withFileTypes: true })) {
      if (!keep.has(existing.name)) {
        rmSync(join(targetRoot, existing.name), { recursive: true, force: true });
      }
    }

    const syncedPaths: string[] = [];
    for (const skillId of keep) {
      const srcDir = join(this.skillsDir, skillId);
      if (!existsSync(join(srcDir, "SKILL.md"))) continue;
      const dstDir = join(targetRoot, skillId);
      syncDirectoryFast(srcDir, dstDir);
      syncedPaths.push(dstDir);
    }
    return syncedPaths;
  }
}
