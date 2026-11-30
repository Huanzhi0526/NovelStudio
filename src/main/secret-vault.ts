import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { arch, hostname, platform, userInfo } from "node:os";
import { dirname, resolve } from "node:path";
import { APP_ID } from "../shared/brand";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecretVaultOptions {
  vaultPath: string;
  safeStorage?: SafeStorageAdapter | null;
  machineSeed?: string;
}

interface AesVaultEnvelope {
  version: 1;
  mode: "aes-256-gcm";
  salt: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

interface SafeStorageVaultEnvelope {
  version: 1;
  mode: "safeStorage";
  payload: string;
}

type VaultEnvelope = AesVaultEnvelope | SafeStorageVaultEnvelope;

export class SecretVaultError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SecretVaultError";
    this.code = code;
  }
}

function defaultMachineSeed(): string {
  let user = "unknown";
  try {
    user = userInfo().username || "unknown";
  } catch {
    user = "unknown";
  }
  return `${APP_ID}:${hostname()}:${user}:${platform()}:${arch()}`;
}

function isPlainStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const v of Object.values(value)) {
    if (typeof v !== "string") return false;
  }
  return true;
}

/**
 * Cross-platform encrypted key-value secret store.
 * Uses Electron safeStorage when available and automatically falls back to
 * machine-bound AES-256-GCM + scryptSync on headless Linux or test runs.
 */
export class SecretVault {
  readonly vaultPath: string;
  private readonly safeStorage: SafeStorageAdapter | null;
  private readonly machineSeed: string;

  constructor(options: SecretVaultOptions) {
    if (!options?.vaultPath || typeof options.vaultPath !== "string") {
      throw new SecretVaultError("INVALID_VAULT_PATH", "SecretVault vaultPath must be a non-empty string");
    }
    this.vaultPath = resolve(options.vaultPath);
    this.safeStorage = options.safeStorage ?? null;
    this.machineSeed = options.machineSeed ?? defaultMachineSeed();
  }

  get(key: string): string | null {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    return Object.hasOwn(data, key) ? data[key] : null;
  }

  set(key: string, value: string): void {
    this.assertValidKey(key);
    if (typeof value !== "string" || value.includes("\0")) {
      throw new SecretVaultError("INVALID_SECRET_VALUE", "Secret value must be a valid string without null bytes");
    }
    const data = this.loadSecrets();
    data[key] = value;
    this.saveSecrets(data);
  }

  delete(key: string): boolean {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    if (!Object.hasOwn(data, key)) return false;
    delete data[key];
    this.saveSecrets(data);
    return true;
  }

  has(key: string): boolean {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    return Object.hasOwn(data, key);
  }

  listKeys(): string[] {
    const data = this.loadSecrets();
    return Object.keys(data).sort();
  }

  clear(): void {
    this.saveSecrets({});
  }

  private assertValidKey(key: string): void {
    if (typeof key !== "string" || !key.trim() || key.includes("\0")) {
      throw new SecretVaultError("INVALID_SECRET_KEY", "Secret key must be a non-empty string");
    }
  }

  private canUseSafeStorage(): boolean {
    if (!this.safeStorage) return false;
    try {
      return Boolean(this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  private deriveAesKey(salt: Buffer): Buffer {
    return scryptSync(this.machineSeed, salt, 32);
  }

  private loadSecrets(): Record<string, string> {
    if (!existsSync(this.vaultPath)) {
      return {};
    }

    let rawText: string;
    let parsed: unknown;
    try {
      rawText = readFileSync(this.vaultPath, "utf8");
      parsed = JSON.parse(rawText);
    } catch {
      throw new SecretVaultError("VAULT_CORRUPT", "Secret vault file is corrupted or unreadable JSON");
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SecretVaultError("VAULT_CORRUPT", "Secret vault envelope is invalid");
    }
    const envelope = parsed as Partial<VaultEnvelope>;
    if (envelope.version !== 1) {
      throw new SecretVaultError("UNSUPPORTED_VAULT_VERSION", "Unsupported secret vault version");
    }

    if (envelope.mode === "safeStorage") {
      if (!this.canUseSafeStorage() || !this.safeStorage) {
        throw new SecretVaultError("SAFE_STORAGE_UNAVAILABLE", "safeStorage encryption is unavailable to decrypt vault");
      }
      if (typeof envelope.payload !== "string" || !envelope.payload) {
        throw new SecretVaultError("VAULT_CORRUPT", "Missing safeStorage payload");
      }
      try {
        const encryptedBuf = Buffer.from(envelope.payload, "base64");
        if (encryptedBuf.length === 0) {
          throw new Error("Empty buffer");
        }
        const plain = this.safeStorage.decryptString(encryptedBuf);
        const obj = JSON.parse(plain) as unknown;
        if (!isPlainStringRecord(obj)) {
          throw new Error("Invalid decrypted secret map");
        }
        return obj;
      } catch (err) {
        if (err instanceof SecretVaultError) throw err;
        throw new SecretVaultError("VAULT_TAMPERED_OR_CORRUPT", "Failed to decrypt safeStorage vault payload");
      }
    }

    if (envelope.mode === "aes-256-gcm") {
      if (
        typeof envelope.salt !== "string" ||
        typeof envelope.iv !== "string" ||
        typeof envelope.authTag !== "string" ||
        typeof envelope.ciphertext !== "string"
      ) {
        throw new SecretVaultError("VAULT_CORRUPT", "Incomplete AES-GCM vault envelope");
      }
      try {
        const salt = Buffer.from(envelope.salt, "base64");
        const iv = Buffer.from(envelope.iv, "base64");
        const authTag = Buffer.from(envelope.authTag, "base64");
        const ciphertext = Buffer.from(envelope.ciphertext, "base64");
        if (salt.length !== 16 || iv.length !== 12 || authTag.length !== 16) {
          throw new Error("Invalid AES-GCM parameter lengths");
        }
        const key = this.deriveAesKey(salt);
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(authTag);
        const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const obj = JSON.parse(plainBuf.toString("utf8")) as unknown;
        if (!isPlainStringRecord(obj)) {
          throw new Error("Invalid decrypted secret map");
        }
        return obj;
      } catch {
        throw new SecretVaultError(
          "VAULT_TAMPERED_OR_CORRUPT",
          "Secret vault authentication failed: data may be tampered or corrupted"
        );
      }
    }

    throw new SecretVaultError("VAULT_CORRUPT", "Unknown secret vault encryption mode");
  }

  private saveSecrets(secrets: Record<string, string>): void {
    const plainJson = JSON.stringify(secrets);
    let envelope: VaultEnvelope;

    if (this.canUseSafeStorage() && this.safeStorage) {
      const encrypted = this.safeStorage.encryptString(plainJson);
      envelope = {
        version: 1,
        mode: "safeStorage",
        payload: encrypted.toString("base64")
      };
    } else {
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const key = this.deriveAesKey(salt);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(plainJson, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();
      envelope = {
        version: 1,
        mode: "aes-256-gcm",
        salt: salt.toString("base64"),
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64"),
        ciphertext: ciphertext.toString("base64")
      };
    }

    const parent = dirname(this.vaultPath);
    mkdirSync(parent, { recursive: true });
    const tmpPath = `${this.vaultPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx"
      });
      if (process.platform !== "win32") {
        chmodSync(tmpPath, 0o600);
      }
      renameSync(tmpPath, this.vaultPath);
    } finally {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }
}
