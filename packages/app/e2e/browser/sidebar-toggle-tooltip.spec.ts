import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";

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

test("sidebar toggle tooltip paints its label and shortcut legibly", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  expect(Number(getE2EDaemonPort())).not.toBe(6767);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    if (!localStorage.getItem("@openkals:app-settings")) {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    }
  });
  await gotoAppShell(page);
  await expect(
    page.getByText(process.env.OPENKALS_DISTRIBUTION === "official" ? "open-Factory" : "openKals", {
      exact: true,
    }),
  ).toBeVisible();

  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: value }));
    }, theme);
    await page.reload();

    const trigger = page.getByTestId("menu-button").filter({ visible: true });
    await expect(trigger).toBeVisible();
    await trigger.hover();
    const tooltip = page.getByTestId("menu-button-tooltip");
    const label = tooltip.getByText("Toggle sidebar", { exact: true });
    await expect(label).toBeVisible();
    await expect(tooltip).toContainText(/⌘B|Ctrl\+\./);

    const paint = await label.evaluate((element) => {
      let surface: Element | null = element;
      while (surface) {
        const background = getComputedStyle(surface).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") break;
        surface = surface.parentElement;
      }
      if (!surface) throw new Error("Sidebar toggle tooltip has no painted surface");
      const surfaceRect = surface.getBoundingClientRect();
      const labelRect = element.getBoundingClientRect();
      return {
        color: getComputedStyle(element).color,
        background: getComputedStyle(surface).backgroundColor,
        borderColor: getComputedStyle(surface).borderColor,
        radius: getComputedStyle(surface).borderRadius,
        paddingVertical: getComputedStyle(surface).paddingTop,
        paddingHorizontal: getComputedStyle(surface).paddingLeft,
        surface: { left: surfaceRect.left, right: surfaceRect.right },
        label: { left: labelRect.left, right: labelRect.right, width: labelRect.width },
        viewportWidth: innerWidth,
      };
    });
    expect(
      contrastRatio(paint.color, paint.background),
      `${theme} label contrast`,
    ).toBeGreaterThanOrEqual(7);
    expect(paint.borderColor, `${theme} tooltip hairline`).toBe(
      theme === "light" ? "rgb(222, 227, 213)" : "rgb(58, 54, 40)",
    );
    expect(paint.radius, `${theme} soft tooltip corners`).toBe("8px");
    expect(paint.paddingVertical, `${theme} tooltip breathing room`).toBe("8px");
    expect(paint.paddingHorizontal, `${theme} tooltip horizontal spacing`).toBe("12px");
    expect(paint.label.width, `${theme} label width`).toBeGreaterThan(0);
    expect(paint.label.left, `${theme} label inside tooltip`).toBeGreaterThanOrEqual(
      paint.surface.left,
    );
    expect(paint.label.right, `${theme} label inside tooltip`).toBeLessThanOrEqual(
      paint.surface.right,
    );
    expect(paint.surface.left, `${theme} tooltip left edge`).toBeGreaterThanOrEqual(0);
    expect(paint.surface.right, `${theme} tooltip right edge`).toBeLessThanOrEqual(
      paint.viewportWidth,
    );
    await page.screenshot({ path: testInfo.outputPath(`${theme}-sidebar-toggle-tooltip.png`) });
  }
});
