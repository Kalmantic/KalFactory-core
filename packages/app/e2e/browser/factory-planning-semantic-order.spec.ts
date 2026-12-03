import { expect, test } from "@playwright/test";
import {
  collectFactoryPlanningSemanticOrder,
  compactFactoryAgentControlInventory,
  factoryPlanningSemanticCore,
  type FactoryPlannerFeatureCapability,
  type FactoryPlanningSemanticToken,
} from "./factory-planning-semantic-order";

function semanticToken(
  token: string,
  overrides: Partial<Omit<FactoryPlanningSemanticToken, "token">> = {},
): FactoryPlanningSemanticToken {
  return {
    token,
    source: "data-testid",
    composerOwned: false,
    ...overrides,
  };
}

const sharedOrder = [
  semanticToken("factory-planning-progress"),
  semanticToken("Plan your Factory", { source: "text" }),
  semanticToken("factory-planning-message"),
  semanticToken("Review brief", { source: "text" }),
];

const responsiveHostChrome = [
  "workspace-overlay-scrollbar",
  "workspace-overlay-scrollbar-grab",
  "workspace-overlay-scrollbar-thumb",
  "agent-thinking-selector",
  "mode-control",
  "agent-feature-fast_mode",
].map((token) => semanticToken(token, { composerOwned: true }));

const toggle = (id: string, value: boolean): FactoryPlannerFeatureCapability => ({
  id,
  type: "toggle",
  value,
});
const select = (id: string, value: string): FactoryPlannerFeatureCapability => ({
  id,
  type: "select",
  value,
});

test("normalizes only composer-owned responsive data-testid chrome", () => {
  expect(factoryPlanningSemanticCore([...sharedOrder, ...responsiveHostChrome])).toEqual(
    sharedOrder,
  );
  expect(factoryPlanningSemanticCore(sharedOrder)).toEqual(sharedOrder);
  const nearMatch = semanticToken("mode-control-secondary", { composerOwned: true });
  expect(factoryPlanningSemanticCore([...sharedOrder, nearMatch])).toEqual([
    ...sharedOrder,
    nearMatch,
  ]);
});

test("normalizes exact composer feature IDs without erasing provenance lookalikes", () => {
  const filtered = [
    "agent-feature-auto_accept",
    "agent-feature-fast_mode",
    "agent-feature-provider_specific_toggle",
  ].map((token) => semanticToken(token, { composerOwned: true }));
  const retained = [
    semanticToken("product-agent-feature-fast_mode", { composerOwned: true }),
    semanticToken("agent-features-fast_mode", { composerOwned: true }),
    semanticToken("agent-featured-summary", { composerOwned: true }),
    semanticToken("agent-feature-fast_mode", { source: "aria-label", composerOwned: true }),
    semanticToken("agent-feature-fast_mode", { source: "text", composerOwned: true }),
    semanticToken("agent-feature-fast_mode", { composerOwned: false }),
    semanticToken("mode-control", { source: "aria-label", composerOwned: true }),
    semanticToken("mode-control", { source: "text", composerOwned: true }),
    semanticToken("mode-control", { composerOwned: false }),
  ];

  expect(factoryPlanningSemanticCore([...sharedOrder, ...filtered, ...retained])).toEqual([
    ...sharedOrder,
    ...retained,
  ]);
});

test("collects generic Element provenance with SVG-safe token precedence", async ({ page }) => {
  await page.setContent(`
    <div data-testid="factory-planning" style="width: 800px; min-height: 400px">
      <div id="host-conversation" style="width: 600px; min-height: 300px">
        <div data-testid="agent-chat-scroll" style="width: 500px; height: 100px"></div>
        <div data-testid="workspace-overlay-scrollbar" style="width: 10px; height: 100px">
          <svg data-testid="all-fields-testid" aria-label="All fields aria" width="30" height="30">
            <text x="0" y="15">All fields text</text>
            <path data-testid="svg-path-testid" d="M0 20h10v10H0z"></path>
          </svg>
          <svg data-testid="  " aria-label="Blank testid aria" width="30" height="30">
            <text x="0" y="15">Blank testid text</text>
          </svg>
          <svg data-testid="  " aria-label="  " width="30" height="30">
            <text x="0" y="15">SVG text fallback</text>
          </svg>
          <svg data-testid="  " aria-label="  " width="30" height="30"></svg>
        </div>
        <div data-testid="message-input-root" style="width: 500px; min-height: 100px">
          <button data-testid="mode-control">Mode</button>
          <button aria-label="Composer action">Aria fallback</button>
          <button>Text fallback</button>
          <button aria-label="agent-feature-fast_mode">Inside aria lookalike</button>
          <button>agent-feature-fast_mode</button>
        </div>
      </div>
      <button data-testid="mode-control">Plugin-owned lookalike</button>
      <button data-testid="agent-feature-fast_mode">Outside-composer feature</button>
    </div>
  `);

  const semanticOrder = await page
    .getByTestId("factory-planning")
    .evaluate(collectFactoryPlanningSemanticOrder);
  expect(semanticOrder).toHaveLength(14);
  expect(semanticOrder).toContainEqual({
    token: "workspace-overlay-scrollbar",
    source: "data-testid",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "mode-control",
    source: "data-testid",
    composerOwned: false,
  });
  expect(semanticOrder).toContainEqual({
    token: "Composer action",
    source: "aria-label",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "Text fallback",
    source: "text",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "all-fields-testid",
    source: "data-testid",
    composerOwned: true,
  });
  expect(semanticOrder.some(({ token }) => token === "All fields aria")).toBe(false);
  expect(semanticOrder.some(({ token }) => token === "All fields text")).toBe(false);
  expect(semanticOrder).toContainEqual({
    token: "svg-path-testid",
    source: "data-testid",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "Blank testid aria",
    source: "aria-label",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "SVG text fallback",
    source: "text",
    composerOwned: true,
  });
  expect(semanticOrder.some(({ token }) => token === "")).toBe(false);
  expect(semanticOrder).toContainEqual({
    token: "agent-feature-fast_mode",
    source: "aria-label",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "agent-feature-fast_mode",
    source: "text",
    composerOwned: true,
  });
  expect(semanticOrder).toContainEqual({
    token: "agent-feature-fast_mode",
    source: "data-testid",
    composerOwned: false,
  });
  expect(factoryPlanningSemanticCore(semanticOrder).map(({ token }) => token)).toEqual(
    expect.arrayContaining([
      "mode-control",
      "Composer action",
      "Text fallback",
      "all-fields-testid",
      "svg-path-testid",
      "Blank testid aria",
      "SVG text fallback",
      "agent-feature-fast_mode",
    ]),
  );
});

test("preserves missing and reordered planning semantics as mismatches", () => {
  const expected = factoryPlanningSemanticCore(sharedOrder);

  for (const requiredToken of [
    "factory-planning-progress",
    "factory-planning-message",
    "Review brief",
  ]) {
    expect(
      factoryPlanningSemanticCore(sharedOrder.filter(({ token }) => token !== requiredToken)),
    ).not.toEqual(expected);
  }
  expect(
    factoryPlanningSemanticCore([sharedOrder[0], sharedOrder[1], sharedOrder[3], sharedOrder[2]]),
  ).not.toEqual(expected);
});

test("rejects a semantic order containing only responsive chrome", () => {
  expect(() => factoryPlanningSemanticCore(responsiveHostChrome)).toThrow(
    "Factory planning semantic core is empty",
  );
});

test("binds every compact feature row to the planner snapshot order", () => {
  expect(
    compactFactoryAgentControlInventory(["agent-controls-thinking", "mode-control"], []),
  ).toEqual({
    controlIds: ["agent-controls-thinking", "mode-control"],
    featureControlIds: [],
  });
  expect(
    compactFactoryAgentControlInventory(
      [
        "agent-controls-thinking",
        "mode-control",
        "agent-feature-auto_accept",
        "agent-feature-fast_mode",
        "agent-feature-future_detail",
      ],
      [toggle("auto_accept", false), toggle("fast_mode", true), select("future_detail", "full")],
    ),
  ).toEqual({
    controlIds: [
      "agent-controls-thinking",
      "mode-control",
      "agent-feature-auto_accept",
      "agent-feature-fast_mode",
      "agent-feature-future_detail",
    ],
    featureControlIds: [
      "agent-feature-auto_accept",
      "agent-feature-fast_mode",
      "agent-feature-future_detail",
    ],
  });
});

test("rejects compact feature parity gaps, order changes, and duplicates", () => {
  const features = [toggle("auto_accept", true), select("future_detail", "full")];
  for (const rendered of [
    ["agent-controls-thinking", "mode-control", "agent-feature-auto_accept"],
    [
      "agent-controls-thinking",
      "mode-control",
      "agent-feature-auto_accept",
      "agent-feature-extra",
      "agent-feature-future_detail",
    ],
    [
      "agent-controls-thinking",
      "mode-control",
      "agent-feature-future_detail",
      "agent-feature-auto_accept",
    ],
    [
      "agent-controls-thinking",
      "mode-control",
      "agent-feature-auto_accept",
      "agent-feature-auto_accept",
      "agent-feature-future_detail",
    ],
  ]) {
    expect(() => compactFactoryAgentControlInventory(rendered, features)).toThrow(
      /planner feature snapshot/,
    );
  }
  expect(() =>
    compactFactoryAgentControlInventory(
      ["agent-controls-thinking", "agent-feature-auto_accept"],
      [toggle("auto_accept", true)],
    ),
  ).toThrow(/planner feature snapshot/);
  expect(() =>
    compactFactoryAgentControlInventory(
      [
        "agent-controls-thinking",
        "mode-control",
        "agent-feature-auto_accept",
        "agent-feature-auto_accept",
      ],
      [toggle("auto_accept", true), toggle("auto_accept", true)],
    ),
  ).toThrow(/duplicate feature IDs/);
});

test("fails closed for missing capability and disabled or malformed Fast mode", () => {
  const base = ["agent-controls-thinking", "mode-control"];
  expect(() => compactFactoryAgentControlInventory(base, undefined)).toThrow(
    /independent planner feature snapshot/,
  );
  expect(() => compactFactoryAgentControlInventory(base, [toggle("fast_mode", false)])).toThrow(
    /enabled toggle/,
  );
  expect(() => compactFactoryAgentControlInventory(base, [select("fast_mode", "true")])).toThrow(
    /enabled toggle/,
  );
});
