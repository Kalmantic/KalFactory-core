import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient } from "../support/helpers/seed-client";
import { createTempDirectory } from "../support/helpers/workspace";

const TITLE = "Plan a multi-region subscription analytics dashboard with reliable export workflows";
const FACTORY_SLUG = "factory-20261004-0900-titleprobe";
const BRANCH = "feature/title-probe";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Expected RGB color: ${color}`);
    const linear = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

async function focusRowByTab(page: Page, row: Locator) {
  const priorControl = await row.evaluate((element) => {
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, a[href], input, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((control) => control.getClientRects().length > 0 && !control.hasAttribute("disabled"));
    const index = controls.indexOf(element as HTMLElement);
    if (index < 1) throw new Error("Factory row has no prior keyboard control");
    const prior = controls[index - 1];
    prior.focus();
    return { tagName: prior.tagName, tabIndex: prior.tabIndex };
  });
  expect(priorControl.tabIndex).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Tab");
  await expect(row).toBeFocused();
  return priorControl;
}

test("Factory sidebar pointer and keyboard focus disclose the clipped resolved full title", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  expect(Number(getE2EDaemonPort())).not.toBe(6767);
  await page.setViewportSize({ width: 751, height: 800 });
  const artifactRoot = process.env.OPENKALS_E2E_TEMP_ROOT?.trim()
    ? path.join(process.env.OPENKALS_E2E_TEMP_ROOT, "factory-title-focus")
    : testInfo.outputPath("factory-title-focus");
  await mkdir(artifactRoot, { recursive: true });

  // A real Git checkout in a Factory-owned directory makes the path-based Factory label
  // resolution observable without starting a provider or manufacturing daemon state.
  const temp = await createTempDirectory("sidebar-factory-title-");
  const directory = path.join(temp.path, FACTORY_SLUG);
  const client = await connectSeedClient();
  let projectId: string | null = null;
  try {
    await mkdir(directory);
    git(directory, "init", "-b", BRANCH);
    await writeFile(path.join(directory, "README.md"), "# Factory title probe\n");
    git(directory, "add", "README.md");
    git(
      directory,
      "-c",
      "user.email=e2e@openkals.test",
      "-c",
      "user.name=openKals E2E",
      "commit",
      "-m",
      "Initial commit",
    );

    const created = await client.createWorkspace({
      source: { kind: "directory", path: directory },
      title: TITLE,
    });
    if (!created.workspace)
      throw new Error(created.error ?? "Could not create Factory title fixture");
    const workspace = created.workspace;
    projectId = workspace.projectId;
    // The daemon initially gives this one-workspace project the workspace title too, which
    // intentionally collapses the nested Factory label to "Agent Factory". Give the project
    // its own name so the long workspace title is the primary row label under test.
    await client.renameProject(projectId, "Factory title fixture project");

    const primaryLabel = `Squad · ${TITLE}`;
    const cells: Array<Record<string, unknown>> = [];
    const sourcePaths = [
      "src/components/sidebar/sidebar-workspace-row-content.tsx",
      "src/components/sidebar-workspace-list.tsx",
      "src/components/sidebar/sidebar-status-list.tsx",
      "src/components/sidebar/sidebar-workspace-row.tsx",
      "e2e/browser/sidebar-factory-title-hover.spec.ts",
    ];
    const sourceSha256 = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (sourcePath) => [
          sourcePath,
          createHash("sha256")
            .update(await readFile(path.join(process.cwd(), sourcePath)))
            .digest("hex"),
        ]),
      ),
    );
    const auditPath = path.join(artifactRoot, "factory-sidebar-title-hover-boundary.json");
    const writeAudit = () =>
      writeFile(
        auditPath,
        `${JSON.stringify(
          {
            gitRevision: execFileSync("git", ["rev-parse", "HEAD"], {
              cwd: process.cwd(),
              encoding: "utf8",
            }).trim(),
            sourceSha256,
            daemonPort: Number(getE2EDaemonPort()),
            daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
            directory,
            workspaceId: workspace.id,
            rawWorkspaceName: workspace.name,
            expectedPrimaryLabel: primaryLabel,
            cells,
          },
          null,
          2,
        )}\n`,
      );
    await gotoAppShell(page);
    for (const { mode, baseSize } of [
      { mode: "light", baseSize: 14 },
      { mode: "dark", baseSize: 14 },
      { mode: "light", baseSize: 21 },
      { mode: "dark", baseSize: 21 },
    ] as const) {
      await page.emulateMedia({ colorScheme: mode });
      await page.evaluate(
        (nextSettings) => {
          const key = "@openkals:app-settings";
          const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
          localStorage.setItem(
            key,
            JSON.stringify({
              ...saved,
              theme: nextSettings.mode,
              uiBaseFontSize: nextSettings.baseSize,
            }),
          );
        },
        { mode, baseSize },
      );
      await page.reload();

      const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.id}`);
      const title = row.getByText(primaryLabel, { exact: true });
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(title).toBeVisible();
      await expect(row).toHaveAttribute("aria-label", new RegExp(TITLE));
      const before = await row.boundingBox();
      if (!before) throw new Error("Factory row had no bounds before hover");

      await row.hover();
      const card = page.getByTestId("workspace-hover-card");
      await expect(card).toBeVisible();
      await expect
        .poll(() => card.evaluate((element) => getComputedStyle(element).opacity))
        .toBe("1");
      const hoverTitle = page.getByTestId("hover-card-workspace-name");
      const branch = page.getByTestId("hover-card-workspace-branch");
      const status = row.getByTestId("workspace-status-indicator-done");
      const kebab = page.getByTestId(`sidebar-workspace-kebab-${getServerId()}:${workspace.id}`);
      await expect(status).toBeVisible();
      await expect(kebab).toBeVisible();
      const [after, titleBounds, cardTitleBounds, statusBounds, kebabBounds] = await Promise.all([
        row.boundingBox(),
        title.boundingBox(),
        hoverTitle.boundingBox(),
        status.boundingBox(),
        kebab.boundingBox(),
      ]);
      if (!after || !titleBounds || !cardTitleBounds || !statusBounds || !kebabBounds) {
        throw new Error("Factory title, status, or trailing control had no bounds");
      }
      const horizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      const screenshotPath = path.join(
        artifactRoot,
        `factory-sidebar-title-hover-${mode}-${baseSize}.png`,
      );
      const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
      cells.push({
        mode,
        baseSize,
        rowText: await row.innerText(),
        accessibilityLabel: await row.getAttribute("aria-label"),
        hoverTitle: await hoverTitle.innerText(),
        branch: await branch.innerText(),
        horizontalOverflow,
        bounds: {
          before,
          after,
          title: titleBounds,
          hoverTitle: cardTitleBounds,
          status: statusBounds,
          kebab: kebabBounds,
        },
        screenshot: {
          path: screenshotPath,
          sha256: createHash("sha256").update(screenshot).digest("hex"),
        },
      });
      await writeAudit();

      await expect(hoverTitle).toHaveText(primaryLabel);
      await expect(branch).toHaveText(BRANCH);
      expect(primaryLabel).not.toContain(FACTORY_SLUG);
      expect(primaryLabel).not.toContain(BRANCH);
      expect(titleBounds.height).toBeLessThanOrEqual(24);
      expect(cardTitleBounds.height).toBeGreaterThan(titleBounds.height + 10);
      expect(Math.abs(before.width - after.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(before.height - after.height)).toBeLessThanOrEqual(1);
      expect(statusBounds.x).toBeGreaterThanOrEqual(after.x);
      expect(kebabBounds.x + kebabBounds.width).toBeLessThanOrEqual(after.x + after.width + 1);
      expect(horizontalOverflow).toBeLessThanOrEqual(0);

      await page.mouse.move(700, 700);
      await expect(card).toBeHidden();
      const titleGeometry = await title.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return {
          clientWidth: element.clientWidth,
          glyphWidth: range.getBoundingClientRect().width,
          textOverflow: getComputedStyle(element).textOverflow,
        };
      });
      expect(titleGeometry.glyphWidth).toBeGreaterThan(titleGeometry.clientWidth + 1);
      const priorControl = await focusRowByTab(page, row);
      const disclosure = page.getByTestId("sidebar-workspace-focus-title");
      await expect(disclosure).toBeVisible();
      await expect(disclosure).toHaveText(primaryLabel);
      await expect(card).toBeHidden();
      await expect
        .poll(() => disclosure.evaluate((element) => getComputedStyle(element).opacity))
        .toBe("1");
      const focusPaint = await disclosure.evaluate((surface) => {
        const disclosureText = surface.querySelector<HTMLElement>(
          '[data-testid="sidebar-workspace-focus-title-text"]',
        );
        if (!disclosureText) throw new Error("Focus disclosure has no title glyphs");
        const surfaceRect = surface.getBoundingClientRect();
        const textRange = document.createRange();
        textRange.selectNodeContents(disclosureText);
        const glyphRects = Array.from(textRange.getClientRects()).map((rect) => ({
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom,
        }));
        return {
          surface: {
            x: surfaceRect.x,
            y: surfaceRect.y,
            right: surfaceRect.right,
            bottom: surfaceRect.bottom,
          },
          glyphRects,
          color: getComputedStyle(disclosureText).color,
          background: getComputedStyle(surface).backgroundColor,
          opacity: getComputedStyle(surface).opacity,
          fontSize: getComputedStyle(disclosureText).fontSize,
          ariaHidden: surface.closest('[aria-hidden="true"]') !== null,
          tabStops: surface.querySelectorAll('[tabindex]:not([tabindex="-1"])').length,
          titleScrollWidth: disclosureText.scrollWidth,
          titleClientWidth: disclosureText.clientWidth,
        };
      });
      expect(focusPaint.surface.x).toBeGreaterThanOrEqual(0);
      expect(focusPaint.surface.y).toBeGreaterThanOrEqual(0);
      expect(focusPaint.surface.right).toBeLessThanOrEqual(751);
      expect(focusPaint.surface.bottom).toBeLessThanOrEqual(800);
      expect(focusPaint.glyphRects.length).toBeGreaterThan(0);
      for (const glyph of focusPaint.glyphRects) {
        expect(glyph.x).toBeGreaterThanOrEqual(focusPaint.surface.x);
        expect(glyph.right).toBeLessThanOrEqual(focusPaint.surface.right);
        expect(glyph.y).toBeGreaterThanOrEqual(focusPaint.surface.y);
        expect(glyph.bottom).toBeLessThanOrEqual(focusPaint.surface.bottom);
      }
      expect(focusPaint.tabStops).toBe(0);
      expect(focusPaint.ariaHidden).toBe(true);
      expect(focusPaint.fontSize).toBe(`${baseSize}px`);
      expect(focusPaint.titleScrollWidth).toBeLessThanOrEqual(focusPaint.titleClientWidth + 1);
      expect(contrastRatio(focusPaint.color, focusPaint.background)).toBeGreaterThanOrEqual(4.5);
      const focusedRowBounds = await row.boundingBox();
      expect(focusedRowBounds).toEqual(before);
      const focusScreenshotPath = path.join(
        artifactRoot,
        `factory-sidebar-title-focus-${mode}-${baseSize}.png`,
      );
      const focusScreenshot = await page.screenshot({ path: focusScreenshotPath, fullPage: true });
      cells[cells.length - 1].focus = {
        titleGeometry,
        priorControl,
        focusPaint,
        activeElementLabel: await page.evaluate(() =>
          document.activeElement?.getAttribute("aria-label"),
        ),
        screenshot: {
          path: focusScreenshotPath,
          sha256: createHash("sha256").update(focusScreenshot).digest("hex"),
        },
      };
      await writeAudit();
      await page.keyboard.press("Tab");
      await expect(disclosure).toBeHidden();
      expect(await row.evaluate((element) => document.activeElement !== element)).toBe(true);
      await focusRowByTab(page, row);
      await expect(disclosure).toBeVisible();
      await row.hover();
      await expect(disclosure).toBeHidden();
      await expect(card).toBeVisible();
      await expect(kebab).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(kebab).toBeFocused();
      await expect(disclosure).toBeHidden();
      await page.mouse.move(700, 700);
      await expect(card).toBeHidden();
      await focusRowByTab(page, row);
      await expect(row).toBeFocused();
      await expect(disclosure).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(disclosure).toBeHidden();
      await expect(row).toBeFocused();
      if (mode === "dark" && baseSize === 21) {
        await focusRowByTab(page, row);
        await expect(disclosure).toBeVisible();
        await page.setViewportSize({ width: 900, height: 800 });
        await expect(disclosure).toBeHidden();
        await page.setViewportSize({ width: 751, height: 800 });
      }
    }
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const compactRow = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.id}`);
    await expect(compactRow).toBeVisible();
    await expect
      .poll(async () => {
        const bounds = await compactRow.boundingBox();
        return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 390;
      })
      .toBe(true);
    await page.mouse.move(370, 700);
    const compactPriorControl = await focusRowByTab(page, compactRow);
    await expect(page.getByTestId("sidebar-workspace-focus-title")).toHaveCount(0);
    await expect(page.getByTestId("workspace-hover-card")).toHaveCount(0);
    const compactScreenshotPath = path.join(artifactRoot, "factory-sidebar-title-compact-21.png");
    const compactScreenshot = await page.screenshot({
      path: compactScreenshotPath,
      fullPage: true,
    });
    cells.push({
      mode: "dark",
      baseSize: 21,
      viewport: "compact",
      priorControl: compactPriorControl,
      focusedRowLabel: await compactRow.getAttribute("aria-label"),
      disclosureCount: await page.getByTestId("sidebar-workspace-focus-title").count(),
      screenshot: {
        path: compactScreenshotPath,
        sha256: createHash("sha256").update(compactScreenshot).digest("hex"),
      },
    });
    await writeAudit();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(workspace.id));
    await writeAudit();
    await testInfo.attach("factory-sidebar-title-hover-boundary", {
      path: auditPath,
      contentType: "application/json",
    });
  } finally {
    if (projectId) await client.removeProject(projectId).catch(() => undefined);
    await client.close().catch(() => undefined);
    await temp.cleanup();
    const daemonHome = process.env.E2E_OPENKALS_HOME;
    if (daemonHome) {
      await copyFile(path.join(daemonHome, "daemon.log"), path.join(artifactRoot, "daemon.log"));
    }
  }
});
