import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { openSessions } from "../support/helpers/archive-tab";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern, getE2EDaemonPort } from "../support/helpers/daemon-port";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const PARENT_LABEL = "openkals.parent-agent-id";
const SOURCE_FILES = [
  "packages/app/e2e/browser/agent-archive-partial-cascade.spec.ts",
  "packages/app/e2e/support/helpers/seed-client.ts",
  "packages/server/src/server/agent/providers/mock-load-test-agent.ts",
  "packages/server/src/server/agent/providers/mock-load-test-agent.test.ts",
  "packages/server/src/server/agent/agent-manager.ts",
  "packages/server/src/server/agent/agent-manager.test.ts",
  "packages/app/src/hooks/use-archive-agent.ts",
  "packages/app/src/components/archive-agent-failure-alert.tsx",
] as const;

interface ArchiveFrame {
  type: string;
  requestId: string;
  agentId: string;
  code?: string;
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sessionMessage(frame: string | Buffer): Record<string, unknown> | null {
  try {
    const envelope = JSON.parse(typeof frame === "string" ? frame : frame.toString()) as {
      type?: unknown;
      message?: unknown;
    };
    const message = envelope.type === "session" ? envelope.message : envelope;
    return message && typeof message === "object" ? (message as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function archiveFrame(message: Record<string, unknown> | null): ArchiveFrame | null {
  if (!message || typeof message.type !== "string") return null;
  if (message.type === "archive_agent_request") {
    return typeof message.requestId === "string" && typeof message.agentId === "string"
      ? { type: message.type, requestId: message.requestId, agentId: message.agentId }
      : null;
  }
  if (message.type !== "rpc_error" && message.type !== "agent_archived") return null;
  const payload = message.payload;
  if (!payload || typeof payload !== "object") return null;
  const fields = payload as Record<string, unknown>;
  if (typeof fields.requestId !== "string") return null;
  if (message.type === "rpc_error") {
    return fields.requestType === "archive_agent_request" && typeof fields.code === "string"
      ? { type: message.type, requestId: fields.requestId, agentId: "", code: fields.code }
      : null;
  }
  return typeof fields.agentId === "string"
    ? { type: message.type, requestId: fields.requestId, agentId: fields.agentId }
    : null;
}

async function capture(page: import("@playwright/test").Page, directory: string, name: string) {
  const bytes = await page.screenshot({ path: path.join(directory, name) });
  return { name, bytes: bytes.length, sha256: hash(bytes) };
}

async function publicAgent(client: Awaited<ReturnType<typeof connectSeedClient>>, agentId: string) {
  const result = await client.fetchAgent({ agentId });
  if (!result || result.agent.id !== agentId) throw new Error("Public agent identity unavailable");
  return {
    id: result.agent.id,
    status: result.agent.status ?? null,
    workspaceId: result.agent.workspaceId ?? null,
    archivedAt: result.agent.archivedAt ?? null,
    parentAgentId: result.agent.labels?.[PARENT_LABEL] ?? null,
  };
}

async function archiveIfActive(
  client: Awaited<ReturnType<typeof connectSeedClient>>,
  agentId: string,
): Promise<void> {
  const agent = await publicAgent(client, agentId);
  if (agent.archivedAt === null) await client.archiveAgent(agentId);
}

async function cleanLaterChild(
  client: Awaited<ReturnType<typeof connectSeedClient>>,
  agentId: string,
): Promise<{
  kind: "already_archived" | "archived_for_cleanup";
  archivedAt: string;
  matched: boolean;
}> {
  const before = await publicAgent(client, agentId);
  if (before.archivedAt !== null) {
    return { kind: "already_archived", archivedAt: before.archivedAt, matched: true };
  }
  const acknowledged = await client.archiveAgent(agentId);
  const after = await publicAgent(client, agentId);
  return {
    kind: "archived_for_cleanup",
    archivedAt: acknowledged.archivedAt,
    matched: after.archivedAt === acknowledged.archivedAt,
  };
}

// One public lifecycle, one retained audit, and fail-closed teardown form this bounded integration cell.
// eslint-disable-next-line complexity
test("a child-close failure still archives a later eligible sibling and leaves History check-only", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const artifactRoot = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!artifactRoot) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
  const directory = path.join(artifactRoot, "agent-archive-partial-cascade");
  await mkdir(directory, { recursive: true });
  const repoRoot = path.resolve(process.cwd(), "../..");
  const sourceSha256 = Object.fromEntries(
    await Promise.all(
      SOURCE_FILES.map(async (file) => [file, hash(await readFile(path.join(repoRoot, file)))]),
    ),
  );
  const audit = {
    schemaVersion: 1,
    boundary: "public parent archive with a real one-shot mock child close failure",
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim(),
    sourceSha256,
    daemonPort: Number(getE2EDaemonPort()),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    projectId: null as string | null,
    workspaceId: null as string | null,
    agentIds: { parent: null as string | null, children: [] as string[] },
    before: null as Record<string, unknown> | null,
    afterError: null as Record<string, unknown> | null,
    afterCleanupArchive: null as Record<string, unknown> | null,
    archiveFrames: { requests: [] as ArchiveFrame[], replies: [] as ArchiveFrame[] },
    requestId: null as string | null,
    alert: { initial: false, checked: false, tabSteps: null as number | null },
    screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
    cleanup: {
      projectAbsent: false,
      workspaceAbsent: false,
      repoAbsent: false,
      allChildrenArchived: false,
      laterChild: null as null | {
        agentId: string;
        kind: "already_archived" | "archived_for_cleanup";
        archivedAt: string;
        matched: boolean;
      },
      daemonLog: null as null | { bytes: number; sha256: string },
    },
    failureCategory: null as string | null,
    completed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  let fixture: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
  let failure: unknown = null;
  try {
    await page.addInitScript(() => {
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
      const server = browser.connectToServer();
      browser.onMessage((frame) => {
        const observed = archiveFrame(sessionMessage(frame));
        if (observed?.type === "archive_agent_request") audit.archiveFrames.requests.push(observed);
        server.send(frame);
      });
      server.onMessage((frame) => {
        const observed = archiveFrame(sessionMessage(frame));
        if (observed) audit.archiveFrames.replies.push(observed);
        browser.send(frame);
      });
    });

    fixture = await seedWorkspace({ repoPrefix: "partial-archive-cascade" });
    audit.projectId = fixture.projectId;
    audit.workspaceId = fixture.workspaceId;
    const create = (title: string, callerAgentId?: string, closeRejections?: number) =>
      fixture!.client.createAgent({
        provider: "mock",
        model: "ten-second-stream",
        modeId: "load-test",
        cwd: fixture!.workspaceDirectory,
        workspaceId: fixture!.workspaceId,
        title,
        ...(callerAgentId ? { callerAgentId } : {}),
        ...(closeRejections ? { featureValues: { mockCloseRejections: closeRejections } } : {}),
      });
    const parent = await create("Partial cascade parent");
    const first = await create("Partial cascade child one", parent.id, 1);
    const second = await create("Partial cascade child two", parent.id);
    audit.agentIds = { parent: parent.id, children: [first.id, second.id] };
    for (const agentId of [parent.id, first.id, second.id]) {
      await fixture.client.waitForAgentUpsert(
        agentId,
        (snapshot) => snapshot.status === "idle",
        30_000,
      );
    }
    const before = await Promise.all(
      [parent.id, first.id, second.id].map((id) => publicAgent(fixture!.client, id)),
    );
    audit.before = { parent: before[0], children: before.slice(1) };
    expect(before.every((agent) => agent.archivedAt === null)).toBe(true);
    expect(before.every((agent) => agent.workspaceId === fixture?.workspaceId)).toBe(true);
    expect(before.slice(1).map((agent) => agent.parentAgentId)).toEqual([parent.id, parent.id]);

    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await openSessions(page);
    const row = page
      .locator('[data-testid^="agent-row-"]')
      .filter({ hasText: "Partial cascade parent" })
      .first();
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    if (!box) throw new Error("Parent History row lacks bounds");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();

    await expect
      .poll(
        () => audit.archiveFrames.requests.filter((item) => item.agentId === parent.id).length,
        {
          timeout: 10_000,
        },
      )
      .toBe(1);
    const request = audit.archiveFrames.requests.find((item) => item.agentId === parent.id);
    if (!request) throw new Error("Parent archive request missing");
    audit.requestId = request.requestId;
    await expect
      .poll(
        () =>
          audit.archiveFrames.replies.filter(
            (item) => item.type === "rpc_error" && item.requestId === request.requestId,
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    expect(
      audit.archiveFrames.replies.find(
        (item) => item.type === "rpc_error" && item.requestId === request.requestId,
      )?.code,
    ).toBe("handler_error");
    expect(
      audit.archiveFrames.replies.filter(
        (item) => item.type === "agent_archived" && item.requestId === request.requestId,
      ),
    ).toHaveLength(0);

    const after = await Promise.all(
      [parent.id, first.id, second.id].map((id) => publicAgent(fixture!.client, id)),
    );
    audit.afterError = { parent: after[0], children: after.slice(1) };
    expect(after[0]?.archivedAt).toMatch(/\d{4}-\d\d-\d\dT/);
    expect(after[1]?.id).toBe(first.id);
    expect(after[1]?.archivedAt).toMatch(/\d{4}-\d\d-\d\dT/);
    expect(after[2]?.id).toBe(second.id);
    expect(after[2]?.archivedAt).toMatch(/\d{4}-\d\d-\d\dT/);
    expect(after.slice(1).every((agent) => agent.parentAgentId === parent.id)).toBe(true);
    audit.screenshots.push(await capture(page, directory, "partial-cascade-handler-error.png"));

    await openSessions(page);
    const alerts = page.getByTestId(`archive-agent-failure-${parent.id}`).filter({ visible: true });
    await expect(alerts).toHaveCount(1, { timeout: 15_000 });
    const alert = alerts.first();
    await expect(alert.getByText("Archive status unconfirmed", { exact: true })).toBeVisible();
    const check = alert.getByRole("button", { name: "Check status", exact: true });
    await expect(check).toBeVisible();
    await expect(alert.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await expect(alert.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
    audit.alert.initial = true;
    audit.screenshots.push(
      await capture(page, directory, "partial-cascade-history-unconfirmed.png"),
    );
    for (let step = 1; step <= 60; step += 1) {
      await page.keyboard.press("Tab");
      if (await check.evaluate((element) => element === document.activeElement)) {
        audit.alert.tabSteps = step;
        break;
      }
    }
    expect(audit.alert.tabSteps).not.toBeNull();
    await page.keyboard.press("Enter");
    await expect(
      alert.getByText("Agent archived; completion unconfirmed", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(alert.getByRole("button", { name: "Retry" })).toHaveCount(0);
    await expect(alert.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
    audit.alert.checked = true;
    expect(audit.archiveFrames.requests.filter((item) => item.agentId === parent.id)).toHaveLength(
      1,
    );
    audit.screenshots.push(await capture(page, directory, "partial-cascade-parent-checked.png"));
  } catch (error) {
    audit.failureCategory = "public_partial_cascade_or_ui_boundary";
    failure = error;
  } finally {
    if (fixture) {
      const survivingChildId = audit.agentIds.children[1];
      for (const childId of audit.agentIds.children.filter((id) => id !== survivingChildId)) {
        try {
          await archiveIfActive(fixture.client, childId);
        } catch {
          // A configured close fault can reject after the daemon stores archivedAt.
        }
      }
      if (survivingChildId) {
        try {
          const cleaned = await cleanLaterChild(fixture.client, survivingChildId);
          audit.cleanup.laterChild = {
            agentId: survivingChildId,
            ...cleaned,
          };
        } catch {
          audit.failureCategory ??= "later_child_cleanup_archive_failed";
        }
      }
      try {
        const children = await Promise.all(
          audit.agentIds.children.map((id) => publicAgent(fixture!.client, id)),
        );
        audit.cleanup.allChildrenArchived =
          children.length === 2 && children.every((agent) => agent.archivedAt !== null);
        audit.afterCleanupArchive = { children };
      } catch {
        audit.failureCategory ??= "child_cleanup_unconfirmed";
      }
      if (audit.agentIds.parent) {
        try {
          await archiveIfActive(fixture.client, audit.agentIds.parent);
        } catch {
          audit.failureCategory ??= "parent_cleanup_unconfirmed";
        }
      }
      try {
        await fixture.cleanup();
        const observer = await connectSeedClient();
        try {
          audit.cleanup.projectAbsent = !(await observer.listProjects()).projects.some(
            (project) => project.projectId === fixture?.projectId,
          );
          audit.cleanup.workspaceAbsent = !(await observer.fetchWorkspaces()).entries.some(
            (workspace) => workspace.id === fixture?.workspaceId,
          );
        } finally {
          await observer.close();
        }
        audit.cleanup.repoAbsent = await access(fixture.repoPath).then(
          () => false,
          () => true,
        );
      } catch {
        audit.failureCategory ??= "fixture_cleanup_unconfirmed";
      }
    }
    if (audit.daemonHome) {
      try {
        const destination = path.join(directory, "isolated-daemon.log");
        await copyFile(path.join(audit.daemonHome, "daemon.log"), destination);
        const bytes = await readFile(destination);
        audit.cleanup.daemonLog = { bytes: bytes.length, sha256: hash(bytes) };
      } catch {
        audit.failureCategory ??= "daemon_log_unavailable";
      }
    }
    audit.completed =
      failure === null &&
      audit.failureCategory === null &&
      audit.alert.checked &&
      audit.cleanup.allChildrenArchived &&
      audit.cleanup.laterChild?.kind === "already_archived" &&
      audit.cleanup.laterChild.matched &&
      audit.cleanup.projectAbsent &&
      audit.cleanup.workspaceAbsent &&
      audit.cleanup.repoAbsent &&
      Boolean(audit.cleanup.daemonLog?.bytes);
    await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  }
  if (failure) throw failure;
  expect(audit.completed).toBe(true);
});
