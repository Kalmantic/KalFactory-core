import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { buildSeededHost, buildCreateAgentPreferences } from "../support/helpers/daemon-registry";
import {
  FACTORY_PLUGIN_ID,
  invokeFactoryIntake,
  pairedFactoryPluginRoot,
  requireOk,
  waitForIntakeReview,
  waitForPlannerIdle,
  writeIntakeArtifacts,
  type FactoryIntakeResult,
  type FactoryIntakeState,
  type FactorySettingsResult,
} from "../support/helpers/factory-local";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
  QUIET_FACTORY_TANGERINE_RGB,
  type QuietFactoryColorBudgetAudit,
} from "../support/helpers/quiet-factory-color-budget";
import { buildHostWorkspaceRoute, buildSettingsHostSectionRoute } from "@/utils/host-routes";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const WIDE_VIEWPORT = { width: 1280, height: 800 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const INK_RGB = "rgb(20, 18, 13)";
const SPEC_PATH = "packages/app/e2e/browser/software-factory-provider-hierarchy.local.spec.ts";
const EXPECTED_HOST_REVISION = "a0ee063708009bf702e56e07344d662c7a9e06f4";
const EXPECTED_PLUGIN_REVISION = "2d55c3ca10d67031ef3e10281fa065046fa3e2d2";

interface ProviderFinding {
  providerId: string;
  state: "ready" | "checking" | "needs_attention" | "unavailable";
  action: "none" | "sign_in" | "choose_provider" | "setup";
  blocking: boolean;
  detail: string | null;
}

interface ProviderReadiness {
  ok: boolean;
  message: string | null;
  startBlocked: boolean;
  fallbackProviderId: string | null;
  findings: ProviderFinding[];
}

interface ProviderSnapshot {
  entries: Array<{
    provider: string;
    status: "ready" | "loading" | "error" | "unavailable";
    enabled: boolean;
    models?: Array<{ id: string }>;
  }>;
}

interface FactoryTemplate {
  id: string;
  revision: number;
  name: string;
  stations: Array<{
    id: string;
    role: "maker" | "checker";
    modelChoice?: { mode: "auto" | "prefer" | "require"; binding?: string };
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

interface TemplateMutation {
  ok: boolean;
  code: string | null;
  message: string | null;
  template: FactoryTemplate | null;
}

type TestClient = Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>> & {
  getProvidersSnapshot(options: { cwd: string }): Promise<ProviderSnapshot>;
  refreshProvidersSnapshot(options: { cwd: string }): Promise<unknown>;
};

interface SourceRevision {
  revision: string;
  clean: boolean;
  status: string[];
  permittedDirtyPaths: string[];
  permittedStatus: string[];
}

interface ProviderRowAudit {
  label: string;
  text: string;
  fill: string;
  textColor: string;
  genericMarks: number;
  disabled: boolean;
}

interface LayoutAudit {
  semanticOrder: string[];
  overflow: { innerWidth: number; scrollWidth: number; offscreenActions: string[] };
  rows: ProviderRowAudit[];
  start: { disabled: boolean; fill: string; textColor: string };
  colorBudget: QuietFactoryColorBudgetAudit;
  focus: {
    reviewEntry: {
      keyboardReached: boolean;
      outlineStyle: string;
      outlineWidth: string;
      outlineColor: string;
      visible: boolean;
    };
    disabledStart: { omittedFromTabOrder: boolean; tabStopsChecked: number };
  };
}

interface ScreenshotEvidence {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  mode: {
    theme: "light" | "dark";
    viewport: "wide" | "compact";
    grayscale: boolean;
    uiBaseFontSize: number;
  };
  audit: LayoutAudit;
}

interface CaseEvidence {
  id: "TC-103" | "TC-104" | "TC-022";
  readiness: ProviderReadiness;
  providerSnapshot: ReturnType<typeof normalizedProviderSnapshot>;
  screenshots: ScreenshotEvidence[];
  recovery?: {
    route: string;
    intakeStatus: string | null;
    approval: unknown;
    factoryId: unknown;
    reviewDigest: string | null;
  };
  recheck?: {
    staleReviewBlocker: { reason: string; startDisabled: boolean };
    staleScreenshot: { path: string; bytes: number; sha256: string };
    ready: ProviderReadiness;
    readyProviderSnapshot: ReturnType<typeof normalizedProviderSnapshot>;
    screenshot: { path: string; bytes: number; sha256: string };
    startEnabled: boolean;
    approveRequests: number;
    launchRequests: number;
    beforeRevision: number;
    intakeRevision: number;
    reviewDigest: string | null;
  };
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function providerId(binding: string): string {
  return binding.split("/", 1)[0] ?? binding;
}

function sourceRevision(root: string, permittedDirtyPaths: readonly string[] = []): SourceRevision {
  const allStatus = execFileSync("git", ["status", "--short"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  const permitted = allStatus.filter((line) => permittedDirtyPaths.includes(line.slice(3)));
  const status = allStatus.filter((line) => !permitted.includes(line));
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    clean: status.length === 0,
    status,
    permittedDirtyPaths: [...permittedDirtyPaths],
    permittedStatus: permitted,
  };
}

function providerStateLabel(state: ProviderFinding["state"]): string {
  if (state === "ready") return "Ready";
  if (state === "checking") return "Checking...";
  if (state === "needs_attention") return "Needs attention";
  return "Unavailable";
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function providerGuidance(finding: ProviderFinding): string | null {
  if (!finding.detail || finding.action === "none") return null;
  return finding.detail;
}

function normalFinding(finding: ProviderFinding | undefined, label: string): ProviderFinding {
  if (!finding || !["needs_attention", "unavailable"].includes(finding.state)) {
    throw new Error(
      `${label} must be a normal needs_attention or unavailable result: ${JSON.stringify(finding)}`,
    );
  }
  return finding;
}

function errorMessage(error: unknown): string | null {
  if (error === null || error === undefined) return null;
  return error instanceof Error ? error.message : String(error);
}

function observeFactoryActionRequests(page: Page): { approve: number; launch: number } {
  const requests = { approve: 0, launch: 0 };
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const envelope = JSON.parse(payload) as {
          type?: unknown;
          message?: { type?: unknown; pluginId?: unknown; method?: unknown };
          pluginId?: unknown;
          method?: unknown;
        };
        const message = envelope.type === "session" ? envelope.message : envelope;
        if (message?.type !== "plugin.rpc.invoke.request" || message.pluginId !== FACTORY_PLUGIN_ID)
          return;
        if (message.method === "factory.intake.approve") requests.approve += 1;
        if (message.method === "factory.launch") requests.launch += 1;
      } catch {
        return;
      }
    });
  });
  return requests;
}

function normalizedProviderSnapshot(snapshot: ProviderSnapshot) {
  return snapshot.entries.map((entry) => ({
    provider: entry.provider,
    status: entry.status,
    enabled: entry.enabled,
    modelIds: (entry.models ?? []).map((model) => model.id).sort(),
  }));
}

async function installIsolatedHostInBrowser(page: Page, daemon: IsolatedHostDaemon): Promise<void> {
  await page.addInitScript(
    ({ host, preferences }) => {
      localStorage.setItem("@openkals:e2e", "1");
      localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
      localStorage.removeItem("@openkals:settings");
      localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
    },
    {
      host: buildSeededHost({
        serverId: daemon.serverId,
        endpoint: `127.0.0.1:${daemon.port}`,
        label: "Provider hierarchy evidence host",
        nowIso: new Date().toISOString(),
      }),
      preferences: buildCreateAgentPreferences(),
    },
  );
}

async function setAppearance(
  page: Page,
  input: { theme: "light" | "dark"; uiBaseFontSize: number; viewport: typeof WIDE_VIEWPORT },
): Promise<void> {
  await page.setViewportSize(input.viewport);
  await page.emulateMedia({ colorScheme: input.theme });
  await page.evaluate(
    ({ key, next }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...current, ...next }));
    },
    { key: APP_SETTINGS_KEY, next: { theme: "auto", uiBaseFontSize: input.uiBaseFontSize } },
  );
  await page.reload();
}

async function openPlanning(
  page: Page,
  input: { serverId: string; workspaceId: string },
): Promise<Locator> {
  const route = buildHostWorkspaceRoute(input.serverId, input.workspaceId);
  await page.goto(route);
  await expect(page).toHaveURL(route, { timeout: 30_000 });
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(planning).toBeVisible({ timeout: 30_000 });
  return planning;
}

async function focusWithKeyboard(
  page: Page,
  target: Locator,
  label: string,
): Promise<{
  keyboardReached: boolean;
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  visible: boolean;
}> {
  await expect(target).toBeEnabled();
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await page.keyboard.press("Tab");
    const focused = await target.evaluate(
      (element) => element === document.activeElement || element.contains(document.activeElement),
    );
    if (focused) {
      const focus = await target.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          keyboardReached:
            element === document.activeElement || element.contains(document.activeElement),
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
          visible:
            style.outlineStyle !== "none" &&
            style.outlineWidth !== "0px" &&
            style.outlineColor !== "rgba(0, 0, 0, 0)",
        };
      });
      expect(focus.keyboardReached, `${label} must be reachable with Tab`).toBe(true);
      expect(focus.visible, `${label} must show a visible keyboard focus indicator`).toBe(true);
      return focus;
    }
  }
  throw new Error(`${label} was not reachable in 50 keyboard Tab presses`);
}

async function assertDisabledStartOmittedFromTabOrder(
  page: Page,
  start: Locator,
): Promise<{ omittedFromTabOrder: boolean; tabStopsChecked: number }> {
  await expect(start).toBeDisabled();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let tabStopsChecked = 1; tabStopsChecked <= 50; tabStopsChecked += 1) {
    await page.keyboard.press("Tab");
    const focusedStart = await start.evaluate(
      (element) => element === document.activeElement || element.contains(document.activeElement),
    );
    if (focusedStart) {
      return { omittedFromTabOrder: false, tabStopsChecked };
    }
  }
  return { omittedFromTabOrder: true, tabStopsChecked: 50 };
}

async function openReview(page: Page): Promise<{
  planning: Locator;
  reviewEntryFocus: LayoutAudit["focus"]["reviewEntry"];
}> {
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  await expect(planning).toBeVisible({ timeout: 30_000 });
  const back = planning.getByRole("button", { name: "Back to conversation", exact: true });
  if (await back.isVisible().catch(() => false)) {
    await back.click();
    await expect(planning.getByRole("button", { name: "Review brief", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
  }
  const review = planning.getByRole("button", { name: "Review brief", exact: true });
  await expect(review).toBeVisible({ timeout: 30_000 });
  const reviewEntryFocus = await focusWithKeyboard(page, review, "Review brief");
  await page.keyboard.press("Enter");
  await expect(planning.getByText("Review your brief", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  return { planning, reviewEntryFocus };
}

async function readProviderReadiness(
  client: TestClient,
  intake: Pick<FactoryIntakeState, "cwd" | "id">,
): Promise<ProviderReadiness> {
  return (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.intake.provider_readiness", {
    cwd: intake.cwd,
    intakeId: intake.id,
  })) as ProviderReadiness;
}

async function waitForPublicReadinessRows(page: Page, readiness: ProviderReadiness): Promise<void> {
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  const rows = planning.locator('[aria-label$=" provider readiness"]');
  await expect(rows).toHaveCount(readiness.findings.length, { timeout: 30_000 });
  expect(
    await rows.evaluateAll((elements) => elements.map((row) => row.getAttribute("aria-label"))),
  ).toEqual(readiness.findings.map((finding) => `${finding.providerId} provider readiness`));
  const expectedText = readiness.findings.map((finding) =>
    normalizedText(
      [`${finding.providerId} · ${providerStateLabel(finding.state)}`, finding.detail]
        .filter(Boolean)
        .join(" "),
    ),
  );
  expect((await rows.allInnerTexts()).map(normalizedText)).toEqual(expectedText);
  for (const finding of readiness.findings) {
    const row = planning.getByLabel(`${finding.providerId} provider readiness`, { exact: true });
    await expect(row).toContainText(`${finding.providerId} · ${providerStateLabel(finding.state)}`);
    if (finding.detail) await expect(row).toContainText(finding.detail);
    const guidance = providerGuidance(finding);
    if (guidance) {
      await expect(row.getByRole("button", { name: guidance, exact: true })).toBeVisible();
    }
  }
}

async function waitForUnavailableProvider(
  client: TestClient,
  cwd: string,
  providers: string[],
): Promise<ProviderSnapshot> {
  let last: ProviderSnapshot | null = null;
  await expect
    .poll(
      async () => {
        last = await client.getProvidersSnapshot({ cwd });
        return providers.every((provider) => {
          const entry = last?.entries.find((candidate) => candidate.provider === provider);
          return entry?.enabled === true && entry.status !== "ready" && entry.status !== "loading";
        });
      },
      { timeout: 60_000, intervals: [250, 500, 1_000, 2_000] },
    )
    .toBe(true);
  if (!last) throw new Error("Provider snapshot did not resolve");
  return last;
}

async function waitForDisabledProvider(
  client: TestClient,
  cwd: string,
  provider: string,
): Promise<ProviderSnapshot> {
  let last: ProviderSnapshot | null = null;
  await expect
    .poll(async () => {
      last = await client.getProvidersSnapshot({ cwd });
      return last.entries.some((entry) => entry.provider === provider && entry.enabled === false);
    })
    .toBe(true);
  if (!last) throw new Error(`Provider ${provider} did not become disabled`);
  return last;
}

async function waitForReadyProvider(
  client: TestClient,
  cwd: string,
  provider: string,
): Promise<ProviderSnapshot> {
  let last: ProviderSnapshot | null = null;
  await expect
    .poll(
      async () => {
        last = await client.getProvidersSnapshot({ cwd });
        return last.entries.some(
          (entry) => entry.provider === provider && entry.enabled && entry.status === "ready",
        );
      },
      { timeout: 60_000, intervals: [250, 500, 1_000, 2_000] },
    )
    .toBe(true);
  if (!last) throw new Error(`Provider ${provider} did not become ready`);
  return last;
}

async function waitForReadyReadiness(
  client: TestClient,
  intake: Pick<FactoryIntakeState, "cwd" | "id">,
  provider: string,
): Promise<ProviderReadiness> {
  let last: ProviderReadiness | null = null;
  await expect
    .poll(
      async () => {
        last = await readProviderReadiness(client, intake);
        return (
          last.ok &&
          !last.startBlocked &&
          last.findings.some(
            (finding) => finding.providerId === provider && finding.state === "ready",
          )
        );
      },
      { timeout: 60_000, intervals: [250, 500, 1_000, 2_000] },
    )
    .toBe(true);
  if (!last) throw new Error(`Public readiness for ${provider} did not become ready`);
  return last;
}

function assertReadiness(input: {
  caseId: "TC-103" | "TC-104" | "TC-022";
  readiness: ProviderReadiness;
  requiredProvider: string;
  secondProvider?: string;
}): void {
  expect(input.readiness.ok).toBe(true);
  expect(input.readiness.startBlocked).toBe(true);
  const required = normalFinding(
    input.readiness.findings.find((finding) => finding.providerId === input.requiredProvider),
    `${input.caseId} required provider`,
  );
  expect(required.blocking).toBe(true);
  expect(input.readiness.findings.filter((finding) => finding.blocking)).toEqual([required]);
  if (input.secondProvider) {
    const second = normalFinding(
      input.readiness.findings.find((finding) => finding.providerId === input.secondProvider),
      "TC-104 second provider",
    );
    expect(second.blocking).toBe(false);
  }
}

async function layoutAudit(
  page: Page,
  requiredProvider: string,
  providerOrder: string[],
  readiness: ProviderReadiness,
  reviewEntryFocus: LayoutAudit["focus"]["reviewEntry"],
  secondProvider?: string,
): Promise<LayoutAudit> {
  const planning = page.getByTestId("factory-planning").filter({ visible: true }).first();
  const rows = await planning
    .locator('[aria-label$=" provider readiness"]')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const row = element as HTMLElement;
        const text = row.innerText.replace(/\s+/g, " ").trim();
        const textNode =
          [...row.querySelectorAll<HTMLElement>("*")]
            .toReversed()
            .find((candidate) => Boolean(candidate.textContent?.trim())) ?? row;
        return {
          label: row.getAttribute("aria-label") ?? "",
          text,
          fill: getComputedStyle(row).backgroundColor,
          textColor: getComputedStyle(textNode).color,
          genericMarks: row.querySelectorAll('[data-testid="factory-provider-mark-generic"]')
            .length,
          disabled: row.matches(":disabled") || row.getAttribute("aria-disabled") === "true",
        };
      }),
    );
  const semanticOrder = await planning
    .locator('[data-testid], [aria-label], button, [role="button"], input, textarea')
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const token =
          element.getAttribute("aria-label")?.trim() ||
          element.getAttribute("data-testid")?.trim() ||
          element.innerText.replace(/\s+/g, " ").trim();
        return token ? [token] : [];
      }),
    );
  const overflow = await planning.evaluate((element) => ({
    innerWidth: window.innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    offscreenActions: [...element.querySelectorAll<HTMLElement>('button, [role="button"]')].flatMap(
      (action) => {
        const bounds = action.getBoundingClientRect();
        const style = getComputedStyle(action);
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden" ||
          (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
        ) {
          return [];
        }
        return [action.getAttribute("aria-label") ?? action.innerText.replace(/\s+/g, " ").trim()];
      },
    ),
  }));
  const start = planning.getByRole("button", { name: /^Start Factory/ }).last();
  await expect(start).toBeDisabled();
  const colorBudget = await auditQuietFactoryColorBudget(page);
  const [startStyle, disabledStart] = await Promise.all([
    start.evaluate((element) => {
      const style = getComputedStyle(element);
      const text =
        [...element.querySelectorAll<HTMLElement>("*")]
          .toReversed()
          .find((candidate) => Boolean(candidate.textContent?.trim())) ?? element;
      return {
        disabled: (element as HTMLButtonElement).disabled,
        fill: style.backgroundColor,
        textColor: getComputedStyle(text).color,
      };
    }),
    assertDisabledStartOmittedFromTabOrder(page, start),
  ]);
  const audit = {
    semanticOrder,
    overflow,
    rows,
    start: startStyle,
    colorBudget,
    focus: { reviewEntry: reviewEntryFocus, disabledStart },
  };
  expect(audit.rows.map((row) => row.label.replace(/ provider readiness$/, ""))).toEqual(
    providerOrder,
  );
  expect(audit.semanticOrder).toContain(`${requiredProvider} provider readiness`);
  expect(audit.overflow.scrollWidth).toBeLessThanOrEqual(audit.overflow.innerWidth + 1);
  expect(audit.overflow.offscreenActions).toEqual([]);
  expect(audit.start.disabled).toBe(true);
  expect(audit.focus.reviewEntry).toMatchObject({
    keyboardReached: true,
    visible: true,
  });
  expect(audit.focus.disabledStart).toMatchObject({
    omittedFromTabOrder: true,
    tabStopsChecked: 50,
  });
  expect(audit.start.fill).not.toBe(QUIET_FACTORY_LEMON_RGB);
  expect(audit.colorBudget.lemon).toEqual([]);
  expect(audit.colorBudget.tangerine).toHaveLength(1);
  const primary = audit.rows.find((row) => row.label === `${requiredProvider} provider readiness`);
  const requiredFinding = readiness.findings.find(
    (finding) => finding.providerId === requiredProvider,
  );
  if (!requiredFinding) throw new Error(`Missing required ${requiredProvider} readiness finding`);
  expect(primary).toMatchObject({
    fill: QUIET_FACTORY_TANGERINE_RGB,
    textColor: INK_RGB,
    genericMarks: 1,
  });
  expect(primary?.text).toBe(
    normalizedText(
      [`${requiredProvider} · ${providerStateLabel(requiredFinding.state)}`, requiredFinding.detail]
        .filter(Boolean)
        .join(" "),
    ),
  );
  const requiredGuidance = providerGuidance(requiredFinding);
  expect(requiredGuidance, "required provider must offer actionable guidance").not.toBeNull();
  await expect(
    planning
      .getByLabel(`${requiredProvider} provider readiness`, { exact: true })
      .getByRole("button", { name: requiredGuidance!, exact: true }),
  ).toBeVisible();
  if (secondProvider) {
    const later = audit.rows.find((row) => row.label === `${secondProvider} provider readiness`);
    expect(later?.fill).not.toBe(QUIET_FACTORY_TANGERINE_RGB);
    expect(later?.fill).not.toBe(QUIET_FACTORY_LEMON_RGB);
    expect(later?.text).toMatch(
      /(?:Unavailable|Needs attention).*?(?:Setup instructions|Choose another provider|Sign in)/,
    );
    expect(later?.textColor).not.toBe(INK_RGB);
    expect(later?.genericMarks).toBe(1);
  }
  expect(audit.rows.every((row) => row.genericMarks === 1)).toBe(true);
  expect(await planning.locator("img").count()).toBe(0);
  return audit;
}

async function captureReview(input: {
  page: Page;
  testInfo: TestInfo;
  name: string;
  mode: ScreenshotEvidence["mode"];
  requiredProvider: string;
  providerOrder: string[];
  readiness: ProviderReadiness;
  reviewEntryFocus: LayoutAudit["focus"]["reviewEntry"];
  secondProvider?: string;
}): Promise<ScreenshotEvidence> {
  const priorFilter = input.mode.grayscale
    ? await input.page.evaluate(() => {
        const previous = document.documentElement.style.filter;
        document.documentElement.style.filter = "grayscale(1)";
        return previous;
      })
    : null;
  try {
    await waitForPublicReadinessRows(input.page, input.readiness);
    const target = input.testInfo.outputPath(`${input.name}.png`);
    const body = await input.page.screenshot({ path: target, fullPage: true });
    await input.testInfo.attach(input.name, { body, contentType: "image/png" });
    return {
      name: input.name,
      path: target,
      bytes: body.byteLength,
      sha256: sha256(body),
      mode: input.mode,
      audit: await layoutAudit(
        input.page,
        input.requiredProvider,
        input.providerOrder,
        input.readiness,
        input.reviewEntryFocus,
        input.secondProvider,
      ),
    };
  } finally {
    if (priorFilter !== null) {
      await input.page.evaluate((filter) => {
        document.documentElement.style.filter = filter;
      }, priorFilter);
    }
  }
}

async function capturesForCase(input: {
  page: Page;
  testInfo: TestInfo;
  caseId: "TC-103" | "TC-104" | "TC-022";
  requiredProvider: string;
  providerOrder: string[];
  readiness: ProviderReadiness;
  secondProvider?: string;
}): Promise<ScreenshotEvidence[]> {
  const modes: ScreenshotEvidence["mode"][] = [
    { theme: "light", viewport: "wide", grayscale: false, uiBaseFontSize: 14 },
    { theme: "light", viewport: "compact", grayscale: false, uiBaseFontSize: 14 },
    { theme: "dark", viewport: "wide", grayscale: false, uiBaseFontSize: 14 },
    { theme: "dark", viewport: "compact", grayscale: false, uiBaseFontSize: 14 },
    ...(input.caseId !== "TC-103"
      ? [
          {
            theme: "light" as const,
            viewport: "wide" as const,
            grayscale: true,
            uiBaseFontSize: 14,
          },
          {
            theme: "dark" as const,
            viewport: "compact" as const,
            grayscale: false,
            uiBaseFontSize: 21,
          },
        ]
      : []),
  ];
  const screenshots: ScreenshotEvidence[] = [];
  for (const mode of modes) {
    await setAppearance(input.page, {
      theme: mode.theme,
      uiBaseFontSize: mode.uiBaseFontSize,
      viewport: mode.viewport === "wide" ? WIDE_VIEWPORT : COMPACT_VIEWPORT,
    });
    const review = await openReview(input.page);
    screenshots.push(
      await captureReview({
        page: input.page,
        testInfo: input.testInfo,
        name: `${input.caseId.toLowerCase()}-review-${mode.viewport}-${mode.theme}${mode.grayscale ? "-grayscale" : ""}${mode.uiBaseFontSize > 14 ? "-high-text" : ""}`,
        mode,
        requiredProvider: input.requiredProvider,
        providerOrder: input.providerOrder,
        readiness: input.readiness,
        reviewEntryFocus: review.reviewEntryFocus,
        secondProvider: input.secondProvider,
      }),
    );
  }
  return screenshots;
}

async function sealManifest(input: {
  testInfo: TestInfo;
  manifest: Record<string, unknown>;
}): Promise<{ manifest: string; checksum: string }> {
  const manifest = input.testInfo.outputPath("provider-hierarchy-completion-manifest.json");
  const body = Buffer.from(`${JSON.stringify(input.manifest, null, 2)}\n`);
  const checksum = `${sha256(body)}  ${path.basename(manifest)}\n`;
  await writeFile(manifest, body, { flag: "wx" });
  const checksumPath = input.testInfo.outputPath("provider-hierarchy-completion-manifest.sha256");
  await writeFile(checksumPath, checksum, { flag: "wx" });
  await Promise.all([
    input.testInfo.attach("provider-hierarchy-completion-manifest", {
      path: manifest,
      contentType: "application/json",
    }),
    input.testInfo.attach("provider-hierarchy-completion-manifest-sha256", {
      body: checksum,
      contentType: "text/plain",
    }),
  ]);
  return { manifest, checksum: checksum.trim() };
}

async function retainDaemonLog(
  daemon: IsolatedHostDaemon,
  testInfo: TestInfo,
): Promise<{ path: string; sourcePath: string; bytes: number; sha256: string }> {
  const sourcePath = path.join(daemon.openkalsHome, "daemon.log");
  const body = await readFile(sourcePath);
  const retainedPath = testInfo.outputPath("provider-hierarchy-isolated-daemon.log");
  await writeFile(retainedPath, body, { flag: "wx" });
  await testInfo.attach("provider-hierarchy-isolated-daemon-log", {
    path: retainedPath,
    contentType: "application/x-ndjson",
  });
  return { path: retainedPath, sourcePath, bytes: body.length, sha256: sha256(body) };
}

async function portIsClosed(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
  });
}

test.describe("Software Factory provider hierarchy public boundary", () => {
  test.describe.configure({ timeout: 20 * 60_000 });

  // This one flow deliberately owns setup, public-boundary cases, retained evidence, and teardown.
  // eslint-disable-next-line complexity
  test("TC-103, TC-104, and SI-08 retain public Review provider evidence", async ({
    page,
  }, testInfo) => {
    const startedAt = Date.now();
    const pluginRoot = pairedFactoryPluginRoot();
    const hostRoot = path.resolve(__dirname, "../../../..");
    await Promise.all([
      access(path.join(pluginRoot, "openkals-plugin.json")),
      access(path.join(hostRoot, "package.json")),
    ]);
    const sources = {
      host: sourceRevision(hostRoot, [SPEC_PATH]),
      plugin: sourceRevision(pluginRoot),
    };
    expect(sources.host.revision).toBe(EXPECTED_HOST_REVISION);
    expect(sources.plugin.revision).toBe(EXPECTED_PLUGIN_REVISION);
    expect(sources.host.clean, `Host source changed outside the owned ${SPEC_PATH}`).toBe(true);
    expect(sources.plugin.clean, "Plugin source must be clean for public boundary evidence").toBe(
      true,
    );

    const commands: Array<{ name: string; result: "ok" | "failed"; durationMs: number }> = [];
    const consoleEntries: string[] = [];
    const pageErrors: string[] = [];
    const forbiddenRequests = observeFactoryActionRequests(page);
    let defaultPortAccessed = false;
    page.on("request", (request) => {
      if (/:6767(?:\\b|\/)/.test(request.url())) defaultPortAccessed = true;
    });
    page.on("console", (message) => consoleEntries.push(`[${message.type()}] ${message.text()}`));
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const run = async <T>(name: string, action: () => Promise<T>): Promise<T> => {
      const started = Date.now();
      try {
        const result = await action();
        commands.push({ name, result: "ok", durationMs: Date.now() - started });
        return result;
      } catch (error) {
        commands.push({ name, result: "failed", durationMs: Date.now() - started });
        throw error;
      }
    };

    const daemon = await run("start isolated daemon", async () =>
      startIsolatedHostDaemon(
        `srv_provider_hierarchy_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      ),
    );
    expect(daemon.port).not.toBe(6767);
    let client: TestClient | null = null;
    let workspace: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
    let factoryProjectId: string | null = null;
    let savedTemplateId: string | null = null;
    const cleanup: string[] = [];
    const ids: Record<string, string | number | null> = {
      serverId: daemon.serverId,
      daemonPort: daemon.port,
      workspaceId: null,
      intakeId: null,
      templateId: null,
    };
    const cases: CaseEvidence[] = [];
    let primaryError: unknown = null;
    let daemonLog: { path: string; sourcePath: string; bytes: number; sha256: string } | null =
      null;

    try {
      await run("seed isolated browser host", () => installIsolatedHostInBrowser(page, daemon));
      workspace = await run("seed isolated workspace", () =>
        seedWorkspace({ repoPrefix: "factory-provider-hierarchy-", port: daemon.port }),
      );
      ids.workspaceId = workspace.workspaceId;
      client = (await run("connect isolated daemon client", () =>
        connectNewWorkspaceDaemonClient({ port: daemon.port, ownProjects: false }),
      )) as TestClient;
      await run("enable real source plugin", () =>
        client!.patchDaemonConfig({ pluginsEnabled: true }),
      );
      await run("install real source plugin", () => client!.installDirectoryPlugin(pluginRoot));

      const settings = requireOk(
        (await run("read public Factory provider catalog", () =>
          client!.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.get", {}),
        )) as FactorySettingsResult,
        "factory.settings.get",
      );
      const bindings = settings.liveProviders.map((entry) => entry.provider);
      const byProvider = new Map<string, string>();
      for (const binding of bindings) byProvider.set(providerId(binding), binding);
      const requiredBinding =
        bindings.find((binding) => providerId(binding) === "claude") ?? bindings[0];
      if (!requiredBinding)
        throw new Error("No healthy Factory binding is available for provider hierarchy evidence.");
      const requiredProvider = providerId(requiredBinding);
      const plannerBinding = bindings.find(
        (binding) => providerId(binding) !== requiredProvider && providerId(binding) !== "codex",
      );
      if (!plannerBinding) {
        throw new Error(
          "Provider hierarchy evidence requires a healthy non-Codex planner distinct from the required provider.",
        );
      }
      const secondProvider = [...byProvider.keys()].find(
        (candidate) => candidate !== requiredProvider && candidate !== providerId(plannerBinding),
      );
      if (!secondProvider) {
        throw new Error(
          "Provider hierarchy evidence requires a second normal provider distinct from the planner and required provider.",
        );
      }

      const cloned = requireOk(
        (await run("clone built-in app workflow", () =>
          client!.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.template.clone", {
            templateId: "app-maker-checker.v1",
            name: "Provider hierarchy evidence",
          }),
        )) as TemplateMutation,
        "factory.template.clone",
      );
      if (!cloned.template) throw new Error("Template clone returned no template.");
      const requiredTemplate = structuredClone(cloned.template) as FactoryTemplate;
      for (const station of requiredTemplate.stations) {
        if (station.role === "maker") {
          station.modelChoice = { mode: "require", binding: requiredBinding };
        }
      }
      const saved = requireOk(
        (await run("save required-provider workflow", () =>
          client!.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.template.save", {
            template: requiredTemplate,
          }),
        )) as TemplateMutation,
        "factory.template.save",
      );
      if (!saved.template) throw new Error("Template save returned no template.");
      savedTemplateId = saved.template.id;
      ids.templateId = savedTemplateId;

      const prepared = requireOk(
        (await run("prepare public Factory intake", () =>
          invokeFactoryIntake(client!, "factory.intake.prepare", {
            requestId: `provider-hierarchy-${workspace!.workspaceId}`,
            title: "Provider hierarchy evidence",
            shortGoal:
              "Build a local check-list. Keep the work local and prepare a reviewed brief.",
            project: {
              kind: "new",
              name: `provider-hierarchy-${randomUUID().replaceAll("-", "").slice(0, 8)}`,
              parentDirectory: path.dirname(workspace!.repoPath),
            },
            preferredPlannerProvider: plannerBinding,
          }),
        )) as FactoryIntakeResult,
        "factory.intake.prepare",
      );
      if (!prepared.intake) throw new Error("Factory intake prepare returned no intake.");
      ids.workspaceId = prepared.intake.workspaceId;
      const factoryWorkspace = (await client.fetchWorkspaces()).entries.find(
        (entry) => entry.id === prepared.intake?.workspaceId,
      );
      factoryProjectId = factoryWorkspace?.projectId ?? null;
      if (!factoryProjectId)
        throw new Error("Prepared Factory workspace is missing its project owner.");
      ids.intakeId = prepared.intake.id;
      await run("wait for healthy planner", () =>
        waitForPlannerIdle(client!, prepared.intake!.cwd, prepared.intake!.id),
      );
      // These are returned user-facing brief/recommendation paths, not hidden Factory state.
      await run("record reviewed user-facing intake artifacts", () =>
        writeIntakeArtifacts(prepared.intake!.cwd, prepared.intake!),
      );
      const reviewed = await run("review prepared intake", () =>
        waitForIntakeReview(client!, prepared.intake!.cwd, prepared.intake!.id),
      );
      const selected = requireOk(
        await run("select saved workflow while healthy", () =>
          invokeFactoryIntake(client!, "factory.intake.template.select", {
            requestId: `provider-hierarchy-select-${reviewed.id}`,
            cwd: reviewed.cwd,
            intakeId: reviewed.id,
            expectedRevision: reviewed.revision,
            selection: { kind: "catalog", template: saved.template },
          }),
        ),
        "factory.intake.template.select",
      );
      if (!selected.intake) throw new Error("Template selection returned no reviewed intake.");
      const intake = selected.intake;
      await run("open public planning surface", () =>
        openPlanning(page, { serverId: daemon.serverId, workspaceId: intake.workspaceId }),
      );
      await run("open initial public review", () => openReview(page));
      const initialReadiness = await run("read initial public readiness", () =>
        readProviderReadiness(client!, intake),
      );
      await run("wait initial public readiness rows", () =>
        waitForPublicReadinessRows(page, initialReadiness),
      );

      const missingRequired = path.join(
        daemon.openkalsHome,
        "fixtures",
        `missing-${requiredProvider}`,
      );
      await run("make required provider unavailable", () =>
        client!.patchDaemonConfig({
          providers: {
            [requiredProvider]: { enabled: true, command: [missingRequired] },
            ...(requiredProvider === "codex" ? {} : { codex: { enabled: false } }),
          },
        }),
      );
      const tc103Snapshot = await run("poll required public provider snapshot", () =>
        waitForUnavailableProvider(client!, intake.cwd, [requiredProvider]),
      );
      await run("reload TC-103 public planning page", () =>
        openPlanning(page, { serverId: daemon.serverId, workspaceId: intake.workspaceId }),
      );
      await run("reopen TC-103 Review brief", () => openReview(page));
      const tc103Readiness = await run("read TC-103 public readiness", () =>
        readProviderReadiness(client!, intake),
      );
      assertReadiness({ caseId: "TC-103", readiness: tc103Readiness, requiredProvider });
      const tc103ProviderOrder = tc103Readiness.findings.map((finding) => finding.providerId);
      await run("wait TC-103 public readiness rows", () =>
        waitForPublicReadinessRows(page, tc103Readiness),
      );
      cases.push({
        id: "TC-103",
        readiness: tc103Readiness,
        providerSnapshot: normalizedProviderSnapshot(tc103Snapshot),
        screenshots: await run("capture TC-103 Review hierarchy", () =>
          capturesForCase({
            page,
            testInfo,
            caseId: "TC-103",
            requiredProvider,
            providerOrder: tc103ProviderOrder,
            readiness: tc103Readiness,
          }),
        ),
      });

      const missingSecond = path.join(daemon.openkalsHome, "fixtures", `missing-${secondProvider}`);
      await run("make second provider unavailable", () =>
        client!.patchDaemonConfig({
          providers: {
            [requiredProvider]: { enabled: true, command: [missingRequired] },
            [secondProvider]: { enabled: true, command: [missingSecond] },
            ...(requiredProvider === "codex" || secondProvider === "codex"
              ? {}
              : { codex: { enabled: false } }),
          },
        }),
      );
      const tc104Snapshot = await run("poll both public provider snapshots", () =>
        waitForUnavailableProvider(client!, intake.cwd, [requiredProvider, secondProvider]),
      );
      await run("reload TC-104 public planning page", () =>
        openPlanning(page, { serverId: daemon.serverId, workspaceId: intake.workspaceId }),
      );
      await run("reopen TC-104 Review brief", () => openReview(page));
      const tc104Readiness = await run("read TC-104 public readiness", () =>
        readProviderReadiness(client!, intake),
      );
      assertReadiness({
        caseId: "TC-104",
        readiness: tc104Readiness,
        requiredProvider,
        secondProvider,
      });
      const tc104ProviderOrder = tc104Readiness.findings.map((finding) => finding.providerId);
      await run("wait TC-104 public readiness rows", () =>
        waitForPublicReadinessRows(page, tc104Readiness),
      );
      cases.push({
        id: "TC-104",
        readiness: tc104Readiness,
        providerSnapshot: normalizedProviderSnapshot(tc104Snapshot),
        screenshots: await run("capture TC-104 Review hierarchy", () =>
          capturesForCase({
            page,
            testInfo,
            caseId: "TC-104",
            requiredProvider,
            providerOrder: tc104ProviderOrder,
            readiness: tc104Readiness,
            secondProvider,
          }),
        ),
      });

      await run("disable required provider through public host config", () =>
        client!.patchDaemonConfig({ providers: { [requiredProvider]: { enabled: false } } }),
      );
      const disabledSnapshot = await run("poll disabled required provider snapshot", () =>
        waitForDisabledProvider(client!, intake.cwd, requiredProvider),
      );
      await run("reload TC-022 public planning page", () =>
        openPlanning(page, { serverId: daemon.serverId, workspaceId: intake.workspaceId }),
      );
      await run("reopen TC-022 Review brief", () => openReview(page));
      const tc022Readiness = await run("read TC-022 public readiness", () =>
        readProviderReadiness(client!, intake),
      );
      assertReadiness({ caseId: "TC-022", readiness: tc022Readiness, requiredProvider });
      expect(tc022Readiness.findings[0]).toMatchObject({
        providerId: requiredProvider,
        state: "unavailable",
        action: "choose_provider",
        blocking: true,
        detail: "Choose provider",
      });
      await run("wait TC-022 public readiness rows", () =>
        waitForPublicReadinessRows(page, tc022Readiness),
      );
      const tc022ProviderOrder = tc022Readiness.findings.map((finding) => finding.providerId);
      cases.push({
        id: "TC-022",
        readiness: tc022Readiness,
        providerSnapshot: normalizedProviderSnapshot(disabledSnapshot),
        screenshots: await run("capture TC-022 Review blocker", () =>
          capturesForCase({
            page,
            testInfo,
            caseId: "TC-022",
            requiredProvider,
            providerOrder: tc022ProviderOrder,
            readiness: tc022Readiness,
          }),
        ),
      });
      const review = page.getByTestId("factory-planning").filter({ visible: true }).first();
      const reason = review.getByTestId("factory-start-provider-blocker");
      await expect(reason).toContainText(`Required ${requiredProvider} provider is unavailable.`);
      const start = review.getByRole("button", {
        name: `Start Factory. Required ${requiredProvider} provider is unavailable.`,
        exact: true,
      });
      await expect(start).toBeDisabled();
      await run("restore required provider through public host config", () =>
        client!.patchDaemonConfig({ removeProviders: [requiredProvider] }),
      );
      await run("refresh public provider catalog after restoration", () =>
        client!.refreshProvidersSnapshot({ cwd: intake.cwd }),
      );
      const readyProviderSnapshot = await run("poll restored provider snapshot", () =>
        waitForReadyProvider(client!, intake.cwd, requiredProvider),
      );
      const readyReadiness = await run("poll public readiness after provider restoration", () =>
        waitForReadyReadiness(client!, intake, requiredProvider),
      );
      // The Review panel remains mounted while the public host provider state changes.
      await expect(reason).toContainText(`Required ${requiredProvider} provider is unavailable.`);
      await expect(start).toBeDisabled();
      const staleReviewBlocker = {
        reason: await reason.innerText(),
        startDisabled: await start.isDisabled(),
      };
      const beforeRecheck = requireOk(
        (await run("read intake before provider recheck", () =>
          invokeFactoryIntake(client!, "factory.intake.get", { cwd: intake.cwd }),
        )) as FactoryIntakeResult,
        "factory.intake.get",
      );
      if (!beforeRecheck.intake) throw new Error("Intake disappeared before provider recheck");
      const staleScreenshotPath = testInfo.outputPath("si08-review-provider-restored-stale.png");
      const staleScreenshot = await page.screenshot({ path: staleScreenshotPath, fullPage: true });
      await testInfo.attach("si08-review-provider-restored-stale", {
        body: staleScreenshot,
        contentType: "image/png",
      });
      await run("recheck the restored provider from mounted Review", () =>
        review.getByRole("button", { name: "Check providers again", exact: true }).click({
          timeout: 15_000,
        }),
      );
      await expect(
        review.getByLabel(`${requiredProvider} provider readiness`, { exact: true }),
      ).toContainText(`${requiredProvider} · Ready`);
      await run("wait for refreshed public Review rows", () =>
        waitForPublicReadinessRows(page, readyReadiness),
      );
      const readyStart = review.getByRole("button", { name: "Start Factory", exact: true });
      await expect(readyStart).toBeEnabled();
      expect(forbiddenRequests).toEqual({ approve: 0, launch: 0 });
      const readyScreenshotPath = testInfo.outputPath("si08-review-provider-rechecked-ready.png");
      const readyScreenshot = await page.screenshot({ path: readyScreenshotPath, fullPage: true });
      await testInfo.attach("si08-review-provider-rechecked-ready", {
        body: readyScreenshot,
        contentType: "image/png",
      });
      const afterRecheck = requireOk(
        (await run("read unchanged intake after provider recheck", () =>
          invokeFactoryIntake(client!, "factory.intake.get", { cwd: intake.cwd }),
        )) as FactoryIntakeResult,
        "factory.intake.get",
      );
      const afterRecheckState = afterRecheck.intake as
        | (FactoryIntakeState & {
            status?: string;
            approval?: unknown;
            factoryId?: unknown;
          })
        | null;
      expect(afterRecheckState?.id).toBe(intake.id);
      expect(afterRecheckState?.revision).toBe(beforeRecheck.intake.revision);
      expect(afterRecheckState?.status).toBe("reviewed");
      expect(afterRecheckState?.approval).toBeNull();
      expect(afterRecheckState?.factoryId).toBeNull();
      expect(afterRecheckState?.review?.templateDigest).toBe(intake.review?.templateDigest);
      const tc022RecheckEvidence = cases.find((entry) => entry.id === "TC-022");
      if (!tc022RecheckEvidence) throw new Error("TC-022 recheck evidence case is missing");
      tc022RecheckEvidence.recheck = {
        staleReviewBlocker,
        staleScreenshot: {
          path: staleScreenshotPath,
          bytes: staleScreenshot.byteLength,
          sha256: sha256(staleScreenshot),
        },
        ready: readyReadiness,
        readyProviderSnapshot: normalizedProviderSnapshot(readyProviderSnapshot),
        screenshot: {
          path: readyScreenshotPath,
          bytes: readyScreenshot.byteLength,
          sha256: sha256(readyScreenshot),
        },
        startEnabled: await readyStart.isEnabled(),
        approveRequests: forbiddenRequests.approve,
        launchRequests: forbiddenRequests.launch,
        beforeRevision: beforeRecheck.intake.revision,
        intakeRevision: afterRecheckState?.revision ?? -1,
        reviewDigest: afterRecheckState?.review?.templateDigest ?? null,
      };

      await run("disable required provider for Choose provider navigation", () =>
        client!.patchDaemonConfig({ providers: { [requiredProvider]: { enabled: false } } }),
      );
      await run("poll disabled required provider again", () =>
        waitForDisabledProvider(client!, intake.cwd, requiredProvider),
      );
      await run("reload blocked Review for Choose provider navigation", () =>
        openPlanning(page, { serverId: daemon.serverId, workspaceId: intake.workspaceId }),
      );
      await run("reopen blocked Review for Choose provider navigation", () => openReview(page));
      await run("wait blocked Review rows for Choose provider navigation", () =>
        waitForPublicReadinessRows(page, tc022Readiness),
      );
      const blockedReview = page.getByTestId("factory-planning").filter({ visible: true }).first();
      await expect(blockedReview.getByTestId("factory-start-provider-blocker")).toContainText(
        `Required ${requiredProvider} provider is unavailable.`,
      );
      await blockedReview.getByTestId("factory-start-choose-provider").click();
      await expect(page).toHaveURL(
        new RegExp(`${buildSettingsHostSectionRoute(daemon.serverId, "providers")}$`),
      );
      const afterRecovery = requireOk(
        (await run("read intake after Choose provider navigation", () =>
          invokeFactoryIntake(client!, "factory.intake.get", {
            cwd: intake.cwd,
          }),
        )) as FactoryIntakeResult,
        "factory.intake.get",
      );
      const afterRecoveryState = afterRecovery.intake as
        | (FactoryIntakeState & {
            status?: string;
            approval?: unknown;
            factoryId?: unknown;
          })
        | null;
      if (!afterRecoveryState) throw new Error("Factory intake disappeared after recovery");
      expect(afterRecoveryState.id).toBe(intake.id);
      expect(afterRecoveryState.status).toBe("reviewed");
      expect(afterRecoveryState.approval).toBeNull();
      expect(afterRecoveryState.factoryId).toBeNull();
      expect(afterRecoveryState.review?.templateDigest).toBe(intake.review?.templateDigest);
      const tc022Evidence = cases.find((entry) => entry.id === "TC-022");
      if (!tc022Evidence) throw new Error("TC-022 evidence case is missing");
      tc022Evidence.recovery = {
        route: new URL(page.url()).pathname,
        intakeStatus: afterRecoveryState.status ?? null,
        approval: afterRecoveryState.approval,
        factoryId: afterRecoveryState.factoryId,
        reviewDigest: afterRecoveryState.review?.templateDigest ?? null,
      };
    } catch (error) {
      primaryError = error;
    } finally {
      if (client && savedTemplateId) {
        try {
          const deleted = (await client.invokePluginRpc(
            FACTORY_PLUGIN_ID,
            "factory.template.delete",
            {
              templateId: savedTemplateId,
            },
          )) as { ok: boolean; message: string | null };
          if (!deleted.ok) cleanup.push(deleted.message ?? "saved template delete failed");
        } catch (error) {
          cleanup.push(
            `saved template delete: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (client) {
        await client
          .removePlugin(FACTORY_PLUGIN_ID)
          .catch((error) => cleanup.push(`plugin removal: ${String(error)}`));
        if (factoryProjectId) {
          await client
            .removeProject(factoryProjectId)
            .catch((error) => cleanup.push(`Factory project cleanup: ${String(error)}`));
        }
        await client.close().catch((error) => cleanup.push(`client close: ${String(error)}`));
      }
      if (workspace)
        await workspace
          .cleanup()
          .catch((error) => cleanup.push(`workspace cleanup: ${String(error)}`));
      try {
        daemonLog = await retainDaemonLog(daemon, testInfo);
      } catch (error) {
        cleanup.push(`daemon log retention: ${String(error)}`);
      }
      await daemon.close().catch((error) => cleanup.push(`daemon close: ${String(error)}`));
      if (!(await portIsClosed(daemon.port)))
        cleanup.push(`daemon port ${daemon.port} remains reachable`);
      const defaultPortCheck = defaultPortAccessed === false;
      if (!defaultPortCheck)
        cleanup.push("default port 6767 was accessed during evidence collection");

      const manifest = {
        schemaVersion: 1,
        completed: primaryError === null && cleanup.length === 0 && defaultPortAccessed === false,
        durationMs: Date.now() - startedAt,
        sources,
        ids,
        ports: {
          isolated: daemon.port,
          defaultPort: 6767,
          defaultPortAccessed,
          defaultPortCheck,
        },
        commands,
        cases,
        browser: { console: consoleEntries, pageErrors },
        daemon: {
          serverId: daemon.serverId,
          pid: daemon.getPid() ?? null,
          closed: await portIsClosed(daemon.port),
          log: daemonLog,
        },
        cleanup: {
          errors: cleanup,
          leaked: cleanup.filter((entry) => /remains reachable|leak/i.test(entry)),
        },
        failure: errorMessage(primaryError),
      };
      await sealManifest({ testInfo, manifest });
    }
    if (primaryError) throw primaryError;
    if (cleanup.length > 0)
      throw new Error(`Provider hierarchy cleanup failed: ${cleanup.join("; ")}`);
    expect(defaultPortAccessed).toBe(false);
  });
});
