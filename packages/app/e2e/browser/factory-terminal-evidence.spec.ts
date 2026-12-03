import { expect, test } from "@playwright/test";
import type { FactorySnapshot } from "../support/helpers/factory-local";
import {
  captureWithStableFactoryTerminalCards,
  captureWithStableFactoryTerminalIdentity,
  collectFactoryTerminalCardVector,
  createFactoryTerminalBackendDiagnostic,
  factoryTerminalSnapshotIdentity,
  normalizeFactoryTerminalSemanticOrder,
  requireFactoryTerminalCardVector,
  requireMatchingFactoryTerminalCardVectors,
  requireMatchingFactoryTerminalIndicators,
  requireMatchingFactoryTerminalSemanticOrder,
  requireValidFactoryTerminalIndicators,
  waitForFailedFactoryCheckerUi,
  type FactoryTerminalCardEvidence,
  type FactoryTerminalSnapshotIdentity,
} from "./factory-terminal-evidence";

const REJECTION = "The captured product inherits Factory identity from its source brief.";
const stableTokens = [
  "factory-stage-review",
  "factory-watch-job-station_governor",
  "factory-term-status-detached",
  "factory-watch-job-station_maker",
  "factory-term-status-done",
  "factory-watch-job-station_checker",
  "factory-term-status-failed",
  "factory-action-strip-retry",
];

function snapshot(revision: number, activityRevision = revision + 10): FactorySnapshot {
  return {
    factoryId: "factory-1",
    revision,
    activityRevision,
    engineAttached: false,
    status: "needs_attention",
    watch: {
      tasks: [
        { id: "station_governor", role: "governor", status: "started", agentActivity: "missing" },
        {
          id: "station_maker",
          role: "implementation",
          status: "completed",
          agentActivity: "finished",
        },
        {
          id: "station_checker",
          role: "checking",
          status: "failed",
          agentActivity: "finished",
        },
      ],
    },
  };
}

function identity(): FactoryTerminalSnapshotIdentity {
  return factoryTerminalSnapshotIdentity(snapshot(1), "factory-1");
}

function identityWithGovernor(
  status: string,
  agentActivity: string | null,
): FactoryTerminalSnapshotIdentity {
  const updated = structuredClone(identity());
  const governor = updated.tasks.find((task) => task.role === "governor");
  if (!governor) throw new Error("test fixture is missing its Governor");
  governor.status = status;
  governor.agentActivity = agentActivity;
  return updated;
}

function indicator(status: string) {
  return {
    testId: `factory-term-status-${status}`,
    text: status.replaceAll("-", " ").toUpperCase(),
    accessibilityLabel: `Status ${status.replaceAll("-", " ")}`,
    markerVisible: true,
  };
}

function cards(): FactoryTerminalCardEvidence[] {
  return [
    {
      taskId: "station_governor",
      ownerCount: 1,
      cardAnchorCount: 1,
      indicator: indicator("detached"),
      indicatorCount: 1,
      finding: null,
      findingCount: 0,
    },
    {
      taskId: "station_maker",
      ownerCount: 1,
      cardAnchorCount: 1,
      indicator: indicator("done"),
      indicatorCount: 1,
      finding: null,
      findingCount: 0,
    },
    {
      taskId: "station_checker",
      ownerCount: 1,
      cardAnchorCount: 1,
      indicator: indicator("failed"),
      indicatorCount: 1,
      finding: `rejected · ${REJECTION}`,
      findingCount: 1,
    },
  ];
}

test("normalizes only terminal status values into positional status slots", () => {
  expect(normalizeFactoryTerminalSemanticOrder(stableTokens)).toEqual([
    "factory-stage-review",
    "factory-watch-job-station_governor",
    "factory-term-status",
    "factory-watch-job-station_maker",
    "factory-term-status",
    "factory-watch-job-station_checker",
    "factory-term-status",
    "factory-action-strip-retry",
  ]);
  expect(
    normalizeFactoryTerminalSemanticOrder([
      "product-factory-term-status-failed",
      "factory-term-statuses-failed",
    ]),
  ).toEqual(["product-factory-term-status-failed", "factory-term-statuses-failed"]);
});

test("accepts status-value changes but rejects reordered or missing terminal structure", () => {
  requireMatchingFactoryTerminalSemanticOrder(
    stableTokens,
    stableTokens.map((token) =>
      token === "factory-term-status-done" ? "factory-term-status-failed" : token,
    ),
  );
  expect(() =>
    requireMatchingFactoryTerminalSemanticOrder(stableTokens, [
      stableTokens[0],
      stableTokens[3],
      stableTokens[4],
      stableTokens[1],
      stableTokens[2],
      stableTokens[5],
      stableTokens[6],
      stableTokens[7],
    ]),
  ).toThrow(/semantic order changed/i);
  expect(() =>
    requireMatchingFactoryTerminalSemanticOrder(
      stableTokens,
      stableTokens.filter((token) => token !== "factory-term-status-failed"),
    ),
  ).toThrow(/semantic order changed/i);
  expect(() =>
    requireMatchingFactoryTerminalSemanticOrder(["factory-stage-review"], ["factory-stage-review"]),
  ).toThrow(/missing its status slot/i);
});

test("requires exact terminal indicator test ID, text, aria, and marker agreement", () => {
  const valid = indicator("failed");
  requireValidFactoryTerminalIndicators([valid]);
  for (const invalid of [
    { ...valid, text: "WORKING" },
    { ...valid, accessibilityLabel: "Status working" },
    { ...valid, markerVisible: false },
  ]) {
    expect(() => requireValidFactoryTerminalIndicators([invalid])).toThrow();
  }
  expect(() =>
    requireMatchingFactoryTerminalIndicators(
      [valid, indicator("done")],
      [indicator("done"), valid],
    ),
  ).toThrow(/indicator vectors changed/i);
});

test("serializes a complete immutable public terminal snapshot diagnostic", () => {
  const terminal = snapshot(37, 91);
  terminal.error = "Checker rejected the captured product.";
  terminal.runReport = {
    catches: [
      {
        makerProvider: "codex/gpt-6-luna",
        checkerProvider: "opencode/opencode-go/glm-5",
        bindingEvidence: "resolved",
        summary: REJECTION,
        outcome: "reject",
        gate: "independent_checker",
      },
    ],
    chains: [
      {
        makerProvider: "codex/gpt-6-luna",
        checkerProvider: "opencode/opencode-go/glm-5",
        bindingEvidence: "resolved",
        independence: "independent",
        verdict: "reject",
        bounceCount: 1,
        label: "Maker → Checker",
      },
    ],
  };
  const diagnostic = createFactoryTerminalBackendDiagnostic({
    capturedAt: "2026-09-30T12:34:56.789Z",
    workspaceId: "workspace-128",
    expectedGroundingPair: {
      makerProvider: "codex/gpt-6-luna",
      checkerProvider: "opencode/opencode-go/glm-5",
    },
    snapshot: terminal,
  });
  const roundTrip = JSON.parse(JSON.stringify(diagnostic));

  expect(roundTrip).toEqual(diagnostic);
  expect(roundTrip).toMatchObject({
    schemaVersion: 1,
    capturedAt: "2026-09-30T12:34:56.789Z",
    factoryId: "factory-1",
    workspaceId: "workspace-128",
    snapshot: {
      revision: 37,
      activityRevision: 91,
      engineAttached: false,
    },
  });
  expect(roundTrip.snapshot.watch.tasks).toEqual(terminal.watch.tasks);
  expect(roundTrip.snapshot.runReport.catches).toEqual(terminal.runReport.catches);
  expect(roundTrip.snapshot.runReport.chains).toEqual(terminal.runReport.chains);

  terminal.watch.tasks[0]!.status = "mutated-after-capture";
  terminal.runReport.catches![0]!.summary = "mutated-after-capture";
  expect(diagnostic.snapshot.watch.tasks[0]?.status).toBe("started");
  expect(diagnostic.snapshot.runReport?.catches?.[0]?.summary).toBe(REJECTION);
});

test("preserves absent versus explicitly empty run-report collections", () => {
  const absent = createFactoryTerminalBackendDiagnostic({
    capturedAt: "2026-09-30T12:34:56.789Z",
    workspaceId: "workspace-128",
    expectedGroundingPair: {
      makerProvider: "codex/gpt-6-luna",
      checkerProvider: "opencode/opencode-go/glm-5",
    },
    snapshot: snapshot(1),
  });
  expect("runReport" in JSON.parse(JSON.stringify(absent)).snapshot).toBe(false);

  const explicitEmptySnapshot = snapshot(2);
  explicitEmptySnapshot.runReport = { catches: [], chains: [] };
  const explicitEmpty = createFactoryTerminalBackendDiagnostic({
    capturedAt: "2026-09-30T12:34:56.789Z",
    workspaceId: "workspace-128",
    expectedGroundingPair: {
      makerProvider: "codex/gpt-6-luna",
      checkerProvider: "opencode/opencode-go/glm-5",
    },
    snapshot: explicitEmptySnapshot,
  });
  expect(JSON.parse(JSON.stringify(explicitEmpty)).snapshot.runReport).toEqual({
    catches: [],
    chains: [],
  });
});

test("retries only the exact validated identity after a transient read drift", async () => {
  const reads = [snapshot(2), snapshot(1), snapshot(1), snapshot(1), snapshot(1)];
  let captures = 0;
  const result = await captureWithStableFactoryTerminalIdentity({
    expectedIdentity: identity(),
    readSnapshot: async () => reads.shift() ?? snapshot(1),
    capture: async ({ fence }) => {
      captures += 1;
      return await fence("test capture", async () => `capture-${captures}`);
    },
  });
  expect(result).toEqual({
    value: "capture-1",
    identity: identity(),
    attempts: 2,
  });
  expect(captures).toBe(1);
});

test("rejects stable later identity and never promotes it", async () => {
  let captures = 0;
  let promotions = 0;
  await expect(
    captureWithStableFactoryTerminalIdentity({
      expectedIdentity: identity(),
      readSnapshot: async () => snapshot(2),
      capture: async () => {
        captures += 1;
        return "staged";
      },
    }).then((result) => {
      promotions += 1;
      return result;
    }),
  ).rejects.toThrow(/did not match its validated identity after 3 attempts/i);
  expect(captures).toBe(0);
  expect(promotions).toBe(0);
});

test("rejects missing activity revision before capture", async () => {
  const missing = snapshot(1);
  delete missing.activityRevision;
  expect(() => factoryTerminalSnapshotIdentity(missing)).toThrow(/activityRevision/i);
});

test("requires an explicitly detached engine in the authoritative terminal identity", () => {
  const attached = snapshot(1);
  attached.engineAttached = true;
  expect(() => factoryTerminalSnapshotIdentity(attached)).toThrow(/engineAttached=false.*true/i);

  const missing = snapshot(1);
  delete missing.engineAttached;
  expect(() => factoryTerminalSnapshotIdentity(missing)).toThrow(
    /engineAttached=false.*undefined/i,
  );
});

test("rejects identity drift after capture without promoting staged evidence", async () => {
  const reads = [snapshot(1), snapshot(1), snapshot(1), snapshot(2), snapshot(2), snapshot(2)];
  let operations = 0;
  let promotions = 0;
  await expect(
    captureWithStableFactoryTerminalIdentity({
      expectedIdentity: identity(),
      readSnapshot: async () => reads.shift() ?? snapshot(2),
      capture: async ({ fence }) =>
        await fence("wide and compact pair", async () => {
          operations += 1;
          return "staged";
        }),
    }).then((result) => {
      promotions += 1;
      return result;
    }),
  ).rejects.toThrow(/validated identity/i);
  expect(operations).toBe(1);
  expect(promotions).toBe(0);
});

test("binds every Watch card to ordered authoritative role and status presentation", () => {
  requireFactoryTerminalCardVector(cards(), identity(), REJECTION);
  requireMatchingFactoryTerminalCardVectors(cards(), structuredClone(cards()));

  const swapped = structuredClone(cards());
  swapped[0].indicator = indicator("done");
  swapped[1].indicator = indicator("detached");
  expect(() => requireFactoryTerminalCardVector(swapped, identity(), REJECTION)).toThrow(
    /status does not match/i,
  );

  const staleGovernor = structuredClone(cards());
  staleGovernor[0].indicator = indicator("not-running");
  expect(() => requireFactoryTerminalCardVector(staleGovernor, identity(), REJECTION)).toThrow(
    /status does not match/i,
  );

  const duplicate = structuredClone(cards());
  duplicate[1].taskId = "station_governor";
  expect(() => requireFactoryTerminalCardVector(duplicate, identity(), REJECTION)).toThrow(
    /duplicate task IDs/i,
  );

  const missing = structuredClone(cards()).slice(0, 2);
  expect(() => requireFactoryTerminalCardVector(missing, identity(), REJECTION)).toThrow(
    /task order/i,
  );
});

test("maps an authoritative waiting Governor only to the neutral DETACHED presentation", () => {
  const waitingGovernor = identityWithGovernor("waiting", "missing");
  requireFactoryTerminalCardVector(cards(), waitingGovernor, REJECTION);

  for (const visibleStatus of ["waiting", "working"]) {
    const wrongPresentation = structuredClone(cards());
    wrongPresentation[0].indicator = indicator(visibleStatus);
    expect(() =>
      requireFactoryTerminalCardVector(wrongPresentation, waitingGovernor, REJECTION),
    ).toThrow(/status does not match/i);
  }
});

test("never maps a Governor to DETACHED for an attached or attachment-unknown identity", () => {
  for (const [status, agentActivity] of [
    ["waiting", "missing"],
    ["started", "missing"],
  ] as const) {
    for (const engineAttached of [true, undefined]) {
      const invalid = identityWithGovernor(status, agentActivity);
      if (engineAttached === undefined) Reflect.deleteProperty(invalid, "engineAttached");
      else Reflect.set(invalid, "engineAttached", engineAttached);
      expect(() => requireFactoryTerminalCardVector(cards(), invalid, REJECTION)).toThrow(
        /engineAttached=false/i,
      );
    }
  }
});

test("does not generalize detached presentation to unrelated Governor states", () => {
  for (const [status, agentActivity] of [
    ["completed", "finished"],
    ["failed", "finished"],
    ["started", "running"],
  ] as const) {
    expect(() =>
      requireFactoryTerminalCardVector(
        cards(),
        identityWithGovernor(status, agentActivity),
        REJECTION,
      ),
    ).toThrow(/does not recognize authoritative task presentation/i);
  }
});

test("rejects backend Checker working even when the DOM says FAILED", () => {
  const backendWorking: FactoryTerminalSnapshotIdentity = structuredClone(identity());
  const checker = backendWorking.tasks.find((task) => task.role === "checking");
  if (!checker) throw new Error("test fixture is missing its Checker");
  checker.status = "started";
  expect(() => requireFactoryTerminalCardVector(cards(), backendWorking, REJECTION)).toThrow(
    /exactly one failed Checker/i,
  );
});

test("rejects a stale failed Checker card whose finding does not match the validated catch", () => {
  const stale = structuredClone(cards());
  stale[2].finding = "rejected · an older unrelated defect";
  expect(() => requireFactoryTerminalCardVector(stale, identity(), REJECTION)).toThrow(
    /validated grounded rejection/i,
  );
});

test("rejects a FAILED to WORKING card transition during evidence capture", async () => {
  let reads = 0;
  await expect(
    captureWithStableFactoryTerminalCards({
      identity: identity(),
      expectedGroundedCatchSummary: REJECTION,
      readCards: async () => {
        reads += 1;
        const current = cards();
        if (reads > 1) current[2].indicator = indicator("working");
        return current;
      },
      operation: async () => "screenshot bytes",
    }),
  ).rejects.toThrow(/status does not match/i);
});

function terminalCard(taskId: string, status: string, finding?: string): string {
  return `<section class="card">
    <div data-testid="factory-term-status-${status}" aria-label="Status ${status}">
      <span style="display:block;width:8px;height:8px"></span><span>${status.toUpperCase()}</span>
    </div>
    <div role="button" aria-label="${taskId}">
      <span data-testid="factory-watch-job-${taskId}">${taskId}</span>
      ${finding ? `<span data-testid="factory-watch-finding-${taskId}">${finding}</span>` : ""}
    </div>
  </section>`;
}

async function mountTerminalUi(
  page: import("@playwright/test").Page,
  checkerStatus: "working" | "failed",
  checkerFinding = REJECTION,
): Promise<void> {
  await page.setContent(`<main id="floor">
    ${terminalCard("station_governor", "detached")}
    ${terminalCard("station_maker", "done")}
    ${terminalCard("station_checker", checkerStatus, checkerFinding)}
  </main>`);
}

test("collects the ordered task/card vector and waits for the validated Checker finding", async ({
  page,
}) => {
  await mountTerminalUi(page, "working");
  await page.evaluate((rejection) => {
    setTimeout(() => {
      const status = document.querySelector<HTMLElement>(
        '[data-testid="factory-term-status-working"]',
      );
      if (!status) return;
      status.dataset.testid = "factory-term-status-failed";
      status.setAttribute("aria-label", "Status failed");
      const label = status.lastElementChild;
      if (label) label.textContent = "FAILED";
      const finding = document.querySelector<HTMLElement>(
        '[data-testid="factory-watch-finding-station_checker"]',
      );
      if (finding) finding.textContent = rejection;
    }, 20);
  }, REJECTION);
  const vector = await waitForFailedFactoryCheckerUi({
    page,
    body: page.locator("#floor"),
    identity: identity(),
    expectedGroundedCatchSummary: REJECTION,
    timeoutMs: 250,
    pollIntervalMs: 5,
  });
  expect(vector.map((item) => [item.taskId, item.indicator?.testId])).toEqual([
    ["station_governor", "factory-term-status-detached"],
    ["station_maker", "factory-term-status-done"],
    ["station_checker", "factory-term-status-failed"],
  ]);
});

test("fails closed when the public Checker card has stale finding text", async ({ page }) => {
  await mountTerminalUi(page, "failed", "old rejection");
  await expect(
    waitForFailedFactoryCheckerUi({
      page,
      body: page.locator("#floor"),
      identity: identity(),
      expectedGroundedCatchSummary: REJECTION,
      timeoutMs: 30,
      pollIntervalMs: 5,
    }),
  ).rejects.toThrow(/validated grounded rejection/i);
});

test("collector exposes ambiguous card ownership and swapped badges fail", async ({ page }) => {
  await mountTerminalUi(page, "failed");
  const vector = await collectFactoryTerminalCardVector(page.locator("#floor"));
  const swapped = structuredClone(vector);
  [swapped[0].indicator, swapped[1].indicator] = [swapped[1].indicator, swapped[0].indicator];
  expect(() => requireFactoryTerminalCardVector(swapped, identity(), REJECTION)).toThrow(
    /status does not match/i,
  );
});
