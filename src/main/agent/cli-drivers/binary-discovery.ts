import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";

export function isExecutableFile(filePath: string, plat: NodeJS.Platform): boolean {
  if (!existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    if (plat === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function binaryCandidatesForName(name: string, plat: NodeJS.Platform): string[] {
  if (plat === "win32") {
    if (/\.(exe|cmd|bat)$/i.test(name)) return [name];
    return [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name];
  }
  return [name];
}

export function collectCliSearchDirs(env: NodeJS.ProcessEnv, plat: NodeJS.Platform): string[] {
  const dirs: string[] = [];
  const rawPath = env.PATH || env.Path || "";
  for (const part of rawPath.split(delimiter)) {
    const clean = part.trim();
    if (clean) dirs.push(clean);
  }

  const home = env.HOME || env.USERPROFILE || homedir();
  if (plat === "win32") {
    const localAppData = env.LOCALAPPDATA || join(home, "AppData", "Local");
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    dirs.push(
      join(appData, "npm"),
      join(localAppData, "codebuddy", "bin"),
      join(home, ".codebuddy", "bin"),
      join(localAppData, "Programs", "opencode"),
      join(localAppData, "agy", "bin"),
      join(localAppData, "Programs", "agy", "bin"),
      join(home, ".opencode", "bin"),
      join(home, ".local", "bin")
    );
  } else {
    dirs.push(
      join(home, ".local", "bin"),
      join(home, ".codebuddy", "bin"),
      join(home, ".opencode", "bin"),
      join(home, ".npm-global", "bin"),
      join(home, ".bun", "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin"
    );
  }

  return Array.from(new Set(dirs));
}

export function resolveCommandBinary(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  plat: NodeJS.Platform = process.platform
): string | null {
  const clean = command.trim();
  if (!clean) return null;
  if (isAbsolute(clean) || clean.includes("/") || clean.includes("\\")) {
    for (const cand of binaryCandidatesForName(clean, plat)) {
      if (isExecutableFile(cand, plat)) return resolve(cand);
    }
    return isExecutableFile(clean, plat) ? resolve(clean) : null;
  }
  const dirs = collectCliSearchDirs(env, plat);
  const candidates = binaryCandidatesForName(clean, plat);
  for (const dir of dirs) {
    for (const fileName of candidates) {
      const full = join(dir, fileName);
      if (isExecutableFile(full, plat)) return resolve(full);
    }
  }
  return null;
}

export interface ResolvedSpawnSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

function isInsideDir(parentDir: string, targetPath: string): boolean {
  const rel = relative(parentDir, targetPath);
  return Boolean(rel) && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel);
}

const EXACT_NODE_SHEBANG_RE =
  /^#!\s*(?:\/usr\/bin\/env(?:\s+-S)?\s+node(?:\.exe)?|(?:[A-Za-z]:)?(?:[\\/][^\\/\s]+)*[\\/]node(?:\.exe)?)(?:\s|$)/i;

function hasExactNodeShebang(filePath: string): boolean {
  const openFlags = constants.O_RDONLY | (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  let fd: number | null = null;
  try {
    fd = openSync(filePath, openFlags);
    if (!fstatSync(fd).isFile()) return false;
    const buf = Buffer.alloc(256);
    const bytesRead = readSync(fd, buf, 0, 256, 0);
    if (bytesRead <= 0) return false;
    const firstLine = buf.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
    return EXACT_NODE_SHEBANG_RE.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function resolveContainedShimTarget(
  shimDir: string,
  rawRel: string,
  kind: "js" | "extensionless" | "exe"
): string | null {
  const cleanRel = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (
    !cleanRel ||
    /[\x00-\x1f"'|&;<>`$%:]/.test(cleanRel) ||
    cleanRel.split("/").some((seg) => seg === "." || seg === "..")
  ) {
    return null;
  }
  const segments = cleanRel.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const leaf = segments[segments.length - 1];
  if (kind === "js" && !/\.(?:js|mjs|cjs)$/i.test(leaf)) return null;
  if (kind === "exe" && (!/\.exe$/i.test(leaf) || leaf.toLowerCase() === "node.exe")) return null;
  if (kind === "extensionless" && /\.(?:exe|cmd|bat|ps1|dll|node|vbs|wsf|com)$/i.test(leaf)) {
    return null;
  }

  try {
    const realShim = realpathSync(shimDir);
    let cursor = realShim;
    for (let i = 0; i < segments.length; i++) {
      cursor = join(cursor, segments[i]);
      if (!existsSync(cursor)) return null;
      const lst = lstatSync(cursor);
      if (lst.isSymbolicLink()) return null;
      if (i < segments.length - 1) {
        if (!lst.isDirectory()) return null;
      } else if (!lst.isFile()) {
        return null;
      }
    }
    const realTarget = realpathSync(cursor);
    if (!isInsideDir(realShim, realTarget)) return null;
    if (kind === "extensionless" && !hasExactNodeShebang(realTarget)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

/**
 * Extracts the real JS/Node/EXE entry file from a Windows npm/pnpm/yarn `.cmd`/`.bat` shim
 * so Node 22+ can execute it with `shell: false` (avoiding CVE-2024-27980 `EINVAL`
 * and shell metacharacter injection). Enforces strict shimDir containment and no-symlink traversal
 * across every executable branch.
 */
export function parseWindowsCmdShimTarget(cmdFilePath: string): string | null {
  try {
    const content = readFileSync(cmdFilePath, "utf8");
    const shimDir = dirname(cmdFilePath);
    const activeLines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^(?:@?rem\b|::)/i.test(l));
    const filteredContent = activeLines.join("\n");

    const jsPatterns = [
      /"%dp0%[\\/]([^"\r\n]+\.(?:js|mjs|cjs))"/gi,
      /"%~dp0[\\/]([^"\r\n]+\.(?:js|mjs|cjs))"/gi,
      /%~dp0[\\/]?([^"\s\r\n]+\.(?:js|mjs|cjs))/gi
    ];
    for (const re of jsPatterns) {
      for (const match of filteredContent.matchAll(re)) {
        if (!match[1]) continue;
        const resolvedTarget = resolveContainedShimTarget(shimDir, match[1], "js");
        if (resolvedTarget) return resolvedTarget;
      }
    }

    const genericDp0Patterns = [
      /"%dp0%[\\/]([^"\r\n]+)"/gi,
      /"%~dp0[\\/]([^"\r\n]+)"/gi,
      /%~dp0[\\/]([^"\s\r\n]+)/gi
    ];
    for (const re of genericDp0Patterns) {
      for (const match of filteredContent.matchAll(re)) {
        if (!match[1]) continue;
        const resolvedTarget = resolveContainedShimTarget(shimDir, match[1], "extensionless");
        if (resolvedTarget) return resolvedTarget;
      }
    }

    const exePatterns = [
      /"%dp0%[\\/]([^"\r\n]+\.exe)"/gi,
      /"%~dp0[\\/]([^"\r\n]+\.exe)"/gi
    ];
    for (const re of exePatterns) {
      for (const match of filteredContent.matchAll(re)) {
        if (!match[1]) continue;
        const resolvedTarget = resolveContainedShimTarget(shimDir, match[1], "exe");
        if (resolvedTarget) return resolvedTarget;
      }
    }
  } catch {
    // fall through
  }
  return null;
}

export function resolveSpawnCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  plat: NodeJS.Platform = process.platform
): ResolvedSpawnSpec {
  if (plat !== "win32" || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args: [...args], env };
  }

  // Prefer a sibling .exe if present
  const siblingExe = command.replace(/\.(cmd|bat)$/i, ".exe");
  if (isExecutableFile(siblingExe, plat)) {
    return { command: siblingExe, args: [...args], env };
  }

  const target = parseWindowsCmdShimTarget(command);
  if (target) {
    if (/\.exe$/i.test(target)) {
      return { command: target, args: [...args], env };
    }
    // Prefer sibling node.exe or real node.exe on PATH for native .node prebuild ABI compatibility
    const siblingNode = join(dirname(command), "node.exe");
    if (isExecutableFile(siblingNode, plat)) {
      return { command: siblingNode, args: [target, ...args], env };
    }
    const nodeBin = resolveCommandBinary("node", env, plat);
    if (nodeBin && /\.exe$/i.test(nodeBin)) {
      return { command: nodeBin, args: [target, ...args], env };
    }
    return {
      command: process.execPath,
      args: [target, ...args],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" }
    };
  }

  throw new Error(
    `Windows 批处理包装脚本 ${command} 无法解析底层可执行入口（出于安全限制禁止 shell:true 直接运行 .cmd/.bat），请改用对应的 .exe 可执行文件路径或官方原生安装包。`
  );
}
