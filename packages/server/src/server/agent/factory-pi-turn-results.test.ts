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
import { FactoryPiTurnResults } from "./factory-pi-turn-results.js";
import { FACTORY_TURN_MAX_BYTES, type FactoryTurnReceipt } from "./factory-turn-receipt.js";

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-turn-results-")));
  const reservations = new FactoryPiReservations(root);
  const { reservation } = await reservations.reserve({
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
  const results = new FactoryPiTurnResults(reservations),
    fingerprint = "b".repeat(64);
  const receipt: FactoryTurnReceipt = {
    version: 1,
    dispatchId: "dispatch",
    goalId: "goal",
    generation: 1,
    turnId: "turn",
    outcome: "completed",
    resultText: "Retained result",
    error: null,
  };
  const directory = path.join(path.dirname(reservation.sessionDir), "results");
  const key = createHash("sha256").update(receipt.dispatchId).digest("hex") + ".json";
  const claim = (dispatchId = "dispatch") =>
    reservations.claimTurn("plugin:factory", "attempt", "agent", dispatchId, fingerprint);
  const save = (value = receipt, hash = fingerprint) =>
    results.save("plugin:factory", "attempt", "agent", hash, value);
  const read = (dispatchId = "dispatch") =>
    new FactoryPiTurnResults(new FactoryPiReservations(root)).read(
      "plugin:factory",
      "attempt",
      "agent",
      dispatchId,
    );
  return {
    root,
    reservations,
    reservation,
    results,
    receipt,
    directory,
    file: path.join(directory, key),
    claim,
    save,
    read,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test.each(["completed", "failed", "canceled"] as const)(
  "%s terminal results survive storage reload without admitting another prompt",
  async (outcome) => {
    const f = await fixture();
    try {
      const receipt = {
        ...f.receipt,
        outcome,
        error: outcome === "completed" ? null : "Retain the failure or cancellation",
      };
      await f.claim();
      await f.save(receipt);
      expect(await f.read()).toEqual(receipt);
      expect((await lstat(f.file)).mode & 0o777).toBe(0o600);
      expect(await f.claim()).toBe(false);
      await f.save(receipt);
      await expect(f.save({ ...receipt, resultText: "Conflicting result" })).rejects.toThrow(
        "[FACTORY_TURN_RESULT_UNCERTAIN]",
      );
      expect(await f.read()).toEqual(receipt);
    } finally {
      await f.cleanup();
    }
  },
);

test("a result without durable admission stays missing", async () => {
  const f = await fixture();
  try {
    expect(await f.read()).toBeNull();
    await expect(f.save()).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(f.directory)).rejects.toMatchObject({ code: "ENOENT" });
    await f.claim();
    expect(await f.read()).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test.each(["matching", "changed", "not recorded"])(
  "a missing turn acknowledgement requires the %s prompt digest in durable evidence",
  async (kind) => {
    const f = await fixture();
    const promptDigest = createHash("sha256").update("Original work prompt").digest("hex");
    try {
      await f.claim();
      await f.results.save(
        "plugin:factory",
        "attempt",
        "agent",
        "b".repeat(64),
        f.receipt,
        kind === "not recorded" ? undefined : promptDigest,
      );
      const read = f.results.read(
        "plugin:factory",
        "attempt",
        "agent",
        "dispatch",
        kind === "changed" ? "c".repeat(64) : promptDigest,
      );
      if (kind === "matching") await expect(read).resolves.toEqual(f.receipt);
      else await expect(read).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
      expect(await f.read()).toEqual(f.receipt);
      expect(await f.claim()).toBe(false);
    } finally {
      await f.cleanup();
    }
  },
);

test.each(["fingerprint", "goal", "generation", "turn"])(
  "a different %s cannot become recorded terminal evidence",
  async (change) => {
    const f = await fixture();
    try {
      await f.claim();
      const changes: Record<string, () => Promise<void>> = {
        fingerprint: () => f.save(f.receipt, "c".repeat(64)),
        goal: () => f.save({ ...f.receipt, goalId: "other" }),
        generation: () => f.save({ ...f.receipt, generation: 2 }),
        turn: () => f.save({ ...f.receipt, turnId: "" }),
      };
      await expect(changes[change]!()).rejects.toThrow();
      expect(await f.read()).toBeNull();
      expect(await f.claim()).toBe(false);
    } finally {
      await f.cleanup();
    }
  },
);

test.each([
  "partial",
  "oversized",
  "symlink",
  "hardlink",
  "fingerprint",
  "model",
  "results-directory",
])("%s evidence stays uncertain", async (change) => {
  const f = await fixture();
  const original = path.join(f.root, "original.txt");
  try {
    await f.claim();
    await f.save();
    await writeFile(original, "Retain this original");
    const setup: Record<string, () => Promise<unknown>> = {
      partial: () => writeFile(f.file, '{"version":'),
      oversized: () => writeFile(f.file, "x".repeat(FACTORY_TURN_MAX_BYTES + 4097)),
      symlink: async () => {
        await rm(f.file);
        await symlink(original, f.file);
      },
      hardlink: async () => {
        await rm(f.file);
        await link(original, f.file);
      },
      fingerprint: async () => {
        const saved = JSON.parse(await readFile(f.file, "utf8"));
        saved.fingerprint = "c".repeat(64);
        await writeFile(f.file, JSON.stringify(saved));
      },
      model: async () => {
        const file = path.join(path.dirname(f.reservation.sessionDir), "reservation.json");
        const saved = JSON.parse(await readFile(file, "utf8"));
        saved.model = "fixture/changed";
        await writeFile(file, JSON.stringify(saved));
      },
      "results-directory": async () => {
        const moved = path.join(f.root, "moved-results");
        await mkdir(moved);
        await writeFile(path.join(moved, path.basename(f.file)), await readFile(f.file));
        await rm(f.directory, { recursive: true });
        await symlink(moved, f.directory);
      },
    };
    await setup[change]!();
    await expect(f.read()).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
    expect(await readFile(original, "utf8")).toBe("Retain this original");
    expect(await f.claim()).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("overlapping terminal writes retain both admitted results", async () => {
  const f = await fixture();
  try {
    await f.claim();
    await f.claim("next");
    const next = { ...f.receipt, dispatchId: "next", turnId: "next-turn" };
    await Promise.all([f.save(), f.save(next)]);
    expect(await f.read()).toEqual(f.receipt);
    expect(await f.read("next")).toEqual(next);
  } finally {
    await f.cleanup();
  }
});

test("an abandoned publication withholds new results while retaining an earlier receipt", async () => {
  const f = await fixture();
  try {
    await f.claim();
    await f.save();
    await f.claim("next");
    await mkdir(path.join(f.directory, ".write"));
    await expect(f.save({ ...f.receipt, dispatchId: "next", turnId: "next-turn" })).rejects.toThrow(
      "[FACTORY_TURN_RESULT_UNCERTAIN]",
    );
    expect(await f.read()).toEqual(f.receipt);
    expect(await f.read("next")).toBeNull();
    expect((await lstat(path.join(f.directory, ".write"))).isDirectory()).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test.skipIf(process.platform === "win32")(
  "failed result storage preserves the admission and earlier result",
  async () => {
    const f = await fixture();
    try {
      await f.claim();
      await f.save();
      await f.claim("next");
      await chmod(f.directory, 0o500);
      await expect(
        f.save({ ...f.receipt, dispatchId: "next", turnId: "next-turn" }),
      ).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
      expect(await f.read()).toEqual(f.receipt);
      expect(await f.read("next")).toBeNull();
      expect(await f.claim("next")).toBe(false);
      await chmod(f.directory, 0o700);
    } finally {
      await chmod(f.directory, 0o700);
      await f.cleanup();
    }
  },
);

test("disk result retention stays bounded across reloads", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 8; index++) {
      const dispatchId = `bounded-${index}`;
      await f.claim(dispatchId);
      await new FactoryPiTurnResults(new FactoryPiReservations(f.root)).save(
        "plugin:factory",
        "attempt",
        "agent",
        "b".repeat(64),
        {
          ...f.receipt,
          dispatchId,
          turnId: `turn-${index}`,
          resultText: "x".repeat(FACTORY_TURN_MAX_BYTES - 2048),
        },
      );
    }
    await f.claim("overflow");
    await expect(
      f.save({
        ...f.receipt,
        dispatchId: "overflow",
        turnId: "overflow-turn",
        resultText: "x".repeat(FACTORY_TURN_MAX_BYTES - 2048),
      }),
    ).rejects.toThrow("[FACTORY_TURN_RESULT_UNCERTAIN]");
    expect(await f.read("overflow")).toBeNull();
    expect(await f.claim("overflow")).toBe(false);
    expect((await f.read("bounded-0"))?.turnId).toBe("turn-0");
    expect((await f.read("bounded-7"))?.turnId).toBe("turn-7");
  } finally {
    await f.cleanup();
  }
});
