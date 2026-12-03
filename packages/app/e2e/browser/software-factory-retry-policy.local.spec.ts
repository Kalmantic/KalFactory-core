import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  type FactoryPluginClient,
  type FactoryProviderRetryPolicy,
  type FactoryRpcResult,
  type FactorySnapshot,
  assertFactoryMarkdownCitesStagedDocuments,
  archiveFactoryForCleanup,
  cleanupFactoryTestResources,
  factoryHostReceiptPathForEvidence,
  readFactoryHostEvidenceSource,
  resolveFactoryStagedDocumentSources,
  resolveFactoryHostEvidenceSources,
  snapshotFactory,
  waitForVerifiedFactoryAfterQuotaWalk,
} from "../support/helpers/factory-local";

const factoryInput = {
  cwd: "/tmp/factory-retry-policy",
  workspaceId: "wks_retry_policy",
  factoryId: "factory_retry_policy",
};

const stagedIntakeId = `intake_${"a".repeat(24)}`;
const stagedFixtureBytes = Buffer.from("# Teacher observations\n");
const stagedFixtureSha256 = createHash("sha256").update(stagedFixtureBytes).digest("hex");
const canonicalStagedDocument = {
  fileName: "teacher-observations.md",
  relativePath: `.openfactory/intake/${stagedIntakeId}/uploads/teacher-observations.md`,
  sha256: stagedFixtureSha256,
  size: stagedFixtureBytes.byteLength,
};

const fastPolicy: Partial<FactoryProviderRetryPolicy> = {
  refreshDelayMs: 0,
  progressTimeoutMs: 100,
  progressPollDelayMs: 0,
};

function snapshot(details: {
  revision: number;
  status?: string;
  activityRevision?: number;
  retryActivityRevision?: number;
}): FactorySnapshot {
  return {
    factoryId: "factory_retry_policy",
    revision: details.revision,
    status: details.status ?? "waiting_for_provider",
    error: details.status === "verified" ? null : "Provider usage limit reached.",
    deliveryLabel: details.status === "verified" ? "verified" : null,
    pendingDecision: details.status === "verified" ? null : { id: "waiting_for_provider" },
    activityRevision: details.activityRevision,
    retryActivityRevision: details.retryActivityRevision,
    watch: { tasks: [] },
  };
}

function result(details: {
  ok: boolean;
  code?: string;
  message?: string;
  snapshot?: FactorySnapshot | null;
}): FactoryRpcResult {
  return {
    ok: details.ok,
    code: details.code ?? null,
    message: details.message ?? null,
    snapshot: details.snapshot ?? null,
  };
}

class ScriptedFactoryClient implements FactoryPluginClient {
  readonly commandInputs: Record<string, unknown>[] = [];
  readonly snapshotInputs: Record<string, unknown>[] = [];
  snapshotCalls = 0;
  private lastSnapshot: FactorySnapshot | null = null;

  constructor(
    private readonly snapshots: FactorySnapshot[],
    private readonly commands: Array<FactoryRpcResult | Error>,
    private readonly hooks: {
      onSnapshot?: (snapshot: FactorySnapshot, call: number) => void;
      onCommand?: (call: number) => void;
    } = {},
  ) {}

  async invokePluginRpc(
    _pluginId: string,
    name: string,
    rpcInput: Record<string, unknown>,
  ): Promise<unknown> {
    if (name === "factory.snapshot") {
      this.snapshotInputs.push(rpcInput);
      this.snapshotCalls += 1;
      const next = this.snapshots.shift() ?? this.lastSnapshot;
      if (!next) throw new Error("No scripted Factory snapshot remains");
      this.lastSnapshot = next;
      this.hooks.onSnapshot?.(next, this.snapshotCalls);
      return result({ ok: true, snapshot: next });
    }
    if (name === "factory.command") {
      this.commandInputs.push(rpcInput);
      this.hooks.onCommand?.(this.commandInputs.length);
      const next = this.commands.shift();
      if (!next) throw new Error("No scripted Factory command result remains");
      if (next instanceof Error) throw next;
      return next;
    }
    throw new Error(`Unexpected plugin RPC ${name}`);
  }
}

test("Factory snapshot projects an enriched launch record to the strict RPC input", async () => {
  const verified = snapshot({ revision: 1, status: "verified", activityRevision: 2 });
  const client = new ScriptedFactoryClient([verified], []);
  const enrichedLaunch = {
    ...factoryInput,
    briefPath: ".openfactory/intake/brief.md",
    recommendationPath: ".openfactory/intake/team.json",
    review: { sourceRevision: 1 },
  };

  await snapshotFactory(client, enrichedLaunch);

  expect(client.snapshotInputs).toEqual([factoryInput]);
});

test("Factory retry projects every enriched launch RPC to the strict Factory boundary", async () => {
  const stalled = snapshot({ revision: 7, activityRevision: 13, retryActivityRevision: 11 });
  const running = snapshot({ revision: 8, status: "running", activityRevision: 14 });
  const verified = snapshot({ revision: 9, status: "verified", activityRevision: 15 });
  const client = new ScriptedFactoryClient(
    [stalled, stalled, verified, verified],
    [result({ ok: true, snapshot: running })],
  );
  const enrichedLaunch = {
    ...factoryInput,
    intakeId: stagedIntakeId,
    briefPath: ".openfactory/intake/brief.md",
    recommendationPath: ".openfactory/intake/team.json",
    review: { sourceRevision: 1 },
    stagedDocuments: [canonicalStagedDocument],
  };

  await expect(
    waitForVerifiedFactoryAfterQuotaWalk(
      client,
      enrichedLaunch,
      1_000,
      "Enriched Factory retry",
      undefined,
      fastPolicy,
    ),
  ).resolves.toEqual(verified);

  expect(client.snapshotInputs).toEqual([factoryInput, factoryInput, factoryInput, factoryInput]);
  expect(client.commandInputs).toEqual([
    {
      ...factoryInput,
      command: {
        id: `cmd_retry_${factoryInput.factoryId}_7_1`,
        expectedRevision: 7,
        expectedActivityRevision: 11,
        kind: "accept_plan",
      },
    },
  ]);
});

test("Factory staged-document sources resolve exact canonical metadata bound to fixture bytes", () => {
  expect(
    resolveFactoryStagedDocumentSources({
      intakeId: stagedIntakeId,
      stagedDocuments: [canonicalStagedDocument],
      expected: [{ fileName: canonicalStagedDocument.fileName, bytes: stagedFixtureBytes }],
    }),
  ).toEqual([canonicalStagedDocument]);
});

test("Factory staged-document sources reject missing and duplicate expected files", () => {
  expect(() =>
    resolveFactoryStagedDocumentSources({
      intakeId: stagedIntakeId,
      stagedDocuments: [],
      expected: [{ fileName: canonicalStagedDocument.fileName, bytes: stagedFixtureBytes }],
    }),
  ).toThrow(/exactly one.*teacher-observations\.md; found 0/i);
  expect(() =>
    resolveFactoryStagedDocumentSources({
      intakeId: stagedIntakeId,
      stagedDocuments: [canonicalStagedDocument, canonicalStagedDocument],
      expected: [{ fileName: canonicalStagedDocument.fileName, bytes: stagedFixtureBytes }],
    }),
  ).toThrow(/exactly one.*teacher-observations\.md; found 2/i);
});

for (const [label, relativePath] of [
  ["guessed specs alias", "specs/teacher-observations.md"],
  ["absolute path", "/tmp/teacher-observations.md"],
  ["traversal path", `.openfactory/intake/${stagedIntakeId}/uploads/../teacher-observations.md`],
] as const) {
  test(`Factory staged-document sources reject a ${label}`, () => {
    expect(() =>
      resolveFactoryStagedDocumentSources({
        intakeId: stagedIntakeId,
        stagedDocuments: [{ ...canonicalStagedDocument, relativePath }],
        expected: [{ fileName: canonicalStagedDocument.fileName, bytes: stagedFixtureBytes }],
      }),
    ).toThrow(/non-canonical path/i);
  });
}

test("Factory staged-document sources reject a fixture digest mismatch", () => {
  expect(() =>
    resolveFactoryStagedDocumentSources({
      intakeId: stagedIntakeId,
      stagedDocuments: [{ ...canonicalStagedDocument, sha256: "b".repeat(64) }],
      expected: [{ fileName: canonicalStagedDocument.fileName, bytes: stagedFixtureBytes }],
    }),
  ).toThrow(/digest.*does not match fixture/i);
});

test("Factory markdown cites every staged document as an exact path token", () => {
  const secondPath = `.openfactory/intake/${stagedIntakeId}/uploads/category-notes.md`;
  expect(() =>
    assertFactoryMarkdownCitesStagedDocuments(
      `Research: \`${canonicalStagedDocument.relativePath}\` and [category notes](${secondPath}).`,
      [{ relativePath: canonicalStagedDocument.relativePath }, { relativePath: secondPath }],
    ),
  ).not.toThrow();
});

test("Factory markdown rejects missing, alias-only, and superstring staged-document citations", () => {
  expect(() =>
    assertFactoryMarkdownCitesStagedDocuments("Only the teacher source is cited.", [
      { relativePath: canonicalStagedDocument.relativePath },
    ]),
  ).toThrow(/does not cite the exact staged document path/i);
  expect(() =>
    assertFactoryMarkdownCitesStagedDocuments("See `specs/teacher-observations.md`.", [
      { relativePath: canonicalStagedDocument.relativePath },
    ]),
  ).toThrow(/does not cite the exact staged document path/i);
  expect(() =>
    assertFactoryMarkdownCitesStagedDocuments(
      `See \`${canonicalStagedDocument.relativePath}.bak\`.`,
      [{ relativePath: canonicalStagedDocument.relativePath }],
    ),
  ).toThrow(/does not cite the exact staged document path/i);
});

const fastCleanupArchivePolicy = {
  refreshDelayMs: 0,
  maxRecoverableFailures: 3,
  timeoutMs: 1_000,
  nowMs: () => 0,
};

test("Factory cleanup archives with exact inputs and confirms the persisted state", async () => {
  const current = snapshot({ revision: 3, status: "verified", activityRevision: 4 });
  const acknowledged = snapshot({ revision: 4, status: "archived", activityRevision: 5 });
  const persisted = snapshot({ revision: 4, status: "archived", activityRevision: 5 });
  const client = new ScriptedFactoryClient(
    [current, persisted],
    [result({ ok: true, snapshot: acknowledged })],
  );
  const enrichedFactory = {
    ...factoryInput,
    briefPath: ".openfactory/intake/brief.md",
    review: { sourceRevision: 2 },
  };

  await expect(
    archiveFactoryForCleanup(client, enrichedFactory, fastCleanupArchivePolicy),
  ).resolves.toEqual(persisted);
  expect(client.snapshotInputs).toEqual([factoryInput, factoryInput]);
  expect(client.commandInputs).toEqual([
    {
      ...factoryInput,
      command: {
        id: `cmd_cleanup_archive_${factoryInput.factoryId}`,
        expectedRevision: 3,
        kind: "archive",
      },
    },
  ]);
});

test("Factory cleanup retries stale_revision with one stable id and the fresh revision", async () => {
  const stale = snapshot({ revision: 7, status: "verified", activityRevision: 8 });
  const fresh = snapshot({ revision: 9, status: "verified", activityRevision: 10 });
  const acknowledged = snapshot({ revision: 10, status: "archived", activityRevision: 11 });
  const persisted = snapshot({ revision: 10, status: "archived", activityRevision: 11 });
  const client = new ScriptedFactoryClient(
    [stale, fresh, persisted],
    [
      result({ ok: false, code: "stale_revision", message: "refresh" }),
      result({ ok: true, snapshot: acknowledged }),
    ],
  );

  await expect(
    archiveFactoryForCleanup(client, factoryInput, fastCleanupArchivePolicy),
  ).resolves.toEqual(persisted);
  expect(client.commandInputs.map((input) => input.command)).toEqual([
    {
      id: `cmd_cleanup_archive_${factoryInput.factoryId}`,
      expectedRevision: 7,
      kind: "archive",
    },
    {
      id: `cmd_cleanup_archive_${factoryInput.factoryId}`,
      expectedRevision: 9,
      kind: "archive",
    },
  ]);
});

test("Factory cleanup fails stale_activity immediately without refreshing", async () => {
  const current = snapshot({ revision: 11, status: "verified", activityRevision: 12 });
  const client = new ScriptedFactoryClient(
    [current],
    [result({ ok: false, code: "stale_activity", message: "unexpected activity fence" })],
  );

  await expect(
    archiveFactoryForCleanup(client, factoryInput, fastCleanupArchivePolicy),
  ).rejects.toThrow(/code=stale_activity.*unexpected activity fence/i);
  expect(client.commandInputs).toHaveLength(1);
  expect(client.snapshotCalls).toBe(1);
});

test("Factory cleanup replays one stable command id after an indeterminate transport error", async () => {
  const current = snapshot({ revision: 20, status: "verified", activityRevision: 21 });
  const refreshed = snapshot({ revision: 21, status: "archived", activityRevision: 22 });
  const acknowledged = snapshot({ revision: 21, status: "archived", activityRevision: 22 });
  const persisted = snapshot({ revision: 21, status: "archived", activityRevision: 22 });
  const client = new ScriptedFactoryClient(
    [current, refreshed, persisted],
    [
      new Error("Plugin RPC timed out: software-factory.factory.command"),
      result({ ok: true, snapshot: acknowledged }),
    ],
  );

  await expect(
    archiveFactoryForCleanup(client, factoryInput, fastCleanupArchivePolicy),
  ).resolves.toEqual(persisted);
  expect(client.commandInputs.map((input) => input.command)).toEqual([
    {
      id: `cmd_cleanup_archive_${factoryInput.factoryId}`,
      expectedRevision: 20,
      kind: "archive",
    },
    {
      id: `cmd_cleanup_archive_${factoryInput.factoryId}`,
      expectedRevision: 21,
      kind: "archive",
    },
  ]);
  expect(client.snapshotCalls).toBe(3);
});

test("Factory cleanup stops after three stale_revision collisions without spinning", async () => {
  const client = new ScriptedFactoryClient(
    [
      snapshot({ revision: 30, status: "verified" }),
      snapshot({ revision: 31, status: "verified" }),
      snapshot({ revision: 32, status: "verified" }),
    ],
    [
      result({ ok: false, code: "stale_revision", message: "first" }),
      result({ ok: false, code: "stale_revision", message: "second" }),
      result({ ok: false, code: "stale_revision", message: "third" }),
    ],
  );

  await expect(
    archiveFactoryForCleanup(client, factoryInput, fastCleanupArchivePolicy),
  ).rejects.toThrow(/stopped after 3 stale_revision collisions/i);
  expect(client.commandInputs).toHaveLength(3);
  expect(client.snapshotCalls).toBe(3);
  expect(
    client.commandInputs.map((input) => (input.command as Record<string, unknown>).id),
  ).toEqual(Array(3).fill(`cmd_cleanup_archive_${factoryInput.factoryId}`));
});

test("Factory cleanup rejects a non-archived acknowledgement and fresh snapshot", async () => {
  const current = snapshot({ revision: 12, status: "verified", activityRevision: 13 });
  const running = snapshot({ revision: 13, status: "running", activityRevision: 14 });
  const acknowledged = snapshot({ revision: 13, status: "archived", activityRevision: 14 });

  await expect(
    archiveFactoryForCleanup(
      new ScriptedFactoryClient([current], [result({ ok: true, snapshot: running })]),
      factoryInput,
      fastCleanupArchivePolicy,
    ),
  ).rejects.toThrow(/acknowledgement.*running, not archived/i);
  await expect(
    archiveFactoryForCleanup(
      new ScriptedFactoryClient([current, running], [result({ ok: true, snapshot: acknowledged })]),
      factoryInput,
      fastCleanupArchivePolicy,
    ),
  ).rejects.toThrow(/not persisted.*fresh status is running/i);
});

test("Factory test cleanup orders deletion after archive and closes last", async () => {
  const events: string[] = [];

  await cleanupFactoryTestResources({
    factory: factoryInput,
    archive: async () => {
      events.push("archive");
      return snapshot({ revision: 2, status: "archived" });
    },
    removeProject: async () => {
      events.push("remove-project");
    },
    removeWorkspace: async () => {
      events.push("remove-workspace");
    },
    closeClient: async () => {
      events.push("close-client");
    },
  });

  expect(events).toEqual(["archive", "remove-project", "remove-workspace", "close-client"]);
});

test("Factory test cleanup preserves the primary error and never deletes after archive failure", async () => {
  const primary = new Error("primary assertion failed");
  const events: string[] = [];
  let caught: unknown;

  try {
    await cleanupFactoryTestResources({
      primaryError: primary,
      factory: factoryInput,
      archive: async () => {
        events.push("archive");
        throw new Error("archive unavailable");
      },
      removeProject: async () => {
        events.push("remove-project");
      },
      removeWorkspace: async () => {
        events.push("remove-workspace");
      },
      closeClient: async () => {
        events.push("close-client");
      },
      reportFailure: async () => {
        events.push("report-failure");
      },
    });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBe(primary);
  expect(events).toEqual(["archive", "close-client", "report-failure"]);
  await expect(
    cleanupFactoryTestResources({
      factory: factoryInput,
      archive: async () => {
        throw new Error("archive unavailable");
      },
      removeProject: async () => {},
      removeWorkspace: async () => {},
      closeClient: async () => {},
    }),
  ).rejects.toThrow(/Factory cleanup failed: Factory archive failed: archive unavailable/);
});

function commandPayload(client: ScriptedFactoryClient, index: number) {
  const command = client.commandInputs[index]?.command;
  if (!command || typeof command !== "object") {
    throw new Error(`Missing retry command ${index}`);
  }
  return command as Record<string, unknown>;
}

async function run(
  client: ScriptedFactoryClient,
  policy: Partial<FactoryProviderRetryPolicy> = {},
  timeoutMs = 1_000,
): Promise<FactorySnapshot> {
  return await waitForVerifiedFactoryAfterQuotaWalk(
    client,
    factoryInput,
    timeoutMs,
    "Scripted Factory retry",
    undefined,
    { ...fastPolicy, ...policy },
  );
}

async function createHostEvidenceFixture(): Promise<{
  home: string;
  evidenceDirectory: string;
  receiptPath: string;
  writeReceipt: (screenshotPaths: string[], stationId?: string) => Promise<void>;
}> {
  const home = await mkdtemp(path.join(tmpdir(), "openkals-host-evidence-"));
  const evidenceDirectory = path.join(home, "factory-host-evidence", "v1", "a".repeat(64));
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(path.join(evidenceDirectory, "request.v1.json"), "{}\n");
  const receiptPath = path.join(evidenceDirectory, "receipt.v1.json");
  return {
    home,
    evidenceDirectory,
    receiptPath,
    writeReceipt: async (screenshotPaths, stationId = "station_checker") => {
      await writeFile(
        receiptPath,
        `${JSON.stringify({
          factoryId: "factory_retry_policy",
          stationId,
          status: "passed",
          scenarios: screenshotPaths.map((screenshotPath, index) => ({
            id: `scenario-${index}`,
            screenshot: {
              path: screenshotPath,
              bytes: Buffer.byteLength("listed"),
              sha256: createHash("sha256").update("listed").digest("hex"),
            },
          })),
        })}\n`,
      );
    },
  };
}

test("Retry prefers retryActivityRevision over activityRevision", async () => {
  const stalled = snapshot({ revision: 7, activityRevision: 13, retryActivityRevision: 11 });
  const verified = snapshot({ revision: 8, status: "verified", activityRevision: 14 });
  const client = new ScriptedFactoryClient(
    [stalled, stalled, verified, verified],
    [
      result({
        ok: true,
        snapshot: snapshot({ revision: 8, status: "running", activityRevision: 14 }),
      }),
    ],
  );

  await expect(run(client)).resolves.toEqual(verified);
  expect(commandPayload(client, 0)).toMatchObject({
    expectedRevision: 7,
    expectedActivityRevision: 11,
    kind: "accept_plan",
  });
});

test("Retry falls back to activityRevision", async () => {
  const stalled = snapshot({ revision: 20, activityRevision: 31 });
  const verified = snapshot({ revision: 21, status: "verified", activityRevision: 32 });
  const client = new ScriptedFactoryClient(
    [stalled, stalled, verified, verified],
    [
      result({
        ok: true,
        snapshot: snapshot({ revision: 21, status: "running", activityRevision: 32 }),
      }),
    ],
  );

  await expect(run(client)).resolves.toEqual(verified);
  expect(commandPayload(client, 0)).toMatchObject({
    expectedRevision: 20,
    expectedActivityRevision: 31,
  });
});

for (const code of ["stale_revision", "stale_activity"] as const) {
  test(`${code} refreshes and retries with the fresh revision pair`, async () => {
    const stale = snapshot({ revision: 40, activityRevision: 50, retryActivityRevision: 51 });
    const fresh = snapshot({ revision: 41, activityRevision: 52, retryActivityRevision: 53 });
    const verified = snapshot({ revision: 42, status: "verified", activityRevision: 54 });
    const client = new ScriptedFactoryClient(
      [stale, stale, fresh, verified, verified],
      [
        result({ ok: false, code, message: "collision" }),
        result({
          ok: true,
          snapshot: snapshot({ revision: 42, status: "running", activityRevision: 54 }),
        }),
      ],
    );

    await expect(run(client)).resolves.toEqual(verified);
    expect(commandPayload(client, 0)).toMatchObject({
      expectedRevision: 40,
      expectedActivityRevision: 51,
    });
    expect(commandPayload(client, 1)).toMatchObject({
      expectedRevision: 41,
      expectedActivityRevision: 53,
    });
  });
}

test("same-ledger stale activity refreshes its fence and reuses the unpersisted command id", async () => {
  const stale = snapshot({ revision: 45, activityRevision: 51, retryActivityRevision: 50 });
  const fresh = snapshot({ revision: 45, activityRevision: 53, retryActivityRevision: 52 });
  const verified = snapshot({ revision: 46, status: "verified", activityRevision: 54 });
  const client = new ScriptedFactoryClient(
    [stale, stale, fresh, verified, verified],
    [
      result({ ok: false, code: "stale_activity", message: "collision" }),
      result({
        ok: true,
        snapshot: snapshot({ revision: 46, status: "running", activityRevision: 54 }),
      }),
    ],
  );

  await expect(run(client)).resolves.toEqual(verified);
  expect(commandPayload(client, 0)).toMatchObject({
    expectedRevision: 45,
    expectedActivityRevision: 50,
  });
  expect(commandPayload(client, 1)).toMatchObject({
    expectedRevision: 45,
    expectedActivityRevision: 52,
  });
  expect(commandPayload(client, 1).id).toBe(commandPayload(client, 0).id);
});

test("stale collision budget resets after the Factory leaves one stall episode", async () => {
  const firstStall = snapshot({
    revision: 130,
    activityRevision: 141,
    retryActivityRevision: 140,
  });
  const running = snapshot({ revision: 131, status: "running", activityRevision: 142 });
  const secondStall = snapshot({
    revision: 132,
    activityRevision: 144,
    retryActivityRevision: 143,
  });
  const freshSecondStall = snapshot({
    revision: 133,
    activityRevision: 146,
    retryActivityRevision: 145,
  });
  const verified = snapshot({ revision: 134, status: "verified", activityRevision: 147 });
  const client = new ScriptedFactoryClient(
    [
      firstStall,
      firstStall,
      running,
      secondStall,
      secondStall,
      freshSecondStall,
      verified,
      verified,
    ],
    [
      result({ ok: false, code: "stale_revision" }),
      result({ ok: false, code: "stale_activity" }),
      result({ ok: true, snapshot: running }),
    ],
  );

  await expect(run(client, { maxStaleCollisions: 2 })).resolves.toEqual(verified);
  expect(client.commandInputs).toHaveLength(3);
  expect(commandPayload(client, 1)).toMatchObject({
    expectedRevision: 132,
    expectedActivityRevision: 143,
  });
  expect(commandPayload(client, 2)).toMatchObject({
    expectedRevision: 133,
    expectedActivityRevision: 145,
  });
});

test("deadline expiry after a stale command prevents refresh and another command", async () => {
  const stalled = snapshot({ revision: 150, activityRevision: 161, retryActivityRevision: 160 });
  const nowValues = [0, 0, 0, 0, 10];
  let lastNow = 0;
  const client = new ScriptedFactoryClient(
    [stalled, stalled],
    [result({ ok: false, code: "stale_revision" })],
  );

  await expect(
    run(
      client,
      {
        nowMs: () => {
          lastNow = nowValues.shift() ?? lastNow;
          return lastNow;
        },
      },
      10,
    ),
  ).rejects.toThrow("Retry deadline elapsed before accept_plan");
  expect(client.commandInputs).toHaveLength(1);
  expect(client.snapshotCalls).toBe(2);
});

test("a refreshed Verified snapshot wins when its read crosses the retry deadline", async () => {
  const stalled = snapshot({ revision: 155, activityRevision: 166, retryActivityRevision: 165 });
  const verified = snapshot({ revision: 156, status: "verified", activityRevision: 167 });
  let now = 0;
  const client = new ScriptedFactoryClient(
    [stalled, stalled, verified],
    [result({ ok: false, code: "stale_revision" })],
    {
      onCommand: () => {
        now = 9;
      },
      onSnapshot: (_snapshot, call) => {
        if (call === 3) now = 11;
      },
    },
  );

  await expect(run(client, { nowMs: () => now }, 10)).resolves.toEqual(verified);
  expect(now).toBe(11);
  expect(client.commandInputs).toHaveLength(1);
});

test("retry observation preserves a receipt-bearing stall after later state loses the receipt", async () => {
  const receiptStall = {
    ...snapshot({ revision: 160, activityRevision: 171 }),
    error: "Host verification failed. Host receipt: /tmp/evidence/receipt.v1.json",
  };
  const running = snapshot({ revision: 161, status: "running", activityRevision: 172 });
  const aborted = {
    ...snapshot({ revision: 162, status: "failed", activityRevision: 173 }),
    error: "Run aborted after retry.",
  };
  let observed: FactorySnapshot | null = null;
  const client = new ScriptedFactoryClient([receiptStall, running, aborted, aborted], []);

  await expect(
    run(client, {
      observeRetryableTerminal: (value) => {
        if (value.error?.includes("Host receipt:")) observed = value;
      },
    }),
  ).resolves.toEqual(aborted);
  expect(observed).toEqual(receiptStall);
  expect(client.commandInputs).toHaveLength(0);
});

test("retry observation preserves a receipt-bearing progressed stall", async () => {
  const initialStall = snapshot({ revision: 165, activityRevision: 176 });
  const progressedReceiptStall = {
    ...snapshot({ revision: 166, activityRevision: 177 }),
    error: "Host verification failed. Host receipt: /tmp/evidence/receipt.v1.json",
  };
  const aborted = {
    ...snapshot({ revision: 167, status: "failed", activityRevision: 178 }),
    error: "Run aborted after retry.",
  };
  let observed: FactorySnapshot | null = null;
  const client = new ScriptedFactoryClient(
    [initialStall, initialStall, aborted, aborted],
    [result({ ok: true, snapshot: progressedReceiptStall })],
  );

  await expect(
    run(client, {
      observeRetryableTerminal: (value) => {
        if (value.error?.includes("Host receipt:")) observed = value;
      },
    }),
  ).resolves.toEqual(aborted);
  expect(observed).toEqual(progressedReceiptStall);
  expect(client.commandInputs).toHaveLength(1);
});

test("accepted retry ceiling returns a later stall without a second command", async () => {
  const firstStall = snapshot({ revision: 170, activityRevision: 181 });
  const running = snapshot({ revision: 171, status: "running", activityRevision: 182 });
  const laterStall = snapshot({ revision: 172, activityRevision: 183 });
  const client = new ScriptedFactoryClient(
    [firstStall, firstStall, laterStall, laterStall],
    [result({ ok: true, snapshot: running })],
  );

  await expect(run(client, { maxAcceptedProviderRetries: 1 })).resolves.toEqual(laterStall);
  expect(client.commandInputs).toHaveLength(1);
});

test("accepted retry without observable progress fails once without spinning", async () => {
  const stalled = snapshot({ revision: 190, activityRevision: 200 });
  const client = new ScriptedFactoryClient(
    [stalled, stalled],
    [result({ ok: true, snapshot: null })],
  );

  await expect(run(client, { progressTimeoutMs: 0 })).rejects.toThrow(
    "Retry 1 did not make observable progress",
  );
  expect(client.commandInputs).toHaveLength(1);
  expect(client.snapshotCalls).toBe(2);
});

test("three unchanged stale collisions fail with state diagnostics and no spin", async () => {
  const stalled = snapshot({ revision: 61, activityRevision: 71, retryActivityRevision: 72 });
  const client = new ScriptedFactoryClient(
    [stalled, stalled, stalled, stalled],
    [
      result({ ok: false, code: "stale_revision" }),
      result({ ok: false, code: "stale_revision" }),
      result({ ok: false, code: "stale_revision" }),
    ],
  );

  await expect(run(client, { maxStaleCollisions: 3 })).rejects.toThrow(
    "Scripted Factory retry: Retry stopped after 3 consecutive stale collisions code=stale_revision (ledger revision=61, activity revision=71, retry activity revision=72)",
  );
  expect(client.commandInputs).toHaveLength(3);
  expect(client.snapshotCalls).toBe(4);
});

for (const failure of [
  { code: "activity_revision_required", message: "activity revision required" },
  { code: "unexpected_failure", message: "revision must be refreshed" },
] as const) {
  test(`${failure.code} fails immediately without refresh`, async () => {
    const stalled = snapshot({ revision: 80, activityRevision: 90 });
    const client = new ScriptedFactoryClient(
      [stalled, stalled],
      [result({ ok: false, code: failure.code, message: failure.message })],
    );

    await expect(run(client)).rejects.toThrow(`Retry failed code=${failure.code}`);
    expect(client.commandInputs).toHaveLength(1);
    expect(client.snapshotCalls).toBe(2);
  });
}

test("Retry fails before sending when no activity revision is available", async () => {
  const stalled = snapshot({ revision: 100 });
  const client = new ScriptedFactoryClient([stalled, stalled], []);

  await expect(run(client)).rejects.toThrow(
    "Retry cannot send accept_plan without an activity revision (ledger revision=100, activity revision=none, retry activity revision=none)",
  );
  expect(client.commandInputs).toHaveLength(0);
  expect(client.snapshotCalls).toBe(2);
});

test("an accepted retry reaches verified without stale collisions consuming its budget", async () => {
  const stale = snapshot({ revision: 110, activityRevision: 120 });
  const fresh = snapshot({ revision: 111, activityRevision: 121 });
  const verified = snapshot({ revision: 112, status: "verified", activityRevision: 122 });
  const client = new ScriptedFactoryClient(
    [stale, stale, fresh, verified],
    [result({ ok: false, code: "stale_activity" }), result({ ok: true, snapshot: null })],
  );

  await expect(run(client, { maxAcceptedProviderRetries: 1 })).resolves.toEqual(verified);
  expect(client.commandInputs).toHaveLength(2);
  expect(commandPayload(client, 1)).toMatchObject({
    expectedRevision: 111,
    expectedActivityRevision: 121,
  });
});

test("delivered Host evidence uses the single verified look receipt", () => {
  const receiptPath = "/isolated/factory-host-evidence/v1/store/receipt.v1.json";
  const delivered: FactorySnapshot = {
    ...snapshot({ revision: 113, status: "verified" }),
    runReport: {
      visual: [{ id: "look", status: "verified", path: receiptPath }],
    },
  };

  expect(factoryHostReceiptPathForEvidence(delivered)).toBe(receiptPath);
});

test("delivered Host evidence refuses a stale error receipt when look evidence is missing", () => {
  const delivered: FactorySnapshot = {
    ...snapshot({ revision: 114, status: "verified" }),
    error: "Host receipt: /stale/receipt.v1.json",
    runReport: { visual: [] },
  };

  expect(() => factoryHostReceiptPathForEvidence(delivered)).toThrow(
    "exactly one verified look receipt",
  );
});

test("delivered Host evidence rejects ambiguous verified look receipts", () => {
  const delivered: FactorySnapshot = {
    ...snapshot({ revision: 115, status: "verified" }),
    runReport: {
      visual: [
        { id: "look", status: "verified", path: "/first/receipt.v1.json" },
        { id: "look", status: "verified", path: "/second/receipt.v1.json" },
      ],
    },
  };

  expect(() => factoryHostReceiptPathForEvidence(delivered)).toThrow(
    "exactly one verified look receipt",
  );
});

for (const [description, rejectedPath] of [
  ["relative receipt", "relative/receipt.v1.json"],
  ["generic absolute artifact", "/isolated/factory-host-evidence/product-look.png"],
  ["whitespace-wrapped receipt", " /isolated/factory-host-evidence/receipt.v1.json "],
] as const) {
  test(`delivered Host evidence rejects a ${description} look path`, () => {
    const delivered: FactorySnapshot = {
      ...snapshot({ revision: 116, status: "verified" }),
      runReport: {
        visual: [{ id: "look", status: "verified", path: rejectedPath }],
      },
    };

    expect(() => factoryHostReceiptPathForEvidence(delivered)).toThrow(
      `absolute receipt.v1.json path; received ${JSON.stringify(rejectedPath)}`,
    );
  });
}

test("non-delivered Host evidence may retain the diagnostic error receipt", () => {
  const diagnostic = snapshot({ revision: 117, status: "waiting_for_provider" });
  diagnostic.error = "Checker paused.\nHost receipt: /diagnostic/receipt.v1.json\nRetry later.";

  expect(factoryHostReceiptPathForEvidence(diagnostic)).toBe("/diagnostic/receipt.v1.json");
});

test("Host evidence sources include only receipt-listed direct children", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const screenshotPath = path.join(fixture.evidenceDirectory, "listed.png");
    const unlistedPath = path.join(fixture.evidenceDirectory, "unlisted.png");
    await writeFile(screenshotPath, "listed");
    await writeFile(unlistedPath, "unlisted");
    await fixture.writeReceipt([screenshotPath, screenshotPath]);

    const sources = await resolveFactoryHostEvidenceSources({
      openKalsHome: fixture.home,
      receiptPath: fixture.receiptPath,
      expectedFactoryId: "factory_retry_policy",
    });

    expect(sources.requiredPaths.map((value) => path.basename(value))).toEqual([
      "request.v1.json",
      "receipt.v1.json",
      "listed.png",
    ]);
    expect(sources.requiredPaths).not.toContain(unlistedPath);
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources reject screenshot bytes changed after the receipt", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const screenshotPath = path.join(fixture.evidenceDirectory, "listed.png");
    await writeFile(screenshotPath, "listed");
    await fixture.writeReceipt([screenshotPath]);
    await writeFile(screenshotPath, "mutate");

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
      }),
    ).rejects.toThrow("do not match receipt metadata");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence retention rejects screenshot mutation after source resolution", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const screenshotPath = path.join(fixture.evidenceDirectory, "listed.png");
    await writeFile(screenshotPath, "listed");
    await fixture.writeReceipt([screenshotPath]);
    const sources = await resolveFactoryHostEvidenceSources({
      openKalsHome: fixture.home,
      receiptPath: fixture.receiptPath,
    });
    const screenshot = sources.requiredSources.find(
      (source) => path.basename(source.path) === "listed.png",
    );
    if (!screenshot) throw new Error("Resolved fixture did not include its screenshot");
    await writeFile(screenshotPath, "mutate");

    await expect(readFactoryHostEvidenceSource(screenshot)).rejects.toThrow(
      "do not match receipt metadata",
    );
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources accept an explicitly selected station", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    await fixture.writeReceipt([], "station_product_check");

    const sources = await resolveFactoryHostEvidenceSources({
      openKalsHome: fixture.home,
      receiptPath: fixture.receiptPath,
      expectedFactoryId: "factory_retry_policy",
      expectedStationId: "station_product_check",
    });

    expect(path.basename(sources.sourceReceiptPath)).toBe("receipt.v1.json");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources default to the Checker station", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    await fixture.writeReceipt([], "station_product_check");

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
      }),
    ).rejects.toThrow("does not match station_checker");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources fail closed for the wrong explicit station", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    await fixture.writeReceipt([], "station_checker");

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
        expectedStationId: "station_product_check",
      }),
    ).rejects.toThrow("does not match station_product_check");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources reject a receipt for another Factory", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    await fixture.writeReceipt([]);

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
        expectedFactoryId: "factory_other",
      }),
    ).rejects.toThrow("does not match factory_other");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

for (const invalid of [
  {
    name: "non-passing receipt",
    receipt: { factoryId: "factory_retry_policy", stationId: "station_checker", status: "failed" },
    message: "status is not passed",
  },
  {
    name: "non-Checker receipt",
    receipt: { factoryId: "factory_retry_policy", stationId: "station_maker", status: "passed" },
    message: "does not match station_checker",
  },
] as const) {
  test(`Host evidence sources reject a ${invalid.name}`, async () => {
    const fixture = await createHostEvidenceFixture();
    try {
      await writeFile(
        fixture.receiptPath,
        `${JSON.stringify({ ...invalid.receipt, scenarios: [] })}\n`,
      );

      await expect(
        resolveFactoryHostEvidenceSources({
          openKalsHome: fixture.home,
          receiptPath: fixture.receiptPath,
          expectedFactoryId: "factory_retry_policy",
        }),
      ).rejects.toThrow(invalid.message);
    } finally {
      await rm(fixture.home, { recursive: true, force: true });
    }
  });
}

test("Host evidence sources reject receipt paths outside the isolated evidence root", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const outsideDirectory = path.join(fixture.home, "outside");
    const outsideReceipt = path.join(outsideDirectory, "receipt.v1.json");
    await mkdir(outsideDirectory);
    await writeFile(outsideReceipt, '{"scenarios":[]}\n');

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: outsideReceipt,
      }),
    ).rejects.toThrow("not a direct child of the Factory evidence root");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources reject a non-hash direct child of the evidence root", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const invalidDirectory = path.join(
      fixture.home,
      "factory-host-evidence",
      "v1",
      "not-a-store-key",
    );
    const invalidReceipt = path.join(invalidDirectory, "receipt.v1.json");
    await mkdir(invalidDirectory);
    await writeFile(path.join(invalidDirectory, "request.v1.json"), "{}\n");
    await writeFile(invalidReceipt, '{"scenarios":[]}\n');

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: invalidReceipt,
      }),
    ).rejects.toThrow("does not have a valid evidence store key");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources reject a screenshot symlink escape", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const outsideScreenshot = path.join(fixture.home, "outside.png");
    const linkedScreenshot = path.join(fixture.evidenceDirectory, "linked.png");
    await writeFile(outsideScreenshot, "outside");
    await symlink(outsideScreenshot, linkedScreenshot);
    await fixture.writeReceipt([linkedScreenshot]);

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
      }),
    ).rejects.toThrow("not a regular file");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});

test("Host evidence sources reject non-regular screenshot paths", async () => {
  const fixture = await createHostEvidenceFixture();
  try {
    const directoryScreenshot = path.join(fixture.evidenceDirectory, "directory.png");
    await mkdir(directoryScreenshot);
    await fixture.writeReceipt([directoryScreenshot]);

    await expect(
      resolveFactoryHostEvidenceSources({
        openKalsHome: fixture.home,
        receiptPath: fixture.receiptPath,
      }),
    ).rejects.toThrow("not a regular file");
  } finally {
    await rm(fixture.home, { recursive: true, force: true });
  }
});
