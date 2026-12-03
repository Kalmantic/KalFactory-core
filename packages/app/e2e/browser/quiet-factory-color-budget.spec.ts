import { expect, test } from "@playwright/test";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
  QUIET_FACTORY_TANGERINE_RGB,
} from "../support/helpers/quiet-factory-color-budget";

test("counts only brand fills painted inside the viewport and overflow clips", async ({ page }) => {
  await page.setViewportSize({ width: 200, height: 200 });
  await page.setContent(`
    <style>
      html, body { margin: 0; width: 100%; height: 100%; }
      .region { position: absolute; width: 12px; height: 12px; }
      .lemon { background: #f5c518; }
      .tangerine { background: #ff5a1f; }
      .clip { position: absolute; width: 40px; height: 40px; overflow: hidden; }
    </style>
    <div aria-label="Visible Lemon" class="region lemon" style="left: 10px; top: 10px"></div>
    <div aria-label="Vertical viewport failure" class="region tangerine" style="left: 10px; top: 210px"></div>
    <div aria-label="Horizontal viewport failure" class="region tangerine" style="left: 210px; top: 10px"></div>
    <div class="clip" style="left: 60px; top: 60px">
      <div aria-label="Horizontally clipped failure" class="region tangerine" style="left: 45px; top: 5px"></div>
      <div aria-label="Vertically clipped failure" class="region tangerine" style="left: 5px; top: 45px"></div>
      <div aria-label="Partially visible Lemon" class="region lemon" style="left: 35px; top: 20px"></div>
    </div>
  `);

  const audit = await auditQuietFactoryColorBudget(page);

  expect(audit.tangerine).toEqual([]);
  expect(audit.lemon.map(({ fill, label }) => ({ fill, label }))).toEqual([
    { fill: QUIET_FACTORY_LEMON_RGB, label: "Visible Lemon" },
    { fill: QUIET_FACTORY_LEMON_RGB, label: "Partially visible Lemon" },
  ]);
});

test("keeps overlapping, edge-connected, and separate unmarked fills distinct", async ({
  page,
}) => {
  await page.setViewportSize({ width: 200, height: 200 });
  await page.setContent(`
    <style>
      html, body { margin: 0; width: 100%; height: 100%; }
      .region { position: absolute; width: 12px; height: 12px; }
      .tangerine { background: #ff5a1f; }
    </style>
    <div aria-label="Overlapping Tangerine" class="region tangerine" style="left: 10px; top: 10px"></div>
    <div aria-label="Overlaid Tangerine" class="region tangerine" style="left: 10px; top: 10px"></div>
    <div aria-label="Connected Tangerine" class="region tangerine" style="left: 50px; top: 10px"></div>
    <div aria-label="Edge-connected Tangerine" class="region tangerine" style="left: 62px; top: 10px"></div>
    <div aria-label="Separate Tangerine" class="region tangerine" style="left: 100px; top: 10px"></div>
  `);

  const audit = await auditQuietFactoryColorBudget(page);

  expect(audit.tangerine.map(({ fill, label }) => ({ fill, label }))).toEqual([
    { fill: QUIET_FACTORY_TANGERINE_RGB, label: "Overlapping Tangerine" },
    { fill: QUIET_FACTORY_TANGERINE_RGB, label: "Overlaid Tangerine" },
    { fill: QUIET_FACTORY_TANGERINE_RGB, label: "Connected Tangerine" },
    { fill: QUIET_FACTORY_TANGERINE_RGB, label: "Edge-connected Tangerine" },
    { fill: QUIET_FACTORY_TANGERINE_RGB, label: "Separate Tangerine" },
  ]);
});

test("excludes provider-mark descendants without hiding surfaces, actions, standalone glyphs, or mark roots", async ({
  page,
}) => {
  await page.setViewportSize({ width: 200, height: 200 });
  await page.setContent(`
    <style>
      html, body { margin: 0; width: 100%; height: 100%; }
      .surface { position: absolute; width: 24px; height: 24px; background: #ff5a1f; }
      .glyph { position: absolute; width: 2px; height: 2px; background: #ff5a1f; }
    </style>
    <div aria-label="Required provider readiness" class="surface" style="left: 10px; top: 10px">
      <div data-testid="factory-provider-mark-generic" style="position: absolute; left: 4px; top: 4px; width: 2px; height: 2px">
        <div class="glyph" style="left: 0; top: 0"></div>
      </div>
    </div>
  `);

  let audit = await auditQuietFactoryColorBudget(page);
  expect(audit.tangerine.map((region) => region.label)).toEqual(["Required provider readiness"]);

  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div aria-label="Separate Tangerine action" class="surface" style="left: 50px; top: 10px"></div>',
    );
  });
  audit = await auditQuietFactoryColorBudget(page);
  expect(audit.tangerine.map((region) => region.label)).toEqual([
    "Required provider readiness",
    "Separate Tangerine action",
  ]);

  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div aria-label="Standalone Tangerine glyph" class="glyph" style="left: 90px; top: 10px"></div><div aria-label="Brand-filled provider mark root" data-testid="factory-provider-mark-generic" class="glyph" style="left: 110px; top: 10px"></div>',
    );
  });
  audit = await auditQuietFactoryColorBudget(page);
  expect(audit.tangerine.map((region) => region.label)).toEqual([
    "Required provider readiness",
    "Separate Tangerine action",
    "Standalone Tangerine glyph",
    "Brand-filled provider mark root",
  ]);
});

test("counts host-owned accent fills inside functional-content boundaries", async ({ page }) => {
  await page.setViewportSize({ width: 240, height: 160 });
  await page.setContent(`
    <style>
      html, body { margin: 0; width: 100%; height: 100%; }
      .boundary { position: absolute; width: 100px; height: 100px; background: #14120d; }
      .region { position: absolute; width: 24px; height: 24px; }
    </style>
    <div data-functional-color-boundary="true" data-functional-color-surface="terminal" class="boundary" style="left: 0; top: 0">
      <div aria-label="Program-owned ANSI pixel" class="region" style="left: 4px; top: 4px; background: #ff5a1f"></div>
      <div aria-label="Host-owned terminal overlay" data-functional-color-owner="host-chrome" class="region" style="left: 36px; top: 4px; background: #ff5a1f"></div>
      <div aria-label="Invisible host overlay" data-functional-color-owner="host-chrome" class="region" style="left: 68px; top: 4px; background: #f5c518; opacity: 0"></div>
    </div>
    <div data-functional-color-boundary="true" data-functional-color-surface="chart" class="boundary" style="left: 120px; top: 0">
      <div aria-label="Chart data pixel" class="region" style="left: 4px; top: 4px; background: #f5c518"></div>
      <div aria-label="Host-owned chart action" data-functional-color-owner="host-chrome" class="region" style="left: 36px; top: 4px; background: #f5c518"></div>
    </div>
  `);

  const audit = await auditQuietFactoryColorBudget(page);
  expect(audit.lemon.map((region) => region.label)).toEqual(["Host-owned chart action"]);
  expect(audit.tangerine.map((region) => region.label)).toEqual(["Host-owned terminal overlay"]);
});
