import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

type WireMessage = string | Buffer;

function sessionMessage(message: WireMessage): Record<string, unknown> | null {
  if (typeof message !== "string") return null;
  try {
    const envelope = JSON.parse(message) as { type?: unknown; message?: unknown };
    return envelope.type === "session" && envelope.message && typeof envelope.message === "object"
      ? (envelope.message as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function installProviderConfigFailureGate(page: Page) {
  const toggleRequestIds: string[] = [];
  let heldSuccessfulRequest: { send: () => void } | null = null;

  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      const request = sessionMessage(message);
      const config = request?.config as
        | { providers?: { claude?: { enabled?: unknown } } }
        | undefined;
      if (
        request?.type !== "set_daemon_config_request" ||
        config?.providers?.claude?.enabled !== false ||
        typeof request.requestId !== "string"
      ) {
        server.send(message);
        return;
      }

      toggleRequestIds.push(request.requestId);
      if (toggleRequestIds.length <= 2) {
        browser.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "rpc_error",
              payload: {
                requestId: request.requestId,
                requestType: request.type,
                error:
                  toggleRequestIds.length === 1
                    ? "Test first toggle rejection."
                    : "Test retry still rejected.",
                code: "handler_error",
              },
            },
          }),
        );
        return;
      }

      heldSuccessfulRequest = { send: () => server.send(message) };
    });
    server.onMessage((message) => browser.send(message));
  });

  return {
    get requestCount() {
      return toggleRequestIds.length;
    },
    get hasHeldRequest() {
      return heldSuccessfulRequest !== null;
    },
    releaseSuccessfulRequest() {
      if (!heldSuccessfulRequest) throw new Error("No successful daemon request was held");
      heldSuccessfulRequest.send();
      heldSuccessfulRequest = null;
    },
  };
}

async function installOverlappingProviderFailureGate(page: Page) {
  const claudeRequestIds: string[] = [];
  const codexRequestIds: string[] = [];
  const codexEnabledValues: boolean[] = [];
  const daemonResponseIds: string[] = [];
  let heldClaudeRetry: { send: () => void } | null = null;

  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      const request = sessionMessage(message);
      const config = request?.config as
        | { providers?: { claude?: { enabled?: unknown }; codex?: { enabled?: unknown } } }
        | undefined;
      if (request?.type !== "set_daemon_config_request" || typeof request.requestId !== "string") {
        server.send(message);
        return;
      }

      if (config?.providers?.claude?.enabled === false) {
        claudeRequestIds.push(request.requestId);
        if (claudeRequestIds.length === 1) {
          browser.send(
            JSON.stringify({
              type: "session",
              message: {
                type: "rpc_error",
                payload: {
                  requestId: request.requestId,
                  requestType: request.type,
                  error: "Test Claude change rejected.",
                  code: "handler_error",
                },
              },
            }),
          );
          return;
        }
        if (claudeRequestIds.length === 2) {
          heldClaudeRetry = { send: () => server.send(message) };
          return;
        }
        throw new Error(`Unexpected Claude config write ${claudeRequestIds.length}`);
      }

      if (typeof config?.providers?.codex?.enabled === "boolean") {
        codexEnabledValues.push(config.providers.codex.enabled);
        codexRequestIds.push(request.requestId);
        if (codexRequestIds.length === 1) {
          browser.send(
            JSON.stringify({
              type: "session",
              message: {
                type: "rpc_error",
                payload: {
                  requestId: request.requestId,
                  requestType: request.type,
                  error: "Test Codex change rejected.",
                  code: "handler_error",
                },
              },
            }),
          );
          return;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const response = sessionMessage(message);
      if (response?.type === "set_daemon_config_response") {
        const payload = response.payload as { requestId?: unknown } | undefined;
        if (typeof payload?.requestId === "string") daemonResponseIds.push(payload.requestId);
      }
      browser.send(message);
    });
  });

  return {
    claudeRequestIds,
    codexRequestIds,
    codexEnabledValues,
    daemonResponseIds,
    get hasHeldClaudeRetry() {
      return heldClaudeRetry !== null;
    },
    releaseClaudeRetry() {
      if (!heldClaudeRetry) throw new Error("No Claude retry was held");
      heldClaudeRetry.send();
      heldClaudeRetry = null;
    },
  };
}

async function installProviderFailureRetentionGate(page: Page) {
  const claudeRequestIds: string[] = [];
  const codexRequestIds: string[] = [];
  const daemonResponseIds: string[] = [];
  let heldClaudeRetry: { reject: () => void } | null = null;

  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      const request = sessionMessage(message);
      const config = request?.config as
        | { providers?: { claude?: { enabled?: unknown }; codex?: { enabled?: unknown } } }
        | undefined;
      if (request?.type !== "set_daemon_config_request" || typeof request.requestId !== "string") {
        server.send(message);
        return;
      }
      if (config?.providers?.claude?.enabled === false) {
        claudeRequestIds.push(request.requestId);
        if (claudeRequestIds.length <= 2) {
          const reject = () =>
            browser.send(
              JSON.stringify({
                type: "session",
                message: {
                  type: "rpc_error",
                  payload: {
                    requestId: request.requestId,
                    requestType: request.type,
                    error:
                      claudeRequestIds.length === 1
                        ? "Test first Claude rejection."
                        : "Test held Claude retry rejection.",
                    code: "handler_error",
                  },
                },
              }),
            );
          if (claudeRequestIds.length === 1) reject();
          else heldClaudeRetry = { reject };
          return;
        }
      }
      if (config?.providers?.codex?.enabled === false) codexRequestIds.push(request.requestId);
      server.send(message);
    });
    server.onMessage((message) => {
      const response = sessionMessage(message);
      if (response?.type === "set_daemon_config_response") {
        const payload = response.payload as { requestId?: unknown } | undefined;
        if (typeof payload?.requestId === "string") daemonResponseIds.push(payload.requestId);
      }
      browser.send(message);
    });
  });

  return {
    claudeRequestIds,
    codexRequestIds,
    daemonResponseIds,
    get hasHeldClaudeRetry() {
      return heldClaudeRetry !== null;
    },
    rejectHeldClaudeRetry() {
      if (!heldClaudeRetry) throw new Error("No Claude retry was held");
      heldClaudeRetry.reject();
      heldClaudeRetry = null;
    },
  };
}

test("connected provider Retry reports pending, blocks duplicates, and recovers", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const gate = await installProviderConfigFailureGate(page);
  await page.goto(buildSettingsHostSectionRoute(getServerId(), "providers"));

  const toggle = page.getByRole("switch", { name: "Enable Claude" });
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();

  const callout = page.getByTestId("providers-failure");
  const retry = callout.getByRole("button", { name: "Retry" });
  await expect(callout).toContainText("Test first toggle rejection.");
  await expect(callout).toContainText("Claude is unchanged.");
  await expect(retry).toBeEnabled();
  expect(gate.requestCount).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("1-provider-update-failed.png") });

  await retry.click();
  await expect(callout).toContainText("Test retry still rejected.");
  await expect(callout).not.toContainText("Test first toggle rejection.");
  await expect(retry).toBeEnabled();
  expect(gate.requestCount).toBe(2);
  await page.screenshot({ path: testInfo.outputPath("2-provider-retry-failed.png") });

  await retry.click();
  await expect.poll(() => gate.hasHeldRequest).toBe(true);
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveText("Retrying...");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(toggle).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: testInfo.outputPath("3-provider-retry-pending.png") });
  await retry.click({ force: true });
  await expect(page.getByTestId("provider-settings-sheet")).toBeHidden();
  await toggle.click({ force: true });
  expect(gate.requestCount).toBe(3);
  await expect(page.getByTestId("provider-settings-sheet")).toBeHidden();

  gate.releaseSuccessfulRequest();
  await expect(callout).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.screenshot({ path: testInfo.outputPath("4-provider-retry-recovered.png") });
  await writeFile(
    testInfo.outputPath("provider-failure-retry-boundary.json"),
    JSON.stringify(
      {
        boundary: "real Chrome → isolated daemon WebSocket",
        daemonPort: Number(getE2EDaemonPort()),
        requestType: "set_daemon_config_request",
        target: { provider: "claude", enabled: false },
        injectedProtocolFailures: 2,
        heldThirdClientRequest: true,
        duplicateClickAddedRequest: false,
        finalMatchingRequestCount: gate.requestCount,
        recoveredThroughRealDaemon: true,
      },
      null,
      2,
    ),
  );
});

test("a new provider failure waits for another provider's retry without claiming it is retrying", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const gate = await installOverlappingProviderFailureGate(page);
  await page.goto(buildSettingsHostSectionRoute(getServerId(), "providers"));

  const claude = page.getByRole("switch", { name: "Enable Claude" });
  const codex = page.getByRole("switch", { name: "Enable Codex" });
  await expect(claude).toBeVisible({ timeout: 30_000 });
  await expect(codex).toBeVisible();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await claude.click();

  const callout = page.getByTestId("providers-failure");
  await expect(callout).toContainText("Test Claude change rejected.");
  await expect(callout.getByRole("button", { name: "Retry" })).toBeEnabled();
  await callout.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => gate.hasHeldClaudeRetry).toBe(true);
  await expect(callout.getByRole("button", { name: "Retrying..." })).toBeDisabled();
  expect(gate.claudeRequestIds).toHaveLength(2);
  expect(new Set(gate.claudeRequestIds).size).toBe(2);

  await codex.click();
  await expect(callout).toContainText("Test Codex change rejected.");
  await expect(callout).toContainText("Codex is unchanged.");
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await expect(callout).toContainText("Wait for the other provider change to finish, then retry.");
  const waitingRetry = callout.getByRole("button", { name: "Retry" });
  await expect(waitingRetry).toBeDisabled();
  await expect(callout.getByRole("button", { name: "Retrying..." })).toHaveCount(0);
  expect(gate.codexRequestIds).toHaveLength(1);
  await page.screenshot({ path: testInfo.outputPath("1-codex-waits-for-claude.png") });

  await waitingRetry.click({ force: true });
  expect(gate.claudeRequestIds).toHaveLength(2);
  expect(gate.codexRequestIds).toHaveLength(1);
  await expect(codex).toHaveAttribute("aria-checked", "true");

  gate.releaseClaudeRetry();
  await expect.poll(() => gate.daemonResponseIds.includes(gate.claudeRequestIds[1]!)).toBe(true);
  await expect(callout).toContainText("Test Codex change rejected.");
  await expect(callout).not.toContainText(
    "Wait for the other provider change to finish, then retry.",
  );
  await expect(waitingRetry).toBeEnabled();
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await page.screenshot({ path: testInfo.outputPath("2-codex-ready-to-retry.png") });

  await waitingRetry.click();
  await expect.poll(() => gate.codexRequestIds.length).toBe(2);
  await expect.poll(() => gate.daemonResponseIds.includes(gate.codexRequestIds[1]!)).toBe(true);
  await expect(callout).toBeHidden();
  await expect(codex).toHaveAttribute("aria-checked", "false");
  await page.screenshot({ path: testInfo.outputPath("3-codex-recovered.png") });
  expect(new Set([...gate.claudeRequestIds, ...gate.codexRequestIds]).size).toBe(4);
  expect(gate.codexEnabledValues).toEqual([false, false]);

  await writeFile(
    testInfo.outputPath("provider-overlap-boundary.json"),
    JSON.stringify(
      {
        boundary: "real Chrome → isolated daemon WebSocket",
        daemonPort: Number(getE2EDaemonPort()),
        requestType: "set_daemon_config_request",
        claudeRequestIds: gate.claudeRequestIds,
        codexRequestIds: gate.codexRequestIds,
        codexEnabledValues: gate.codexEnabledValues,
        daemonResponseIds: gate.daemonResponseIds,
        heldClaudeRetry: true,
        forcedWaitingClickAddedRequest: false,
        codexRetryForwardedToRealDaemon: true,
        finalCalloutCleared: true,
      },
      null,
      2,
    ),
  );
});

test("another provider's successful change retains and recovers a retrying failure", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const gate = await installProviderFailureRetentionGate(page);
  await page.goto(buildSettingsHostSectionRoute(getServerId(), "providers"));

  const claude = page.getByRole("switch", { name: "Enable Claude" });
  const codex = page.getByRole("switch", { name: "Enable Codex" });
  await expect(claude).toBeVisible({ timeout: 30_000 });
  await expect(codex).toBeVisible();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  await expect(codex).toHaveAttribute("aria-checked", "true");
  await claude.click();

  const callout = page.getByTestId("providers-failure");
  await expect(callout).toContainText("Test first Claude rejection.");
  await expect(callout).toContainText("Claude is unchanged.");
  await callout.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => gate.hasHeldClaudeRetry).toBe(true);
  await expect(callout.getByRole("button", { name: "Retrying..." })).toBeDisabled();
  expect(gate.claudeRequestIds).toHaveLength(2);

  await codex.click();
  await expect.poll(() => gate.codexRequestIds.length).toBe(1);
  await expect.poll(() => gate.daemonResponseIds.includes(gate.codexRequestIds[0]!)).toBe(true);
  await expect(codex).toHaveAttribute("aria-checked", "false");
  await expect(callout).toContainText("Test first Claude rejection.");
  await expect(callout).toContainText("Claude is unchanged.");
  const pendingRetry = callout.getByRole("button", { name: "Retrying..." });
  await expect(pendingRetry).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("1-claude-retry-retained-after-codex.png") });
  await pendingRetry.click({ force: true });
  expect(gate.claudeRequestIds).toHaveLength(2);
  expect(gate.codexRequestIds).toHaveLength(1);

  gate.rejectHeldClaudeRetry();
  await expect(callout).toContainText("Test held Claude retry rejection.");
  await expect(callout).not.toContainText("Test first Claude rejection.");
  await expect(callout).toContainText("Claude is unchanged.");
  await expect(claude).toHaveAttribute("aria-checked", "true");
  const readyRetry = callout.getByRole("button", { name: "Retry" });
  await expect(readyRetry).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("2-claude-retry-actionable.png") });

  await readyRetry.click();
  await expect.poll(() => gate.claudeRequestIds.length).toBe(3);
  await expect.poll(() => gate.daemonResponseIds.includes(gate.claudeRequestIds[2]!)).toBe(true);
  await expect(callout).toBeHidden();
  await expect(claude).toHaveAttribute("aria-checked", "false");
  await page.screenshot({ path: testInfo.outputPath("3-claude-recovered.png") });
  expect(new Set([...gate.claudeRequestIds, ...gate.codexRequestIds]).size).toBe(4);

  await writeFile(
    testInfo.outputPath("provider-failure-retention-boundary.json"),
    JSON.stringify(
      {
        boundary: "real Chrome → isolated daemon WebSocket",
        daemonPort: Number(getE2EDaemonPort()),
        requestType: "set_daemon_config_request",
        claudeRequestIds: gate.claudeRequestIds,
        codexRequestIds: gate.codexRequestIds,
        daemonResponseIds: gate.daemonResponseIds,
        initialClaudeErrorInjected: true,
        heldSecondClaudeRequestRejected: true,
        codexChangeForwardedToRealDaemon: true,
        duplicateClickAddedRequest: false,
        thirdClaudeRetryForwardedToRealDaemon: true,
        finalCalloutCleared: true,
      },
      null,
      2,
    ),
  );
});
