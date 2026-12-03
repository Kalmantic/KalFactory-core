import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openSettingsSection } from "../support/helpers/settings";

const settingsKey = "@openkals:app-settings";

interface FailedWrite {
  key: string;
  value: string;
}

async function rejectNextSizeWrite(
  page: import("@playwright/test").Page,
  requestedField: string,
  requestedValue: number,
) {
  await page.evaluate(
    ({ key, field, value }) => {
      const original = Storage.prototype.setItem;
      const scope = window as Window & {
        appearanceSizeFailure?: { attempts: FailedWrite[]; restore: () => void };
      };
      const attempts: FailedWrite[] = [];
      scope.appearanceSizeFailure = {
        attempts,
        restore: () => {
          Storage.prototype.setItem = original;
        },
      };
      let rejected = false;
      Storage.prototype.setItem = function setItem(candidateKey, candidateValue) {
        if (!rejected && candidateKey === key && JSON.parse(candidateValue)[field] === value) {
          rejected = true;
          attempts.push({ key: candidateKey, value: candidateValue });
          throw new Error("one-shot app-settings storage failure");
        }
        return original.call(this, candidateKey, candidateValue);
      };
    },
    { key: settingsKey, field: requestedField, value: requestedValue },
  );
}

async function failedWrites(page: import("@playwright/test").Page): Promise<FailedWrite[]> {
  return page.evaluate(
    () =>
      (window as Window & { appearanceSizeFailure?: { attempts: FailedWrite[] } })
        .appearanceSizeFailure?.attempts ?? [],
  );
}

test("a failed Appearance size save restores the saved value and offers scoped recovery", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  expect(getE2EDaemonPort()).not.toBe(6767);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const artifactRoot = testInfo.outputPath("appearance-size-save-failure");
  await mkdir(artifactRoot, { recursive: true });
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const capture = async (file: string) => {
    const image = await page.screenshot({ path: path.join(artifactRoot, file), fullPage: true });
    screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
  };

  await page.goto("/settings");
  await openSettingsSection(page, "appearance");
  const size = page.getByLabel("Size", { exact: true });
  const code = page.getByLabel("Code font size", { exact: true });
  await expect(size).toHaveValue("14");
  await size.fill("15");
  await code.focus();
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
        settingsKey,
      ),
    )
    .toBe(15);
  await expect(size).toHaveValue("15");
  await expect(code).toHaveValue("12");
  const savedBefore = await page.evaluate((key) => localStorage.getItem(key), settingsKey);

  await rejectNextSizeWrite(page, "uiBaseFontSize", 19);
  await size.fill("19");
  await code.focus();
  const sizeFailure = page.getByTestId("appearance-size-save-error");
  await expect(sizeFailure).toContainText("Size 19 px wasn't saved.");
  await expect(size).toHaveValue("15");
  await expect(code).toBeFocused();
  expect(await failedWrites(page)).toEqual([
    { key: settingsKey, value: expect.stringContaining('"uiBaseFontSize":19') },
  ]);
  expect(await page.evaluate((key) => localStorage.getItem(key), settingsKey)).toBe(savedBefore);
  expect(pageErrors).toEqual([]);
  await capture("size-failed.png");

  await sizeFailure.getByRole("button", { name: "Retry" }).click();
  await expect(sizeFailure).not.toBeVisible();
  await expect(size).toHaveValue("19");
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
        settingsKey,
      ),
    )
    .toBe(19);
  await page.reload();
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("19");
  await expect(code).toHaveValue("12");

  await rejectNextSizeWrite(page, "codeFontSize", 18);
  await code.fill("18");
  await size.focus();
  const codeFailure = page.getByTestId("appearance-code-size-save-error");
  await expect(codeFailure).toContainText("Code size 18 px wasn't saved.");
  await expect(code).toHaveValue("12");
  await expect(size).toBeFocused();
  expect(await failedWrites(page)).toEqual([
    { key: settingsKey, value: expect.stringContaining('"codeFontSize":18') },
  ]);
  expect(pageErrors).toEqual([]);
  await codeFailure.scrollIntoViewIfNeeded();
  await capture("code-failed.png");
  await codeFailure.getByRole("button", { name: "Dismiss" }).click();
  await expect(codeFailure).not.toBeVisible();
  await openSettingsSection(page, "general");
  await openSettingsSection(page, "appearance");
  await expect(code).toHaveValue("12");
  await page.reload();
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("19");
  await expect(code).toHaveValue("12");
  await capture("after-reload.png");
  expect(pageErrors).toEqual([]);

  // Geometry-only audit of the reserved status slot at high text scale. The
  // component test above proves real pending behavior; this DOM insertion only
  // measures the same text in the real browser layout without a timing race.
  await size.fill("21");
  await code.focus();
  await expect(size).toHaveValue("21");
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
        settingsKey,
      ),
    )
    .toBe(21);
  // Web deliberately keys the Appearance numeric theme boundary. Reload after
  // the successful repaint before auditing compact status-slot geometry.
  await page.reload();
  await openSettingsSection(page, "appearance");
  await page.setViewportSize({ width: 390, height: 844 });
  const compactGeometry = await page.evaluate(() => {
    const status = document.querySelector('[data-testid="appearance-size-saving-status"]');
    const codeElement = document.querySelector('input[aria-label="Code font size"]');
    if (!status || !codeElement) throw new Error("Missing Appearance size status or Code input");
    const before = codeElement.getBoundingClientRect().top;
    status.textContent = "Saving...";
    const during = codeElement.getBoundingClientRect().top;
    const contentWidth = document.documentElement.scrollWidth;
    const viewportWidth = window.innerWidth;
    const statusWidth = status.getBoundingClientRect().width;
    status.textContent = "";
    return { before, during, contentWidth, viewportWidth, statusWidth };
  });
  expect(compactGeometry.during).toBe(compactGeometry.before);
  expect(compactGeometry.contentWidth).toBeLessThanOrEqual(compactGeometry.viewportWidth);
  expect(compactGeometry.statusWidth).toBe(96);
  await capture("compact-21px-reserved-status.png");

  const sourceFiles = [
    "src/screens/settings/appearance/appearance-section.tsx",
    "src/screens/settings/appearance/font-size-drafts.ts",
    "e2e/browser/appearance-font-size-save-failure.spec.ts",
  ];
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      sourceFiles.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(path.join(process.cwd(), file)))
          .digest("hex"),
      ]),
    ),
  );
  await writeFile(
    path.join(artifactRoot, "completion.json"),
    JSON.stringify(
      {
        case: "TC-118 Appearance Size and Code size rejected durable writes",
        outcome: "passed",
        daemonPort: getE2EDaemonPort(),
        finalSaved: await page.evaluate((key) => localStorage.getItem(key), settingsKey),
        pageErrors,
        screenshots,
        compactGeometry,
        sourceSha256,
      },
      null,
      2,
    ),
  );
});
