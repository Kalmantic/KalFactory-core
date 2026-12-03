import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const CODE = 'const answer = "yes";\n  return answer;';
const LABEL = "Copy code";

function contrastRatio(foreground: string, background: string): number {
  const luminance = (value: string) => {
    const rgb = value
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!rgb || rgb.length !== 3) throw new Error(`Expected RGB color: ${value}`);
    return rgb
      .map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      })
      .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  };
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

test("code-copy action has a desktop tooltip without changing copy behavior", async ({
  context,
  page,
  projectOwnership,
}, testInfo) => {
  void projectOwnership;
  const artifacts = path.join(testInfo.outputDir, "highlighted-code-copy-tooltip");
  await mkdir(artifacts, { recursive: true });
  const source = path.join(process.cwd(), "src/components/highlighted-code-block.tsx");
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "highlighted-code-copy-tooltip-",
    title: "Highlighted code copy tooltip",
    initialPrompt: "Render code.",
    featureValues: { mockAssistantResponse: `\`\`\`typescript\n${CODE}\n\`\`\`` },
  });
  let cleanupError: string | null = null;
  const daemonPort = Number(getE2EDaemonPort());
  const screenshots: Array<{ file: string; sha256: string }> = [];
  const observations: Array<Record<string, unknown>> = [];
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await agent.client.waitForAgentUpsert(
      agent.agentId,
      (snapshot) => snapshot.status === "idle",
      30_000,
    );
    expect(daemonPort).not.toBe(6767);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await openAgentRoute(page, agent);
      const fence = page.locator('[data-openkals-markdown-language="typescript"]');
      const button = fence.getByRole("button");
      await expect(button).toBeAttached();
      await expect(button).toHaveAccessibleName(LABEL);
      const initialBounds = await button.boundingBox();
      await fence.hover();
      await expect(button).toBeVisible();
      await button.hover();
      const tooltip = page.locator("#overlay-root").getByText(LABEL, { exact: true });
      await expect(tooltip).toBeVisible({ timeout: 5_000 });
      const paint = await tooltip.evaluate((element) => {
        const surface = element.parentElement;
        const bounds = surface?.getBoundingClientRect();
        return {
          color: getComputedStyle(element).color,
          background: getComputedStyle(surface!).backgroundColor,
          opacity: getComputedStyle(surface!).opacity,
          bounds,
        };
      });
      expect(paint.opacity).toBe("1");
      expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
      expect(paint.bounds?.left).toBeGreaterThanOrEqual(0);
      expect(await button.boundingBox()).toEqual(initialBounds);
      const file = `${theme}-hover.png`;
      const bytes = await page.screenshot({ path: path.join(artifacts, file) });
      screenshots.push({ file, sha256: createHash("sha256").update(bytes).digest("hex") });
      await page.mouse.move(2, 2);
      await expect(tooltip).toHaveCount(0);
      await expect(button).toHaveCSS("opacity", "0");
      for (let index = 0; index < 100; index += 1) {
        await page.keyboard.press("Tab");
        if (await button.evaluate((element) => document.activeElement === element)) break;
      }
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("opacity", "1");
      await expect(tooltip).toBeVisible({ timeout: 5_000 });
      const focusOutline = await button.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          color: style.outlineColor,
          width: style.outlineWidth,
          style: style.outlineStyle,
          offset: style.outlineOffset,
        };
      });
      expect(focusOutline).toMatchObject({ width: "2px", style: "solid", offset: "2px" });
      expect(focusOutline.color).not.toBe("rgb(0, 95, 204)");
      const focusFile = `${theme}-focus.png`;
      const focusBytes = await page.screenshot({ path: path.join(artifacts, focusFile) });
      screenshots.push({
        file: focusFile,
        sha256: createHash("sha256").update(focusBytes).digest("hex"),
      });
      observations.push({ theme, paint, focusOutline, buttonBounds: await button.boundingBox() });
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
    }
    const fence = page.locator('[data-openkals-markdown-language="typescript"]');
    const button = fence.getByRole("button");
    const tooltip = page.locator("#overlay-root").getByText(LABEL, { exact: true });
    for (let index = 0; index < 100; index += 1) {
      await page.keyboard.press("Tab");
      if (await button.evaluate((element) => document.activeElement === element)) break;
    }
    await expect(button).toBeFocused();
    await expect(button).toHaveCSS("opacity", "1");
    await expect(tooltip).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await button.click();
    await expect(button).toHaveAttribute("aria-label", "Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
    await expect(button).toHaveAttribute("aria-label", LABEL, { timeout: 3_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentRoute(page, agent);
    const compactButton = page
      .locator('[data-openkals-markdown-language="typescript"]')
      .getByRole("button");
    await expect(compactButton).toHaveAccessibleName(LABEL);
    await expect(compactButton).toHaveCSS("opacity", "1");
    await expect(tooltip).toHaveCount(0);
    await compactButton.click();
    await expect(compactButton).toHaveAttribute("aria-label", "Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
    const compactFile = "compact.png";
    const compactBytes = await page.screenshot({ path: path.join(artifacts, compactFile) });
    screenshots.push({
      file: compactFile,
      sha256: createHash("sha256").update(compactBytes).digest("hex"),
    });
  } finally {
    try {
      await agent.cleanup();
    } catch (error) {
      cleanupError = error instanceof Error ? error.message : String(error);
    }
    await writeFile(
      path.join(artifacts, "manifest.json"),
      `${JSON.stringify(
        {
          sourceSha256: createHash("sha256")
            .update(await readFile(source))
            .digest("hex"),
          specSha256: createHash("sha256")
            .update(
              await readFile(
                path.join(process.cwd(), "e2e/browser/highlighted-code-copy-tooltip.spec.ts"),
              ),
            )
            .digest("hex"),
          cleanupError,
          daemonPort,
          screenshots,
          observations,
          completed: cleanupError === null,
        },
        null,
        2,
      )}\n`,
    );
    expect(cleanupError, "fixture cleanup").toBeNull();
  }
});
