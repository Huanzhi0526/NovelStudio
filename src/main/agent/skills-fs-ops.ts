import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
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
  label: string
): { backupDir: string | null } {
  const backupDir = join(realParentDir, `.backup-${label}-${randomUUID()}`);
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
