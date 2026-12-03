import { expect, test } from "@playwright/test";
import type { ProviderUsage } from "@openkals/protocol/messages";

import {
  FACTORY_PLUGIN_ID,
  type FactoryPluginClient,
  type FactorySettingsResult,
  type FactorySnapshot,
  expectResolvedOpenCodeCodexEvidence,
  factoryMakerProviderOverride,
  firstBinding,
  pinCodexClaudeSlots,
  pinOpenCodeClaudeSlots,
  pinOpenCodeCodexSlots,
} from "../support/helpers/factory-local";

const checkerProvider = "claude/claude-opus-5";

class SettingsClient implements FactoryPluginClient {
  readonly setInputs: Record<string, unknown>[] = [];
  usageReads = 0;

  constructor(
    private readonly liveProviders: string[],
    private readonly providerUsage: ProviderUsage[] = [availableClaudeUsage()],
  ) {}

  async listProviderUsage(): Promise<{ providers: ProviderUsage[] }> {
    this.usageReads += 1;
    return { providers: this.providerUsage };
  }

  async invokePluginRpc(
    pluginId: string,
    name: string,
    input: Record<string, unknown>,
  ): Promise<unknown> {
    if (pluginId !== FACTORY_PLUGIN_ID) {
      throw new Error(`Unexpected plugin ${pluginId}`);
    }
    if (name === "factory.settings.get") {
      return this.settingsResult();
    }
    if (name === "factory.settings.set") {
      this.setInputs.push(input);
      return this.settingsResult();
    }
    throw new Error(`Unexpected plugin RPC ${name}`);
  }

  private settingsResult(): FactorySettingsResult {
    return {
      ok: true,
      message: null,
      liveProviders: this.liveProviders.map((provider) => ({ provider })),
    };
  }
}

function availableClaudeUsage(overrides: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    providerId: "claude",
    displayName: "Claude",
    status: "available",
    planLabel: "Max",
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct: 20,
        remainingPct: 80,
      },
    ],
    balances: [],
    details: [],
    error: null,
    ...overrides,
  };
}

const liveProviders = [
  "opencode/opencode/gpt-5.6-luna",
  "opencode/opencode-go/gpt-6-luna",
  "opencode/opencode/qwen3-coder",
  checkerProvider,
  "opencode/opencode/glm-5",
];

const rankedClaudeProviders = [
  "opencode/opencode/glm-5",
  "claude/claude-sonnet-5",
  "claude/claude-opus-5",
  "codex/gpt-6-luna",
];

const environmentOverrideCases = [
  {
    name: "preserves an exact value",
    value: "opencode/opencode/gpt-5.6-luna",
    expected: "opencode/opencode/gpt-5.6-luna",
  },
  {
    name: "trims surrounding whitespace",
    value: "  opencode/opencode/gpt-5.6-luna\n",
    expected: "opencode/opencode/gpt-5.6-luna",
  },
  {
    name: "treats a blank value as absent",
    value: " \t\n",
    expected: undefined,
  },
] as const;

for (const overrideCase of environmentOverrideCases) {
  test(`Factory Maker environment override ${overrideCase.name}`, () => {
    expect(factoryMakerProviderOverride({ E2E_FACTORY_MAKER_PROVIDER: overrideCase.value })).toBe(
      overrideCase.expected,
    );
  });
}

for (const makerProvider of ["opencode/opencode/gpt-5.6-luna", "opencode/opencode-go/gpt-6-luna"]) {
  test(`an exact OpenCode-hosted Maker override ${makerProvider} wins over default ranking`, async () => {
    const client = new SettingsClient(liveProviders);

    await expect(pinOpenCodeClaudeSlots(client, { makerProvider })).resolves.toEqual({
      opencode: makerProvider,
      claude: checkerProvider,
    });
    expect(client.setInputs).toEqual([
      {
        maxParallelInstances: 1,
        slots: [{ makerProvider, checkerProvider }],
      },
    ]);
  });
}

test("default hosted-model ranking remains unchanged", async () => {
  expect(
    firstBinding(
      liveProviders.map((provider) => ({ provider })),
      "opencode",
    ),
  ).toBe("opencode/opencode/glm-5");
});

test("selects the highest-ranked catalog-listed Claude binding with eligible usage", async () => {
  const client = new SettingsClient(rankedClaudeProviders);

  await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    claude: "claude/claude-opus-5",
  });
  expect(client.setInputs).toEqual([
    {
      maxParallelInstances: 1,
      slots: [
        {
          makerProvider: "opencode/opencode/glm-5",
          checkerProvider: "claude/claude-opus-5",
        },
      ],
    },
  ]);
});

test("falls back from exhausted Opus to an eligible lower-ranked Sonnet", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage({
      windows: [
        { id: "weekly", label: "Weekly", remainingPct: 80 },
        { id: "weekly_model_opus", label: "Weekly · Opus", remainingPct: 0 },
      ],
    }),
  ]);

  await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    claude: "claude/claude-sonnet-5",
  });
});

test("positive sibling windows preserve Claude capacity", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage({
      windows: [
        { id: "five_hour", label: "Session", remainingPct: 0 },
        { id: "weekly", label: "Weekly", remainingPct: 35 },
        { id: "vendor_model-opus", label: "Weekly · Opus short", remainingPct: 0 },
        { id: "weekly_model_opus", label: "Weekly · Opus", remainingPct: 25 },
      ],
    }),
  ]);

  await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    claude: "claude/claude-opus-5",
  });
});

test("a longer model-window token does not exhaust a shorter Claude model name", async () => {
  const client = new SettingsClient(
    ["opencode/opencode/glm-5", "claude/claude-opus-5"],
    [
      availableClaudeUsage({
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            remainingPct: 80,
          },
          {
            id: "weekly_model_opus-5-5",
            label: "Weekly · Opus 5.5",
            remainingPct: 0,
          },
        ],
      }),
    ],
  );

  await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    claude: "claude/claude-opus-5",
  });
});

test("an underscore model window qualifies only the matching underscore binding", async () => {
  const client = new SettingsClient(
    ["opencode/opencode/glm-5", "claude/claude-opus-5", "claude/claude_opus_5"],
    [
      availableClaudeUsage({
        windows: [
          {
            id: "weekly_model_opus_5",
            label: "Weekly · Opus underscore token",
            remainingPct: 60,
          },
        ],
      }),
    ],
  );

  await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    claude: "claude/claude_opus_5",
  });
});

test("non-applicable model windows cannot qualify a Claude binding", async () => {
  const client = new SettingsClient(
    ["opencode/opencode/glm-5", "claude/claude-opus-5"],
    [
      availableClaudeUsage({
        windows: [
          {
            id: "weekly_model_sonnet",
            label: "Weekly · Sonnet",
            remainingPct: 60,
          },
        ],
      }),
    ],
  );

  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(
    /actionable numeric quota evidence/i,
  );
  expect(client.setInputs).toEqual([]);
});

for (const quotaWindow of [
  {
    name: "zero remaining with less than 100 percent used",
    window: { id: "weekly", label: "Weekly", remainingPct: 0, usedPct: 50 },
  },
  {
    name: "positive remaining with 100 percent used",
    window: { id: "weekly", label: "Weekly", remainingPct: 25, usedPct: 100 },
  },
] as const) {
  test(`${quotaWindow.name} follows remaining-capacity precedence`, async () => {
    const client = new SettingsClient(
      ["opencode/opencode/glm-5", "claude/claude-opus-5"],
      [availableClaudeUsage({ windows: [quotaWindow.window] })],
    );

    await expect(pinOpenCodeClaudeSlots(client)).resolves.toEqual({
      opencode: "opencode/opencode/glm-5",
      claude: "claude/claude-opus-5",
    });
  });
}

test("model-specific exhaustion wins over general remaining capacity", async () => {
  const client = new SettingsClient(
    ["opencode/opencode/glm-5", "claude/claude-opus-5"],
    [
      availableClaudeUsage({
        windows: [
          { id: "weekly", label: "Weekly", remainingPct: 80 },
          { id: "weekly_model_opus", label: "Weekly · Opus", usedPct: 100 },
        ],
      }),
    ],
  );

  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(/quota is exhausted.*Opus/i);
  expect(client.setInputs).toEqual([]);
});

for (const exhausted of [
  {
    name: "provider-wide quota",
    usage: availableClaudeUsage({
      windows: [{ id: "weekly", label: "Weekly", usedPct: 100, remainingPct: 0 }],
    }),
  },
  {
    name: "provider balance with no remaining capacity",
    usage: availableClaudeUsage({
      windows: [],
      balances: [
        {
          id: "extra_usage",
          label: "Extra usage",
          remaining: 0,
          unit: "usd",
        },
      ],
    }),
  },
  {
    name: "one exhausted provider balance among positive balances",
    usage: availableClaudeUsage({
      windows: [],
      balances: [
        {
          id: "included_usage",
          label: "Included usage",
          remaining: 1,
          unit: "usd",
        },
        {
          id: "extra_usage",
          label: "Extra usage",
          remaining: 0,
          unit: "usd",
        },
      ],
    }),
  },
] as const) {
  test(`${exhausted.name} fails before changing Factory settings`, async () => {
    const client = new SettingsClient(rankedClaudeProviders, [exhausted.usage]);
    await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(/Claude.*exhausted/i);
    expect(client.setInputs).toEqual([]);
  });
}

test("missing Claude usage fails before changing Factory settings", async () => {
  const client = new SettingsClient(rankedClaudeProviders, []);
  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(
    /live catalog.*public provider usage has no claude record/i,
  );
  expect(client.setInputs).toEqual([]);
});

test("duplicate Claude usage records fail before changing Factory settings", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage(),
    availableClaudeUsage({ displayName: "Claude duplicate" }),
  ]);
  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(
    /exactly one public claude usage record, found 2/i,
  );
  expect(client.setInputs).toEqual([]);
});

test("empty Claude windows and balances fail without actionable capacity evidence", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage({ windows: [], balances: [] }),
  ]);
  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(
    /actionable numeric quota evidence/i,
  );
  expect(client.setInputs).toEqual([]);
});

for (const status of ["unavailable", "error", "unknown"] as const) {
  test(`Claude usage status ${status} fails before changing Factory settings`, async () => {
    const usage = availableClaudeUsage({
      status: status as ProviderUsage["status"],
      error: status === "error" ? "quota service failed" : null,
    });
    const client = new SettingsClient(rankedClaudeProviders, [usage]);
    await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(
      new RegExp(`usage status=${status}`),
    );
    expect(client.setInputs).toEqual([]);
  });
}

test("unrelated provider usage cannot qualify a catalog-listed Claude binding", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage({ providerId: "codex", displayName: "Codex" }),
  ]);
  await expect(pinOpenCodeClaudeSlots(client)).rejects.toThrow(/no claude record/i);
  expect(client.setInputs).toEqual([]);
});

test("Codex Maker pinning uses the same eligible Claude ranking and fallback", async () => {
  const client = new SettingsClient(rankedClaudeProviders, [
    availableClaudeUsage({
      windows: [
        { id: "weekly", label: "Weekly", remainingPct: 65 },
        { id: "weekly_model_opus", label: "Weekly · Opus", remainingPct: 0 },
      ],
    }),
  ]);

  await expect(pinCodexClaudeSlots(client)).resolves.toEqual({
    codex: "codex/gpt-6-luna",
    claude: "claude/claude-sonnet-5",
  });
});

test("OpenCode Maker pinning selects the first exact live Codex Checker without Claude usage", async () => {
  const client = new SettingsClient([
    "opencode/opencode/glm-5",
    "codex/gpt-6-luna",
    "codex/gpt-6-astra",
  ]);

  await expect(pinOpenCodeCodexSlots(client)).resolves.toEqual({
    opencode: "opencode/opencode/glm-5",
    codex: "codex/gpt-6-luna",
  });
  expect(client.usageReads).toBe(0);
  expect(client.setInputs).toEqual([
    {
      maxParallelInstances: 1,
      slots: [
        {
          makerProvider: "opencode/opencode/glm-5",
          checkerProvider: "codex/gpt-6-luna",
        },
      ],
    },
  ]);
});

test("OpenCode to Codex pinning preserves exact Maker overrides and filters", async () => {
  const makerProvider = "opencode/opencode-go/gpt-6-luna";
  const client = new SettingsClient(["opencode/opencode/glm-5", makerProvider, "codex/gpt-6-luna"]);

  await expect(
    pinOpenCodeCodexSlots(client, { makerProvider, skipMakerIncludes: ["glm"] }),
  ).resolves.toEqual({ opencode: makerProvider, codex: "codex/gpt-6-luna" });
  expect(client.setInputs).toEqual([
    {
      maxParallelInstances: 1,
      slots: [{ makerProvider, checkerProvider: "codex/gpt-6-luna" }],
    },
  ]);
});

test("missing native Codex fails before changing Factory settings", async () => {
  const client = new SettingsClient(["opencode/opencode/glm-5"]);

  await expect(pinOpenCodeCodexSlots(client)).rejects.toThrow(/No live codex Factory provider/i);
  expect(client.usageReads).toBe(0);
  expect(client.setInputs).toEqual([]);
});

function deliveredOpenCodeCodexSnapshot(): FactorySnapshot {
  return {
    factoryId: "factory-open-code-codex",
    revision: 8,
    activityRevision: 13,
    status: "verified",
    error: null,
    deliveryLabel: "verified",
    watch: {
      tasks: [
        {
          id: "station_implementation",
          role: "implementation",
          status: "completed",
          provider: "opencode/opencode/glm-5",
        },
        {
          id: "station_checker",
          role: "checking",
          status: "completed",
          provider: "codex/gpt-6-luna",
        },
      ],
    },
    runReport: {
      chains: [
        {
          makerProvider: "opencode/opencode/glm-5",
          checkerProvider: "codex/gpt-6-luna",
          bindingEvidence: "resolved",
          independence: "independent",
          verdict: "accept",
        },
      ],
      catches: [],
    },
  };
}

test("verified OpenCode to Codex evidence requires the exact resolved independent acceptance", () => {
  expect(() =>
    expectResolvedOpenCodeCodexEvidence(deliveredOpenCodeCodexSnapshot(), {
      opencode: "opencode/opencode/glm-5",
      codex: "codex/gpt-6-luna",
    }),
  ).not.toThrow();
});

for (const invalid of [
  {
    name: "task binding drift",
    mutate: (snapshot: FactorySnapshot) => {
      snapshot.watch.tasks[1]!.provider = "codex/gpt-6-astra";
    },
  },
  {
    name: "unresolved run-report binding",
    mutate: (snapshot: FactorySnapshot) => {
      snapshot.runReport!.chains![0]!.bindingEvidence = undefined;
    },
  },
  {
    name: "collapsed provider independence",
    mutate: (snapshot: FactorySnapshot) => {
      snapshot.runReport!.chains![0]!.independence = "single_path";
    },
  },
  {
    name: "non-accepting final verdict",
    mutate: (snapshot: FactorySnapshot) => {
      snapshot.runReport!.chains![0]!.verdict = "reject";
    },
  },
] as const) {
  test(`verified OpenCode to Codex evidence rejects ${invalid.name}`, () => {
    const snapshot = deliveredOpenCodeCodexSnapshot();
    invalid.mutate(snapshot);

    expect(() =>
      expectResolvedOpenCodeCodexEvidence(snapshot, {
        opencode: "opencode/opencode/glm-5",
        codex: "codex/gpt-6-luna",
      }),
    ).toThrow();
  });
}

const invalidOverrides = [
  {
    name: "excluded",
    provider: "opencode/opencode/glm-5",
    skipMakerIncludes: ["glm"],
    expectedError: /excluded by Factory Maker filters/i,
  },
  {
    name: "unlisted",
    provider: "opencode/opencode/not-in-live-catalog",
    expectedError: /absent from the live provider catalog/i,
  },
  {
    name: "non-hosted",
    provider: "opencode/openrouter/anthropic/claude-sonnet-4",
    expectedError:
      /must be an exact OpenCode-hosted binding \(opencode\/opencode\/\* or opencode\/opencode-go\/\*\)/i,
  },
  {
    name: "Codex",
    provider: "codex/gpt-5.6-luna",
    expectedError: /must not use Codex/i,
  },
] as const;

for (const invalid of invalidOverrides) {
  test(`${invalid.name} Maker overrides fail before changing Factory settings`, async () => {
    const client = new SettingsClient(liveProviders);

    await expect(
      pinOpenCodeClaudeSlots(client, {
        makerProvider: invalid.provider,
        skipMakerIncludes: "skipMakerIncludes" in invalid ? [...invalid.skipMakerIncludes] : [],
      }),
    ).rejects.toThrow(invalid.expectedError);
    expect(client.setInputs).toEqual([]);
  });
}
