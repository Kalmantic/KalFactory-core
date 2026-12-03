import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import {
  buildHostWorkspaceRoute,
  buildNewWorkspaceRoute,
  buildSettingsHostSectionRoute,
  buildSettingsRoute,
  buildSettingsSectionRoute,
} from "@/utils/host-routes";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  closeCompactSettings,
  openSettingsSection,
  expectSettingsHeader,
  openAddHostFlow,
  selectHostConnectionType,
  toggleHostAdvanced,
  openCompactSettings,
  expectCompactSettingsList,
  expectSettingsSidebarVisible,
  expectSettingsSidebarHidden,
  expectSettingsSidebarSections,
  goBackInSettings,
  expectSettingsBackButton,
  clickSettingsBackToWorkspace,
  verifyLegacyHostSettingsRedirect,
  openCompactSettingsHost,
  expectAddHostMethodOptions,
  fillDirectHostUri,
  expectDirectHostFormValues,
  expectDirectHostSslEnabled,
  expectDirectHostUriValue,
  expectDirectHostUriHidden,
  expectDiagnosticsContent,
  expectAboutContent,
  expectGeneralContent,
  expectAppearanceContent,
  seedSavedSettingsHosts,
  selectSettingsHost,
  expectSettingsHostPickerLabel,
  openSettingsHostSection,
  removeCurrentHostFromSettings,
} from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { expectAppRoute } from "../support/helpers/route-assertions";

async function openWorkspace(
  page: import("@playwright/test").Page,
  workspace: { workspaceId: string },
) {
  await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
  await expect(page.getByTestId("menu-button")).toBeVisible();
}

async function getElementScrollTop(element: import("@playwright/test").Locator): Promise<number> {
  return element.evaluate((node) => node.scrollTop);
}

const hostCogLabel = "Open localhost settings";

async function openSidebarHostCog(page: Page): Promise<Locator> {
  await page.getByTestId("sidebar-hosts-trigger").click();
  const cog = page
    .getByTestId(`sidebar-host-row-${getServerId()}`)
    .getByRole("button", { name: hostCogLabel, exact: true });
  await expect(cog).toBeVisible();
  await expect(cog).toHaveAttribute("aria-label", hostCogLabel);
  return cog;
}

async function tabToHostCog(page: Page, cog: Locator): Promise<number> {
  for (let step = 1; step <= 30; step += 1) {
    await page.keyboard.press("Tab");
    if (await cog.evaluate((element) => document.activeElement === element)) return step;
  }
  throw new Error("Host Settings cog was not reachable by natural Tab order");
}

async function hostCogTooltipPaint(tooltip: Locator) {
  return tooltip.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const text = element.querySelector("span") ?? element;
    let opacity = 1;
    for (let current: Element | null = element; current; current = current.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(current).opacity);
    }
    return {
      rect: { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom },
      background: getComputedStyle(element).backgroundColor,
      textColor: getComputedStyle(text).color,
      opacity,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`sidebar host Settings cog explains itself on ${theme} hover and keyboard focus`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(100_000);
    const artifactRoot = testInfo.outputPath("host-cog-evidence");
    await mkdir(artifactRoot, { recursive: true });
    const observations: Record<string, unknown> = { theme, daemonPort: getE2EDaemonPort() };
    const screenshots: Array<{ file: string; sha256: string }> = [];
    const source = Object.fromEntries(
      await Promise.all(
        ["src/components/hosts/host-picker.tsx", "e2e/browser/settings-navigation.spec.ts"].map(
          async (file) => [
            file,
            createHash("sha256")
              .update(await readFile(path.join(process.cwd(), file)))
              .digest("hex"),
          ],
        ),
      ),
    );
    let error: string | null = null;
    try {
      expect(Number(getE2EDaemonPort())).not.toBe(6767);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await gotoAppShell(page);
      await page.evaluate((nextTheme) => {
        const key = "@openkals:app-settings";
        const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...saved, theme: nextTheme }));
      }, theme);
      await page.reload();
      await expectAppRoute(page, buildNewWorkspaceRoute());
      const originUrl = page.url();
      const cog = await openSidebarHostCog(page);
      const tooltip = page.getByTestId("host-picker-settings-tooltip");
      const beforeBox = await cog.boundingBox();
      await cog.hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(hostCogLabel);
      await expect.poll(async () => (await hostCogTooltipPaint(tooltip)).opacity).toBe(1);
      const hoverPaint = await hostCogTooltipPaint(tooltip);
      expect(hoverPaint.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(hoverPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.y).toBeGreaterThanOrEqual(0);
      expect(hoverPaint.rect.right).toBeLessThanOrEqual(hoverPaint.viewport.width);
      expect(hoverPaint.rect.bottom).toBeLessThanOrEqual(hoverPaint.viewport.height);
      expect(await cog.boundingBox()).toEqual(beforeBox);
      const hoverImage = await page.screenshot({ path: path.join(artifactRoot, "hover.png") });
      screenshots.push({
        file: "hover.png",
        sha256: createHash("sha256").update(hoverImage).digest("hex"),
      });
      observations.hoverPaint = hoverPaint;

      await page.mouse.move(1100, 700);
      await expect(tooltip).toHaveCount(0);
      await cog.click();
      await expectAppRoute(page, buildSettingsHostSectionRoute(getServerId(), "host"));
      await page.goBack();
      await expect(page).toHaveURL(originUrl);
      observations.pointerSingleBack = true;

      await page.mouse.move(1100, 700);
      const keyboardCog = await openSidebarHostCog(page);
      const tabSteps = await tabToHostCog(page, keyboardCog);
      await expect(keyboardCog).toBeFocused();
      await expect(tooltip).toBeVisible();
      await expect.poll(async () => (await hostCogTooltipPaint(tooltip)).opacity).toBe(1);
      const focusPaint = await hostCogTooltipPaint(tooltip);
      expect(focusPaint.rect.x).toBeGreaterThanOrEqual(0);
      expect(focusPaint.rect.right).toBeLessThanOrEqual(focusPaint.viewport.width);
      const focusImage = await page.screenshot({ path: path.join(artifactRoot, "focus.png") });
      screenshots.push({
        file: "focus.png",
        sha256: createHash("sha256").update(focusImage).digest("hex"),
      });
      observations.keyboardFocus = { tabSteps, focusPaint };
      await page.keyboard.press("Shift+Tab");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(keyboardCog).toBeFocused();
      await expect(tooltip).toBeVisible();
      await page.keyboard.press("Enter");
      await expectAppRoute(page, buildSettingsHostSectionRoute(getServerId(), "host"));
      await page.goBack();
      await expect(page).toHaveURL(originUrl);
      observations.enterSingleBack = true;

      await page.mouse.move(1100, 700);
      const escapeCog = await openSidebarHostCog(page);
      await tabToHostCog(page, escapeCog);
      await expect(tooltip).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      observations.escapeDismissed = true;
    } catch (caught) {
      error = String(caught);
      throw caught;
    } finally {
      await writeFile(
        path.join(artifactRoot, "manifest.json"),
        JSON.stringify(
          {
            result: error ? "RED" : "GREEN",
            error,
            source,
            observations,
            screenshots,
            testTitle: testInfo.title,
          },
          null,
          2,
        ),
      );
    }
  });
}

test.describe("sidebar host Settings cog compact boundary", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("sidebar host Settings cog remains a named tap without a tooltip", async ({
    page,
  }, testInfo) => {
    const artifactRoot = testInfo.outputPath("host-cog-evidence");
    await mkdir(artifactRoot, { recursive: true });
    const source = Object.fromEntries(
      await Promise.all(
        ["src/components/hosts/host-picker.tsx", "e2e/browser/settings-navigation.spec.ts"].map(
          async (file) => [
            file,
            createHash("sha256")
              .update(await readFile(path.join(process.cwd(), file)))
              .digest("hex"),
          ],
        ),
      ),
    );
    let error: string | null = null;
    let screenshotSha256: string | null = null;
    try {
      expect(Number(getE2EDaemonPort())).not.toBe(6767);
      await gotoAppShell(page);
      await expectAppRoute(page, buildNewWorkspaceRoute());
      const originUrl = page.url();
      await page.getByRole("button", { name: "Open menu", exact: true }).click();
      const cog = await openSidebarHostCog(page);
      await cog.hover();
      await expect(page.getByTestId("host-picker-settings-tooltip")).toHaveCount(0);
      const image = await page.screenshot({ path: path.join(artifactRoot, "compact.png") });
      screenshotSha256 = createHash("sha256").update(image).digest("hex");
      await cog.click();
      await expectAppRoute(page, buildSettingsHostSectionRoute(getServerId(), "host"));
      await page.goBack();
      await expect(page).toHaveURL(originUrl);
    } catch (caught) {
      error = String(caught);
      throw caught;
    } finally {
      await writeFile(
        path.join(artifactRoot, "manifest.json"),
        JSON.stringify(
          {
            result: error ? "RED" : "GREEN",
            error,
            daemonPort: getE2EDaemonPort(),
            source,
            screenshot: screenshotSha256 ? { file: "compact.png", sha256: screenshotSha256 } : null,
            oneBackToOrigin: error === null,
            testTitle: testInfo.title,
          },
          null,
          2,
        ),
      );
    }
  });
});

test.describe("Settings sidebar navigation", () => {
  test("filters localized destinations and supports keyboard navigation", async ({ page }) => {
    await gotoAppShell(page);
    await openSettings(page);

    const filter = page.getByTestId("settings-nav-filter");
    await expect(filter).toBeVisible();
    await expect(filter).not.toBeFocused();

    await filter.fill("theme");
    await expect(page.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "General", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("settings-host-picker")).toBeVisible();
    await expect(page.getByTestId("settings-nav-filter-status")).toContainText("1 of 16");

    await filter.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(filter).toBeFocused();
    await filter.press("Escape");
    await expect(filter).not.toBeFocused();

    await filter.fill("support");
    await expect(page.getByTestId("settings-nav-active-result")).toHaveText("Help");
    await filter.press("ArrowUp");
    await expect(page.getByTestId("settings-nav-active-result")).toHaveText("About");
    await filter.press("ArrowDown");
    await expect(page.getByTestId("settings-nav-active-result")).toHaveText("Help");

    await filter.fill("no matching setting");
    await expect(page.getByText("No settings match", { exact: true })).toBeVisible();
    await expect(page.getByTestId("settings-nav-filter-status")).toContainText("0 of 16");
    await page.getByTestId("settings-nav-filter-empty-clear").click();
    await expect(filter).toHaveValue("");

    await filter.fill("api key");
    await expect(page.getByRole("button", { name: "Providers", exact: true })).toBeVisible();
    await filter.press("Enter");
    await expectAppRoute(page, buildSettingsHostSectionRoute(getServerId(), "providers"));
    await expect(page.getByTestId("settings-nav-filter")).toHaveValue("");
  });

  test("clicking a sidebar section updates the URL and renders the section", async ({ page }) => {
    await gotoAppShell(page);
    await openSettings(page);

    await openSettingsSection(page, "diagnostics");
    await expectSettingsHeader(page, "Help");
    await expectDiagnosticsContent(page);

    await openSettingsSection(page, "about");
    await expectSettingsHeader(page, "About");
    await expectAboutContent(page);

    await openSettingsSection(page, "general");
    await expectSettingsHeader(page, "General");
    await expectGeneralContent(page);

    await openSettingsSection(page, "appearance");
    await expectSettingsHeader(page, "Appearance");
    await expectAppearanceContent(page);
  });

  test("/h/[serverId]/settings redirects to the host connections section", async ({ page }) => {
    await gotoAppShell(page);
    await verifyLegacyHostSettingsRedirect(page);
  });

  test("the + Add host button opens the add-host method modal", async ({ page }) => {
    await gotoAppShell(page);
    await openSettings(page);
    await openAddHostFlow(page);
    await expectAddHostMethodOptions(page);
  });

  test("direct connection advanced URI round-trips SSL and password into the form", async ({
    page,
  }) => {
    await gotoAppShell(page);
    await openSettings(page);
    await openAddHostFlow(page);
    await selectHostConnectionType(page, "direct");

    await toggleHostAdvanced(page);
    await fillDirectHostUri(
      page,
      "tcp://example.openkals.test:7443?ssl=true&password=shared-secret",
    );
    await toggleHostAdvanced(page);

    await expectDirectHostFormValues(page, {
      host: "example.openkals.test",
      port: "7443",
      password: "shared-secret",
    });
    await expectDirectHostSslEnabled(page);
    await expectDirectHostUriHidden(page);

    await toggleHostAdvanced(page);
    await expectDirectHostUriValue(
      page,
      "tcp://example.openkals.test:7443?ssl=true&password=shared-secret",
    );
    await toggleHostAdvanced(page);
    await expectDirectHostUriHidden(page);
  });

  test("sidebar shows a Back to workspace row that leaves /settings", async ({ page }) => {
    await gotoAppShell(page);
    await openSettings(page);
    await clickSettingsBackToWorkspace(page);
    await expect(page).not.toHaveURL(/\/settings(\/|$)/);
  });
});

test.describe("Settings — compact master-detail", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("/settings renders only the sidebar list (no section content)", async ({ page }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await expectSettingsSidebarSections(page, ["general", "diagnostics", "about"]);
    await expectCompactSettingsList(page);

    await expectSettingsBackButton(page);
    await goBackInSettings(page);
    await expect(page).not.toHaveURL(/\/settings(\/|$)/);
  });

  test("keeps the filter pinned over a compact 44px navigation list", async ({ page }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    const filter = page.getByTestId("settings-nav-filter");
    const scrollBody = page.getByTestId("settings-sidebar-scroll-body");
    const general = page.getByTestId("settings-nav-item-general");
    const hostPicker = page.getByTestId("settings-host-picker");
    await expect(filter).not.toBeFocused();

    const before = await filter.boundingBox();
    expect(before).not.toBeNull();
    await scrollBody.evaluate((element) => {
      element.scrollTop = 400;
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await expect.poll(() => getElementScrollTop(scrollBody)).toBeGreaterThan(0);
    const after = await filter.boundingBox();
    expect(after?.y).toBe(before?.y);

    expect((await general.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await hostPicker.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  });

  test("tapping a section pushes /settings/[section] and shows a back button", async ({ page }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await openSettingsSection(page, "diagnostics");
    await expectAppRoute(page, buildSettingsSectionRoute("diagnostics"));
    await expectDiagnosticsContent(page);
    await expectSettingsSidebarHidden(page);
    await expectSettingsBackButton(page);
  });

  test("back from a section detail returns to the /settings list", async ({ page }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await openSettingsSection(page, "about");
    await expectAppRoute(page, buildSettingsSectionRoute("about"));

    await goBackInSettings(page);
    await expectCompactSettingsList(page);
    await expectSettingsBackButton(page);
  });

  test("tapping a host section row pushes /settings/hosts/[serverId]/connections", async ({
    page,
  }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await openCompactSettingsHost(page);
    await expectSettingsBackButton(page);
    await expectSettingsSidebarHidden(page);
  });

  test("back from a host detail returns to the /settings list", async ({ page }) => {
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await openCompactSettingsHost(page);
    await goBackInSettings(page);
    await expectAppRoute(page, buildSettingsRoute());
    await expectSettingsSidebarVisible(page);
  });

  test("host picker settings opens Overview and backs through the settings list", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "host-picker-settings-back-" });
    const workspaceRoute = buildHostWorkspaceRoute(getServerId(), workspace.workspaceId);

    await openWorkspace(page, workspace);
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await page.getByTestId("sidebar-hosts-trigger").click();
    await page.getByRole("button", { name: /Open .* settings/ }).click();

    await expectAppRoute(page, buildSettingsHostSectionRoute(getServerId(), "host"));
    await expect(page.getByText("Overview", { exact: true })).toBeVisible();

    await goBackInSettings(page);
    await expectCompactSettingsList(page);

    await goBackInSettings(page);
    await expectAppRoute(page, workspaceRoute);
  });

  test("switching the host picker on the settings list scopes host rows without navigating", async ({
    page,
  }) => {
    const primaryServerId = getServerId();
    const secondaryServerId = "srv_e2e_settings_secondary";
    const secondaryHostLabel = "Stable horse";
    const endpoint = `127.0.0.1:${getE2EDaemonPort()}`;

    await seedSavedSettingsHosts(page, [
      { serverId: primaryServerId, label: "First horse", endpoint },
      { serverId: secondaryServerId, label: secondaryHostLabel, endpoint },
    ]);
    await gotoAppShell(page);
    await openCompactSettings(page, buildNewWorkspaceRoute());

    await selectSettingsHost(page, secondaryServerId);

    await expectAppRoute(page, buildSettingsRoute());
    await expectSettingsSidebarVisible(page);
    await expectSettingsHostPickerLabel(page, secondaryHostLabel);

    await openSettingsHostSection(page, secondaryServerId, "connections");
  });

  test("removing the last active host returns to welcome after settings closes", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "remove-host-compact-" });

    await openWorkspace(page, workspace);
    await openCompactSettings(page, buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
    await openSettingsHostSection(page, getServerId(), "host");
    await removeCurrentHostFromSettings(page);
    await closeCompactSettings(page);

    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.getByTestId("welcome-direct-connection")).toBeVisible();
  });
});
