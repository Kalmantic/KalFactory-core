import { writeFile } from "node:fs/promises";
import { expect, test } from "../support/fixtures";
import { startupScenario } from "../support/helpers/startup-dsl";

const EXPECTED_PRODUCT_NAME =
  process.env.OPENKALS_DISTRIBUTION === "official" ? "open-Factory" : "openKals";
const DAEMON_START_FAILURE = "The test desktop daemon could not start.";

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) {
      throw new Error(`Expected RGB color, received ${color}`);
    }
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

test.describe("Startup loading presentation", () => {
  test("mobile reconnect preserves the saved host shell", async ({ page }) => {
    const startup = await startupScenario(page)
      .withMobileViewport()
      .withSavedHost({
        serverId: "srv_unreachable_mobile",
        label: "Dev",
        endpoint: "127.0.0.1:45678",
      })
      .openRoot();

    await startup.expectsSavedHostShell({ serverId: "srv_unreachable_mobile", label: "Dev" });
    await startup.expectsNoSavedHostErrorStatus();
    await startup.expectsNoLocalServerStartupCopy();
  });

  test("desktop startup uses the repository icon with the distribution product name", async ({
    page,
  }, testInfo) => {
    const startup = await startupScenario(page).withPendingDesktopDaemon().openRoot();

    await startup.expectsDesktopDaemonStartup();
    const identity = page.getByTestId("app-identity");
    await expect(identity).toBeVisible();
    await expect(identity.getByText(EXPECTED_PRODUCT_NAME, { exact: true })).toBeVisible();
    const icon = identity.getByTestId("app-identity-icon").locator("img");
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute("alt", `${EXPECTED_PRODUCT_NAME} icon`);
    await expect(icon).toHaveAttribute("src", /icon\.png/);
    expect(
      await icon.evaluate(
        (element) =>
          element instanceof HTMLImageElement &&
          element.complete &&
          element.naturalWidth > 0 &&
          element.naturalHeight > 0,
      ),
    ).toBe(true);

    const observationPath = testInfo.outputPath(`startup-identity-${EXPECTED_PRODUCT_NAME}.json`);
    const screenshotPath = testInfo.outputPath(`startup-identity-${EXPECTED_PRODUCT_NAME}.png`);
    await writeFile(
      observationPath,
      JSON.stringify(
        {
          distribution: process.env.OPENKALS_DISTRIBUTION ?? "self-hosted",
          renderedName: await identity
            .getByText(EXPECTED_PRODUCT_NAME, { exact: true })
            .innerText(),
          iconAlt: await icon.getAttribute("alt"),
          iconSrc: await icon.getAttribute("src"),
          iconNaturalSize: await icon.evaluate((element) => ({
            width: element instanceof HTMLImageElement ? element.naturalWidth : 0,
            height: element instanceof HTMLImageElement ? element.naturalHeight : 0,
          })),
        },
        null,
        2,
      ),
    );
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach(`startup-identity-${EXPECTED_PRODUCT_NAME}-observation`, {
      path: observationPath,
      contentType: "application/json",
    });
    await testInfo.attach(`startup-identity-${EXPECTED_PRODUCT_NAME}`, {
      path: screenshotPath,
      contentType: "image/png",
    });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`desktop daemon failure keeps the Retry icon legible in ${mode} mode`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: mode });
      await page.addInitScript((theme) => {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme }));
      }, mode);
      await startupScenario(page)
        .withSavedHost({
          serverId: "srv_unreachable_startup_retry",
          label: "Unreachable test host",
          endpoint: "127.0.0.1:45678",
        })
        .withFailingDesktopDaemon(DAEMON_START_FAILURE)
        .openRoot();

      await expect(page.getByText(DAEMON_START_FAILURE, { exact: true })).toBeVisible();
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await expect(retry).toBeVisible();
      const label = retry.getByText("Retry", { exact: true });
      const icon = retry.locator("svg");
      await expect(icon).toBeVisible();

      const observation = {
        mode,
        buttonBackground: await retry.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        labelColor: await label.evaluate((element) => getComputedStyle(element).color),
        iconStroke: await icon.evaluate((element) => getComputedStyle(element).stroke),
        error: DAEMON_START_FAILURE,
      };
      const labelContrast = contrastRatio(observation.labelColor, observation.buttonBackground);
      const iconContrast = contrastRatio(observation.iconStroke, observation.buttonBackground);
      const observationPath = testInfo.outputPath(`startup-retry-${mode}-observation.json`);
      const screenshotPath = testInfo.outputPath(`startup-retry-${mode}.png`);
      await writeFile(
        observationPath,
        JSON.stringify({ ...observation, labelContrast, iconContrast }, null, 2),
      );
      await page.screenshot({ path: screenshotPath });
      await testInfo.attach(`startup-retry-${mode}-observation`, {
        path: observationPath,
        contentType: "application/json",
      });
      await testInfo.attach(`startup-retry-${mode}`, {
        path: screenshotPath,
        contentType: "image/png",
      });

      expect(observation.buttonBackground).toBe("rgb(245, 197, 24)");
      expect(observation.labelColor).toBe("rgb(20, 18, 13)");
      expect(observation.iconStroke).toBe(observation.labelColor);
      expect(labelContrast).toBeGreaterThanOrEqual(7);
      expect(iconContrast).toBeGreaterThanOrEqual(7);
    });
  }
});
