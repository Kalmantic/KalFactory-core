import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openSettingsSection } from "../support/helpers/settings";

const settingsKey = "@openkals:app-settings";

async function savedSizes(page: import("@playwright/test").Page) {
  return page.evaluate((key) => {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    return { size: stored.uiBaseFontSize, codeSize: stored.codeFontSize };
  }, settingsKey);
}

test("Appearance sizes save on section exit and normalize invalid drafts", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  expect(getE2EDaemonPort()).not.toBe(6767);

  const artifactRoot = testInfo.outputPath("appearance-size-exit");
  await mkdir(artifactRoot, { recursive: true });
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const capture = async (file: string) => {
    const image = await page.screenshot({ path: path.join(artifactRoot, file), fullPage: true });
    screenshots.push({ file, sha256: createHash("sha256").update(image).digest("hex") });
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/settings");
  await openSettingsSection(page, "appearance");

  const size = page.getByLabel("Size", { exact: true });
  const codeSize = page.getByLabel("Code font size", { exact: true });
  const initialCodeSize = Number(await codeSize.inputValue());
  expect(initialCodeSize).toBeGreaterThan(0);

  await size.fill("19");
  await capture("size-draft.png");
  await openSettingsSection(page, "general");
  await expect.poll(() => savedSizes(page)).toEqual({ size: 19, codeSize: initialCodeSize });
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("19");

  await codeSize.fill("18");
  await openSettingsSection(page, "general");
  await expect.poll(() => savedSizes(page)).toEqual({ size: 19, codeSize: 18 });
  await openSettingsSection(page, "appearance");
  await capture("both-after-return.png");

  await size.fill("");
  await openSettingsSection(page, "general");
  await expect.poll(() => savedSizes(page)).toEqual({ size: 19, codeSize: 18 });
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("19");

  await codeSize.fill("999");
  await openSettingsSection(page, "general");
  await expect.poll(() => savedSizes(page)).toEqual({ size: 19, codeSize: 22 });
  await page.reload();
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("19");
  await expect(codeSize).toHaveValue("22");
  await capture("after-reload-and-clamp.png");

  const sourceFiles = [
    "src/screens/settings/appearance/appearance-section.tsx",
    "src/screens/settings/appearance/font-size-drafts.ts",
    "e2e/browser/appearance-font-size-exit.spec.ts",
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
        case: "TC-118 Appearance font-size browser route exit",
        daemonPort: getE2EDaemonPort(),
        outcome: "passed",
        finalSavedSizes: await savedSizes(page),
        screenshots,
        sourceSha256,
      },
      null,
      2,
    ),
  );
});

test("compact Dark Appearance keeps 21px controls and return navigation reachable", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  expect(getE2EDaemonPort()).not.toBe(6767);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/settings");
  await openSettingsSection(page, "appearance");

  const size = page.getByLabel("Size", { exact: true });
  const codeSize = page.getByLabel("Code font size", { exact: true });
  await size.fill("21");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await openSettingsSection(page, "appearance");
  await expect(size).toHaveValue("21");

  await codeSize.fill("22");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await openSettingsSection(page, "appearance");
  await expect(codeSize).toHaveValue("22");
  await expect.poll(() => savedSizes(page)).toEqual({ size: 21, codeSize: 22 });
  const geometry = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    contentWidth: document.documentElement.scrollWidth,
  }));
  expect(geometry.contentWidth).toBeLessThanOrEqual(geometry.viewportWidth);

  const artifactRoot = testInfo.outputPath("appearance-size-compact-dark");
  await mkdir(artifactRoot, { recursive: true });
  const sizeImage = await page.screenshot({
    path: path.join(artifactRoot, "appearance-size-21px-dark.png"),
    fullPage: true,
  });
  await codeSize.scrollIntoViewIfNeeded();
  await expect(codeSize).toBeVisible();
  const codeImage = await page.screenshot({
    path: path.join(artifactRoot, "appearance-code-22px-dark.png"),
    fullPage: true,
  });
  await writeFile(
    path.join(artifactRoot, "completion.json"),
    JSON.stringify(
      {
        case: "TC-118 compact Dark Appearance at 21px",
        daemonPort: getE2EDaemonPort(),
        outcome: "passed",
        savedSizes: await savedSizes(page),
        geometry,
        screenshots: [
          {
            file: "appearance-size-21px-dark.png",
            sha256: createHash("sha256").update(sizeImage).digest("hex"),
          },
          {
            file: "appearance-code-22px-dark.png",
            sha256: createHash("sha256").update(codeImage).digest("hex"),
          },
        ],
        testSourceSha256: createHash("sha256")
          .update(
            await readFile(
              path.join(process.cwd(), "e2e/browser/appearance-font-size-exit.spec.ts"),
            ),
          )
          .digest("hex"),
      },
      null,
      2,
    ),
  );
});
