import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { connectSeedClient } from "../support/helpers/seed-client";

const SOURCE_FILES = [
  "packages/app/e2e/browser/permission-response-retry.spec.ts",
  "packages/app/src/agent-stream/view.tsx",
  "packages/app/src/components/question-form-card.tsx",
  "packages/app/src/components/ui/alert.tsx",
  "packages/app/src/i18n/resources/en.ts",
  "packages/app/src/styles/theme.ts",
  "packages/server/src/server/agent/providers/mock-load-test-agent.ts",
] as const;

interface PublicPermissionClient {
  fetchAgent(input: { agentId: string }): Promise<{
    agent: { id: string; pendingPermissions: Array<{ id: string; kind: string }> };
  } | null>;
  on(handler: (event: { type: string; agentId?: string; requestId?: string }) => void): () => void;
}

interface RetryScenario {
  name: string;
  initialPrompt: string;
  kind: "plan" | "tool" | "question";
  theme: "light" | "dark";
  compact?: boolean;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function sourceBinding() {
  const root = path.resolve(process.cwd(), "../..");
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        SOURCE_FILES.map(async (file) => [file, sha256(await readFile(path.join(root, file)))]),
      ),
    ),
  };
}

async function capture(page: Page, directory: string, name: string) {
  const bytes = await page.screenshot({ path: path.join(directory, name) });
  return { name, bytes: bytes.length, sha256: sha256(bytes) };
}

function permissionCard(page: Page, kind: RetryScenario["kind"]): Locator {
  if (kind === "plan") return page.getByTestId("permission-plan-card");
  if (kind === "tool") return page.getByTestId("permission-request-question").locator("..");
  return page.getByTestId("question-form-card");
}

async function submitFirstReply(card: Locator, kind: RetryScenario["kind"]): Promise<void> {
  if (kind !== "question") {
    await card.getByRole("button", { name: kind === "plan" ? "Implement" : "Accept" }).click();
    return;
  }
  await card
    .getByRole("textbox", { name: "What is the GitHub private repo URL to push to?" })
    .fill("git@github.com:user/private-repo.git");
  await card.getByRole("button", { name: "Next" }).click();
  await card
    .getByRole("textbox", { name: "What should the first commit message be?" })
    .fill("Retry stays explicit");
  await card.getByTestId("question-form-primary-action").click();
}

async function submitExplicitRetry(card: Locator, kind: RetryScenario["kind"]): Promise<void> {
  if (kind !== "question") {
    const action = card.getByRole("button", { name: kind === "plan" ? "Implement" : "Accept" });
    await expect(action).toBeEnabled();
    await action.click();
    return;
  }
  await card.getByRole("tab", { name: "Question 1 of 2" }).click();
  await expect(
    card.getByRole("textbox", { name: "What is the GitHub private repo URL to push to?" }),
  ).toHaveValue("git@github.com:user/private-repo.git");
  await card.getByRole("tab", { name: "Question 2 of 2" }).click();
  await expect(
    card.getByRole("textbox", { name: "What should the first commit message be?" }),
  ).toHaveValue("Retry stays explicit");
  const action = card.getByTestId("question-form-primary-action");
  await expect(action).toBeEnabled();
  await action.click();
}

async function inspectFailureAlert(card: Locator, theme: RetryScenario["theme"]) {
  const error = card.getByTestId("permission-response-error");
  await expect(error).toBeVisible({ timeout: 5_000 });
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expect(error).toContainText("could not be confirmed");
  const titleColor = await error
    .getByText("Response could not be confirmed. Try again.")
    .evaluate((element) => getComputedStyle(element).color);
  const panelColor = await error.evaluate((element) => getComputedStyle(element).backgroundColor);
  const iconColor = await error
    .locator("svg")
    .first()
    .evaluate((element) => getComputedStyle(element).stroke);
  const tangerineFilledActions = await card
    .getByRole("button")
    .evaluateAll(
      (elements) =>
        elements.filter(
          (element) => getComputedStyle(element).backgroundColor === "rgb(255, 90, 31)",
        ).length,
    );
  const expectedColors =
    theme === "light"
      ? { panel: "rgb(241, 244, 235)", title: "rgb(194, 65, 12)" }
      : { panel: "rgb(42, 37, 25)", title: "rgb(255, 90, 31)" };
  expect(panelColor).toBe(expectedColors.panel);
  expect(titleColor).toBe(expectedColors.title);
  expect(tangerineFilledActions).toBe(0);
  return {
    role: await error.getAttribute("role"),
    panel: panelColor,
    title: titleColor,
    icon: iconColor,
    tangerineFilledActions,
  };
}

async function isRequestPending(
  client: PublicPermissionClient,
  agentId: string,
  requestId: string,
): Promise<boolean> {
  const current = await client.fetchAgent({ agentId });
  return (
    current?.agent.pendingPermissions.some((permission) => permission.id === requestId) ?? false
  );
}

async function verifyFixtureCleanup(
  session: MockAgentWorkspace,
  projectId: string | null,
): Promise<boolean> {
  const verifier = await connectSeedClient({ projectOwnership: "host" });
  try {
    const [workspaces, projects] = await Promise.all([
      verifier.fetchWorkspaces(),
      verifier.listProjects(),
    ]);
    const workspaceAbsent = workspaces.entries.every(
      (workspace) => workspace.id !== session.workspaceId,
    );
    const projectAbsent = projects.projects.every((project) => project.projectId !== projectId);
    const repoAbsent = await access(session.cwd).then(
      () => false,
      () => true,
    );
    return Boolean(projectId) && workspaceAbsent && projectAbsent && repoAbsent;
  } finally {
    await verifier.close();
  }
}

async function retainDaemonLog(directory: string, daemonHome: string | null) {
  if (!daemonHome) return null;
  const destination = path.join(directory, "isolated-daemon.log");
  try {
    await copyFile(path.join(daemonHome, "daemon.log"), destination);
    const bytes = await readFile(destination);
    return { bytes: bytes.length, sha256: sha256(bytes) };
  } catch {
    return null;
  }
}

async function runPermissionRetry(page: Page, input: RetryScenario) {
  const artifactParent = process.env.OPENKALS_E2E_TEMP_ROOT?.trim();
  if (!artifactParent) throw new Error("Use a unique OPENKALS_E2E_TEMP_ROOT for retained evidence");
  const directory = path.join(artifactParent, `permission-response-${input.name}`);
  await mkdir(directory, { recursive: true });
  const audit = {
    schemaVersion: 1,
    surface: "public mock permission response retry",
    scenario: input.name,
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    requestId: null as string | null,
    ownedProjectId: null as string | null,
    pendingAfterRejectedReply: false,
    resolutionsAfterRejectedReply: 0,
    resolutionsAfterRetry: 0,
    screenshots: [] as Array<Awaited<ReturnType<typeof capture>>>,
    failureAlert: null as null | Awaited<ReturnType<typeof inspectFailureAlert>>,
    daemonLog: null as null | { bytes: number; sha256: string },
    interactionCompleted: false,
    completed: false,
    failureCategory: null as string | null,
    cleanupAttempted: false,
    cleanupCallCompleted: false,
    cleanupConfirmed: false,
  };
  expect(audit.daemonPort).not.toBe(6767);
  const session = await seedMockAgentWorkspace({
    repoPrefix: `permission-response-${input.name}-`,
    title: `Permission response ${input.name}`,
    initialPrompt: input.initialPrompt,
    featureValues: { mockPermissionReplyRejections: 1 },
  });
  const client = session.client as unknown as PublicPermissionClient;
  const resolutions: string[] = [];
  const unsubscribe = client.on((event) => {
    if (
      event.type === "agent_permission_resolved" &&
      event.agentId === session.agentId &&
      event.requestId
    ) {
      resolutions.push(event.requestId);
    }
  });
  let interactionError: unknown = null;
  try {
    const ownedWorkspace = (await session.client.fetchWorkspaces()).entries.find(
      (workspace) => workspace.id === session.workspaceId,
    );
    if (!ownedWorkspace) throw new Error("Seeded workspace missing from public list");
    audit.ownedProjectId = ownedWorkspace.projectId;
    if (input.compact) await page.setViewportSize({ width: 390, height: 844 });
    else await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(
      ({ theme, highText }) => {
        localStorage.setItem(
          "@openkals:app-settings",
          JSON.stringify({ theme, ...(highText ? { uiBaseFontSize: 21 } : {}) }),
        );
      },
      { theme: input.theme, highText: Boolean(input.compact) },
    );
    await openAgentRoute(page, session);
    const card = permissionCard(page, input.kind);
    await expect(card).toBeVisible({ timeout: 30_000 });
    const fetched = await client.fetchAgent({ agentId: session.agentId });
    expect(fetched?.agent.id).toBe(session.agentId);
    const pending = fetched?.agent.pendingPermissions ?? [];
    expect(pending).toHaveLength(1);
    const requestId = pending[0]?.id;
    if (!requestId) throw new Error("Public permission request ID missing");
    audit.requestId = requestId;
    audit.screenshots.push(await capture(page, directory, "pending.png"));

    await submitFirstReply(card, input.kind);
    audit.failureAlert = await inspectFailureAlert(card, input.theme);
    await expect
      .poll(() => isRequestPending(client, session.agentId, requestId), { timeout: 5_000 })
      .toBe(true);
    audit.pendingAfterRejectedReply = true;
    audit.resolutionsAfterRejectedReply = resolutions.length;
    expect(resolutions).toEqual([]);
    audit.screenshots.push(await capture(page, directory, "reply-rejected.png"));

    await submitExplicitRetry(card, input.kind);
    await expect(card.getByTestId("permission-response-error")).toHaveCount(0);
    await expect(card).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(() => isRequestPending(client, session.agentId, requestId), { timeout: 15_000 })
      .toBe(false);
    audit.resolutionsAfterRetry = resolutions.filter((id) => id === requestId).length;
    expect(audit.resolutionsAfterRetry).toBe(1);
    audit.screenshots.push(await capture(page, directory, "reply-confirmed.png"));
    audit.interactionCompleted = true;
  } catch (error) {
    audit.failureCategory = "assertion_or_setup";
    interactionError = error;
  }
  unsubscribe();
  audit.cleanupAttempted = true;
  try {
    await session.cleanup();
    audit.cleanupCallCompleted = true;
    audit.cleanupConfirmed = await verifyFixtureCleanup(session, audit.ownedProjectId);
  } catch {
    audit.failureCategory ??= "cleanup_unconfirmed";
  }
  audit.daemonLog = await retainDaemonLog(directory, audit.daemonHome);
  audit.completed =
    audit.interactionCompleted && audit.cleanupConfirmed && audit.daemonLog !== null;
  await writeFile(path.join(directory, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
  if (interactionError) throw interactionError;
  expect(audit.cleanupConfirmed).toBe(true);
  expect(audit.daemonLog).not.toBeNull();
}

test("plan permission reply failure stays pending until explicit retry", async ({ page }) => {
  test.setTimeout(120_000);
  await runPermissionRetry(page, {
    name: "plan-light-wide",
    initialPrompt: "Emit synthetic plan approval.",
    kind: "plan",
    theme: "light",
  });
});

test("question permission reply failure preserves answers and retries", async ({ page }) => {
  test.setTimeout(120_000);
  await runPermissionRetry(page, {
    name: "question-dark-compact-high-text",
    initialPrompt: "Emit synthetic questions: two free-write questions.",
    kind: "question",
    theme: "dark",
    compact: true,
  });
});

test("tool permission reply failure stays pending until explicit retry", async ({ page }) => {
  test.setTimeout(120_000);
  await runPermissionRetry(page, {
    name: "tool-dark-wide",
    initialPrompt: "Emit synthetic tool permission.",
    kind: "tool",
    theme: "dark",
  });
});
