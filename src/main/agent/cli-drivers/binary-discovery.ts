import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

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
      join(localAppData, "Programs", "opencode"),
      join(localAppData, "agy", "bin"),
      join(localAppData, "Programs", "agy", "bin"),
      join(home, ".opencode", "bin"),
      join(home, ".local", "bin")
    );
  } else {
    dirs.push(
      join(home, ".local", "bin"),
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

/**
 * Extracts the real JS entry file from a Windows npm/pnpm/yarn `.cmd`/`.bat` shim
 * so Node 22+ can execute it with `shell: false` (avoiding CVE-2024-27980 `EINVAL`
 * and shell metacharacter injection).
 */
export function parseWindowsCmdShimTarget(cmdFilePath: string): string | null {
  try {
    const content = readFileSync(cmdFilePath, "utf8");
    const shimDir = dirname(cmdFilePath);
    const patterns = [
      /"%dp0%\\([^"\r\n]+\.(?:js|mjs|cjs))"/i,
      /"%~dp0\\([^"\r\n]+\.(?:js|mjs|cjs))"/i,
      /%~dp0([^"\s\r\n]+\.(?:js|mjs|cjs))/i,
      /"%dp0%\\([^"\r\n]+\.exe)"/i,
      /"%~dp0\\([^"\r\n]+\.exe)"/i
    ];
    for (const re of patterns) {
      const match = re.exec(content);
      if (match && match[1]) {
        const rel = match[1].replace(/\\/g, "/");
        const candidate = resolve(shimDir, rel);
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return candidate;
        }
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
    // Prefer real node.exe on PATH; fallback to current Electron binary in node mode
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
