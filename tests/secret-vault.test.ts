import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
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

  it("rejects basic_text safeStorage backend, uses CSPRNG keyfile v2, and migrates legacy v1 vaults (H4)", () => {
    const vaultPath = join(dir, "keyfile.vault");
    const weakSafeStorage: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "basic_text",
      encryptString: (p) => Buffer.from(p, "utf8"),
      decryptString: (b) => b.toString("utf8")
    };

    const vault = new SecretVault({ vaultPath, safeStorage: weakSafeStorage });
    expect(vault.getBackendMode()).toBe("keyfile");
    vault.set("deepseek", "sk-keyfile-secret");

    const env = JSON.parse(readFileSync(vaultPath, "utf8")) as { version: number; mode: string };
    expect(env.version).toBe(2);
    expect(env.mode).toBe("aes-256-gcm-keyfile");
    expect(readFileSync(`${vaultPath}.key`).length).toBe(32);
    if (process.platform !== "win32") {
      expect(statSync(`${vaultPath}.key`).mode & 0o777).toBe(0o600);
    }
    expect(vault.get("deepseek")).toBe("sk-keyfile-secret");

    // Legacy v1 vault transparent decryption & migration to v2
    const legacyPath = join(dir, "legacy-v1.vault");
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = scryptSync("legacy-seed", salt, 32);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([cipher.update(JSON.stringify({ openai: "sk-v1" }), "utf8"), cipher.final()]);
    writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 1,
        mode: "aes-256-gcm",
        salt: salt.toString("base64"),
        iv: iv.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64"),
        ciphertext: ct.toString("base64")
      }),
      "utf8"
    );

    const migratedVault = new SecretVault({
      vaultPath: legacyPath,
      safeStorage: null,
      fallbackPassphrase: "legacy-seed"
    });
    expect(migratedVault.get("openai")).toBe("sk-v1");
    const afterMig = JSON.parse(readFileSync(legacyPath, "utf8")) as { version: number; mode: string };
    expect(afterMig.version).toBe(2);
    expect(afterMig.mode).toBe("aes-256-gcm-passphrase");
  });

  it("migrates legacy v1 safeStorage vaults under Linux basic_text to v2 0o600 keyfile while rejecting v2 safeStorage under basic_text (F5)", () => {
    const basicTextAdapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "basic_text",
      encryptString: (plain) => Buffer.from(`V1:${plain}`, "utf8"),
      decryptString: (buf) => {
        const str = buf.toString("utf8");
        if (!str.startsWith("V1:")) throw new Error("Invalid v1 payload");
        return str.slice(3);
      }
    };

    // v1 safeStorage envelope created before basic_text rejection should migrate once
    const v1SafePath = join(dir, "legacy-v1-safe.vault");
    const v1Payload = Buffer.from(`V1:${JSON.stringify({ anthropic: "sk-ant-legacy" })}`, "utf8").toString("base64");
    writeFileSync(
      v1SafePath,
      JSON.stringify({ version: 1, mode: "safeStorage", payload: v1Payload }),
      "utf8"
    );

    const migrated = new SecretVault({ vaultPath: v1SafePath, safeStorage: basicTextAdapter });
    expect(migrated.get("anthropic")).toBe("sk-ant-legacy");

    const envAfter = JSON.parse(readFileSync(v1SafePath, "utf8")) as { version: number; mode: string };
    expect(envAfter.version).toBe(2);
    expect(envAfter.mode).toBe("aes-256-gcm-keyfile");
    expect(readFileSync(`${v1SafePath}.key`).length).toBe(32);
    if (process.platform !== "win32") {
      expect(statSync(`${v1SafePath}.key`).mode & 0o777).toBe(0o600);
    }

    // Re-reading without safeStorage succeeds via migrated v2 keyfile
    const reopened = new SecretVault({ vaultPath: v1SafePath, safeStorage: null });
    expect(reopened.get("anthropic")).toBe("sk-ant-legacy");

    // v2 safeStorage envelope under basic_text must still be strictly rejected
    const v2SafePath = join(dir, "v2-safe.vault");
    writeFileSync(
      v2SafePath,
      JSON.stringify({ version: 2, mode: "safeStorage", payload: v1Payload }),
      "utf8"
    );
    const v2Rejected = new SecretVault({ vaultPath: v2SafePath, safeStorage: basicTextAdapter });
    expect(() => v2Rejected.get("anthropic")).toThrow(SecretVaultError);
    try {
      v2Rejected.get("anthropic");
    } catch (err) {
      expect((err as SecretVaultError).code).toBe("SAFE_STORAGE_UNAVAILABLE");
    }
  });
});
