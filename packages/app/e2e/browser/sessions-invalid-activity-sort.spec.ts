import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { createIdleAgent, openSessions } from "../support/helpers/archive-tab";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";

const SPEC_SOURCE = "packages/app/e2e/browser/sessions-invalid-activity-sort.spec.ts";
const HOOK_SOURCE = "packages/app/src/hooks/use-agent-history.ts";
const KNOWN_ACTIVITY = "2020-01-01T00:00:00.000Z";
const INVALID_ACTIVITY = "not-a-date";

interface DeliveredHistoryRewrite {
  connectionId: number;
  agentId: string;
  originalUpdatedAt: string;
  forwardedUpdatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rewriteHistoryFrame(
  message: string | Buffer,
  replacements: Record<string, string>,
): { value: string | Buffer; rewrites: Omit<DeliveredHistoryRewrite, "connectionId">[] } {
  let envelope: unknown;
  try {
    envelope = JSON.parse(String(message));
  } catch {
    return { value: message, rewrites: [] };
  }
  if (!isRecord(envelope) || envelope.type !== "session" || !isRecord(envelope.message)) {
    return { value: message, rewrites: [] };
  }
  const session = envelope.message;
  if (session.type !== "fetch_agent_history_response" || !isRecord(session.payload)) {
    return { value: message, rewrites: [] };
  }
  const entries = session.payload.entries;
  if (!Array.isArray(entries)) return { value: message, rewrites: [] };

  const rewrites: Omit<DeliveredHistoryRewrite, "connectionId">[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || !isRecord(entry.agent)) continue;
    const agent = entry.agent;
    if (typeof agent.id !== "string" || typeof agent.updatedAt !== "string") continue;
    const replacement = replacements[agent.id];
    if (replacement === undefined) continue;
    rewrites.push({
      agentId: agent.id,
      originalUpdatedAt: agent.updatedAt,
      forwardedUpdatedAt: replacement,
    });
    agent.updatedAt = replacement;
  }
  return { value: rewrites.length > 0 ? JSON.stringify(envelope) : message, rewrites };
}

async function installHistoryBoundary(page: Page, replacements: Record<string, string>) {
  let connectionCount = 0;
  const deliveries: DeliveredHistoryRewrite[] = [];
  await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
    const connectionId = ++connectionCount;
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => daemonSocket.send(message));
    daemonSocket.onMessage((message) => {
      const transformed = rewriteHistoryFrame(message, replacements);
      browserSocket.send(transformed.value);
      for (const rewrite of transformed.rewrites) {
        deliveries.push({ connectionId, ...rewrite });
      }
    });
  });
  return deliveries;
}

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

test("History places an invalid activity time after known activity", async ({ page }, testInfo) => {
  test.setTimeout(100_000);
  const repo = path.resolve(process.cwd(), "../..");
  const audit: Record<string, unknown> = {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim(),
    specSha256: await sha256(path.join(repo, SPEC_SOURCE)),
    hookSha256: await sha256(path.join(repo, HOOK_SOURCE)),
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    fixture: { knownActivity: KNOWN_ACTIVITY, invalidActivity: INVALID_ACTIVITY },
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const workspace = await seedWorkspace({ repoPrefix: "sessions-invalid-activity-" });
  try {
    const nonce = randomUUID().slice(0, 8);
    const older = await createIdleAgent(workspace.client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: `Known activity ${nonce}`,
    });
    const newer = await createIdleAgent(workspace.client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: `Unknown activity ${nonce}`,
    });
    const publicBefore = await workspace.client.fetchAgentHistory();
    const before = publicBefore.entries
      .filter((entry) => entry.agent.id === older.id || entry.agent.id === newer.id)
      .map((entry) => {
        const agent = entry.agent as { id: string; updatedAt: string };
        return { id: agent.id, updatedAt: agent.updatedAt };
      });
    expect(before.map((agent) => agent.id)).toEqual([newer.id, older.id]);
    expect(Date.parse(before[0].updatedAt)).toBeGreaterThan(Date.parse(before[1].updatedAt));
    audit.publicBefore = before;
    audit.agentIds = { known: older.id, invalid: newer.id };

    const deliveries = await installHistoryBoundary(page, {
      [older.id]: KNOWN_ACTIVITY,
      [newer.id]: INVALID_ACTIVITY,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await gotoAppShell(page);
    await openSessions(page);

    const knownRow = page.getByTestId(`agent-row-${getServerId()}-${older.id}`);
    const invalidRow = page.getByTestId(`agent-row-${getServerId()}-${newer.id}`);
    await expect(knownRow).toBeVisible({ timeout: 30_000 });
    await expect(invalidRow).toBeVisible();
    await expect(page.getByText("Older", { exact: true })).toHaveCount(1);
    await expect(page.getByText("Today", { exact: true })).toHaveCount(0);
    await expect.poll(() => new Set(deliveries.map((delivery) => delivery.agentId)).size).toBe(2);
    expect(deliveries.some((delivery) => delivery.forwardedUpdatedAt === KNOWN_ACTIVITY)).toBe(
      true,
    );
    expect(deliveries.some((delivery) => delivery.forwardedUpdatedAt === INVALID_ACTIVITY)).toBe(
      true,
    );
    audit.deliveries = deliveries;

    const invalidTime = invalidRow.getByTestId("session-activity-time");
    await expect(invalidTime).toHaveText("Time unavailable");
    await expect(invalidRow.getByTestId("session-activity-trigger")).toHaveCount(0);
    await invalidTime.hover();
    await expect(page.getByTestId("session-activity-tooltip")).toHaveCount(0);
    const knownTime = knownRow.getByTestId("session-activity-time");
    await expect(knownTime).toBeVisible();
    const expectedRelative = await page.evaluate((iso) => {
      const date = new Date(iso);
      return `${date.toLocaleDateString("en-US", { month: "short" })} ${date.getDate()}`;
    }, KNOWN_ACTIVITY);
    await expect(knownTime).toHaveText(expectedRelative);
    const expectedAbsolute = await page.evaluate(
      (iso) =>
        new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(iso)),
      KNOWN_ACTIVITY,
    );
    const knownTrigger = knownRow.getByTestId("session-activity-trigger");
    await knownTrigger.hover();
    await expect(page.getByTestId("session-activity-tooltip")).toContainText(expectedAbsolute);
    await page.mouse.move(1272, 790);
    await expect(page.getByTestId("session-activity-tooltip")).not.toBeVisible();
    audit.expectedKnownRelative = expectedRelative;
    audit.expectedKnownAbsolute = expectedAbsolute;
    const publicAfter = await workspace.client.fetchAgentHistory();
    const after = publicAfter.entries
      .filter((entry) => entry.agent.id === older.id || entry.agent.id === newer.id)
      .map((entry) => {
        const agent = entry.agent as { id: string; updatedAt: string };
        return { id: agent.id, updatedAt: agent.updatedAt };
      });
    expect(after).toEqual(before);
    audit.publicAfter = after;

    const rows = page.locator(
      `[data-testid="agent-row-${getServerId()}-${older.id}"], [data-testid="agent-row-${getServerId()}-${newer.id}"]`,
    );
    const observedOrder = await rows.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-testid")),
    );
    audit.observedOrder = observedOrder;
    const screenshot = testInfo.outputPath("history-invalid-activity.png");
    await page.screenshot({ path: screenshot });
    audit.screenshotSha256 = await sha256(screenshot);
    expect(observedOrder).toEqual([
      `agent-row-${getServerId()}-${older.id}`,
      `agent-row-${getServerId()}-${newer.id}`,
    ]);
    audit.completed = true;
  } finally {
    await workspace.cleanup().catch((error: unknown) => {
      audit.cleanupError = String(error);
    });
    const home = process.env.E2E_OPENKALS_HOME;
    if (home) {
      await copyFile(path.join(home, "daemon.log"), testInfo.outputPath("daemon.log")).catch(
        (error: unknown) => {
          audit.logCopyError = String(error);
        },
      );
    }
    await writeFile(testInfo.outputPath("audit.json"), JSON.stringify(audit, null, 2));
  }
});
