import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { SecretStore } from "./model.js";

const SecretMapSchema = z.record(z.string(), z.string());

function intakeDir(home: string): string {
  return path.join(home, "intake");
}

export function fileSecretStore(home: string): SecretStore {
  const file = path.join(intakeDir(home), "secrets.json");
  return {
    async get(account) {
      return readSecretMap(file)[account] ?? null;
    },
    async set(account, secret) {
      const current = readSecretMap(file);
      current[account] = secret;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(current)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

export interface SecretCipher {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

/** Ciphertext only. On a Mac, Electron safeStorage keeps the key in the login Keychain. */
export function encryptedSecretStore(home: string, cipher: SecretCipher): SecretStore {
  const file = path.join(intakeDir(home), "secrets.bin");
  return {
    async get(account) {
      return readEncryptedMap(file, cipher)[account] ?? null;
    },
    async set(account, secret) {
      const current = readEncryptedMap(file, cipher);
      current[account] = secret;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, cipher.encrypt(JSON.stringify(current)), { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

function readSecretMap(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const parsed = SecretMapSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  return parsed.success ? parsed.data : {};
}

function readEncryptedMap(file: string, cipher: SecretCipher): Record<string, string> {
  if (!existsSync(file)) return {};
  const parsed = SecretMapSchema.safeParse(JSON.parse(cipher.decrypt(readFileSync(file))));
  if (!parsed.success) throw new Error("Saved source secrets could not be read.");
  return parsed.data;
}
