import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { preparePairingHost } from "../support/helpers/pair-device";
import {
  openAddHostFlow,
  openSettingsHost,
  selectHostConnectionType,
} from "../support/helpers/settings";
import { openSettings } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";

const UNREACHABLE_RELAY_ENDPOINT = "127.0.0.1:59991";

test("A06 reports an unavailable relay without saving a profile", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  const daemon = await startIsolatedHostDaemon("a06-unavailable-relay-browser", {
    mutableRelay: { enabled: true, endpoint: UNREACHABLE_RELAY_ENDPOINT },
    preserveHome: true,
  });
  const secondContext = await browser.newContext({ baseURL });
  try {
    console.log(`A06 unavailable relay endpoint: ${UNREACHABLE_RELAY_ENDPOINT} (no listener)`);
    await preparePairingHost(page, daemon);
    await page.getByTestId("host-page-pair-device-row").click();
    const offerInput = page.getByRole("textbox", { name: "Pairing link" });
    await expect(offerInput).toHaveValue(/#offer=/, { timeout: 30_000 });
    const offerUrl = await offerInput.inputValue();

    const pairPage = await secondContext.newPage();
    await pairPage.addInitScript(
      ({ host, preferences }) => {
        localStorage.setItem("@openkals:e2e", "1");
        localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
        localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
      },
      {
        host: buildSeededHost({
          serverId: daemon.serverId,
          label: "A06 unavailable relay host",
          endpoint: `127.0.0.1:${daemon.port}`,
          nowIso: new Date().toISOString(),
        }),
        preferences: buildCreateAgentPreferences(),
      },
    );
    await pairPage.goto("/");
    await openSettings(pairPage);
    await openSettingsHost(pairPage, daemon.serverId);
    await openAddHostFlow(pairPage);
    await selectHostConnectionType(pairPage, "relay");
    const link = pairPage.getByTestId("pair-device-link");
    await link.fill(offerUrl);
    await pairPage.getByTestId("pair-device-check").click();
    await expect(pairPage.getByText("Unable to pair host", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      pairPage.getByText(`Relay (${UNREACHABLE_RELAY_ENDPOINT})`, { exact: true }),
    ).toHaveCount(0);
    await pairPage.screenshot({
      path: testInfo.outputPath("01-unavailable-relay-error.png"),
      fullPage: true,
    });

    // The Pair action is the retry path for this form error.
    await expect(pairPage.getByTestId("pair-device-check")).toBeEnabled();
    await pairPage.getByTestId("pair-device-check").click();
    await expect(pairPage.getByText("Unable to pair host", { exact: true })).toBeVisible({
      timeout: 30_000,
    });

    // Cancel returns to the connection-method chooser without persisting the relay.
    await pairPage.getByTestId("pair-device-cancel").click();
    await expect(pairPage.getByTestId("pair-link-modal")).toHaveCount(0);
    await expect(pairPage.getByTestId("add-host-method-modal")).toBeVisible();
    await pairPage
      .getByTestId("add-host-method-modal")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(pairPage.getByTestId("add-host-method-modal")).toHaveCount(0);
    await pairPage.screenshot({
      path: testInfo.outputPath("02-unavailable-relay-cancelled.png"),
      fullPage: true,
    });
  } finally {
    await secondContext.close().catch(() => undefined);
    await daemon.close();
  }
});
