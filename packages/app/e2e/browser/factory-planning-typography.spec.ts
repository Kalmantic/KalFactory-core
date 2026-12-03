import { expect, test, type Page } from "@playwright/test";
import {
  auditFactoryPlanningTypography,
  factoryPlanningTypographyFailures,
  factoryPlanningUiScaleFailures,
  type FactoryPlanningTypographySample,
} from "./factory-planning-typography";

async function auditFixture(page: Page) {
  return page.locator("#fixture").evaluate(auditFactoryPlanningTypography);
}

test("separates UI typography from explicit inline, tool, and fenced code surfaces", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      #fixture, #fixture * { font-family: "Instrument Sans", sans-serif; font-size: 14px; }
      #fixture .machine, #fixture .machine * { font-family: "IBM Plex Mono", monospace; font-size: 12px; }
      #fixture.high .ui { font-size: 21px; }
    </style>
    <div id="fixture">
      <p><span class="ui">Before path</span><code class="machine" data-pmono data-openkals-markdown-tag="code">.openfactory/intake/brief.md</code><span class="ui">after</span></p>
      <div data-testid="tool-call-badge">
        <button class="ui" type="button">Shell</button>
        <div class="machine" data-pmono data-testid="tool-payload"><span>$ npm test</span></div>
      </div>
      <pre class="machine" data-pmono data-openkals-markdown-tag="pre">const answer = true;</pre>
      <input class="ui" aria-label="Factory goal" value="Build locally" />
    </div>
  `);

  const base = await auditFixture(page);

  expect(factoryPlanningTypographyFailures(base)).toEqual([]);
  expect(base.uiTypography.map((sample) => sample.label)).toEqual([
    "Before path",
    "after",
    "Shell",
    "Factory goal",
  ]);
  expect(base.machineTypography.map((sample) => sample.label)).toEqual([
    ".openfactory/intake/brief.md",
    "$ npm test",
    "const answer = true;",
  ]);
  expect(base.invalidTypographyMarkers).toEqual([]);
  expect(base.machineTypography.map((sample) => sample.marker)).toEqual([
    {
      elementTag: "code",
      markdownTag: "code",
      relationship: "self",
      role: null,
      testId: null,
    },
    {
      elementTag: "div",
      markdownTag: null,
      relationship: "ancestor",
      role: null,
      testId: "tool-payload",
    },
    {
      elementTag: "pre",
      markdownTag: "pre",
      relationship: "self",
      role: null,
      testId: null,
    },
  ]);
  expect(base.uiTypography.every((sample) => sample.fontSize === "14px")).toBe(true);

  await page.locator("#fixture").evaluate((element) => element.classList.add("high"));
  const high = await auditFixture(page);
  expect(factoryPlanningTypographyFailures(high)).toEqual([]);
  expect(factoryPlanningUiScaleFailures(base.uiTypography, high.uiTypography)).toEqual([]);
  expect(high.uiTypography.every((sample) => sample.fontSize === "21px")).toBe(true);
  expect(high.machineTypography.every((sample) => sample.fontSize === "12px")).toBe(true);
});

test("fails closed for unmarked, near-match, stale, broad, and interactive markers", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      #fixture, #fixture * { font-family: "Instrument Sans", sans-serif; font-size: 14px; }
      #fixture .mono { font-family: "IBM Plex Mono", monospace; }
    </style>
    <div id="fixture">
      <span class="mono">Unmarked mono</span>
      <code class="mono" data-pmono-x>Near-match mono</code>
      <code data-pmono data-openkals-markdown-tag="code">Stale marked UI</code>
      <p class="mono" data-pmono data-openkals-markdown-tag="p">Broad paragraph</p>
      <div class="mono" data-pmono><button type="button">Nested action</button></div>
      <div class="mono" data-pmono>Generic marked prose</div>
      <span class="mono" data-pmono>Generic marked span</span>
      <div class="mono" data-pmono role="log">Marked conversation log</div>
      <button class="ui" type="button" aria-label="Run command">
        <span>Run</span><code class="mono" data-pmono data-openkals-markdown-tag="code">npm test</code>
      </button>
      <button class="ui" type="button" aria-label="Inspect result">
        <span>Inspect</span><span class="mono">sha abc123</span>
      </button>
      <div class="mono" data-pmono data-testid="factory-planning">Broad planning root</div>
    </div>
  `);

  const audit = await auditFixture(page);
  const failures = factoryPlanningTypographyFailures(audit);

  expect(audit.uiTypography.map((sample) => sample.label)).toEqual([
    "Unmarked mono",
    "Near-match mono",
    "Nested action",
    "Run",
    "npm test",
    "Inspect",
    "sha abc123",
  ]);
  expect(audit.machineTypography.map((sample) => sample.label)).toEqual(["Stale marked UI"]);
  expect(audit.invalidTypographyMarkers.map((sample) => sample.label)).toEqual([
    "Broad paragraph",
    "Nested action",
    "Generic marked prose",
    "Generic marked span",
    "Marked conversation log",
    "npm test",
    "Broad planning root",
  ]);
  expect(audit.uiTypography.find((sample) => sample.label === "Inspect")?.fontFamily).toContain(
    "Instrument Sans",
  );
  expect(failures).toEqual([
    expect.stringContaining("Unmarked mono"),
    expect.stringContaining("Near-match mono"),
    expect.stringContaining("npm test"),
    expect.stringContaining("sha abc123"),
    expect.stringContaining("Stale marked UI"),
    expect.stringContaining("Broad paragraph"),
    expect.stringContaining("Nested action"),
    expect.stringContaining("Generic marked prose"),
    expect.stringContaining("Generic marked span"),
    expect.stringContaining("Marked conversation log"),
    expect.stringContaining("npm test"),
    expect.stringContaining("Broad planning root"),
  ]);
});

test("samples direct control text, composite children, and forms at their owned sizes", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      #fixture, #fixture * { font-family: "Instrument Sans", sans-serif; font-size: 14px; }
      #fixture .small { font-size: 12px; }
      #fixture.high .base { font-size: 21px; }
      #fixture.high .small { font-size: 18px; }
    </style>
    <div id="fixture">
      <p class="base">Ordinary planning copy</p>
      <button class="base" type="button" aria-label="Accessible name is not the sample label">Continue</button>
      <button type="button" aria-label="Composite action">
        <span class="base">Choice</span><span class="small">Choice</span>
      </button>
      <input class="base" aria-label="Factory goal" value="Build locally" />
      <textarea class="small" placeholder="Planning notes">Keep it local</textarea>
      <button type="button" aria-label="Icon only"><svg aria-hidden="true"><path d="M0 0h1v1z" /></svg></button>
    </div>
  `);

  const base = await auditFixture(page);
  expect(factoryPlanningTypographyFailures(base)).toEqual([]);
  expect(base.uiTypography.map(({ kind, label, fontSize }) => ({ kind, label, fontSize }))).toEqual(
    [
      { kind: "text", label: "Ordinary planning copy", fontSize: "14px" },
      { kind: "control", label: "Continue", fontSize: "14px" },
      { kind: "control", label: "Choice", fontSize: "14px" },
      { kind: "control", label: "Choice", fontSize: "12px" },
      { kind: "form", label: "Factory goal", fontSize: "14px" },
      { kind: "form", label: "Planning notes", fontSize: "12px" },
    ],
  );
  expect(base.uiTypography.some((sample) => sample.label === "Composite action")).toBe(false);
  expect(base.uiTypography.some((sample) => sample.label === "Icon only")).toBe(false);
  expect(
    base.uiTypography.some((sample) => sample.label === "Accessible name is not the sample label"),
  ).toBe(false);

  await page.locator("#fixture").evaluate((element) => element.classList.add("high"));
  const high = await auditFixture(page);
  expect(factoryPlanningUiScaleFailures(base.uiTypography, high.uiTypography)).toEqual([]);

  await page
    .locator("button")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).style.fontSize = "14px";
    });
  const directControlUnscaled = await auditFixture(page);
  expect(
    factoryPlanningUiScaleFailures(base.uiTypography, directControlUnscaled.uiTypography),
  ).toEqual(["Incorrect scale for control UI typography sample: Continue"]);
  await page
    .locator("button")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).style.removeProperty("font-size");
    });

  await page.locator("input").evaluate((element) => {
    (element as HTMLElement).style.fontSize = "14px";
  });
  const inputUnscaled = await auditFixture(page);
  expect(factoryPlanningUiScaleFailures(base.uiTypography, inputUnscaled.uiTypography)).toEqual([
    "Incorrect scale for form UI typography sample: Factory goal",
  ]);
  await page.locator("input").evaluate((element) => {
    (element as HTMLElement).style.removeProperty("font-size");
  });

  await page
    .locator(".small")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).style.fontSize = "12px";
    });
  const oneCompositeOccurrenceUnscaled = await auditFixture(page);
  expect(
    factoryPlanningUiScaleFailures(base.uiTypography, oneCompositeOccurrenceUnscaled.uiTypography),
  ).toEqual(["Incorrect scale for control UI typography sample: Choice"]);

  await page
    .locator(".small")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).style.removeProperty("font-size");
    });
  await page.locator("textarea").evaluate((element) => {
    (element as HTMLElement).style.fontSize = "12px";
  });
  const formUnscaled = await auditFixture(page);
  expect(factoryPlanningUiScaleFailures(base.uiTypography, formUnscaled.uiTypography)).toEqual([
    "Incorrect scale for form UI typography sample: Planning notes",
  ]);

  await page
    .locator("button")
    .first()
    .evaluate((element) => {
      (element as HTMLElement).style.fontFamily = '"IBM Plex Mono", monospace';
    });
  await page.locator("input").evaluate((element) => {
    (element as HTMLElement).style.fontFamily = '"IBM Plex Mono", monospace';
  });
  await page.locator("textarea").evaluate((element) => {
    (element as HTMLElement).style.fontFamily = '"IBM Plex Mono", monospace';
  });
  const wrongUiFamilies = await auditFixture(page);
  expect(factoryPlanningTypographyFailures(wrongUiFamilies)).toEqual([
    expect.stringContaining("Continue"),
    expect.stringContaining("Factory goal"),
    expect.stringContaining("Planning notes"),
  ]);
});

test("omits icon-only controls and still fails closed for missing or unscaled UI kinds", async ({
  page,
}) => {
  await page.setContent(`
    <style>
      #fixture, #fixture * { font-family: "Instrument Sans", sans-serif; font-size: 14px; }
      #fixture.high button { font-size: 21px; }
    </style>
    <div id="fixture">
      <p>Planning copy</p>
      <button type="button" aria-label="Icon only"><svg aria-hidden="true"><path d="M0 0h1v1z" /></svg></button>
    </div>
  `);

  await expect(page.getByRole("button", { name: "Icon only", exact: true })).toBeVisible();
  const base = await auditFixture(page);
  await page.locator("#fixture").evaluate((element) => element.classList.add("high"));
  const high = await auditFixture(page);

  expect(base.uiTypography.map((sample) => sample.label)).toEqual(["Planning copy"]);
  expect(factoryPlanningUiScaleFailures(base.uiTypography, high.uiTypography)).toEqual([
    "Missing baseline control UI typography sample",
    "Incorrect scale for text UI typography sample: Planning copy",
  ]);
});

function uiSample(
  kind: FactoryPlanningTypographySample["kind"],
  label: string,
  fontSize: string,
): FactoryPlanningTypographySample {
  return {
    kind,
    label,
    fontFamily: '"Instrument Sans"',
    fontSize,
    marker: null,
  };
}

test("requires exact 1.5x text and control scaling while forms remain conditional", () => {
  const reviewWithoutForm = [
    uiSample("text", "Review your brief", "14px"),
    uiSample("control", "Build, then change", "14px"),
  ];
  const scaledWithoutForm = [
    uiSample("text", "Review your brief", "21px"),
    uiSample("control", "Build, then change", "21px"),
  ];

  expect(factoryPlanningUiScaleFailures(reviewWithoutForm, scaledWithoutForm)).toEqual([]);
  const reviewWithForm = [...reviewWithoutForm, uiSample("form", "Factory goal", "14px")];
  const scaledWithForm = [...scaledWithoutForm, uiSample("form", "Factory goal", "21px")];
  expect(factoryPlanningUiScaleFailures(reviewWithForm, scaledWithForm)).toEqual([]);
  expect(factoryPlanningUiScaleFailures(reviewWithForm, scaledWithoutForm)).toEqual([
    "Missing scaled form UI typography sample: Factory goal",
  ]);
  expect(
    factoryPlanningUiScaleFailures(reviewWithoutForm, [
      uiSample("text", "Review your brief", "15px"),
      uiSample("control", "Build, then change", "21px"),
    ]),
  ).toEqual(["Incorrect scale for text UI typography sample: Review your brief"]);
  expect(
    factoryPlanningUiScaleFailures(reviewWithoutForm, [
      uiSample("text", "Review your brief", "21px"),
    ]),
  ).toEqual(["Missing scaled control UI typography sample: Build, then change"]);
  expect(factoryPlanningUiScaleFailures([], [])).toEqual([
    "Missing baseline text UI typography sample",
    "Missing baseline control UI typography sample",
  ]);
});

test("matches duplicate typography labels by occurrence and exact scaled size", () => {
  const duplicateBase = [
    uiSample("text", "Status", "12px"),
    uiSample("text", "Status", "14px"),
    uiSample("control", "Continue", "14px"),
  ];
  const duplicateScaled = [
    uiSample("text", "Status", "21px"),
    uiSample("text", "Status", "18.02px"),
    uiSample("control", "Continue", "21.01px"),
  ];

  expect(factoryPlanningUiScaleFailures(duplicateBase, duplicateScaled)).toEqual([]);
  expect(
    factoryPlanningUiScaleFailures(
      duplicateBase,
      duplicateScaled.filter((sample) => sample.fontSize !== "18.02px"),
    ),
  ).toEqual(["Incorrect scale for text UI typography sample: Status"]);
});
