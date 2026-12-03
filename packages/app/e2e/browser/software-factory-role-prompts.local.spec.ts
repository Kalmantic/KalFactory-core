import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

interface RoleConfiguration {
  revision: number;
  profiles: Array<{
    id: string;
    name: string;
    role: string;
    icon: string;
    group: string;
    tags: string[];
    prompt: string;
  }>;
  activeByRole: Array<{ role: string; profileId: string }>;
}

async function choose(page: Page, testId: string, label: string) {
  await page.getByTestId(testId).click();
  await page.getByText(label, { exact: true }).filter({ visible: true }).last().click();
}

async function controlPaint(page: Page, testId: string, kind: "input" | "select") {
  return page.getByTestId(testId).evaluate((root, controlKind) => {
    let chrome: Element | null = null;
    if (controlKind === "select") {
      chrome = root.querySelector('[role="button"]')?.firstElementChild ?? null;
    } else {
      let parent = root.parentElement;
      for (let level = 0; parent && level < 3; level += 1, parent = parent.parentElement) {
        if (Number.parseFloat(getComputedStyle(parent).borderTopWidth) > 0) {
          chrome = parent;
          break;
        }
      }
    }
    if (!chrome) throw new Error("Native field chrome was not found");
    const style = getComputedStyle(chrome);
    let painted: Element | null = chrome;
    let background = style.backgroundColor;
    while (background === "rgba(0, 0, 0, 0)" && painted.parentElement) {
      painted = painted.parentElement;
      background = getComputedStyle(painted).backgroundColor;
    }
    return {
      radius: style.borderRadius,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
      background,
      foreground: getComputedStyle(root).color,
      chromeHeight: chrome.getBoundingClientRect().height,
      controlHeight: root.getBoundingClientRect().height,
    };
  }, kind);
}

function contrast(first: string, second: string) {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Unexpected computed color: ${color}`);
    const [red, green, blue] = channels.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test.use({ viewport: { width: 1440, height: 1050 } });

// Real host renderer and isolated Factory RPC/persistence. No agents or providers run.
test("Agents role settings save and activate station guidance across reloads", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const originalConfig = await client.getDaemonConfig();
  const errors: string[] = [];
  const screenshots: string[] = [];
  const geometry: Array<Record<string, unknown>> = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const route = buildSettingsHostSectionRoute(getServerId(), "agents");
  const getRoles = async () =>
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.role-prompts.get",
      {},
    )) as RoleConfiguration;
  const capture = async (name: string) => {
    const file = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    screenshots.push(file);
  };
  const checkSoftControls = async (theme: string, selectedId: string) => {
    const selected = page.getByTestId(`role-profile-${selectedId}`);
    await expect(selected).toHaveAttribute("aria-selected", "true");
    expect(await selected.evaluate((element) => getComputedStyle(element).borderRadius)).toBe(
      "8px",
    );
    const prompt = page.getByTestId("role-prompts-prompt");
    await prompt.focus();
    await expect
      .poll(() => controlPaint(page, "role-prompts-prompt", "input"))
      .toMatchObject({
        radius: "8px",
        outlineWidth: "2px",
        outlineOffset: "2px",
        outlineStyle: "solid",
      });
    const input = await controlPaint(page, "role-prompts-prompt", "input");
    expect(input.controlHeight).toBeGreaterThanOrEqual(160);
    expect(input.chromeHeight).toBeGreaterThan(input.controlHeight);
    expect(input.outlineColor).not.toBe(input.foreground);
    const focusContrast = contrast(input.outlineColor, input.background);
    expect(focusContrast).toBeGreaterThanOrEqual(3);
    const select = page.getByTestId("role-prompts-group").getByRole("button");
    await select.focus();
    await expect
      .poll(() => controlPaint(page, "role-prompts-group", "select"))
      .toMatchObject({
        radius: "8px",
        outlineWidth: "2px",
        outlineOffset: "2px",
        outlineStyle: "solid",
      });
    const picker = await controlPaint(page, "role-prompts-group", "select");
    expect(picker.outlineColor).toBe(input.outlineColor);
    const editor = await page.getByTestId("role-prompts-editor").evaluate((element) => {
      const style = getComputedStyle(element);
      return { boxShadow: style.boxShadow, radius: style.borderRadius, padding: style.padding };
    });
    const shadowAlpha = Number(editor.boxShadow.match(/\/\s*([\d.]+)\)/)?.[1]);
    expect(shadowAlpha).toBeGreaterThan(0);
    expect(shadowAlpha).toBeLessThanOrEqual(0.04);
    geometry.push({ theme, selectedId, input, picker, editor, focusContrast });
    await prompt.focus();
  };
  let completed = false;
  try {
    expect(Number(process.env.E2E_DAEMON_PORT)).toBeGreaterThan(0);
    expect(Number(process.env.E2E_DAEMON_PORT)).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    await page.goto(route);
    await page.evaluate(() => {
      const key = "@openkals:app-settings";
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...settings, theme: "light" }));
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.reload();
    await page.getByTestId("role-profile-design").click();
    const prompt = page.getByTestId("role-prompts-prompt");
    const designGuidance = "Keep existing navigation and make errors actionable.";
    await prompt.fill(designGuidance);
    await page.getByTestId("role-prompts-save").click();
    await expect(page.getByTestId("role-prompts-saved")).toBeVisible();
    expect((await getRoles()).profiles.find((profile) => profile.id === "design")?.prompt).toBe(
      designGuidance,
    );
    await page.reload();
    await page.getByTestId("role-profile-design").click();
    await expect(prompt).toHaveValue(designGuidance);
    await checkSoftControls("light-wide", "design");
    await capture("design-guidance-wide");

    await page.getByTestId("role-prompts-add").click();
    await page.getByTestId("role-prompts-name").fill("Accessibility review");
    await choose(page, "role-prompts-station-type", "Review");
    await choose(page, "role-prompts-group", "Verify");
    await page.getByTestId("role-prompts-tags").fill("UX, Accessibility");
    await page.getByTestId("role-prompts-suggest-icon").click();
    const reviewGuidance = "Check keyboard flow, contrast and meaningful labels independently.";
    await prompt.fill(reviewGuidance);
    await page.getByTestId("role-prompts-activate").click();
    await page.getByTestId("role-prompts-save").click();
    await expect(page.getByTestId("role-prompts-saved")).toBeVisible();
    const saved = await getRoles();
    const custom = saved.profiles.find((profile) => profile.name === "Accessibility review");
    expect(custom).toMatchObject({
      role: "checking",
      icon: "Accessibility",
      group: "Verify",
      tags: ["UX", "Accessibility"],
      prompt: reviewGuidance,
    });
    if (!custom) throw new Error("Saved custom role was not returned by the real Factory RPC");
    expect(saved.activeByRole.find((assignment) => assignment.role === "checking")?.profileId).toBe(
      custom.id,
    );
    await page.reload();
    await page.getByTestId(`role-profile-${custom.id}`).click();
    await expect(prompt).toHaveValue(reviewGuidance);
    await expect(page.getByTestId("role-prompts-activate")).toHaveAttribute("aria-checked", "true");
    await checkSoftControls("light-wide", custom.id);
    await capture("active-custom-review-wide");

    const beforeCancel = await getRoles();
    await prompt.fill("This unsaved draft must not replace the saved guidance.");
    await page.getByTestId("role-prompts-tags").fill("Discarded");
    await page.getByTestId("role-prompts-cancel").click();
    await expect(prompt).toHaveValue(reviewGuidance);
    await expect(page.getByTestId("role-prompts-tags")).toHaveValue("UX, Accessibility");
    expect(await getRoles()).toEqual(beforeCancel);
    await choose(page, "role-prompts-group-filter", "Verify");
    await choose(page, "role-prompts-tag-filter", "UX");
    await expect(page.getByTestId(`role-profile-${custom.id}`)).toBeVisible();
    await expect(page.getByTestId("role-profile-design")).toHaveCount(0);
    await capture("combined-filters-wide");

    await page.setViewportSize({ width: 390, height: 844 });
    // Compact navigation remounts settings; reload explicitly proves the saved library again.
    await page.goto(route);
    await page.getByTestId(`role-profile-${custom.id}`).click();
    await expect(prompt).toHaveValue(reviewGuidance);
    await prompt.scrollIntoViewIfNeeded();
    await checkSoftControls("light-compact", custom.id);
    const widths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);
    await capture("active-custom-review-compact");

    await page.evaluate(() => {
      const key = "@openkals:app-settings";
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...settings, theme: "dark" }));
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await page.getByTestId(`role-profile-${custom.id}`).click();
    await expect(prompt).toHaveValue(reviewGuidance);
    await checkSoftControls("dark-compact", custom.id);
    const darkWidths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    }));
    expect(darkWidths.document).toBeLessThanOrEqual(darkWidths.viewport + 1);
    await capture("active-custom-review-dark-compact");
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page.goto(route);
    await page.getByTestId(`role-profile-${custom.id}`).click();
    await expect(prompt).toHaveValue(reviewGuidance);
    await checkSoftControls("dark-wide", custom.id);
    await capture("active-custom-review-dark-wide");
    const light = geometry.find((entry) => entry.theme === "light-wide")?.input as
      | Awaited<ReturnType<typeof controlPaint>>
      | undefined;
    const dark = geometry.find((entry) => entry.theme === "dark-wide")?.input as
      | Awaited<ReturnType<typeof controlPaint>>
      | undefined;
    expect(dark?.background).not.toBe(light?.background);
    expect(dark?.outlineColor).not.toBe(light?.outlineColor);
    expect(errors).toEqual([]);
    completed = true;
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID);
    await client.patchDaemonConfig(originalConfig);
    await client.close();
    await writeFile(
      testInfo.outputPath("role-settings-receipt.json"),
      `${JSON.stringify({ completed, providersExecuted: false, daemonPort: Number(process.env.E2E_DAEMON_PORT), daemonHome: process.env.E2E_OPENKALS_HOME, pluginRoot, screenshots, geometry, pageErrors: errors }, null, 2)}\n`,
    );
  }
});
