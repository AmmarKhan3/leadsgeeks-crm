import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM for client logins in the vault. The key never lives in the database: VAULT_ENCRYPTION_KEY is a
// 32-byte key, base64 encoded, set by the owner in Vercel's environment variables. Until it is set, saving logins
// is switched off (vaultEnabled() is false) and the rest of the app works normally.
//
// The old LOGIN_ENCRYPTION_KEY is no longer read: it cannot be read back from Vercel and has no safe copy, so
// nothing is stored with it.

export const VAULT_OFF_MESSAGE = "Saving logins is not switched on yet.";

function vaultKey(): Buffer | null {
  const raw = process.env.VAULT_ENCRYPTION_KEY;
  if (!raw) return null;
  const buf = Buffer.from(raw, "base64");
  return buf.length === 32 ? buf : null;
}

/** True when VAULT_ENCRYPTION_KEY is set to a valid 32-byte key. */
export const vaultEnabled = () => vaultKey() !== null;

function needKey(): Buffer {
  const k = vaultKey();
  if (!k) throw new Error(VAULT_OFF_MESSAGE);
  return k;
}

/** Returns "v1.<iv>.<tag>.<ciphertext>" (all base64). An empty string stays empty (nothing stored). */
export function vaultEncrypt(plain: string): string {
  if (!plain) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", needKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(".");
}

/** Decrypts a vault value. Throws a plain message (never the value) when it cannot. */
export function vaultDecrypt(payload: string): string {
  if (!payload) return "";
  try {
    const [v, iv, tag, data] = payload.split(".");
    if (v !== "v1") throw new Error("version");
    const decipher = createDecipheriv("aes-256-gcm", needKey(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch (e) {
    if ((e as Error).message === VAULT_OFF_MESSAGE) throw e;
    throw new Error("This password could not be opened.");
  }
}
