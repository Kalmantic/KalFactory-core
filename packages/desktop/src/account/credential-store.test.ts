import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const encryption = vi.hoisted(() => ({
  available: true,
  encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`)),
  decryptString: vi.fn((value: Buffer) => {
    if (!value.toString().startsWith("encrypted:")) throw new Error("Cannot decrypt");
    return value.toString().slice("encrypted:".length);
  }),
}));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => encryption.available,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: encryption.encryptString,
    decryptString: encryption.decryptString,
  },
}));

import { createSafeStorageCredentialStore } from "./credential-store.js";

describe("secure account credential storage", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "openfactory-credential-test-"));
    encryption.available = true;
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("stores only encrypted bytes with owner-only permissions and rotates atomically", async () => {
    const store = createSafeStorageCredentialStore(directory);
    expect(await store.read()).toBeNull();
    await store.write("first");
    await store.write("second");
    expect(await store.read()).toBe("second");
    const file = path.join(directory, "account-refresh.bin");
    expect((await readFile(file)).toString()).toBe("encrypted:second");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await store.clear();
    expect(await store.read()).toBeNull();
  });

  it("fails closed without downgrading existing or new credentials to plaintext", async () => {
    const store = createSafeStorageCredentialStore(directory);
    await store.write("keep-encrypted");
    encryption.available = false;
    await expect(store.read()).rejects.toMatchObject({ code: "unavailable" });
    await expect(store.write("never-plaintext")).rejects.toMatchObject({ code: "unavailable" });
    expect((await readFile(path.join(directory, "account-refresh.bin"))).toString()).toBe(
      "encrypted:keep-encrypted",
    );
    encryption.available = true;
    expect(await store.read()).toBe("keep-encrypted");
  });
});
