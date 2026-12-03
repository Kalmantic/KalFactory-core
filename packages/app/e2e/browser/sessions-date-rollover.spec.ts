import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { createIdleAgent, openSessions } from "../support/helpers/archive-tab";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspace } from "../support/helpers/seed-client";

test.use({ timezoneId: "America/Los_Angeles" });

const SPEC_SOURCE = "packages/app/e2e/browser/sessions-date-rollover.spec.ts";
const LIST_SOURCE = "packages/app/src/components/agent-list.tsx";

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function countDateHeadings(page: Page, label: string): Promise<number> {
  return page
    .getByText(label, { exact: true })
    .evaluateAll(
      (nodes) =>
        nodes.filter((node) => node.closest('[data-testid^="agent-row-"]') === null).length,
    );
}

test("History moves a mounted unchanged row from Today to Yesterday at local midnight", async ({
  page,
}, testInfo) => {
  test.setTimeout(130_000);
  const repo = path.resolve(process.cwd(), "../..");
  const audit: Record<string, unknown> = {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim(),
    specSha256: await sha256(path.join(repo, SPEC_SOURCE)),
    listSha256: await sha256(path.join(repo, LIST_SOURCE)),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    responseFrames: [] as Array<Record<string, unknown>>,
    screenshots: [] as Array<Record<string, unknown>>,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const workspace = await seedWorkspace({ repoPrefix: "sessions-date-rollover-" });
  const title = `Rollover history ${randomUUID().slice(0, 8)}`;
  try {
    const agent = await createIdleAgent(workspace.client, {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
    });
    const publicBefore = await workspace.client.fetchAgentHistory();
    const publicEntry = publicBefore.entries.find((entry) => entry.agent.id === agent.id)?.agent as
      | { id: string; updatedAt: string }
      | undefined;
    expect(publicEntry?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    audit.publicUpdatedAtBefore = publicEntry?.updatedAt;

    const responseFrames = audit.responseFrames as Array<Record<string, unknown>>;
    page.on("websocket", (socket) => {
      socket.on("framereceived", ({ payload }) => {
        let envelope: unknown;
        try {
          envelope = JSON.parse(String(payload));
        } catch {
          return;
        }
        if (!envelope || typeof envelope !== "object" || !("message" in envelope)) return;
        const message = envelope.message;
        if (!message || typeof message !== "object" || !("type" in message)) return;
        if (message.type !== "fetch_agent_history_response" || !("payload" in message)) return;
        const history = message.payload;
        if (!history || typeof history !== "object" || !("entries" in history)) return;
        if (!Array.isArray(history.entries)) return;
        for (const entry of history.entries) {
          if (entry?.agent?.id === agent.id) {
            responseFrames.push({ agentId: agent.id, updatedAt: entry.agent.updatedAt });
          }
        }
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-sessions")).toBeVisible({ timeout: 30_000 });
    const clock = await page.evaluate((iso) => {
      const event = new Date(iso);
      const before = new Date(event.getFullYear(), event.getMonth(), event.getDate(), 23, 59, 35);
      const after = new Date(event.getFullYear(), event.getMonth(), event.getDate() + 1, 0, 0, 5);
      return {
        before: before.toISOString(),
        after: after.toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    }, publicEntry!.updatedAt);
    expect(clock.timeZone).toBe("America/Los_Angeles");
    audit.clock = clock;
    await page.clock.setFixedTime(new Date(clock.before));
    await openSessions(page);
    const row = page.getByTestId(`agent-row-${getServerId()}-${agent.id}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => countDateHeadings(page, "Today")).toBe(1);
    await expect.poll(() => responseFrames.length).toBeGreaterThan(0);
    const responseCountAtMount = responseFrames.length;
    audit.responseCountAtMount = responseCountAtMount;

    async function capture(name: string): Promise<void> {
      const file = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path: file });
      (audit.screenshots as Array<Record<string, unknown>>).push({
        name,
        sha256: await sha256(file),
      });
    }

    await capture("today");
    await page.clock.setFixedTime(new Date(clock.after));
    audit.timerWitnessElapsedMs = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const started = performance.now();
          setTimeout(() => resolve(performance.now() - started), 30_000);
        }),
    );
    expect(audit.timerWitnessElapsedMs).toBeGreaterThan(25_000);
    const relativeTime = row.getByTestId("session-activity-time");
    await expect(relativeTime).toHaveText("Yesterday");
    audit.relativeAfterTick = await relativeTime.textContent();
    audit.responseCountAfterTick = responseFrames.length;
    expect(responseFrames.length).toBe(responseCountAtMount);
    await expect.poll(() => countDateHeadings(page, "Yesterday"), { timeout: 35_000 }).toBe(1);
    await expect.poll(() => countDateHeadings(page, "Today")).toBe(0);
    await expect(row).toBeVisible();
    expect(responseFrames.length).toBe(responseCountAtMount);
    const publicAfter = await workspace.client.fetchAgentHistory();
    const sameAgent = publicAfter.entries.find((entry) => entry.agent.id === agent.id)?.agent as
      | { updatedAt: string }
      | undefined;
    expect(sameAgent?.updatedAt).toBe(publicEntry?.updatedAt);
    audit.publicUpdatedAtAfter = sameAgent?.updatedAt;
    await capture("yesterday");

    const search = page.getByTestId("sessions-search-input");
    await search.fill("Rollover history");
    await expect(row).toBeVisible();
    await expect.poll(() => countDateHeadings(page, "Yesterday")).toBe(0);
    await capture("search-flat");
    await page.getByTestId("sessions-search-clear").click();
    await expect.poll(() => countDateHeadings(page, "Yesterday")).toBe(1);
    await expect.poll(() => countDateHeadings(page, "Today")).toBe(0);
    await capture("search-cleared");
    audit.completed = true;
  } finally {
    audit.responseCountAtFinalization = (
      audit.responseFrames as Array<Record<string, unknown>>
    ).length;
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
