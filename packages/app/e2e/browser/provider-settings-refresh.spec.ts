import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MODEL_ID_REASON_CELLS = [
  { name: "compact-light", viewport: MOBILE_VIEWPORT, theme: "light" },
  { name: "compact-dark", viewport: MOBILE_VIEWPORT, theme: "dark" },
  { name: "wide-light", viewport: { width: 1280, height: 900 }, theme: "light" },
  { name: "wide-dark", viewport: { width: 1280, height: 900 }, theme: "dark" },
] as const;
const DUPLICATE_MODEL_ID = "si-08-duplicate-model-id";
const DUPLICATE_REASON = "Model ID already added";
const DUPLICATE_REASON_CELLS = [
  { name: "light-wide", viewport: { width: 1280, height: 900 }, theme: "light", fontSize: 14 },
  { name: "dark-wide", viewport: { width: 1280, height: 900 }, theme: "dark", fontSize: 14 },
  { name: "light-compact", viewport: MOBILE_VIEWPORT, theme: "light", fontSize: 14 },
  { name: "dark-compact", viewport: MOBILE_VIEWPORT, theme: "dark", fontSize: 14 },
  { name: "light-compact-high-text", viewport: MOBILE_VIEWPORT, theme: "light", fontSize: 21 },
  { name: "dark-compact-high-text", viewport: MOBILE_VIEWPORT, theme: "dark", fontSize: 21 },
] as const;

async function sha256(filename: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
}

async function openMockAgentAtMobileBreakpoint(page: Page) {
  await page.setViewportSize(MOBILE_VIEWPORT);
  const session = await seedMockAgentWorkspace({
    repoPrefix: "provider-sheet-stack-",
    title: "Provider sheet stack e2e",
  });
  await openAgentRoute(page, session);
  await expectComposerVisible(page);
  await expect(page.getByRole("button", { name: /Select model/ })).toBeVisible({
    timeout: 30_000,
  });
  return session;
}

async function openProviderSettingsFromModelSelector(page: Page) {
  await page.getByRole("button", { name: /Select model/ }).click();
  const configuration = page.getByTestId("agent-controls-model-sheet");
  await expect(configuration).toBeVisible({ timeout: 10_000 });
  await page.getByTestId("agent-controls-model").click();

  const modelBrowser = page.getByTestId("agent-controls-model-browser-sheet");
  await expect(modelBrowser).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: /Open .* settings/ }).click();
  await expect(page.getByTestId("provider-settings-sheet")).toBeVisible({ timeout: 10_000 });
}

async function expectModelBrowserVisible(page: Page) {
  await expect(page.getByTestId("agent-controls-model-browser-sheet")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: /Open .* settings/ })).toBeVisible();
}

async function closeTopSheet(page: Page) {
  const closeTarget = page.getByLabel("Close", { exact: true }).last();
  if (await closeTarget.isVisible().catch(() => false)) {
    await closeTarget.click({ force: true });
    return;
  }

  const handle = page.getByRole("slider", { name: "Bottom sheet handle" }).last();
  const handleBox = await handle.boundingBox();
  if (!handleBox) {
    throw new Error("Bottom sheet handle was not measurable");
  }
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 400, { steps: 8 });
  await page.mouse.up();
}

async function closeSheetByHeaderButton(page: Page, testId: string) {
  const sheet = page.getByTestId(testId);
  await sheet.getByLabel("Close", { exact: true }).click();
  await expect(sheet).not.toBeVisible({ timeout: 10_000 });
}

async function expectOverlayAbove(page: Page, frontTestId: string, backTestId: string) {
  const frontCoversBack = await page.evaluate(
    ({ frontTestId: frontId, backTestId: backId }) => {
      const front = document.querySelector(`[data-testid="${frontId}"]`);
      const back = document.querySelector(`[data-testid="${backId}"]`);
      if (!(front instanceof HTMLElement) || !(back instanceof HTMLElement)) return false;

      const frontRect = front.getBoundingClientRect();
      const backRect = back.getBoundingClientRect();
      const left = Math.max(frontRect.left, backRect.left);
      const right = Math.min(frontRect.right, backRect.right);
      const top = Math.max(frontRect.top, backRect.top);
      const bottom = Math.min(frontRect.bottom, backRect.bottom);
      if (left >= right || top >= bottom) return false;

      const topElement = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return topElement != null && front.contains(topElement);
    },
    { frontTestId, backTestId },
  );
  expect(frontCoversBack).toBe(true);
}

async function hasFocusWithin(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => element.contains(document.activeElement));
}

async function expectProviderSettingsVisible(page: Page) {
  await expect(page.getByTestId("provider-settings-sheet")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Add model" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Diagnostic", exact: true })).toBeVisible();
}

async function exerciseProviderSettingsStack(page: Page) {
  await expectProviderSettingsVisible(page);

  await page.getByRole("button", { name: "Add model" }).click();
  await expect(page.getByTestId("add-custom-model-sheet")).toBeVisible({ timeout: 10_000 });
  await closeSheetByHeaderButton(page, "add-custom-model-sheet");
  await expect(page.getByPlaceholder("e.g. openai/gpt-5")).not.toBeVisible({ timeout: 10_000 });
  await expectProviderSettingsVisible(page);

  await page.getByRole("button", { name: "Diagnostic", exact: true }).click();
  await expect(page.getByTestId("provider-diagnostic-sheet")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: /Refresh diagnostic/ }).click();
  await expect(page.getByTestId("provider-diagnostic-sheet")).toBeVisible({ timeout: 10_000 });
  await closeSheetByHeaderButton(page, "provider-diagnostic-sheet");
  await expectProviderSettingsVisible(page);

  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expectProviderSettingsVisible(page);
}

test.describe("provider settings overlay stack", () => {
  test("Add custom model explains a missing Model ID and saves a valid one", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const configClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const initialModels =
      (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
    const modelId = "si-08-local-model";

    try {
      await page.goto(buildSettingsHostSectionRoute(getServerId(), "providers"));
      const sheet = page.getByTestId("add-custom-model-sheet");
      const input = page.getByPlaceholder("e.g. openai/gpt-5");
      const add = page.getByRole("button", { name: "Add", exact: true }).last();
      const reason = page.getByText("Model ID is required", { exact: true });

      for (const cell of MODEL_ID_REASON_CELLS) {
        await page.setViewportSize(cell.viewport);
        await page.evaluate((theme) => {
          const key = "@openkals:app-settings";
          const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
          localStorage.setItem(key, JSON.stringify({ ...saved, theme }));
        }, cell.theme);
        await page.reload();
        await expect(page.getByTestId("host-page-providers-card")).toBeVisible();
        await page.getByRole("button", { name: /^Claude.* provider details/ }).click();
        await expect(page.getByTestId("provider-settings-sheet")).toBeVisible();
        await page.getByRole("button", { name: "Add model" }).click();
        await expect(sheet).toBeVisible();
        await expect(add).toBeDisabled();
        await expect(reason).toBeVisible();
        const reasonId = await reason.getAttribute("id");
        if (!reasonId) throw new Error("Model ID required reason has no accessible ID");
        await expect(add).toHaveAttribute("aria-describedby", reasonId);
        await expect
          .poll(async () => {
            const bounds = await reason.boundingBox();
            return (
              bounds !== null && bounds.y >= 0 && bounds.y + bounds.height <= cell.viewport.height
            );
          })
          .toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(`${cell.name}.png`),
          animations: "disabled",
        });
      }

      await input.fill("   ");
      await expect(add).toBeDisabled();
      await expect(reason).toBeVisible();
      await input.press("Enter");
      await add.dispatchEvent("click");
      const afterBlocked =
        (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
      expect(afterBlocked).toEqual(initialModels);

      await input.fill(`  ${modelId}  `);
      await expect(add).toBeEnabled();
      await expect(reason).toBeHidden();
      expect(await add.getAttribute("aria-describedby")).toBeNull();
      await add.click();
      await expect(sheet).not.toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole("button", { name: `Remove ${modelId}` })).toBeVisible();
      await expect
        .poll(
          async () =>
            (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels,
        )
        .toContainEqual({ id: modelId, label: modelId });
      const afterSaved =
        (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
      await writeFile(
        testInfo.outputPath("public-config-audit.json"),
        JSON.stringify({ before: initialModels, afterBlocked, afterSaved }, null, 2),
      );
    } finally {
      try {
        await configClient.patchDaemonConfig({
          providers: { claude: { additionalModels: initialModels } },
        });
      } finally {
        await configClient.close();
      }
    }
  });

  // The single public-config fixture owns all six responsive cells and their cleanup evidence.
  // eslint-disable-next-line complexity
  test("Add custom model explains an exact provider-scoped duplicate Model ID", async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const hostRoot = path.resolve(__dirname, "../../../..");
    const componentSource = path.join(
      hostRoot,
      "packages/app/src/components/provider-diagnostic-sheet.tsx",
    );
    const localeCodes = ["en", "ar", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"];
    const localeSha256 = Object.fromEntries(
      await Promise.all(
        localeCodes.map(async (locale) => [
          locale,
          await sha256(path.join(hostRoot, `packages/app/src/i18n/resources/${locale}.ts`)),
        ]),
      ),
    );
    const audit = {
      completed: false,
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
      source: {
        hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: hostRoot,
          encoding: "utf8",
        }).trim(),
        componentSha256: await sha256(componentSource),
        specSha256: await sha256(__filename),
        localeSha256,
      },
      initialModels: [] as Array<{ id: string; label: string }>,
      seededModels: [] as Array<{ id: string; label: string }>,
      afterBlocked: [] as Array<{ id: string; label: string }>,
      afterRestore: [] as Array<{ id: string; label: string }>,
      cells: [] as Array<Record<string, unknown>>,
      daemonLog: null as string | null,
      failure: null as string | null,
      cleanupErrors: [] as string[],
    };
    const configClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    let failure: unknown = null;
    try {
      expect(audit.daemonPort).not.toBe(6767);
      const initialModels =
        (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
      audit.initialModels = initialModels;
      expect(initialModels.some((model) => model.id === DUPLICATE_MODEL_ID)).toBe(false);
      const seededModels = [
        ...initialModels,
        { id: DUPLICATE_MODEL_ID, label: DUPLICATE_MODEL_ID },
      ];
      await configClient.patchDaemonConfig({
        providers: { claude: { additionalModels: seededModels } },
      });
      audit.seededModels =
        (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
      expect(audit.seededModels).toEqual(seededModels);

      for (const cell of DUPLICATE_REASON_CELLS) {
        await page.setViewportSize(cell.viewport);
        await page.goto(buildSettingsHostSectionRoute(getServerId(), "providers"));
        await page.evaluate(
          ({ theme, fontSize }) => {
            const key = "@openkals:app-settings";
            const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
            localStorage.setItem(
              key,
              JSON.stringify({ ...saved, theme, uiBaseFontSize: fontSize }),
            );
          },
          { theme: cell.theme, fontSize: cell.fontSize },
        );
        await page.reload();
        await expect(page.getByTestId("host-page-providers-card")).toBeVisible();
        await page.getByRole("button", { name: /^Claude.* provider details/ }).click();
        await expect(page.getByTestId("provider-settings-sheet")).toBeVisible();
        await page.getByRole("button", { name: "Add model" }).click();
        const sheet = page.getByTestId("add-custom-model-sheet");
        await expect(sheet).toBeVisible();
        const input = page.getByPlaceholder("e.g. openai/gpt-5");
        const add = page.getByRole("button", { name: "Add", exact: true }).last();
        const required = page.getByTestId("add-custom-model-required-reason");
        const duplicate = page.getByTestId("add-custom-model-duplicate-reason");
        await expect(required).toBeVisible();
        await input.fill(`  ${DUPLICATE_MODEL_ID}  `);
        await expect(add).toBeDisabled();
        await add.scrollIntoViewIfNeeded();
        const screenshotPath = testInfo.outputPath(`${cell.name}-duplicate.png`);
        const screenshot = await page.screenshot({ path: screenshotPath, animations: "disabled" });
        const duplicateCount = await duplicate.count();
        audit.cells.push({
          ...cell,
          screenshotPath,
          screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
          duplicateCount,
          requiredCount: await required.count(),
          addDisabled: await add.isDisabled(),
          addBounds: await add.boundingBox(),
          reasonBounds: duplicateCount ? await duplicate.boundingBox() : null,
        });
        await expect(duplicate).toBeVisible();
        await expect(duplicate).toHaveText(DUPLICATE_REASON);
        await expect(required).toBeHidden();
        const reasonId = await duplicate.getAttribute("id");
        if (!reasonId) throw new Error("Duplicate Model ID reason has no accessible ID");
        await expect(add).toHaveAttribute("aria-describedby", reasonId);
        await expect(add).toBeInViewport();
        await expect(duplicate).toBeInViewport();
        await input.press("Enter");
        await add.dispatchEvent("click");
        audit.afterBlocked =
          (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
        expect(audit.afterBlocked).toEqual(seededModels);

        await input.fill(`${DUPLICATE_MODEL_ID}-new`);
        await expect(add).toBeEnabled();
        await expect(duplicate).toBeHidden();
        await expect(required).toBeHidden();
        await expect(add).not.toHaveAttribute("aria-describedby", /.+/);
        await input.fill("   ");
        await expect(add).toBeDisabled();
        await expect(required).toBeVisible();
        await expect(duplicate).toBeHidden();
      }
      audit.completed = true;
    } catch (error) {
      failure = error;
      audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    } finally {
      try {
        await configClient.patchDaemonConfig({
          providers: { claude: { additionalModels: audit.initialModels } },
        });
        audit.afterRestore =
          (await configClient.getDaemonConfig()).config.providers?.claude?.additionalModels ?? [];
        if (JSON.stringify(audit.afterRestore) !== JSON.stringify(audit.initialModels)) {
          audit.cleanupErrors.push("Public config did not restore initial additionalModels");
        }
      } catch (error) {
        audit.cleanupErrors.push(`config restore: ${String(error)}`);
      }
      try {
        await configClient.close();
      } catch (error) {
        audit.cleanupErrors.push(`config client close: ${String(error)}`);
      }
      if (audit.daemonHome) {
        try {
          const target = testInfo.outputPath("daemon.log");
          await copyFile(path.join(audit.daemonHome, "daemon.log"), target);
          audit.daemonLog = target;
        } catch (error) {
          audit.cleanupErrors.push(`daemon log copy: ${String(error)}`);
        }
      }
      await writeFile(
        testInfo.outputPath("duplicate-model-id-audit.json"),
        `${JSON.stringify(audit, null, 2)}\n`,
      );
    }
    if (failure) throw failure;
    expect(audit.cleanupErrors).toEqual([]);
  });

  test("provider settings covers the desktop model selector without closing it", async ({
    page,
  }) => {
    const session = await seedMockAgentWorkspace({
      repoPrefix: "provider-modal-layer-",
      title: "Provider modal layer e2e",
    });

    try {
      await openAgentRoute(page, session);
      await expectComposerVisible(page);

      await page.getByRole("button", { name: /Select model/ }).click();
      const selector = page.getByTestId("combobox-desktop-container");
      await expect(selector).toBeVisible({ timeout: 10_000 });
      const searchInput = page.getByRole("textbox", { name: /search models/i });
      await expect(searchInput).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect.poll(() => hasFocusWithin(selector)).toBe(true);

      await page.keyboard.press("Shift+?");
      const shortcuts = page.getByTestId("keyboard-shortcuts-dialog");
      await expect(shortcuts).toBeVisible({ timeout: 10_000 });
      await expect(page.getByPlaceholder("Search shortcuts")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(shortcuts).not.toBeVisible({ timeout: 10_000 });
      await expect(selector).toBeVisible();

      await page.keyboard.press("ControlOrMeta+K");
      const commandCenter = page.getByTestId("command-center-panel");
      await expect(commandCenter).toBeVisible({ timeout: 10_000 });
      await expect(commandCenter.getByTestId("command-center-input")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(commandCenter).not.toBeVisible({ timeout: 10_000 });
      await expect(selector).toBeVisible();

      await page.keyboard.press("ControlOrMeta+K");
      await expect(commandCenter).toBeVisible({ timeout: 10_000 });
      await commandCenter.getByTestId("command-center-input").fill("add project");
      await commandCenter.getByText("Add project", { exact: true }).click();
      const addProject = page.getByTestId("add-project-flow");
      await expect(addProject).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await expect(addProject).not.toBeVisible({ timeout: 10_000 });
      await expect(selector).toBeVisible();

      const settingsButton = page.getByTestId("selector-header-settings-mock");
      await settingsButton.click();

      const settings = page.getByTestId("provider-settings-sheet");
      await expect(settings).toBeVisible({ timeout: 10_000 });
      await expectOverlayAbove(page, "provider-settings-sheet", "combobox-desktop-container");

      await page.keyboard.press("Escape");
      await expect(settings).not.toBeVisible({ timeout: 10_000 });
      await expect(selector).toBeVisible();
      await expect(settingsButton).toBeFocused();
    } finally {
      await session.cleanup();
    }
  });

  test("provider settings and children close back through the model browser to configuration", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const session = await openMockAgentAtMobileBreakpoint(page);

    try {
      await openProviderSettingsFromModelSelector(page);
      await exerciseProviderSettingsStack(page);
      await closeSheetByHeaderButton(page, "provider-settings-sheet");

      await expectModelBrowserVisible(page);
      await page.getByRole("button", { name: /Open .* settings/ }).click();
      await expect(page.getByTestId("provider-settings-sheet")).toBeVisible({ timeout: 10_000 });
      await exerciseProviderSettingsStack(page);
      await closeSheetByHeaderButton(page, "provider-settings-sheet");

      await expectModelBrowserVisible(page);
      await closeTopSheet(page);
      await expect(page.getByTestId("agent-controls-model-browser-sheet")).not.toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByTestId("agent-controls-settings-list")).toBeVisible();
      await closeTopSheet(page);
    } finally {
      await session.cleanup();
    }
  });
});
