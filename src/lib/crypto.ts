import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function parseKeyBase64(encoded: string, envName: string): Buffer {
  const key = Buffer.from(encoded.trim(), "base64");
  if (key.length !== 32) {
    throw new Error(`${envName} 必须是 32 字节 base64 密钥`);
  }
  return key;
}

export function primaryMasterKey(): Buffer {
  const encoded = process.env.AIW_MASTER_KEY?.trim();
  if (!encoded) throw new Error("缺少 AIW_MASTER_KEY，请运行 npm run keygen 并写入 .env.local");
  return parseKeyBase64(encoded, "AIW_MASTER_KEY");
}

export function previousMasterKeys(): Buffer[] {
  const raw = process.env.AIW_MASTER_KEY_PREVIOUS?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((item) => parseKeyBase64(item, "AIW_MASTER_KEY_PREVIOUS"));
}

function decryptWithKey(bytes: Buffer, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

export function encryptSecret(plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", primaryMasterKey(), nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function decryptSecretWithMeta(payload: string): { plaintext: string; usedPreviousKey: boolean } {
  const bytes = Buffer.from(payload, "base64");
  if (bytes.length < 29) throw new Error("凭据密文格式无效");

  const primary = primaryMasterKey();
  try {
    return { plaintext: decryptWithKey(bytes, primary), usedPreviousKey: false };
  } catch (primaryError) {
    for (const previous of previousMasterKeys()) {
      try {
        return { plaintext: decryptWithKey(bytes, previous), usedPreviousKey: true };
      } catch {
        // Try next previous key candidate.
      }
    }
    throw primaryError;
  }
}

export function decryptSecret(payload: string): string {
  return decryptSecretWithMeta(payload).plaintext;
}
