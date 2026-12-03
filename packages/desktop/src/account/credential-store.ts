import { safeStorage } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AccountCredentialStore } from "./firebase-account-service.js";
import { AccountServiceError } from "./account-session.js";

function requireEncryption(): void {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
  ) {
    throw new AccountServiceError("unavailable", "Secure account storage is unavailable");
  }
}

export function createSafeStorageCredentialStore(
  userDataPath: string,
  fileName = "account-refresh.bin",
): AccountCredentialStore {
  const filePath = path.join(userDataPath, fileName);
  return {
    async read() {
      requireEncryption();
      try {
        const bytes = await readFile(filePath);
        return safeStorage.decryptString(bytes);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
          return null;
        }
        throw new AccountServiceError("unavailable", "Secure account storage is unavailable");
      }
    },
    async write(refreshToken) {
      requireEncryption();
      await mkdir(path.dirname(filePath), { recursive: true });
      const payload = safeStorage.encryptString(refreshToken);
      const temporary = `${filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, payload, { mode: 0o600, flag: "wx" });
        await rename(temporary, filePath);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async clear() {
      await rm(filePath, { force: true });
    },
  };
}
