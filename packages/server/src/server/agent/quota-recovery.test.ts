import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  FileQuotaRecoveryStore,
  QuotaRecovery,
  type QuotaRecoveryPorts,
  type QuotaRecoveryWork,
} from "./quota-recovery.js";
import type { RecoveryConstraints } from "@openkals/plugin/server";

function constraints(): RecoveryConstraints {
  return {
    goal: {
      kind: "recorded",
      id: "goal-original",
      revision: "goal-1",
      objective: "Finish the original task",
      status: "usage_limited",
    },
    tokens: { kind: "recorded", limit: 100, used: 70 },
    spendMicros: { kind: "unbounded" },
    attempts: { kind: "unbounded" },
    deadline: { kind: "unbounded" },
    pin: { kind: "preferred", binding: "claude/claude-haiku-4-5" },
    allowedModels: null,
    independentReview: { required: false, authorClass: null },
  };
}

test.each(["agent", "coworker", "factory"])(
  "%s admits only the budget left after shutdown usage settles",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.enforcements = [
      {
        binding: "codex/gpt-6-luna",
        independenceClass: "openai",
        goal: true,
        tokens: true,
        spendMicros: false,
        attempts: false,
        deadline: false,
      },
    ];
    const stop = f.stages.stop;
    f.stages.stop = async (work) => {
      const result = await stop(work);
      f.work.constraints!.tokens = { kind: "recorded", limit: 100, used: 90 };
      return result;
    };
    f.stages.continue = async (input) => {
      const grant = await input.admit();
      expect(grant?.remaining?.tokens).toBe(10);
      return { kind: "started", agentId: "continued-agent" };
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
      kind: "healed",
    });
    expect(
      (await new FileQuotaRecoveryStore(f.root).get(f.work.scopeKey))?.constraints?.tokens,
    ).toEqual({ kind: "recorded", limit: 100, used: 90 });
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s keeps the selected owner snapshot immutable while its source stops",
  async (scope) => {
    const changes: Array<(work: QuotaRecoveryWork) => void> = [
      (work) => {
        work.revision = "new-owner-revision";
      },
      (work) => {
        work.taskId = "new-user-task";
      },
      (work) => {
        work.failureId = "new-terminal-failure";
      },
      (work) => {
        if (work.constraints!.goal.kind === "recorded")
          work.constraints!.goal.objective = "A newer user goal";
      },
      (work) => {
        work.constraints!.pin.binding = "codex/gpt-6-luna";
      },
      (work) => {
        work.constraints!.tokens = { kind: "unbounded" };
      },
    ];
    for (const change of changes) {
      const f = await fixture(scope);
      f.work.constraints = constraints();
      f.work.enforcements = [
        {
          binding: "codex/gpt-6-luna",
          independenceClass: "openai",
          goal: true,
          tokens: true,
          spendMicros: true,
          attempts: true,
          deadline: true,
        },
      ];
      const stop = f.stages.stop;
      f.stages.stop = async (work) => {
        const result = await stop(work);
        change(f.work);
        return result;
      };
      const failureId = f.work.failureId;
      expect(await f.healer.recover(f.work.scopeKey, failureId)).toEqual({
        kind: "blocked",
        reason: "state_changed",
      });
      expect(f.events).toEqual(["stop"]);
      expect((await f.store.get(f.work.scopeKey))?.phase).toBe("blocked");
    }
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s rechecks newer owner activity after persisting shutdown intent",
  async (scope) => {
    const f = await fixture(scope);
    const put = f.store.put.bind(f.store);
    f.store.put = async (record) => {
      await put(record);
      if (record.phase === "stopping") f.work.revision = "new-user-intent";
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "state_changed",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s cannot reset an exhausted goal budget",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.constraints.tokens = { kind: "recorded", limit: 100, used: 100 };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "budget_exhausted",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s cannot grant an unlimited continuation when its deadline reaches the dispatch boundary",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.constraints.deadline = { kind: "recorded", at: 1_000_000 };
    f.work.enforcements = [
      {
        binding: "codex/gpt-6-luna",
        independenceClass: "openai",
        goal: true,
        tokens: true,
        spendMicros: false,
        attempts: false,
        deadline: true,
      },
    ];
    let dispatchPersisted = false;
    let atBoundary = false;
    let boundaryClock = 999_999;
    const put = f.store.put.bind(f.store);
    f.store.put = async (record) => {
      await put(record);
      if (record.phase === "continuing") dispatchPersisted = true;
    };
    const inspect = f.ports.inspect;
    f.ports.inspect = async (scopeKey) => {
      const work = await inspect(scopeKey);
      if (dispatchPersisted) atBoundary = true;
      return work;
    };
    const healer = new QuotaRecovery(f.store, f.ports, {
      now: () => (atBoundary ? boundaryClock++ : 1000),
    });
    expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "budget_exhausted",
    });
    expect(f.events).toEqual(["stop"]);
    expect((await f.store.get(f.work.scopeKey))?.constraints?.deadline).toEqual({
      kind: "recorded",
      at: 1_000_000,
    });
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s rechecks Stop after writing durable dispatch admission",
  async (scope) => {
    const f = await fixture(scope);
    const put = f.store.put.bind(f.store);
    f.store.put = async (record) => {
      await put(record);
      if (record.phase === "continuing") f.work.blocked = "canceled";
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "canceled",
    });
    expect(f.events).toEqual(["stop"]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s detects an in-place goal or pin change during catalog lookup",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    const providers = f.ports.providers;
    f.ports.providers = async (cwd) => {
      const result = await providers(cwd);
      f.work.constraints!.pin.kind = "required";
      return result;
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "state_changed",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s requires verified target goal/budget enforcement before shutdown",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "limits_not_checked",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s carries the remaining budget into durable dispatch admission",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.enforcements = [
      {
        binding: "codex/gpt-6-luna",
        independenceClass: "openai-codex",
        goal: true,
        tokens: true,
        spendMicros: false,
        attempts: false,
        deadline: false,
      },
    ];
    f.stages.continue = async (input) => {
      const grant = await input.admit();
      expect(grant?.remaining?.tokens).toBe(30);
      expect(grant?.goal).toEqual(constraints().goal);
      return { kind: "started", agentId: "continued-agent" };
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
      kind: "healed",
    });
    const saved = await new FileQuotaRecoveryStore(f.root).get(f.work.scopeKey);
    expect(saved?.constraints).toEqual(constraints());
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s cannot reset recorded usage after coordinator restart",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.enforcements = [
      {
        binding: "codex/gpt-6-luna",
        independenceClass: "openai-codex",
        goal: true,
        tokens: true,
        spendMicros: false,
        attempts: false,
        deadline: false,
      },
    ];
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
      kind: "healed",
    });
    f.events.length = 0;
    f.work.failureId = "newer-quota-failure";
    f.work.constraints.tokens = { kind: "recorded", limit: 100, used: 0 };
    const restarted = new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports);
    expect(await restarted.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "budget_not_recorded",
    });
    expect(f.events).toEqual([]);
  },
);

const roots: string[] = [];

test.each(["agent", "coworker", "factory"])(
  "%s excludes quota learned by another run during catalog lookup",
  async (scope) => {
    const f = await fixture(scope);
    const providers = f.ports.providers;
    f.ports.providers = async (cwd) => {
      const catalog = await providers(cwd);
      await new FileQuotaRecoveryStore(f.root).block(
        { provider: "codex", model: "gpt-6-luna" },
        false,
        Date.now() + 60_000,
      );
      return catalog;
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "no_available_model",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s can choose another confirmed account without refreshing its goal or budgets",
  async (scope) => {
    const f = await fixture(scope);
    const deadline = Date.now() + 60_000;
    f.work.constraints = constraints();
    f.work.constraints.deadline = { kind: "recorded", at: deadline };
    f.work.constraints.attempts = { kind: "recorded", limit: 3, used: 1 };
    f.work.constraints.spendMicros = { kind: "recorded", limit: 100, used: 70 };
    f.work.enforcements = ["limited/flash", "available/flash"].map((model) => ({
      binding: `pi/${model}`,
      independenceClass: "minimax",
      goal: true,
      tokens: true,
      spendMicros: true,
      attempts: true,
      deadline: true,
    }));
    f.ports.providers = async () => {
      await new FileQuotaRecoveryStore(f.root).block(
        { provider: "pi", model: "limited/flash" },
        false,
        Date.now() + 60_000,
      );
      return [
        {
          provider: "pi",
          status: "ready",
          enabled: true,
          authStatus: "unknown",
          credentialedModelIds: ["limited/flash", "available/flash"],
          models: [
            { provider: "pi", id: "limited/flash", label: "Limited Flash" },
            { provider: "pi", id: "available/flash", label: "Available Flash" },
          ],
        },
      ];
    };
    f.stages.continue = async (input) => {
      expect(await input.admit()).toMatchObject({
        goal: constraints().goal,
        remaining: { tokens: 30, spendMicros: 30, attempts: 1, deadlineAt: deadline },
      });
      return { kind: "started", agentId: "continued-agent" };
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "healed",
      agentId: "continued-agent",
      binding: { provider: "pi", model: "available/flash" },
    });
    expect((await f.store.get(f.work.scopeKey))?.constraints).toEqual({
      ...f.work.constraints,
      attempts: { kind: "recorded", limit: 3, used: 2 },
    });
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s rechecks account cooldown before stopping the source",
  async (scope) => {
    const f = await fixture(scope);
    const put = f.store.put.bind(f.store);
    f.store.put = async (record) => {
      await put(record);
      if (record.phase === "stopping")
        await new FileQuotaRecoveryStore(f.root).block(
          { provider: "codex", model: "gpt-6-luna" },
          false,
          Date.now() + 60_000,
        );
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "blocked",
      reason: "no_available_model",
    });
    expect(f.events).toEqual([]);
  },
);

test.each(["agent", "coworker", "factory"])(
  "%s withholds dispatch when another run exhausts its target during shutdown or admission",
  async (scope) => {
    for (const stage of ["shutdown", "admission"] as const) {
      const f = await fixture(scope);
      const coolTarget = () =>
        new FileQuotaRecoveryStore(f.root).block(
          { provider: "codex", model: "gpt-6-luna" },
          false,
          Date.now() + 60_000,
        );
      if (stage === "shutdown") {
        const stop = f.stages.stop;
        f.stages.stop = async (work) => {
          const result = await stop(work);
          await coolTarget();
          return result;
        };
      } else {
        const put = f.store.put.bind(f.store);
        f.store.put = async (record) => {
          await put(record);
          if (record.phase === "continuing") await coolTarget();
        };
      }
      expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
        kind: "blocked",
        reason: "no_available_model",
      });
      expect(f.events).toEqual(["stop"]);
      expect((await f.store.get(f.work.scopeKey))?.reason).toBe("no_available_model");
      expect(
        await new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports).recover(
          f.work.scopeKey,
          f.work.failureId,
        ),
      ).toEqual({ kind: "blocked", reason: "no_available_model" });
      expect(f.events).toEqual(["stop"]);
    }
  },
);

test("aggregator account cooldowns survive restart without excluding another signed-in account", async () => {
  const f = await fixture();
  f.work.current = { provider: "pi", model: "exhausted/flash" };
  f.ports.providers = async () => [
    {
      provider: "pi",
      status: "ready",
      enabled: true,
      authStatus: "unknown",
      credentialedModelIds: ["exhausted/mini", "available/flash"],
      models: [
        { provider: "pi", id: "exhausted/mini", label: "Same account" },
        { provider: "pi", id: "available/flash", label: "Another account" },
      ],
    },
  ];
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
    kind: "healed",
    binding: { provider: "pi", model: "available/flash" },
  });
  f.work.scopeKey = "another-agent";
  f.work.agentId = "another-agent";
  f.work.current = { provider: "claude", model: "haiku" };
  const restarted = new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports);
  expect(await restarted.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
    kind: "healed",
    binding: { provider: "pi", model: "available/flash" },
  });
});

test("older provider-wide cooldowns retain their recorded scope", async () => {
  const f = await fixture();
  const key = createHash("sha256").update("pi\0").digest("hex");
  await writeFile(
    path.join(f.root, `quota-${key}.json`),
    JSON.stringify({ provider: "pi", until: Date.now() + 60_000 }),
  );
  f.ports.providers = async () => [
    {
      provider: "pi",
      status: "ready",
      authStatus: "authenticated",
      models: [{ provider: "pi", id: "another/flash", label: "Flash" }],
    },
  ];
  const restarted = new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports);
  expect(await restarted.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "no_available_model",
  });
  expect(f.events).toEqual([]);
});

test("a later account failure cannot shorten another model's cooldown", async () => {
  const f = await fixture();
  await f.store.block({ provider: "pi", model: "minimax/flash" }, false, 10_000);
  await f.store.block({ provider: "pi", model: "minimax/mini" }, false, 1_000);
  expect(await new FileQuotaRecoveryStore(f.root).exclusions(5_000)).toEqual({
    providers: [],
    accounts: ["pi/minimax"],
    bindings: [],
  });
});

test("model and account cooldowns retain distinct storage scopes", async () => {
  const f = await fixture();
  await f.store.block({ provider: "pi", model: "account:pi/minimax" }, true, 10_000);
  await f.store.block({ provider: "pi", model: "minimax/flash" }, false, 1_000);
  expect(await new FileQuotaRecoveryStore(f.root).exclusions(5_000)).toEqual({
    providers: [],
    accounts: [],
    bindings: ["pi/account:pi/minimax"],
  });
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(scope = "agent") {
  const root = await mkdtemp(path.join(tmpdir(), "openfactory-shared-quota-"));
  roots.push(root);
  const work: QuotaRecoveryWork = {
    scopeKey: `${scope}:one`,
    agentId: "old-agent",
    revision: "owner-revision-1",
    taskId: "approved-task",
    failureId: "failed-turn",
    cwd: root,
    current: { provider: "claude", model: "claude-haiku-4-5" },
    failure: { code: "usageLimitExceeded", error: "Usage exhausted" },
  };
  const events: string[] = [];
  let oldWriter = true;
  const stages = {
    async stop(_work: QuotaRecoveryWork): Promise<"stopped" | "unconfirmed" | "changed"> {
      events.push("stop");
      oldWriter = false;
      return "stopped";
    },
    async continue(
      input: Parameters<QuotaRecoveryPorts["replace"]>[0],
      requestId: string,
    ): Promise<Awaited<ReturnType<QuotaRecoveryPorts["replace"]>>> {
      expect(oldWriter).toBe(false);
      expect(input.work.cwd).toBe(root);
      expect(input.work.taskId).toBe("approved-task");
      expect(requestId).toMatch(/^quota-recovery-[a-f0-9]{64}$/);
      events.push("continue");
      return { kind: "started", agentId: "continued-agent" };
    },
  };
  const ports: QuotaRecoveryPorts = {
    async inspect() {
      return work;
    },
    async providers() {
      return [
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          authStatus: "authenticated",
          models: [{ provider: "codex", id: "gpt-6-luna", label: "Luna" }],
        },
      ];
    },
    async replace(input) {
      const stopped = await stages.stop(input.work);
      if (stopped !== "stopped") return { kind: stopped };
      const grant = await input.admit();
      if (!grant || input.signal.aborted) return { kind: "changed" };
      return stages.continue(input, grant.requestId);
    },
  };
  const store = new FileQuotaRecoveryStore(root);
  const healer = new QuotaRecovery(store, ports);
  return { root, work, ports, stages, events, store, healer };
}

test.each(["agent", "coworker", "factory"])(
  "the shared healer stops before authorizing a %s continuation",
  async (scope) => {
    const f = await fixture(scope);
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
      kind: "healed",
      agentId: "continued-agent",
      binding: { provider: "codex", model: "gpt-6-luna" },
    });
    expect(f.events).toEqual(["stop", "continue"]);
    expect((await f.store.get(f.work.scopeKey))?.phase).toBe("healed");
  },
);

test("duplicate notifications and a restarted healer do not repeat a continuation", async () => {
  const f = await fixture();
  await Promise.all([
    f.healer.recover(f.work.scopeKey, f.work.failureId),
    f.healer.recover(f.work.scopeKey, f.work.failureId),
  ]);
  const restarted = new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports);
  await restarted.recover(f.work.scopeKey, f.work.failureId);
  expect(f.events).toEqual(["stop", "continue"]);
});

test("a newer quota failure arriving during recovery is processed after the stale one", async () => {
  const f = await fixture();
  let entered: () => void = () => {};
  let release: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const providers = f.ports.providers;
  f.ports.providers = async (cwd) => {
    entered();
    await gate;
    return providers(cwd);
  };
  const old = f.healer.recover(f.work.scopeKey, f.work.failureId);
  await ready;
  f.work.failureId = "newer-failed-turn";
  const newer = f.healer.recover(f.work.scopeKey, f.work.failureId);
  release();
  expect(await old).toEqual({ kind: "blocked", reason: "state_changed" });
  expect(await newer).toEqual({
    kind: "healed",
    agentId: "continued-agent",
    binding: { provider: "codex", model: "gpt-6-luna" },
  });
  expect(f.events).toEqual(["stop", "continue"]);
});

test("unknown writer cleanup withholds every replacement", async () => {
  const f = await fixture();
  f.stages.stop = async () => "unconfirmed";
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "cleanup_unconfirmed",
  });
  expect(f.events).toEqual([]);
});

test("a hung stop cannot hold recovery open or authorize a replacement", async () => {
  const f = await fixture();
  f.stages.stop = () => new Promise(() => {});
  const healer = new QuotaRecovery(f.store, f.ports, { stopTimeoutMs: 1 });
  expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "cleanup_unconfirmed",
  });
  expect(f.events).toEqual([]);
});

test("an unavailable or hung catalog leaves models explicitly unchecked without stopping work", async () => {
  const f = await fixture();
  f.ports.providers = () => new Promise(() => {});
  const healer = new QuotaRecovery(f.store, f.ports, { catalogTimeoutMs: 1 });
  expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "catalog_not_checked",
  });
  expect(f.events).toEqual([]);
  expect((await f.store.get(f.work.scopeKey))?.reason).toBe("catalog_not_checked");
});

test("a hung continuation retains its uncertain admission across restart", async () => {
  const f = await fixture();
  f.stages.continue = () => new Promise(() => {});
  const healer = new QuotaRecovery(f.store, f.ports, { continueTimeoutMs: 1 });
  expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "continuation_unconfirmed",
  });
  const restarted = new QuotaRecovery(f.store, f.ports);
  expect(await restarted.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "continuation_unconfirmed",
  });
  expect(f.events).toEqual(["stop"]);
});

test("a late stop cannot authorize native work after recovery timed out", async () => {
  const f = await fixture();
  let release: () => void = () => {};
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  let admissionFinished: (grant: { requestId: string } | null) => void = () => {};
  const observed = new Promise<{ requestId: string } | null>((resolve) => {
    admissionFinished = resolve;
  });
  const replace = f.ports.replace;
  f.ports.replace = (input) =>
    replace({
      ...input,
      admit: async () => {
        const grant = await input.admit();
        admissionFinished(grant);
        return grant;
      },
    });
  f.stages.stop = async () => {
    await late;
    return "stopped";
  };
  const healer = new QuotaRecovery(f.store, f.ports, { stopTimeoutMs: 1 });
  expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "cleanup_unconfirmed",
  });
  release();
  // Await the late owner's actual admission callback, rather than relying on elapsed time.
  expect(await observed).toBeNull();
  expect(f.events).toEqual([]);
});

test("an owner cannot report a healed run without durable admission", async () => {
  const f = await fixture();
  f.ports.replace = async () => ({ kind: "started", agentId: "unadmitted" });
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "state_changed",
  });
  expect((await f.store.get(f.work.scopeKey))?.phase).toBe("blocked");
});

test("a new quota failure in the same task cannot bypass the switch limit", async () => {
  const f = await fixture();
  const healer = new QuotaRecovery(f.store, f.ports, { maxSwitches: 1 });
  expect((await healer.recover(f.work.scopeKey, f.work.failureId)).kind).toBe("healed");
  f.work.failureId = "next-failed-turn";
  expect(await healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "switch_limit",
  });
  expect(f.events).toEqual(["stop", "continue"]);
});

test("invalid recovery limits fail before dispatch", async () => {
  const f = await fixture();
  for (const maxSwitches of [0, -1, 1.5, Infinity, NaN]) {
    expect(() => new QuotaRecovery(f.store, f.ports, { maxSwitches })).toThrow(
      "positive safe integers",
    );
  }
});

test("a pause during provider selection wins over automatic recovery", async () => {
  const f = await fixture();
  const providers = f.ports.providers;
  f.ports.providers = async (cwd) => {
    f.work.blocked = "paused";
    return providers(cwd);
  };
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "paused",
  });
  expect(f.events).toEqual([]);
});

test("a manual model change during selection invalidates the old failure", async () => {
  const f = await fixture();
  const providers = f.ports.providers;
  f.ports.providers = async (cwd) => {
    f.work.revision = "owner-revision-2";
    return providers(cwd);
  };
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "state_changed",
  });
  expect(f.events).toEqual([]);
});

test("a user pause after stop confirmation prevents continuation", async () => {
  const f = await fixture();
  const stop = f.stages.stop;
  f.stages.stop = async (work) => {
    const proof = await stop(work);
    f.work.blocked = "paused";
    return proof;
  };
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "paused",
  });
  expect(f.events).toEqual(["stop"]);
});

test("an unacknowledged continuation is never replayed after restart", async () => {
  const f = await fixture();
  f.stages.continue = async () => {
    f.events.push("unknown-dispatch");
    throw new Error("Connection lost after dispatch");
  };
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "continuation_unconfirmed",
  });
  const restarted = new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports);
  expect(await restarted.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "continuation_unconfirmed",
  });
  expect(f.events).toEqual(["stop", "unknown-dispatch"]);
});

test("no candidate leaves the stopped task explicit without starting anything", async () => {
  const f = await fixture();
  f.ports.providers = async () => [];
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "no_available_model",
  });
  expect(f.events).toEqual([]);
});

test("a corrupted recovery record blocks work instead of resetting dispatch history", async () => {
  const f = await fixture();
  await f.store.put({
    scopeKey: f.work.scopeKey,
    taskId: f.work.taskId,
    failureId: f.work.failureId,
    phase: "continuing",
    switches: 1,
  });
  await writeFile(f.store.recordPath(f.work.scopeKey), "{broken");
  await expect(f.healer.recover(f.work.scopeKey, f.work.failureId)).rejects.toThrow();
  expect(f.events).toEqual([]);
});

test("a valid record for another work scope cannot be used as this task's recovery", async () => {
  const f = await fixture();
  await f.store.put({
    scopeKey: f.work.scopeKey,
    taskId: f.work.taskId,
    failureId: f.work.failureId,
    phase: "continuing",
    switches: 1,
  });
  await writeFile(
    f.store.recordPath(f.work.scopeKey),
    JSON.stringify({
      scopeKey: "other-task",
      taskId: f.work.taskId,
      failureId: f.work.failureId,
      phase: "healed",
      switches: 1,
      target: { provider: "codex", model: "gpt-6-luna" },
      continuedAgentId: "other-agent",
    }),
  );
  await expect(f.healer.recover(f.work.scopeKey, f.work.failureId)).rejects.toThrow(
    /does not match/,
  );
  expect(f.events).toEqual([]);
});

test("a later quota notice cannot shorten an already observed reset time", async () => {
  const f = await fixture();
  await f.store.block(f.work.current, false, 10000);
  await f.store.block(f.work.current, false, 1000);
  expect(await f.store.exclusions(5000)).toEqual({
    providers: ["claude"],
    accounts: [],
    bindings: [],
  });
});

test.each(["agent", "coworker", "factory"])(
  "%s reserves the last allowed attempt durably and does not charge duplicate events twice",
  async (scope) => {
    const f = await fixture(scope);
    f.work.constraints = constraints();
    f.work.constraints.attempts = { kind: "recorded", limit: 2, used: 1 };
    f.work.enforcements = [
      {
        binding: "codex/gpt-6-luna",
        independenceClass: "openai-codex",
        goal: true,
        tokens: true,
        spendMicros: false,
        attempts: true,
        deadline: false,
      },
    ];
    f.stages.continue = async (input) => {
      const grant = await input.admit();
      expect(grant?.remaining?.attempts).toBe(0);
      expect((await f.store.get(f.work.scopeKey))?.constraints?.attempts).toEqual({
        kind: "recorded",
        limit: 2,
        used: 2,
      });
      return { kind: "started", agentId: "continued-agent" };
    };
    expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toMatchObject({
      kind: "healed",
    });
    expect(
      await new QuotaRecovery(new FileQuotaRecoveryStore(f.root), f.ports).recover(
        f.work.scopeKey,
        f.work.failureId,
      ),
    ).toMatchObject({ kind: "healed" });
    expect(f.events).toEqual(["stop"]);
    expect((await f.store.get(f.work.scopeKey))?.constraints?.attempts).toEqual({
      kind: "recorded",
      limit: 2,
      used: 2,
    });
  },
);

test("a known exhausted account cools even when the task budget blocks continuation", async () => {
  const f = await fixture();
  f.work.constraints = constraints();
  f.work.constraints.tokens = { kind: "recorded", limit: 100, used: 100 };
  expect(await f.healer.recover(f.work.scopeKey, f.work.failureId)).toEqual({
    kind: "blocked",
    reason: "budget_exhausted",
  });
  expect((await f.store.exclusions(Date.now())).providers).toContain("claude");
  expect(f.events).toEqual([]);
});
