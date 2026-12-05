import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SandboxError } from "../book/book-sandbox-fs";
import type { SecretVault } from "../secret-vault";

const INTEGRITY_VAULT_KEY = "__internal__:assistant_integrity_hmac_key";
const PERM_EPOCH_VAULT_KEY = "__internal__:manuscript_permission_epoch";
const SAFE_THREAD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

/**
 * Resolves a persistent 32-byte HMAC-SHA256 integrity key stored inside SecretVault
 * (encrypted by OS safeStorage/keychain when available). Falls back to a CSPRNG
 * per-process ephemeral key when no vault is provided.
 */
export function resolveIntegrityKey(vault?: SecretVault | null): Buffer {
  if (vault) {
    try {
      const existing = vault.get(INTEGRITY_VAULT_KEY);
      if (existing && /^[a-f0-9]{64}$/i.test(existing.trim())) {
        return Buffer.from(existing.trim(), "hex");
      }
      const generated = randomBytes(32);
      vault.set(INTEGRITY_VAULT_KEY, generated.toString("hex"));
      return generated;
    } catch {
      // fall through to ephemeral CSPRNG key
    }
  }
  return randomBytes(32);
}

/**
 * Reads or rotates an anti-replay epoch token stored inside SecretVault so revoked
 * persistent permission files copied earlier can never be replayed.
 */
export function readPermissionEpoch(vault?: SecretVault | null): string {
  if (!vault) return "";
  try {
    const existing = vault.get(PERM_EPOCH_VAULT_KEY);
    if (existing && /^[a-f0-9]{32}$/i.test(existing.trim())) return existing.trim();
    const fresh = randomBytes(16).toString("hex");
    vault.set(PERM_EPOCH_VAULT_KEY, fresh);
    return fresh;
  } catch {
    return "";
  }
}

export function rotatePermissionEpoch(vault?: SecretVault | null): string {
  const fresh = randomBytes(16).toString("hex");
  if (vault) {
    try {
      vault.set(PERM_EPOCH_VAULT_KEY, fresh);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new SandboxError(
        "PERMISSION_EPOCH_WRITE_FAILED",
        `权限防重放纪元持久化失败，已中止正文编辑权限变更：${detail}`
      );
    }
  }
  return fresh;
}

export function computeIntegrityMac(key: Buffer, domain: string, payload: unknown): string {
  return createHmac("sha256", key)
    .update(domain)
    .update("\0")
    .update(JSON.stringify(payload))
    .digest("hex");
}

export function verifyIntegrityMac(
  key: Buffer | null | undefined,
  domain: string,
  payload: unknown,
  mac: unknown
): boolean {
  if (!key || typeof mac !== "string" || !/^[a-f0-9]{64}$/i.test(mac)) {
    return false;
  }
  const expectedHex = computeIntegrityMac(key, domain, payload);
  const actualBuf = Buffer.from(mac.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function isSafeThreadId(threadId: unknown): threadId is string {
  return typeof threadId === "string" && SAFE_THREAD_ID_RE.test(threadId);
}

export function assertSafeThreadId(threadId: unknown): string {
  if (!isSafeThreadId(threadId)) {
    throw new SandboxError("INVALID_THREAD_ID", `对话线程 ID 不合法: ${String(threadId ?? "")}`);
  }
  return threadId;
}

/**
 * Verifies from the fixed trusted `sessionDir` anchor that neither `sessionDir`,
 * `threadsDir`, nor `<threadId>.json` is a symlink or escapes `sessionDir`.
 */
export function resolveStrictThreadFilePath(
  sessionDir: string,
  threadsDir: string,
  threadId: string
): string {
  const safeId = assertSafeThreadId(threadId);
  const absSession = resolve(sessionDir);
  if (existsSync(absSession) && lstatSync(absSession).isSymbolicLink()) {
    throw new SandboxError("PATH_TRAVERSAL", "会话目录不允许为符号链接");
  }
  const absThreads = resolve(threadsDir);
  if (existsSync(absThreads)) {
    const lst = lstatSync(absThreads);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new SandboxError("PATH_TRAVERSAL", "线程目录不允许为符号链接或非目录");
    }
  } else {
    mkdirSync(absThreads, { recursive: true });
  }
  const realSession = realpathSync(absSession);
  const realDir = realpathSync(absThreads);
  const dirRel = relative(realSession, realDir);
  if (!dirRel || dirRel.startsWith("..") || isAbsolute(dirRel)) {
    throw new SandboxError("PATH_TRAVERSAL", "线程目录越出所属会话边界");
  }
  const target = resolve(realDir, `${safeId}.json`);
  const rel = relative(realDir, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
    throw new SandboxError("PATH_TRAVERSAL", `线程文件路径越界: ${threadId}`);
  }
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new SandboxError("PATH_TRAVERSAL", `线程文件不允许为符号链接: ${threadId}`);
  }
  return join(realDir, `${safeId}.json`);
}
