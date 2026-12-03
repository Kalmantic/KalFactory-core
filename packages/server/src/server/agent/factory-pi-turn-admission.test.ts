import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { FactoryPiReservations } from "./factory-pi-reservations.js";

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-turn-admission-")));
  const store = new FactoryPiReservations(root);
  const { reservation } = await store.reserve({
    owner: "plugin:factory",
    attemptId: "attempt",
    agentId: "agent",
    cwd: root,
    workspaceId: "workspace",
    model: "fixture/cheap",
    goalId: "goal",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    scope: "station",
    factoryId: "factory",
    stationId: "station",
    intakeId: null,
  });
  const directory = path.join(path.dirname(reservation.sessionDir), "turns");
  const marker = path.join(
    directory,
    createHash("sha256").update("dispatch").digest("hex") + ".json",
  );
  return {
    root,
    store,
    directory,
    marker,
    claim: (fingerprint = "b".repeat(64)) =>
      store.claimTurn(
        reservation.owner,
        reservation.attemptId,
        reservation.agentId,
        "dispatch",
        fingerprint,
      ),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("a durable dispatch survives storage reload without storing task text", async () => {
  const f = await fixture();
  try {
    expect(await f.claim()).toBe(true);
    expect((await lstat(f.marker)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(f.marker, "utf8"))).toEqual({
      version: 1,
      dispatchId: "dispatch",
      fingerprint: "b".repeat(64),
    });
    expect(
      await new FactoryPiReservations(f.root).claimTurn(
        "plugin:factory",
        "attempt",
        "agent",
        "dispatch",
        "b".repeat(64),
      ),
    ).toBe(false);
    await expect(f.claim("c".repeat(64))).rejects.toThrow(/reused/);
    await expect(
      f.store.claimTurn("plugin:factory", "attempt", "different-agent", "other", "b".repeat(64)),
    ).rejects.toThrow(/does not match/);
    expect(
      await f.store.claimTurn(
        "plugin:factory",
        "attempt",
        "agent",
        "next-explicit",
        "b".repeat(64),
      ),
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test("missing legacy admission history withholds a prompt without creating new evidence", async () => {
  const f = await fixture();
  try {
    await rm(f.directory, { recursive: true });
    await expect(f.claim()).rejects.toThrow(/not recorded/);
    await expect(lstat(f.directory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await f.cleanup();
  }
});

test.each(["partial", "oversized", "symlink", "hardlink", "directory"])(
  "%s admission never permits another prompt",
  async (kind) => {
    const f = await fixture();
    const original = path.join(f.root, "retained.txt");
    try {
      await writeFile(original, "Retain this original");
      const setup: Record<string, () => Promise<unknown>> = {
        partial: () => writeFile(f.marker, '{"version":'),
        oversized: () => writeFile(f.marker, "x".repeat(4097)),
        symlink: () => symlink(original, f.marker),
        hardlink: () => link(original, f.marker),
        directory: () => mkdir(f.marker),
      };
      await setup[kind]!();
      await expect(f.claim()).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
      await expect(
        new FactoryPiReservations(f.root).claimTurn(
          "plugin:factory",
          "attempt",
          "agent",
          "dispatch",
          "b".repeat(64),
        ),
      ).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
      expect(await readFile(original, "utf8")).toBe("Retain this original");
    } finally {
      await f.cleanup();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "failed admission storage does not authorize a prompt",
  async () => {
    const f = await fixture();
    try {
      await chmod(f.directory, 0o500);
      await expect(f.claim()).rejects.toThrow(/EACCES|EPERM/);
      await expect(lstat(f.marker)).rejects.toMatchObject({ code: "ENOENT" });
      await chmod(f.directory, 0o700);
      expect(await f.claim()).toBe(true);
      expect(await f.claim()).toBe(false);
    } finally {
      await chmod(f.directory, 0o700);
      await f.cleanup();
    }
  },
);
