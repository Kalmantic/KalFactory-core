import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createHash } from "node:crypto";
import { FactoryPiReservations } from "./factory-pi-reservations.js";

test("durable per-attempt reservation detects path, symlink and hardlink aliases but permits an unrelated Pi file", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-pi-reserve-")));
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  await mkdir(home);
  await mkdir(cwd);
  const store = new FactoryPiReservations(home);
  const input = {
    owner: "plugin:factory",
    attemptId: "attempt-1",
    agentId: "agent-1",
    cwd,
    workspaceId: "workspace-1",
    model: "provider/model",
    scope: "station" as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    factoryId: "factory-1",
    stationId: "check",
    intakeId: null,
  };
  try {
    const first = await store.reserve(input);
    expect(first.created).toBe(true);
    const second = await new FactoryPiReservations(home).reserve({
      ...input,
      agentId: "new-candidate",
    });
    expect(second.created).toBe(false);
    expect(second.reservation).toEqual(first.reservation);
    await expect(store.reserve({ ...input, model: "other/model" })).rejects.toThrow(/conflicts/);
    const native = path.join(first.reservation.sessionDir, "native.jsonl");
    const ordinary = path.join(root, "ordinary.jsonl");
    const alias = path.join(root, "alias.jsonl");
    const hard = path.join(root, "hard.jsonl");
    await writeFile(native, '{"type":"session"}\n');
    await writeFile(ordinary, '{"type":"session"}\n');
    await symlink(native, alias);
    await link(native, hard);
    expect(await store.assertUnmanagedFile(ordinary)).toEqual(new Set(["agent-1"]));
    for (const file of [native, alias, hard])
      await expect(store.assertUnmanagedFile(file)).rejects.toThrow(/Factory-managed Pi/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a partial reservation blocks reuse rather than allocating a new Pi session", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-pi-partial-")));
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  await mkdir(home);
  await mkdir(cwd);
  const store = new FactoryPiReservations(home);
  const input = {
    owner: "plugin:factory",
    attemptId: "attempt-1",
    agentId: "agent-1",
    cwd,
    workspaceId: null,
    model: null,
    scope: "station" as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    factoryId: "factory-1",
    stationId: "check",
    intakeId: null,
  };
  try {
    const result = await store.reserve(input);
    await rm(path.join(path.dirname(result.reservation.sessionDir), "reservation.json"));
    await expect(store.reserve(input)).rejects.toThrow("[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN]");
    await expect(store.inventory()).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pre-publication leftovers do not block unrelated resumes and a claim never permits another spawn", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-pi-crash-")));
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  await mkdir(home);
  await mkdir(cwd);
  const store = new FactoryPiReservations(home);
  const input = {
    owner: "plugin:factory",
    attemptId: "attempt-1",
    agentId: "agent-1",
    cwd,
    workspaceId: null,
    model: null,
    scope: "station" as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    factoryId: "factory-1",
    stationId: "check",
    intakeId: null,
  };
  const registry = path.join(home, "factory-pi-session-reservations-v1");
  const key = createHash("sha256")
    .update(JSON.stringify([input.owner, input.attemptId]))
    .digest("hex");
  const claim = path.join(registry, `.claim-${key}`);
  const ordinary = path.join(root, "ordinary.jsonl");
  try {
    await mkdir(registry);
    await mkdir(claim);
    await mkdir(path.join(registry, ".stage-00000000-0000-4000-8000-000000000000"));
    await writeFile(ordinary, '{"type":"session"}\n');
    expect(await store.assertUnmanagedFile(ordinary)).toEqual(new Set());
    await expect(store.reserve(input)).rejects.toThrow("[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN]");
    await rm(claim, { recursive: true });
    const result = await store.reserve(input);
    await mkdir(claim);
    expect(await store.assertUnmanagedFile(ordinary)).toEqual(new Set(["agent-1"]));
    await expect(store.reserve(input)).rejects.toThrow("[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN]");
    expect(result.created).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent reservations never allocate two published sessions", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-pi-race-")));
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  await mkdir(home);
  await mkdir(cwd);
  const store = new FactoryPiReservations(home);
  const input = {
    owner: "plugin:factory",
    attemptId: "attempt-1",
    agentId: "agent-1",
    cwd,
    workspaceId: null,
    model: null,
    scope: "station" as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    factoryId: "factory-1",
    stationId: "check",
    intakeId: null,
  };
  try {
    const results = await Promise.allSettled([store.reserve(input), store.reserve(input)]);
    expect(
      results.filter((result) => result.status === "fulfilled" && result.value.created),
    ).toHaveLength(1);
    expect(await store.inventory()).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
