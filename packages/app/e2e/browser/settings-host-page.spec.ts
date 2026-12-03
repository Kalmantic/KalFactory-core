import { writeFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { TEST_HOST_LABEL } from "../support/helpers/daemon-registry";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import {
  expectSettingsHeader,
  openSettingsHost,
  openHostSection,
  expectHostLabelDisplayed,
  clickEditHostLabel,
  expectHostLabelEditMode,
  expectHostConnectionsCard,
  expectHostInjectMcpCard,
  expectHostActionCards,
  expectHostProvidersCard,
  expectHostNoDaemonLifecycleRow,
  expectRetiredSidebarSectionsAbsent,
  expectHostPageVisible,
  seedSavedSettingsHosts,
} from "../support/helpers/settings";

const LEMON_FILL = "rgb(245, 197, 24)";
const TANGERINE_FILL = "rgb(255, 90, 31)";

async function backgroundColor(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor);
}

async function visibleTextFontSize(locator: Locator, exactText: string): Promise<string> {
  return locator.evaluate((element, text) => {
    const descendants = [element, ...element.querySelectorAll<HTMLElement>("*")];
    for (let index = descendants.length - 1; index >= 0; index -= 1) {
      const candidate = descendants[index];
      for (const child of candidate.childNodes) {
        if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim() === text) {
          return getComputedStyle(candidate).fontSize;
        }
      }
    }
    throw new Error(`${text} text leaf is missing`);
  }, exactText);
}

async function hasSavedHost(page: Page, serverId: string): Promise<boolean> {
  return page.evaluate((expectedServerId) => {
    const hosts = JSON.parse(localStorage.getItem("@openkals:daemon-registry") ?? "[]") as Array<{
      serverId?: string;
    }>;
    return hosts.some((host) => host.serverId === expectedServerId);
  }, serverId);
}

async function visibleFilledActions(
  page: Page,
  fill: string,
): Promise<Array<{ testId: string | null; accessibleName: string | null | undefined }>> {
  return page.getByRole("button").evaluateAll(
    (elements, expectedFill) =>
      elements
        .filter((element) => {
          const bounds = element.getBoundingClientRect();
          return (
            bounds.width > 0 &&
            bounds.height > 0 &&
            getComputedStyle(element).backgroundColor === expectedFill
          );
        })
        .map((element) => ({
          testId: element.getAttribute("data-testid"),
          accessibleName: element.getAttribute("aria-label") ?? element.textContent?.trim(),
        })),
    fill,
  );
}

test.describe("Settings host page", () => {
  test("connections section shows the seeded connection endpoint", async ({ page }) => {
    const serverId = getServerId();
    const port = getE2EDaemonPort();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);

    await expectSettingsHeader(page, "Connections");
    await expectHostConnectionsCard(page, port);
  });

  test("agents section shows the inject MCP toggle", async ({ page }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);

    await openHostSection(page, serverId, "agents");
    await expectSettingsHeader(page, "Agents");
    await expectHostInjectMcpCard(page);
  });

  test("providers section shows the providers card", async ({ page }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);

    await expectHostProvidersCard(page, serverId);
    await expectSettingsHeader(page, "Providers");
  });

  test("compact provider rows keep their accessible status visible", async ({ page }) => {
    const serverId = getServerId();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(buildSettingsHostSectionRoute(serverId, "providers"));
    await expect(page.getByTestId("host-page-providers-card")).toBeVisible();

    const row = page.getByRole("button", { name: / provider details · .+/ }).first();
    await expect(row).toBeVisible();
    const accessibleName = await row.getAttribute("aria-label");
    const status = accessibleName?.match(/ provider details · (.+)$/)?.[1];
    if (!status) throw new Error(`Provider row has no concise status: ${accessibleName}`);
    await expect(row.getByText(status, { exact: true })).toBeVisible();
  });

  test("host section shows the host label and restart/remove action cards", async ({ page }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);

    await openHostSection(page, serverId, "host");
    await expectSettingsHeader(page, "Overview");
    await expectHostLabelDisplayed(page);
    await expectHostActionCards(page, serverId);
  });

  test("reserves Tangerine for host removal confirmation", async ({ page }, testInfo) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openHostSection(page, serverId, "host");
    await expectSettingsHeader(page, "Overview");
    await expectHostLabelDisplayed(page);

    const restart = page.getByTestId("host-page-restart-button");
    const remove = page.getByTestId("host-page-remove-host-button");
    await expect(restart).toBeVisible();
    await expect(remove).toBeVisible();
    const restartBackground = await backgroundColor(restart);
    const removeBackground = await backgroundColor(remove);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(restartBackground);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(removeBackground);

    await remove.click();
    const modal = page.getByTestId("remove-host-confirm-modal");
    await expect(modal).toBeVisible();
    const confirm = modal.getByTestId("remove-host-confirm");
    const cancel = modal.getByRole("button", { name: "Cancel", exact: true });
    await expect(confirm).toBeVisible();
    await expect(cancel).toBeVisible();
    const confirmBackground = await backgroundColor(confirm);
    const cancelBackground = await backgroundColor(cancel);
    expect(confirmBackground).toBe(TANGERINE_FILL);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(cancelBackground);

    const visibleTangerineActions = await visibleFilledActions(page, TANGERINE_FILL);
    expect(visibleTangerineActions).toEqual([
      { testId: "remove-host-confirm", accessibleName: "Remove" },
    ]);

    const screenshot = testInfo.outputPath("host-removal-confirmation-tangerine.png");
    await page.screenshot({ path: screenshot });
    await testInfo.attach("host-removal-confirmation-tangerine", {
      path: screenshot,
      contentType: "image/png",
    });

    await cancel.click();
    await expect(modal).not.toBeVisible();
    await expectHostLabelDisplayed(page);
    await expect(page.getByTestId("host-page-remove-host-button")).toBeVisible();

    const savedBeforeReload = await hasSavedHost(page, serverId);
    expect(savedBeforeReload).toBe(true);
    await page.evaluate(() => {
      const nonce = localStorage.getItem("@openkals:e2e-seed-nonce");
      if (!nonce) throw new Error("E2E seed nonce is missing before persistence reload");
      localStorage.setItem("@openkals:e2e-disable-default-seed-once", nonce);
    });
    await page.reload();
    const savedAfterUnseededReload = await hasSavedHost(page, serverId);
    expect(savedAfterUnseededReload).toBe(true);
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openHostSection(page, serverId, "host");
    await expectSettingsHeader(page, "Overview");
    await expectHostLabelDisplayed(page);
    await expect(page.getByTestId("host-page-remove-host-button")).toBeVisible();

    const evidence = testInfo.outputPath("host-removal-confirmation-tangerine-evidence.json");
    await writeFile(
      evidence,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          pageActions: {
            restart: { backgroundColor: restartBackground },
            remove: { backgroundColor: removeBackground },
          },
          confirmation: {
            confirm: { backgroundColor: confirmBackground },
            cancel: { backgroundColor: cancelBackground },
            visibleTangerineActions,
          },
          persistence: {
            canceled: true,
            savedBeforeReload,
            fixtureSeedBypassedOnReload: true,
            reloaded: true,
            savedAfterUnseededReload,
            reopenedThroughSettings: true,
            savedHostVisible: true,
            removeActionVisible: true,
          },
        },
        null,
        2,
      )}\n`,
    );
    await testInfo.attach("host-removal-confirmation-tangerine-evidence", {
      path: evidence,
      contentType: "application/json",
    });
  });

  test("keeps host removal confirmation accent isolated in dark compact", async ({
    page,
  }, testInfo) => {
    const serverId = getServerId();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.goto(buildSettingsHostSectionRoute(serverId, "host"));

    const restart = page.getByTestId("host-page-restart-button");
    const remove = page.getByTestId("host-page-remove-host-button");
    await expect(restart).toBeVisible();
    await expect(remove).toBeVisible();
    const restartBackground = await backgroundColor(restart);
    const removeBackground = await backgroundColor(remove);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(restartBackground);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(removeBackground);

    await remove.click();
    const modal = page.getByTestId("remove-host-confirm-modal");
    await expect(modal).toBeVisible();
    const confirm = page.getByTestId("remove-host-confirm");
    const cancel = page.getByRole("button", { name: "Cancel", exact: true }).last();
    await expect(confirm).toBeVisible();
    await expect(cancel).toBeVisible();
    const confirmBackground = await backgroundColor(confirm);
    const cancelBackground = await backgroundColor(cancel);
    expect(confirmBackground).toBe(TANGERINE_FILL);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(cancelBackground);
    const visibleTangerineActions = await visibleFilledActions(page, TANGERINE_FILL);
    expect(visibleTangerineActions).toEqual([
      { testId: "remove-host-confirm", accessibleName: "Remove" },
    ]);
    expect((await visibleFilledActions(page, LEMON_FILL)).length).toBeLessThanOrEqual(1);

    const screenshot = testInfo.outputPath("host-removal-confirmation-dark-compact.png");
    await page.screenshot({ path: screenshot });
    await testInfo.attach("host-removal-confirmation-dark-compact", {
      path: screenshot,
      contentType: "image/png",
    });
    await cancel.click();
    await expect(modal).not.toBeVisible();
    expect(await hasSavedHost(page, serverId)).toBe(true);
    await expect(page.getByTestId("host-page-remove-host-button")).toBeVisible();

    const evidence = testInfo.outputPath("host-removal-confirmation-dark-compact-evidence.json");
    await writeFile(
      evidence,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          viewport: { width: 390, height: 844 },
          colorScheme: "dark",
          pageActions: {
            restart: { backgroundColor: restartBackground },
            remove: { backgroundColor: removeBackground },
          },
          confirmation: {
            confirm: { backgroundColor: confirmBackground },
            cancel: { backgroundColor: cancelBackground },
            visibleTangerineActions,
          },
          persistence: { canceled: true, savedHostVisible: true, removeActionVisible: true },
        },
        null,
        2,
      )}\n`,
    );
    await testInfo.attach("host-removal-confirmation-dark-compact-evidence", {
      path: evidence,
      contentType: "application/json",
    });
  });

  test("keeps host removal confirmation reachable at compact high text and in grayscale", async ({
    page,
  }, testInfo) => {
    const serverId = getServerId();
    await page.addInitScript(() => {
      const key = "@openkals:app-settings";
      const current = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...current, theme: "auto", uiBaseFontSize: 21 }));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto(buildSettingsHostSectionRoute(serverId, "host"));

    const restart = page.getByTestId("host-page-restart-button");
    const remove = page.getByTestId("host-page-remove-host-button");
    await expect(restart).toBeVisible();
    await expect(remove).toBeVisible();
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(await backgroundColor(restart));
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(await backgroundColor(remove));
    await remove.click();

    const modal = page.getByTestId("remove-host-confirm-modal");
    const confirm = page.getByTestId("remove-host-confirm");
    const cancel = page.getByRole("button", { name: "Cancel", exact: true }).last();
    await expect(modal).toBeVisible();
    await expect(confirm).toBeInViewport();
    await expect(cancel).toBeInViewport();
    await expect(confirm).toHaveAccessibleName("Remove");
    const confirmFontSize = await visibleTextFontSize(confirm, "Remove");
    expect(Number.parseFloat(confirmFontSize)).toBeGreaterThanOrEqual(20);
    expect(await backgroundColor(confirm)).toBe(TANGERINE_FILL);
    expect([LEMON_FILL, TANGERINE_FILL]).not.toContain(await backgroundColor(cancel));
    expect(await visibleFilledActions(page, TANGERINE_FILL)).toEqual([
      { testId: "remove-host-confirm", accessibleName: "Remove" },
    ]);

    const screenshot = testInfo.outputPath("host-removal-confirmation-compact-high-text.png");
    await page.screenshot({ path: screenshot });
    await testInfo.attach("host-removal-confirmation-compact-high-text", {
      path: screenshot,
      contentType: "image/png",
    });
    await page.addStyleTag({ content: "html { filter: grayscale(1); }" });
    const grayscale = testInfo.outputPath(
      "host-removal-confirmation-compact-high-text-grayscale.png",
    );
    await page.screenshot({ path: grayscale });
    await testInfo.attach("host-removal-confirmation-compact-high-text-grayscale", {
      path: grayscale,
      contentType: "image/png",
    });

    await cancel.click();
    await expect(modal).not.toBeVisible();
    expect(await hasSavedHost(page, serverId)).toBe(true);
    await expect(page.getByTestId("host-page-remove-host-button")).toBeVisible();

    const evidence = testInfo.outputPath("host-removal-confirmation-compact-high-text.json");
    await writeFile(
      evidence,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          viewport: { width: 390, height: 844 },
          colorScheme: "light",
          uiBaseFontSize: 21,
          confirmFontSize,
          soleTangerineAction: "remove-host-confirm",
          grayscale: "CSS-filter simulation",
          canceled: true,
          savedHostVisible: true,
        },
        null,
        2,
      )}\n`,
    );
    await testInfo.attach("host-removal-confirmation-compact-high-text-evidence", {
      path: evidence,
      contentType: "application/json",
    });
  });

  test("a failed remote daemon update remains visible in the host UI", async ({
    page,
    outdatedDaemon,
  }) => {
    await seedSavedSettingsHosts(page, [outdatedDaemon]);
    await page.reload();
    await openSettings(page);
    await openSettingsHost(page, outdatedDaemon.serverId);
    await openHostSection(page, outdatedDaemon.serverId, "host");

    page.once("dialog", (dialog) => dialog.accept());
    const updateButton = page.getByTestId("host-page-update-button");
    await updateButton.click();

    await expect(
      updateButton.filter({ hasText: /Preparing update|Downloading packages|Installing/ }),
    ).toBeDisabled();

    const updateFailure = page.getByTestId("host-page-update-error");
    await expect(updateFailure).toBeVisible();
    await expect(updateFailure).toContainText("Update failed");
    await expect(updateFailure).toContainText("Failed to update the daemon:");
    await expect(updateButton).toBeEnabled();
  });

  test("clicking the label pencil reveals the inline editor", async ({ page }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openHostSection(page, serverId, "host");

    await expectHostLabelDisplayed(page);
    await clickEditHostLabel(page);
    await expectHostLabelEditMode(page, TEST_HOST_LABEL);
  });

  test("host section does not render daemon lifecycle controls for a remote daemon", async ({
    page,
  }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openHostSection(page, serverId, "host");

    // TODO: add a local-daemon fixture for positive daemon lifecycle coverage.
    await expectHostNoDaemonLifecycleRow(page);
  });

  test("settings sidebar exposes the flat App and Host section rows", async ({ page }) => {
    await gotoAppShell(page);
    await openSettings(page);

    await expectRetiredSidebarSectionsAbsent(page);
  });

  test("navigating to /settings/hosts/[serverId] redirects to the connections section", async ({
    page,
  }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await page.goto(`/settings/hosts/${encodeURIComponent(serverId)}`);

    await expectHostPageVisible(page, serverId);
    await expectSettingsHeader(page, "Connections");
    await openHostSection(page, serverId, "host");
    await expectHostLabelDisplayed(page);
    await expectHostActionCards(page, serverId);
  });
});
