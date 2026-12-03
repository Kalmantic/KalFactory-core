import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { enableRelayAndExpectOffer, preparePairingHost } from "../support/helpers/pair-device";
import {
  openAddHostFlow,
  openSettingsHost,
  selectHostConnectionType,
} from "../support/helpers/settings";
import { openSettings } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";

const LOCAL_RELAY_ENDPOINT = process.env.A06_RELAY_ENDPOINT ?? "127.0.0.1:59341";

function tamperOfferServerId(offerUrl: string): string {
  const marker = "#offer=";
  const index = offerUrl.indexOf(marker);
  if (index < 0) throw new Error("Pairing offer did not contain an offer fragment");
  const encoded = offerUrl.slice(index + marker.length);
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
  const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as {
    serverId: string;
  };
  payload.serverId = `${payload.serverId}-wrong-host`;
  const next = Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64url")
    .replace(/=+$/, "");
  return `${offerUrl.slice(0, index + marker.length)}${next}`;
}

test("A06 pairs through an owned local encrypted relay and recovers invalid offers", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  const daemon = await startIsolatedHostDaemon("a06-pairing-relay-browser", {
    mutableRelay: { enabled: false, endpoint: LOCAL_RELAY_ENDPOINT },
    preserveHome: true,
  });
  console.log(`A06 daemon home: ${daemon.openkalsHome}, port: ${daemon.port}`);
  let secondContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;
  try {
    await preparePairingHost(page, daemon);
    // The settings section row and its nested action share the same accessible
    // label; target the action to keep this QA flow deterministic.
    await page.getByTestId("host-page-pair-device-row").click();
    await expect(page.getByTestId("host-page-pair-device-card")).toBeVisible();
    const hostPairCard = page.getByTestId("host-page-pair-device-card");
    await expect(hostPairCard.getByText("Enable relay?", { exact: true })).toBeVisible();
    await expect(hostPairCard.getByText(/end-to-end encrypted/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("00-relay-consent.png"), fullPage: true });
    await enableRelayAndExpectOffer(page);
    const offerUrl = await page.getByRole("textbox", { name: "Pairing link" }).inputValue();
    expect(offerUrl).toContain("#offer=");
    await page.screenshot({ path: testInfo.outputPath("01-relay-offer.png"), fullPage: true });

    secondContext = await browser.newContext({ baseURL });
    const pairPage = await secondContext.newPage();
    await pairPage.addInitScript(
      ({ host, preferences }) => {
        localStorage.setItem("@openkals:e2e", "1");
        if (!localStorage.getItem("@openkals:daemon-registry")) {
          localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
          localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
        }
      },
      {
        host: buildSeededHost({
          serverId: daemon.serverId,
          label: "A06 relay host",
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
    await expect(pairPage.getByTestId("pair-link-modal")).toBeVisible();

    const linkInput = pairPage.getByTestId("pair-device-link");
    await linkInput.fill("not-a-pairing-link");
    await pairPage.getByTestId("pair-device-check").click();
    await expect(pairPage.getByTestId("pair-link-modal")).toBeVisible();
    await expect(pairPage.getByText("Invalid pairing link", { exact: true })).toBeVisible();
    await pairPage.screenshot({
      path: testInfo.outputPath("02-invalid-offer.png"),
      fullPage: true,
    });

    // Cancel leaves the existing direct profile unchanged before reopening the flow.
    await pairPage.getByTestId("pair-device-cancel").click();
    await expect(pairPage.getByTestId("pair-link-modal")).toHaveCount(0);
    await expect(pairPage.getByTestId("add-host-method-modal")).toBeVisible();
    await pairPage
      .getByTestId("add-host-method-modal")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(pairPage.getByTestId("add-host-method-modal")).toHaveCount(0);
    await openAddHostFlow(pairPage);
    await selectHostConnectionType(pairPage, "relay");

    const reopenedLinkInput = pairPage.getByTestId("pair-device-link");
    await reopenedLinkInput.fill(offerUrl);
    await pairPage.getByTestId("pair-device-check").click();
    const review = pairPage.getByTestId("pair-device-review");
    await expect(review).toBeVisible({ timeout: 30_000 });
    await expect(review).toContainText(daemon.serverId);
    await expect(review).toContainText(`ws://${LOCAL_RELAY_ENDPOINT}`);
    await pairPage.screenshot({
      path: testInfo.outputPath("03-observed-identity-review.png"),
      fullPage: true,
    });
    await pairPage.getByTestId("pair-device-confirm").click();
    await expect(pairPage.getByTestId("pair-link-modal")).toHaveCount(0, { timeout: 30_000 });

    // The saved relay profile survives a fresh browser page and reconnects.
    await pairPage.close();
    const reconnectPage = await secondContext.newPage();
    await reconnectPage.goto("/");
    await openSettings(reconnectPage);
    await openSettingsHost(reconnectPage, daemon.serverId);
    await expect(
      reconnectPage.getByText(`Relay (${LOCAL_RELAY_ENDPOINT})`, { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await reconnectPage.screenshot({
      path: testInfo.outputPath("03b-reconnected.png"),
      fullPage: true,
    });

    // A second input with a changed server identity must not silently pair to this daemon.
    await openAddHostFlow(reconnectPage);
    await selectHostConnectionType(reconnectPage, "relay");
    await reconnectPage.getByTestId("pair-device-link").fill(tamperOfferServerId(offerUrl));
    await reconnectPage.getByTestId("pair-device-check").click();
    await expect(reconnectPage.getByText(/Unable to pair host|device did not prove/i)).toBeVisible({
      timeout: 30_000,
    });
    await reconnectPage.screenshot({
      path: testInfo.outputPath("04-wrong-host-rejected.png"),
      fullPage: true,
    });
  } finally {
    await secondContext?.close().catch(() => undefined);
    await daemon.close();
  }
});
