import { randomUUID } from "node:crypto";
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  lstatSync,
  renameSync,
  rmSync
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { verifyFileIntegrity } from "./verified-asset-downloader";

export async function launchDefaultVerifiedInstaller(params: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  filePath: string;
  expectedSize: number;
  expectedSha512: string;
}): Promise<void> {
  const { platform, env, filePath, expectedSize, expectedSha512 } = params;

  if (platform === "win32") {
    const { spawn } = await import("node:child_process");
    const { app } = await import("electron");
    await new Promise<void>((resolveSpawn, rejectSpawn) => {
      const child = spawn(filePath, ["/S", "--updated", "--force-run"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      const onError = (err: Error) => {
        child.off("spawn", onSpawn);
        rejectSpawn(err);
      };
      const onSpawn = () => {
        child.off("error", onError);
        child.unref();
        resolveSpawn();
      };
      child.once("error", onError);
      child.once("spawn", onSpawn);
    });
    app.quit();
    return;
  }

  if (platform === "linux") {
    const appImageTarget = env["APPIMAGE"];
    if (!appImageTarget || !isAbsolute(appImageTarget)) {
      throw new Error("未检测到合法的 APPIMAGE 绝对路径，无法原子替换当前 AppImage。");
    }
    const origStat = lstatSync(appImageTarget);
    if (origStat.isSymbolicLink() || !origStat.isFile()) {
      throw new Error("APPIMAGE 目标不是普通文件（拒绝覆盖符号链接或目录）。");
    }
    const origMode = (origStat.mode & 0o777) | 0o100;
    const { app } = await import("electron");
    const stagedPath = join(
      dirname(appImageTarget),
      `.${basename(appImageTarget)}.${randomUUID()}.tmp`
    );
    try {
      copyFileSync(filePath, stagedPath, fsConstants.COPYFILE_EXCL);
      chmodSync(stagedPath, origMode);
      await verifyFileIntegrity(stagedPath, expectedSize, expectedSha512);
      const curStat = lstatSync(appImageTarget);
      if (
        curStat.isSymbolicLink() ||
        !curStat.isFile() ||
        curStat.dev !== origStat.dev ||
        curStat.ino !== origStat.ino
      ) {
        throw new Error("APPIMAGE 目标文件在安装期间发生变化，已中止替换。");
      }
      renameSync(stagedPath, appImageTarget);
    } catch (err) {
      try {
        rmSync(stagedPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
    app.relaunch({ execPath: appImageTarget });
    app.quit();
    return;
  }

  throw new Error(`当前平台 (${platform}) 不支持应用内静默安装。`);
}
