import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";

const FOOTER_TRIGGERS = [
  { id: "sidebar-add-project", label: "Add project" },
  { id: "sidebar-hosts-trigger", label: "Hosts" },
  { id: "sidebar-home", label: "Home" },
  { id: "sidebar-help", label: "Help and support" },
  { id: "sidebar-settings", label: "Settings" },
] as const;
const SHORTCUT_PATTERNS: Partial<Record<(typeof FOOTER_TRIGGERS)[number]["id"], RegExp>> = {
  "sidebar-add-project": /^(?:⌘O|Ctrl\+O)$/,
  "sidebar-settings": /^(?:⌘,|Ctrl\+,)$/,
};

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3)
      throw new Error(`Expected RGB color, received ${color}`);
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectanglesOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

async function paintedTooltip(label: Locator): Promise<{
  surface: Rect;
  text: Rect;
  labelText: string;
  surfaceText: string;
  shortcut: null | { text: string; rect: Rect; color: string; background: string };
  color: string;
  background: string;
  opacity: number;
  fontSize: number;
  glyphRects: Rect[];
  shortcutGlyphRects: Rect[];
  overflow: {
    surface: {
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
    };
    label: null | {
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
    };
    shortcut: null | {
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
    };
  };
  viewport: { width: number; height: number };
}> {
  return label.evaluate((element) => {
    let painted: Element | null = element;
    let opacity = 1;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(ancestor).opacity);
    }
    while (painted) {
      const background = getComputedStyle(painted).backgroundColor;
      if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") break;
      painted = painted.parentElement;
    }
    if (!painted) throw new Error("Tooltip has no painted surface");
    const surface = painted.getBoundingClientRect();
    const text = element.getBoundingClientRect();
    const shortcutElement = Array.from(painted.querySelectorAll<HTMLElement>("*")).find(
      (candidate) =>
        candidate.children.length === 0 &&
        candidate !== element &&
        candidate.textContent?.trim() &&
        candidate.textContent.trim() !== element.textContent?.trim(),
    );
    const paintedBackground = (node: Element): string => {
      for (let current: Element | null = node; current; current = current.parentElement) {
        const color = getComputedStyle(current).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
      }
      throw new Error("Tooltip shortcut has no painted background");
    };
    const shortcutBackground = (node: Element): string => {
      const textRect = node.getBoundingClientRect();
      const centerX = textRect.left + textRect.width / 2;
      const centerY = textRect.top + textRect.height / 2;
      let branch = node;
      for (
        let parent = branch.parentElement;
        parent && parent !== painted;
        parent = parent.parentElement
      ) {
        for (const sibling of parent.children) {
          if (sibling === branch) continue;
          const rect = sibling.getBoundingClientRect();
          const background = getComputedStyle(sibling).backgroundColor;
          if (
            rect.left <= centerX &&
            centerX <= rect.right &&
            rect.top <= centerY &&
            centerY <= rect.bottom &&
            background !== "rgba(0, 0, 0, 0)" &&
            background !== "transparent"
          ) {
            return background;
          }
        }
        branch = parent;
      }
      return paintedBackground(node);
    };
    const shortcutRect = shortcutElement?.getBoundingClientRect();
    const glyphRects = (node: Element): Rect[] => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects(), (rect) => ({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      }));
    };
    const measurableOverflow = (node: Element | null) => {
      if (!node || getComputedStyle(node).display === "inline" || node.clientWidth === 0)
        return null;
      return {
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      };
    };
    const surfaceOverflow = measurableOverflow(painted);
    if (!surfaceOverflow) throw new Error("Tooltip surface has no measurable box");
    return {
      surface: { x: surface.x, y: surface.y, width: surface.width, height: surface.height },
      text: { x: text.x, y: text.y, width: text.width, height: text.height },
      labelText: element.textContent?.trim() ?? "",
      surfaceText: painted.textContent?.trim() ?? "",
      shortcut:
        shortcutElement && shortcutRect
          ? {
              text: shortcutElement.textContent?.trim() ?? "",
              rect: {
                x: shortcutRect.x,
                y: shortcutRect.y,
                width: shortcutRect.width,
                height: shortcutRect.height,
              },
              color: getComputedStyle(shortcutElement).color,
              background: shortcutBackground(shortcutElement),
            }
          : null,
      color: getComputedStyle(element).color,
      background: getComputedStyle(painted).backgroundColor,
      opacity,
      fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
      glyphRects: glyphRects(element),
      shortcutGlyphRects: shortcutElement ? glyphRects(shortcutElement) : [],
      overflow: {
        surface: surfaceOverflow,
        label: measurableOverflow(element),
        shortcut: measurableOverflow(shortcutElement ?? null),
      },
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
}

test("sidebar footer tooltips remain legible and separate", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });

  for (const theme of ["light", "dark"] as const) {
    if (theme === "dark") {
      await page.evaluate(() => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
      });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);

    let previousLabel: string | null = null;
    for (const { id, label } of FOOTER_TRIGGERS) {
      const trigger = page.getByTestId(id);
      await expect(trigger).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-label", label);
      await trigger.hover();
      const tooltipLabel = page.locator("#overlay-root").getByText(label, { exact: true });
      await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
      if (previousLabel) {
        await expect(
          page.locator("#overlay-root").getByText(previousLabel, { exact: true }),
        ).toHaveCount(0);
      }
      const measurement = await tooltipLabel.evaluate((element, triggerId) => {
        let backgroundElement: Element | null = element;
        let background = "";
        while (backgroundElement) {
          background = getComputedStyle(backgroundElement).backgroundColor;
          if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") break;
          backgroundElement = backgroundElement.parentElement;
        }
        const surfaceRect = backgroundElement?.getBoundingClientRect();
        const triggerRect = document
          .querySelector(`[data-testid="${triggerId}"]`)
          ?.getBoundingClientRect();
        return {
          color: getComputedStyle(element).color,
          fontFamily: getComputedStyle(element).fontFamily,
          background,
          surfaceRect: surfaceRect && {
            x: surfaceRect.x,
            y: surfaceRect.y,
            width: surfaceRect.width,
            height: surfaceRect.height,
          },
          triggerRect: triggerRect && {
            x: triggerRect.x,
            y: triggerRect.y,
            width: triggerRect.width,
            height: triggerRect.height,
          },
          viewport: { width: innerWidth, height: innerHeight },
        };
      }, id);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${id}.png`) });
      expect(
        contrastRatio(measurement.color, measurement.background),
        `${theme}/${id} contrast`,
      ).toBeGreaterThanOrEqual(7);
      expect(measurement.fontFamily, `${theme}/${id} interface font`).toContain("Instrument Sans");
      expect(measurement.surfaceRect, `${theme}/${id} surface`).not.toBeNull();
      expect(measurement.triggerRect, `${theme}/${id} trigger`).not.toBeNull();
      const surface = measurement.surfaceRect!;
      const anchor = measurement.triggerRect!;
      expect(surface.y + surface.height, `${theme}/${id} clears the trigger`).toBeLessThanOrEqual(
        anchor.y,
      );
      expect(surface.x, `${theme}/${id} left edge`).toBeGreaterThanOrEqual(0);
      expect(surface.x + surface.width, `${theme}/${id} right edge`).toBeLessThanOrEqual(
        measurement.viewport.width,
      );
      previousLabel = label;
    }
  }
});

test("narrow desktop sidebar footer tooltips clear the controls on hover and keyboard focus", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem(
      "panel-state",
      JSON.stringify({
        version: 16,
        state: { sidebarWidth: 200, desktop: { agentListOpen: true, focusModeEnabled: false } },
      }),
    );
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });

  const root = path.resolve(process.cwd(), "../..");
  const sourcePaths = [
    "packages/app/e2e/browser/sidebar-footer-tooltip.spec.ts",
    "packages/app/src/components/ui/tooltip.tsx",
    "packages/app/src/components/left-sidebar.tsx",
    "packages/app/src/components/sidebar/sidebar-help-menu.tsx",
  ];
  const audit = {
    boundary: "real Chrome → isolated daemon sidebar footer",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (sourcePath) => [
          sourcePath,
          createHash("sha256")
            .update(await readFile(path.join(root, sourcePath)))
            .digest("hex"),
        ]),
      ),
    ),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    viewport: { width: 751, height: 480 },
    sidebarWidth: 200,
    observations: [] as Array<{
      theme: "light" | "dark";
      id: string;
      interaction: "hover" | "focus";
      tooltip: Awaited<ReturnType<typeof paintedTooltip>>;
      contrast: number;
      screenshot: { name: string; sha256: string };
    }>,
    completed: false,
    failure: null as string | null,
  };

  async function runNarrowMatrix() {
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "dark" }));
        });
      }
      await page.setViewportSize({ width: 751, height: 480 });
      await gotoAppShell(page);

      const footer = page.getByTestId("sidebar-add-project").locator("..");
      await expect(footer).toBeVisible();
      const footerRect = await footer.boundingBox();
      if (!footerRect) throw new Error("Sidebar footer has no browser rect");
      expect(footerRect.width, `${theme} sidebar width`).toBeGreaterThanOrEqual(199);
      expect(footerRect.width, `${theme} sidebar width`).toBeLessThanOrEqual(201);

      const controls = await Promise.all(
        FOOTER_TRIGGERS.map(async ({ id }) => {
          const box = await page.getByTestId(id).boundingBox();
          if (!box) throw new Error(`${id} has no browser rect`);
          return box;
        }),
      );

      for (const { id, label } of FOOTER_TRIGGERS) {
        const trigger = page.getByTestId(id);
        const tooltipLabel = page.locator("#overlay-root").getByText(label, { exact: true });
        await expect(trigger).toHaveAttribute("aria-label", label);
        await expect(trigger).toHaveAttribute("role", "button");

        for (const interaction of ["hover", "focus"] as const) {
          await page.mouse.move(0, 0);
          await expect(tooltipLabel).toHaveCount(0);
          if (interaction === "hover") {
            await trigger.hover();
          } else {
            await trigger.focus();
            await page.keyboard.press("Tab");
            await page.keyboard.press("Shift+Tab");
            await expect(trigger).toBeFocused();
          }
          await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
          await expect
            .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
            .toBeGreaterThanOrEqual(0.99);
          const tooltip = await paintedTooltip(tooltipLabel);
          const contrast = contrastRatio(tooltip.color, tooltip.background);
          expect(tooltip.labelText, `${theme}/${id}/${interaction} full label`).toBe(label);
          expect(tooltip.surfaceText).toContain(label);
          expect(contrast, `${theme}/${id}/${interaction} contrast`).toBeGreaterThanOrEqual(7);
          expect(tooltip.surface.x).toBeGreaterThanOrEqual(8);
          expect(tooltip.surface.y).toBeGreaterThanOrEqual(8);
          expect(tooltip.surface.x + tooltip.surface.width).toBeLessThanOrEqual(
            tooltip.viewport.width - 7.5,
          );
          expect(tooltip.surface.y + tooltip.surface.height).toBeLessThanOrEqual(
            tooltip.viewport.height - 8,
          );
          expect(tooltip.text.x).toBeGreaterThanOrEqual(tooltip.surface.x - 0.5);
          expect(tooltip.text.x + tooltip.text.width).toBeLessThanOrEqual(
            tooltip.surface.x + tooltip.surface.width + 0.5,
          );
          expect(tooltip.text.y).toBeGreaterThanOrEqual(tooltip.surface.y - 0.5);
          expect(tooltip.text.y + tooltip.text.height).toBeLessThanOrEqual(
            tooltip.surface.y + tooltip.surface.height + 0.5,
          );
          const expectedShortcut = SHORTCUT_PATTERNS[id];
          if (expectedShortcut) {
            expect(tooltip.shortcut?.text, `${theme}/${id}/${interaction} shortcut`).toMatch(
              expectedShortcut,
            );
            expect(tooltip.surfaceText).toContain(tooltip.shortcut!.text);
            expect(
              contrastRatio(tooltip.shortcut!.color, tooltip.shortcut!.background),
              `${theme}/${id}/${interaction} shortcut contrast`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(tooltip.shortcut!.rect.width).toBeGreaterThan(0);
            expect(tooltip.shortcut!.rect.x).toBeGreaterThanOrEqual(tooltip.surface.x - 0.5);
            expect(tooltip.shortcut!.rect.x + tooltip.shortcut!.rect.width).toBeLessThanOrEqual(
              tooltip.surface.x + tooltip.surface.width + 0.5,
            );
          } else {
            expect(tooltip.shortcut).toBeNull();
          }
          for (const control of controls) {
            expect(rectanglesOverlap(tooltip.surface, control)).toBe(false);
          }
          const name = `${theme}-${id}-${interaction}.png`;
          const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
          audit.observations.push({
            theme,
            id,
            interaction,
            tooltip,
            contrast,
            screenshot: { name, sha256: createHash("sha256").update(bytes).digest("hex") },
          });

          if (interaction === "focus") {
            await page.keyboard.press("Escape");
            await expect(tooltipLabel).toHaveCount(0);
            await expect(trigger).toBeFocused();
          }
        }
      }
    }
  }

  try {
    await runNarrowMatrix();
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    await page.screenshot({ path: testInfo.outputPath("narrow-sidebar-footer-diagnostic.png") });
    throw error;
  } finally {
    await writeFile(
      testInfo.outputPath("narrow-sidebar-footer-tooltips.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});

test("narrow sidebar footer tooltips remain legible at 21px base text", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    localStorage.setItem(
      "panel-state",
      JSON.stringify({
        version: 16,
        state: { sidebarWidth: 200, desktop: { agentListOpen: true, focusModeEnabled: false } },
      }),
    );
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "light", uiBaseFontSize: 21 }),
      );
    }
  });

  const root = path.resolve(process.cwd(), "../..");
  const sourcePaths = [
    "packages/app/e2e/browser/sidebar-footer-tooltip.spec.ts",
    "packages/app/src/components/ui/tooltip.tsx",
    "packages/app/src/components/left-sidebar.tsx",
    "packages/app/src/components/sidebar/sidebar-help-menu.tsx",
  ];
  const audit = {
    boundary: "real Chrome → isolated daemon sidebar footer at 21px base text",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (sourcePath) => [
          sourcePath,
          createHash("sha256")
            .update(await readFile(path.join(root, sourcePath)))
            .digest("hex"),
        ]),
      ),
    ),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    viewport: { width: 751, height: 480 },
    sidebarWidth: 200,
    uiBaseFontSize: 21,
    observations: [] as Array<{
      theme: "light" | "dark";
      id: string;
      interaction: "hover" | "focus";
      tooltip: Awaited<ReturnType<typeof paintedTooltip>>;
      contrast: number;
      screenshot: { name: string; sha256: string };
    }>,
    completed: false,
    failure: null as string | null,
    daemonLogCopyError: null as string | null,
  };

  function assertWithin(inner: Rect, outer: Rect, context: string) {
    expect(inner.width, `${context} has width`).toBeGreaterThan(0);
    expect(inner.height, `${context} has height`).toBeGreaterThan(0);
    expect(inner.x, `${context} left edge`).toBeGreaterThanOrEqual(outer.x - 0.5);
    expect(inner.y, `${context} top edge`).toBeGreaterThanOrEqual(outer.y - 0.5);
    expect(inner.x + inner.width, `${context} right edge`).toBeLessThanOrEqual(
      outer.x + outer.width + 0.5,
    );
    expect(inner.y + inner.height, `${context} bottom edge`).toBeLessThanOrEqual(
      outer.y + outer.height + 0.5,
    );
  }

  function assertNoOverflow(
    measured: null | {
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
    },
    context: string,
  ) {
    if (!measured) return; // Inline Text has no client box; glyph bounds are checked separately.
    expect(measured.scrollWidth, `${context} horizontal scroll`).toBeLessThanOrEqual(
      measured.clientWidth + 1,
    );
    expect(measured.scrollHeight, `${context} vertical scroll`).toBeLessThanOrEqual(
      measured.clientHeight + 1,
    );
  }

  async function inspectTooltip(
    theme: "light" | "dark",
    { id, label }: (typeof FOOTER_TRIGGERS)[number],
    interaction: "hover" | "focus",
    controls: Rect[],
  ) {
    const trigger = page.getByTestId(id);
    const tooltipLabel = page.locator("#overlay-root").getByText(label, { exact: true });
    await expect(trigger).toHaveAttribute("aria-label", label);
    await expect(trigger).toHaveAttribute("role", "button");
    await page.mouse.move(0, 0);
    await expect(tooltipLabel).toHaveCount(0);
    if (interaction === "hover") {
      await trigger.hover();
    } else {
      await trigger.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(trigger).toBeFocused();
    }
    await expect(tooltipLabel).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(async () => (await paintedTooltip(tooltipLabel)).opacity)
      .toBeGreaterThanOrEqual(0.99);
    const tooltip = await paintedTooltip(tooltipLabel);
    const context = `${theme}/${id}/${interaction}`;
    const contrast = contrastRatio(tooltip.color, tooltip.background);
    expect(tooltip.fontSize, `${context} effective base size`).toBe(21);
    expect(tooltip.labelText, `${context} full label`).toBe(label);
    expect(tooltip.surfaceText).toContain(label);
    expect(contrast, `${context} label contrast`).toBeGreaterThanOrEqual(7);
    const viewport: Rect = { x: 8, y: 8, width: 735, height: 464 };
    assertWithin(tooltip.surface, viewport, `${context} surface`);
    assertWithin(tooltip.text, tooltip.surface, `${context} text box`);
    expect(tooltip.glyphRects.length, `${context} glyphs`).toBeGreaterThan(0);
    for (const [index, glyph] of tooltip.glyphRects.entries()) {
      assertWithin(glyph, tooltip.surface, `${context} glyph ${index}`);
    }
    assertNoOverflow(tooltip.overflow.surface, `${context} surface`);
    assertNoOverflow(tooltip.overflow.label, `${context} label`);
    const expectedShortcut = SHORTCUT_PATTERNS[id];
    if (expectedShortcut) {
      expect(tooltip.shortcut?.text, `${context} shortcut`).toMatch(expectedShortcut);
      expect(tooltip.surfaceText).toContain(tooltip.shortcut!.text);
      expect(
        contrastRatio(tooltip.shortcut!.color, tooltip.shortcut!.background),
        `${context} shortcut contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      assertWithin(tooltip.shortcut!.rect, tooltip.surface, `${context} shortcut box`);
      expect(tooltip.shortcutGlyphRects.length, `${context} shortcut glyphs`).toBeGreaterThan(0);
      for (const [index, glyph] of tooltip.shortcutGlyphRects.entries()) {
        assertWithin(glyph, tooltip.surface, `${context} shortcut glyph ${index}`);
      }
      assertNoOverflow(tooltip.overflow.shortcut, `${context} shortcut`);
    } else {
      expect(tooltip.shortcut).toBeNull();
    }
    for (const [index, control] of controls.entries()) {
      expect(rectanglesOverlap(tooltip.surface, control), `${context} control ${index}`).toBe(
        false,
      );
    }
    const name = `high-text-${theme}-${id}-${interaction}.png`;
    const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
    audit.observations.push({
      theme,
      id,
      interaction,
      tooltip,
      contrast,
      screenshot: { name, sha256: createHash("sha256").update(bytes).digest("hex") },
    });
    if (interaction === "focus") {
      await page.keyboard.press("Escape");
      await expect(tooltipLabel).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => {
          const key = "@openkals:app-settings";
          const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
          localStorage.setItem(
            key,
            JSON.stringify({ ...current, theme: "dark", uiBaseFontSize: 21 }),
          );
        });
      }
      await page.setViewportSize({ width: 751, height: 480 });
      await gotoAppShell(page);

      const footer = page.getByTestId("sidebar-add-project").locator("..");
      await expect(footer).toBeVisible();
      const footerRect = await footer.boundingBox();
      if (!footerRect) throw new Error("Sidebar footer has no browser rect");
      expect(footerRect.width, `${theme} sidebar width`).toBeGreaterThanOrEqual(199);
      expect(footerRect.width, `${theme} sidebar width`).toBeLessThanOrEqual(201);
      const controls = await Promise.all(
        FOOTER_TRIGGERS.map(async ({ id }) => {
          const box = await page.getByTestId(id).boundingBox();
          if (!box) throw new Error(`${id} has no browser rect`);
          return box;
        }),
      );

      for (const footerTrigger of FOOTER_TRIGGERS) {
        for (const interaction of ["hover", "focus"] as const) {
          await inspectTooltip(theme, footerTrigger, interaction, controls);
        }
      }
    }
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await page.screenshot({
        path: testInfo.outputPath("high-text-sidebar-footer-diagnostic.png"),
      });
    } catch {
      // Preserve the original failure if the page is no longer capturable.
    }
    throw error;
  } finally {
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("high-text-isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    await writeFile(
      testInfo.outputPath("high-text-sidebar-footer-tooltips.json"),
      `${JSON.stringify(audit, null, 2)}\n`,
    );
  }
});
