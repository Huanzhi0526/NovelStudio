import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface AtomicWriteOptions {
  mode?: number;
  mkdir?: boolean;
}

/**
 * Atomically writes data to `targetPath` via a sibling temporary file + `renameSync`,
 * ensuring temporary files are cleaned up on failure.
 */
export function atomicWriteFile(
  targetPath: string,
  data: string | Buffer,
  options: AtomicWriteOptions = {}
): void {
  const dir = dirname(targetPath);
  if (options.mkdir !== false) {
    mkdirSync(dir, { recursive: true });
  }
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    if (typeof data === "string") {
      writeFileSync(tmpPath, data, {
        encoding: "utf8",
        ...(options.mode !== undefined ? { mode: options.mode } : {})
      });
    } else {
      writeFileSync(
        tmpPath,
        data,
        options.mode !== undefined ? { mode: options.mode } : undefined
      );
    }
    if (options.mode !== undefined && process.platform !== "win32") {
      try {
        chmodSync(tmpPath, options.mode);
      } catch {
        // Ignore chmod failure on filesystems that disallow mode updates
      }
    }
    renameSync(tmpPath, targetPath);
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

export function atomicWriteUtf8(
  targetPath: string,
  content: string,
  options: AtomicWriteOptions = {}
): void {
  atomicWriteFile(targetPath, content, options);
}

export function atomicWriteJson(
  targetPath: string,
  value: unknown,
  options: AtomicWriteOptions & { pretty?: boolean } = {}
): void {
  const text = options.pretty === false
    ? JSON.stringify(value)
    : `${JSON.stringify(value, null, 2)}\n`;
  atomicWriteFile(targetPath, text, options);
}
