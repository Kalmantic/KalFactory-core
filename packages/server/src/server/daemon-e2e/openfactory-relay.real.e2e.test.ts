import { createRequire } from "node:module";
import { afterEach, describe, expect, test } from "vitest";
import pino from "pino";

import { DaemonClient } from "../test-utils/daemon-client.js";
import {
  createTestopenKalsDaemon,
  type TestopenKalsDaemon,
} from "../test-utils/openkals-daemon.js";
import { generateLocalPairingOffer } from "../pairing-offer.js";
import { buildRelayWebSocketUrl } from "@openkals/protocol/daemon-endpoints";
import {
  parseConnectionOfferFromUrl,
  type ConnectionOffer,
} from "@openkals/protocol/connection-offer";

const require = createRequire("/Users/k/work/Software-Factory-Core-0791-local-e2e/package.json");
const { chromium } = require("playwright") as typeof import("playwright");
type PlaywrightPage = import("playwright").Page;

const relayEndpoint = process.env.OPENKALS_LIVE_RELAY_ENDPOINT ?? "relay.openfactoryai.co:443";
const hostedOrigin =
  process.env.OPENKALS_HOSTED_PAIR_ORIGIN ?? "https://openfactoryai-pair.web.app";
const liveTest = process.env.RUN_LIVE_RELAY_E2E === "1" ? test : test.skip;

function requireOffer(url: string): ConnectionOffer {
  const offer = parseConnectionOfferFromUrl(url);
  if (!offer) {
    throw new Error("Pairing did not produce a relay connection offer");
  }
  return offer;
}

async function pairingOfferFor(
  openkalsHome: string,
  appBaseUrl = "https://openfactoryai-pair.web.app",
): Promise<{
  url: string;
  offer: ConnectionOffer;
}> {
  const pairing = await generateLocalPairingOffer({
    openkalsHome,
    relayEnabled: true,
    relayEndpoint,
    relayPublicEndpoint: relayEndpoint,
    relayUseTls: true,
    relayPublicUseTls: true,
    appBaseUrl,
    includeQr: false,
  });
  if (!pairing.url) {
    throw new Error("Pairing did not produce a URL");
  }
  return { url: pairing.url, offer: requireOffer(pairing.url) };
}

function tamperOfferServerId(offerUrl: string): string {
  const marker = "#offer=";
  const index = offerUrl.indexOf(marker);
  if (index < 0) throw new Error("Pairing offer did not contain an offer fragment");
  const encoded = offerUrl.slice(index + marker.length);
  const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
    serverId: string;
  };
  payload.serverId = `${payload.serverId}-wrong-host`;
  return `${offerUrl.slice(0, index + marker.length)}${Buffer.from(
    JSON.stringify(payload),
    "utf8",
  ).toString("base64url")}`;
}

async function openHostedPasteSheet(page: PlaywrightPage): Promise<void> {
  await page.goto(hostedOrigin, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.getByTestId("welcome-paste-pairing-link").click({ timeout: 30_000 });
}

async function pairHostedAndOpenConnections(page: PlaywrightPage, offerUrl: string): Promise<void> {
  await openHostedPasteSheet(page);
  await page.getByTestId("pair-device-link").fill(offerUrl);
  await page.getByTestId("pair-device-check").click();
  await page.getByTestId("pair-device-review").waitFor({ timeout: 30_000 });
  await page.getByText(relayEndpoint, { exact: false }).waitFor({ timeout: 5_000 });
  await page.getByTestId("pair-device-confirm").click();
  await page.getByTestId("pair-link-modal").waitFor({ state: "hidden", timeout: 30_000 });
  await page.getByTestId("welcome-screen").waitFor({ state: "hidden", timeout: 30_000 });
  await page.getByTestId("sidebar-settings").click();
  await page.getByTestId("settings-host-section-connections").click();
  const connections = page.getByTestId("host-page-connections-card");
  await connections.waitFor({ timeout: 30_000 });
  await page.getByText(`Relay (${relayEndpoint})`, { exact: true }).waitFor({ timeout: 10_000 });
  await connections.getByText(/^\d+(\.\d+)?(ms|s|µs)$/).waitFor({ timeout: 45_000 });
}

describe("open-Factory hosted relay pairing", () => {
  let daemon: TestopenKalsDaemon | null = null;
  let client: DaemonClient | null = null;

  afterEach(async () => {
    await client?.close().catch(() => undefined);
    await daemon?.close();
  });

  liveTest(
    "mints an offer and connects a DaemonClient through relay.openfactoryai.co",
    async () => {
      daemon = await createTestopenKalsDaemon({
        listen: "127.0.0.1",
        relayEnabled: true,
        relayEndpoint,
        relayUseTls: true,
        logger: pino({ level: "silent" }),
      });
      const pairing = await pairingOfferFor(daemon.openkalsHome);
      expect(pairing.offer.relay.endpoint).toBe(relayEndpoint);
      expect(pairing.offer.relay.useTls).toBe(true);

      client = new DaemonClient({
        url: buildRelayWebSocketUrl({
          endpoint: pairing.offer.relay.endpoint,
          useTls: true,
          serverId: pairing.offer.serverId,
          role: "client",
        }),
        clientId: "clid_openfactory_relay_pairing",
        clientType: "cli",
        connectTimeoutMs: 30_000,
        e2ee: { enabled: true, daemonPublicKeyB64: pairing.offer.daemonPublicKeyB64 },
        reconnect: { enabled: false },
      });

      await client.connect();
      const agents = await client.fetchAgents();
      expect(agents.entries).toEqual([]);
    },
    60_000,
  );

  liveTest(
    "pairs the hosted browser client through relay.openfactoryai.co",
    async () => {
      daemon = await createTestopenKalsDaemon({
        listen: "127.0.0.1",
        relayEnabled: true,
        relayEndpoint,
        relayUseTls: true,
        corsAllowedOrigins: [hostedOrigin],
        logger: pino({ level: "silent" }),
      });
      const pairing = await pairingOfferFor(daemon.openkalsHome, hostedOrigin);
      expect(pairing.url.startsWith(`${hostedOrigin}/#offer=`)).toBe(true);

      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      const consoleLines: string[] = [];
      page.on("console", (msg) => {
        consoleLines.push(`${msg.type()}: ${msg.text()}`);
      });
      page.on("pageerror", (error) => {
        consoleLines.push(`pageerror: ${error.message}`);
      });
      const dumpFailure = async () => {
        await page
          .screenshot({ path: "/tmp/of-pair-host-fail.png", fullPage: true })
          .catch(() => undefined);
        const body = await page
          .locator("body")
          .innerText()
          .catch(() => "");
        console.error("hosted pairing screenshot: /tmp/of-pair-host-fail.png");
        console.error(`hosted pairing body:\n${body}`);
        if (consoleLines.length > 0) {
          console.error(`hosted pairing console:\n${consoleLines.slice(-40).join("\n")}`);
        }
      };
      try {
        await pairHostedAndOpenConnections(page, pairing.url);
      } catch (error) {
        await dumpFailure();
        throw error;
      } finally {
        await browser.close();
      }
    },
    120_000,
  );

  liveTest(
    "rejects invalid and tampered offers on the hosted client",
    async () => {
      daemon = await createTestopenKalsDaemon({
        listen: "127.0.0.1",
        relayEnabled: true,
        relayEndpoint,
        relayUseTls: true,
        corsAllowedOrigins: [hostedOrigin],
        logger: pino({ level: "silent" }),
      });
      const pairing = await pairingOfferFor(daemon.openkalsHome, hostedOrigin);
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      try {
        await openHostedPasteSheet(page);
        await page.getByTestId("pair-device-link").fill("not-a-pairing-link");
        await page.getByTestId("pair-device-check").click();
        await page.getByText("Invalid pairing link", { exact: true }).waitFor({ timeout: 10_000 });
        await page.getByTestId("pair-device-link").fill(tamperOfferServerId(pairing.url));
        await page.getByTestId("pair-device-check").click();
        await page.getByText(/Unable to pair host|did not prove/i).waitFor({ timeout: 30_000 });
        await page.getByTestId("pair-device-review").waitFor({ state: "hidden", timeout: 5_000 });
        await page.getByTestId("pair-device-cancel").click();
        await page.getByTestId("welcome-screen").waitFor({ timeout: 10_000 });
      } finally {
        await browser.close();
      }
    },
    90_000,
  );

  liveTest(
    "reports an unavailable relay without saving a hosted profile",
    async () => {
      const deadEndpoint = "127.0.0.1:59991";
      daemon = await createTestopenKalsDaemon({
        listen: "127.0.0.1",
        relayEnabled: true,
        relayEndpoint: deadEndpoint,
        relayUseTls: false,
        corsAllowedOrigins: [hostedOrigin],
        logger: pino({ level: "silent" }),
      });
      const pairing = await generateLocalPairingOffer({
        openkalsHome: daemon.openkalsHome,
        relayEnabled: true,
        relayEndpoint: deadEndpoint,
        relayPublicEndpoint: deadEndpoint,
        relayUseTls: false,
        relayPublicUseTls: false,
        appBaseUrl: hostedOrigin,
        includeQr: false,
      });
      if (!pairing.url) throw new Error("Pairing did not produce a URL");
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      try {
        await openHostedPasteSheet(page);
        await page.getByTestId("pair-device-link").fill(pairing.url);
        await page.getByTestId("pair-device-check").click();
        await page.getByText("Unable to pair host", { exact: true }).waitFor({ timeout: 30_000 });
        await page.getByTestId("pair-device-cancel").click();
        await page.getByTestId("welcome-screen").waitFor({ timeout: 10_000 });
        await page.getByText(`Relay (${deadEndpoint})`, { exact: true }).waitFor({
          state: "hidden",
          timeout: 5_000,
        });
      } finally {
        await browser.close();
      }
    },
    90_000,
  );

  liveTest(
    "reconnects the hosted client after reload without pasting again",
    async () => {
      daemon = await createTestopenKalsDaemon({
        listen: "127.0.0.1",
        relayEnabled: true,
        relayEndpoint,
        relayUseTls: true,
        corsAllowedOrigins: [hostedOrigin],
        logger: pino({ level: "silent" }),
      });
      const pairing = await pairingOfferFor(daemon.openkalsHome, hostedOrigin);
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      try {
        await pairHostedAndOpenConnections(page, pairing.url);
        await page.reload({ waitUntil: "domcontentloaded" });
        const connections = page.getByTestId("host-page-connections-card");
        await connections.or(page.getByTestId("welcome-screen")).waitFor({ timeout: 60_000 });
        if (await page.getByTestId("welcome-screen").isVisible()) {
          throw new Error("Reload returned to Welcome instead of restoring the paired host");
        }
        await connections.waitFor({ timeout: 10_000 });
        await page
          .getByText(`Relay (${relayEndpoint})`, { exact: true })
          .waitFor({ timeout: 10_000 });
        await connections.getByText(/^\d+(\.\d+)?(ms|s|µs)$/).waitFor({ timeout: 45_000 });
      } catch (error) {
        await page
          .screenshot({ path: "/tmp/of-pair-reconnect-fail.png", fullPage: true })
          .catch(() => undefined);
        const body = await page
          .locator("body")
          .innerText()
          .catch(() => "");
        console.error("hosted reconnect screenshot: /tmp/of-pair-reconnect-fail.png");
        console.error(`hosted reconnect body:\n${body}`);
        throw error;
      } finally {
        await browser.close();
      }
    },
    150_000,
  );
});
