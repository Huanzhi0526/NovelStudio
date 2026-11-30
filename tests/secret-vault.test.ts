import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type SafeStorageAdapter,
  SecretVault,
  SecretVaultError
} from "../src/main/secret-vault";

function makeTempDir(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("SecretVault", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir("ns-secret-vault");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("encrypts, persists, reads, lists, deletes, and clears secrets with AES-256-GCM fallback", () => {
    const vaultPath = join(dir, "nested", "secrets.vault");
    const vault = new SecretVault({ vaultPath, safeStorage: null, machineSeed: "test-seed-1" });

    expect(vault.listKeys()).toEqual([]);
    expect(vault.get("deepseek")).toBeNull();

    vault.set("deepseek", "sk-secret-deepseek-123");
    vault.set("openai", "sk-openai-456");

    expect(vault.has("deepseek")).toBe(true);
    expect(vault.get("deepseek")).toBe("sk-secret-deepseek-123");
    expect(vault.listKeys()).toEqual(["deepseek", "openai"]);

    // Verify plaintext is not stored on disk and no .tmp files remain
    const rawOnDisk = readFileSync(vaultPath, "utf8");
    expect(rawOnDisk).not.toContain("sk-secret-deepseek-123");
    const files = readdirSync(join(dir, "nested"));
    expect(files).toEqual(["secrets.vault"]);

    // Verify POSIX 0o600 permissions
    if (process.platform !== "win32") {
      const mode = statSync(vaultPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Re-open with a fresh instance using same seed
    const reopened = new SecretVault({ vaultPath, safeStorage: null, machineSeed: "test-seed-1" });
    expect(reopened.get("openai")).toBe("sk-openai-456");
    expect(reopened.delete("openai")).toBe(true);
    expect(reopened.delete("openai")).toBe(false);
    expect(reopened.listKeys()).toEqual(["deepseek"]);

    reopened.clear();
    expect(reopened.listKeys()).toEqual([]);
  });

  it("detects tampered ciphertext or authTag and throws SecretVaultError", () => {
    const vaultPath = join(dir, "secrets.vault");
    const vault = new SecretVault({ vaultPath, machineSeed: "seed-a" });
    vault.set("kimi", "sk-kimi-secret");

    const parsed = JSON.parse(readFileSync(vaultPath, "utf8")) as {
      version: number;
      mode: string;
      salt: string;
      iv: string;
      authTag: string;
      ciphertext: string;
    };

    // Flip a byte in ciphertext
    const buf = Buffer.from(parsed.ciphertext, "base64");
    buf[0] ^= 0xff;
    parsed.ciphertext = buf.toString("base64");
    writeFileSync(vaultPath, JSON.stringify(parsed), "utf8");

    expect(() => vault.get("kimi")).toThrow(SecretVaultError);
    try {
      vault.get("kimi");
    } catch (err) {
      expect(err).toBeInstanceOf(SecretVaultError);
      expect((err as SecretVaultError).code).toBe("VAULT_TAMPERED_OR_CORRUPT");
    }
  });

  it("uses injected safeStorage adapter when encryption is available", () => {
    const vaultPath = join(dir, "safe.vault");
    const prefix = Buffer.from("SAFE:");
    const mockSafeStorage: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.concat([prefix, Buffer.from(plain, "utf8")]),
      decryptString: (encrypted) => {
        if (!encrypted.subarray(0, prefix.length).equals(prefix)) {
          throw new Error("Invalid prefix");
        }
        return encrypted.subarray(prefix.length).toString("utf8");
      }
    };

    const vault = new SecretVault({ vaultPath, safeStorage: mockSafeStorage });
    vault.set("claude", "sk-ant-xyz");

    const envelope = JSON.parse(readFileSync(vaultPath, "utf8")) as { mode: string };
    expect(envelope.mode).toBe("safeStorage");
    expect(vault.get("claude")).toBe("sk-ant-xyz");

    // Trying to open safeStorage-encrypted vault without safeStorage should fail explicitly
    const noSafeVault = new SecretVault({ vaultPath, safeStorage: null });
    expect(() => noSafeVault.get("claude")).toThrow(SecretVaultError);
  });
});
