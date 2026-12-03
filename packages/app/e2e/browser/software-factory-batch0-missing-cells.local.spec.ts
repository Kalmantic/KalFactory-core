import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openChangesPanel } from "../support/helpers/workspace-tabs";
import {
  openAddHostFlow,
  openHostSection,
  openSettingsHost,
  openSettingsSection,
} from "../support/helpers/settings";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { buildHostWorkspaceRoute, buildSettingsHostSectionRoute } from "@/utils/host-routes";

const APP_SETTINGS_KEY = "@openkals:app-settings";
const WIDE = { width: 1280, height: 900 };
const COMPACT = { width: 390, height: 844 };
const EXPECTED_HOST_REVISION = "94cb9c23aca3b80a8ba55e34ee4ccc437f06cc24";
const EXPECTED_PLUGIN_REVISION = "6a95a53889feeda5a8453e1cd38ea71766365104";
const COMMIT_SUBJECT = "Batch 0 diff evidence";
const SPEC_PATH = "packages/app/e2e/browser/software-factory-batch0-missing-cells.local.spec.ts";
const EXPECTED_CAPTURE_NAMES = [
  "settings-compact-dark",
  "settings-compact-dark-grayscale",
  "menu-wide-dark",
  "menu-compact-light",
  "menu-compact-dark",
  "overlay-wide-dark-dialog",
  "overlay-compact-dark-sheet",
  "confirmation-wide-dark",
  "confirmation-compact-light",
  "confirmation-compact-dark-high-text-grayscale",
  "terminal-wide-dark",
  "diff-wide-dark",
  "terminal-compact-light",
  "diff-compact-light",
  "terminal-compact-dark",
  "diff-compact-dark",
] as const;

interface ProviderSnapshot {
  entries: Array<{
    provider: string;
    enabled: boolean;
    status: string;
    models?: Array<{ id: string }>;
  }>;
}

interface ProviderCatalog {
  productionIds: Set<string>;
  devIds: string[];
  devIdSet: Set<string>;
}

interface BrowserClient extends Omit<
  Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  "getProvidersSnapshot"
> {
  getProvidersSnapshot(options: { cwd: string }): Promise<ProviderSnapshot>;
}

type IsolatedDaemon = Awaited<ReturnType<typeof startIsolatedHostDaemon>>;
type SeededWorkspace = Awaited<ReturnType<typeof seedWorkspace>>;

interface EvidenceFile {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  viewportPath: string;
  viewportBytes: number;
  viewportSha256: string;
  mode: {
    theme: "light" | "dark";
    viewport: "wide" | "compact";
    fontSize: number;
    grayscale: boolean;
  };
  audit: SurfaceAudit;
}

interface SurfaceAudit {
  accessibilityOrder: string[];
  overflow: { innerWidth: number; scrollWidth: number; offscreenActions: string[] };
  contrast: Array<{ label: string; ratio: number }>;
  accent: { lemon: string[]; tangerine: string[] };
  namedChrome?: NamedChromeAudit;
}

interface NamedChromeAudit {
  background: string;
  radius: string;
  shadow: string;
  opacity: string;
  borderWidths: string[];
  actionOrder: string[];
  actionContrast: Array<{ name: string; foreground: string; background: string; ratio: number }>;
}

interface NamedAction {
  name: string;
  locator: Locator;
}

interface Manifest {
  schemaVersion: 1;
  completed: boolean;
  failure: string | null;
  source: {
    host: SourceRevision;
    plugin: SourceRevision;
    testSpecSha256: string;
  };
  browser: { engine: string; project: string; metroPort: number };
  ports: { isolated: number | null; defaultPort: 6767; defaultPortAccessed: boolean };
  ignoredDevProviderIds: string[];
  noProviderSnapshot: Array<{
    provider: string;
    enabled: boolean;
    status: string;
    modelIds: string[];
  }>;
  commands: Array<{ name: string; result: "ok" | "failed"; durationMs: number }>;
  screenshots: EvidenceFile[];
  terminalBackendSnapshots: unknown[];
  gaps: string[];
  daemonLog: { path: string; sourcePath: string; bytes: number; sha256: string } | null;
  cleanup: { errors: string[]; daemonPortClosed: boolean | null };
}

interface SourceRevision {
  revision: string;
  clean: boolean;
  status: string[];
  permittedDirtyPaths: string[];
  permittedStatus: string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function source(root: string, permittedDirtyPaths: readonly string[] = []): SourceRevision {
  const allStatus = execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const permittedStatus = allStatus.filter((line) => permittedDirtyPaths.includes(line.slice(3)));
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    clean: allStatus.length === permittedStatus.length,
    status: allStatus.filter((line) => !permittedStatus.includes(line)),
    permittedDirtyPaths: [...permittedDirtyPaths],
    permittedStatus,
  };
}

function sha256(value: Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

async function loadProviderCatalog(): Promise<ProviderCatalog> {
  // The Playwright worker imports the built daemon client before the test body.
  // Load the same package only after that fixture has initialized so Playwright's
  // TypeScript transform cannot shadow the native ESM module in the worker cache.
  const { BUILTIN_PROVIDER_IDS, DEV_AGENT_PROVIDER_DEFINITIONS } =
    await import("@openkals/protocol/provider-manifest");
  const devIds = DEV_AGENT_PROVIDER_DEFINITIONS.map((definition) => definition.id).sort();
  return {
    productionIds: new Set(BUILTIN_PROVIDER_IDS),
    devIds,
    devIdSet: new Set(devIds),
  };
}

function providerDisablePatch(snapshot: ProviderSnapshot, catalog: ProviderCatalog) {
  const unknownProviderIds = snapshot.entries
    .map((entry) => entry.provider)
    .filter((provider) => !catalog.productionIds.has(provider) && !catalog.devIdSet.has(provider))
    .sort();
  if (unknownProviderIds.length > 0) {
    throw new Error(
      `Unexpected provider IDs in isolated snapshot: ${unknownProviderIds.join(", ")}`,
    );
  }
  const productionEntries = snapshot.entries.filter((entry) =>
    catalog.productionIds.has(entry.provider),
  );
  return {
    patch: {
      providers: Object.fromEntries(
        productionEntries.map((entry) => [entry.provider, { enabled: false }]),
      ),
    },
    ignoredDevProviderIds: snapshot.entries
      .filter((entry) => catalog.devIdSet.has(entry.provider))
      .map((entry) => entry.provider)
      .sort(),
  };
}

function normalizeProviderSnapshot(snapshot: ProviderSnapshot): Manifest["noProviderSnapshot"] {
  return snapshot.entries.map((entry) => ({
    provider: entry.provider,
    enabled: entry.enabled,
    status: entry.status,
    modelIds: (entry.models ?? []).map((model) => model.id).sort(),
  }));
}

function noProductionProvidersEnabled(snapshot: ProviderSnapshot, catalog: ProviderCatalog) {
  return snapshot.entries
    .filter((entry) => catalog.productionIds.has(entry.provider))
    .every((entry) => !entry.enabled);
}

async function disableProductionProviders(
  client: BrowserClient,
  workspace: SeededWorkspace,
  manifest: Manifest,
  catalog: ProviderCatalog,
) {
  const before = await client.getProvidersSnapshot({ cwd: workspace.repoPath });
  const plan = providerDisablePatch(before, catalog);
  manifest.ignoredDevProviderIds = plan.ignoredDevProviderIds;
  expect(plan.ignoredDevProviderIds).toEqual(catalog.devIds);
  expect(Object.keys(plan.patch.providers)).toEqual(
    expect.arrayContaining([...catalog.productionIds]),
  );
  expect(
    Object.keys(plan.patch.providers).every((provider) => catalog.productionIds.has(provider)),
  ).toBe(true);
  await client.patchDaemonConfig(plan.patch);
  const after = await client.getProvidersSnapshot({ cwd: workspace.repoPath });
  manifest.noProviderSnapshot = normalizeProviderSnapshot(after);
  const productionEntries = after.entries.filter((entry) =>
    catalog.productionIds.has(entry.provider),
  );
  expect(productionEntries.length).toBeGreaterThan(0);
  expect(noProductionProvidersEnabled(after, catalog)).toBe(true);
}

async function installHost(page: Page, input: { serverId: string; port: number }) {
  await page.addInitScript(
    ({ host, preferences }) => {
      localStorage.setItem("@openkals:e2e", "1");
      localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
      localStorage.removeItem("@openkals:settings");
      localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
    },
    {
      host: buildSeededHost({
        serverId: input.serverId,
        endpoint: `127.0.0.1:${input.port}`,
        label: "Batch 0 no-provider evidence host",
        nowIso: new Date().toISOString(),
      }),
      preferences: buildCreateAgentPreferences(),
    },
  );
}

async function setAppearance(
  page: Page,
  input: { theme: "light" | "dark"; viewport: typeof WIDE; fontSize?: number },
) {
  await page.setViewportSize(input.viewport);
  await page.emulateMedia({ colorScheme: input.theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, theme, fontSize }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme, uiBaseFontSize: fontSize ?? 14 }),
      );
    },
    { key: APP_SETTINGS_KEY, theme: input.theme, fontSize: input.fontSize },
  );
  await page.reload();
}

async function withGrayscale<T>(page: Page, enabled: boolean, fn: () => Promise<T>) {
  if (!enabled) return fn();
  await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
  try {
    return await fn();
  } finally {
    await page
      .locator("style")
      .filter({ hasText: "filter: grayscale(1)" })
      .evaluateAll((styles) => styles.forEach((style) => style.remove()));
  }
}

async function surfaceAudit(
  page: Page,
  root: Locator,
  functionalContent?: "terminal" | "diff",
): Promise<SurfaceAudit> {
  await expect(root).toBeVisible({ timeout: 30_000 });
  const [accessibilityOrder, overflow, contrast, colorBudget] = await Promise.all([
    root
      .locator(
        "button, [role=button], [role=menuitem], [role=checkbox], [role=combobox], [role=switch], input, textarea, [href]",
      )
      .evaluateAll((elements) =>
        elements.flatMap((element) => {
          if (!(element instanceof HTMLElement)) return [];
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          if (box.width <= 0 || box.height <= 0 || style.visibility === "hidden") return [];
          const label =
            element.getAttribute("aria-label")?.trim() ||
            element.innerText.replace(/\s+/g, " ").trim() ||
            element.getAttribute("data-testid") ||
            element.tagName.toLowerCase();
          return label ? [label] : [];
        }),
      ),
    root.evaluate((element) => ({
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      offscreenActions: [
        ...element.querySelectorAll<HTMLElement>(
          "button, [role=button], [role=menuitem], [role=checkbox], [role=combobox], [role=switch]",
        ),
      ].flatMap((action) => {
        const box = action.getBoundingClientRect();
        const style = getComputedStyle(action);
        if (
          box.width <= 0 ||
          box.height <= 0 ||
          style.visibility === "hidden" ||
          (box.left >= -1 && box.right <= window.innerWidth + 1)
        ) {
          return [];
        }
        return [action.getAttribute("aria-label") ?? action.innerText.trim() ?? "unlabelled"];
      }),
    })),
    root.locator("h1, h2, h3, p, button, label, [role=button]").evaluateAll((elements) => {
      const channel = (value: string) => {
        const parts = value
          .match(/[\d.]+/g)
          ?.slice(0, 3)
          .map(Number);
        if (!parts || parts.length !== 3) return null;
        const [r, g, b] = parts.map((part) => {
          const linear = part / 255;
          return linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return elements.flatMap((element) => {
        if (!(element instanceof HTMLElement) || !element.innerText.trim()) return [];
        const box = element.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return [];
        const foreground = channel(getComputedStyle(element).color);
        let ancestor: Element | null = element;
        let background: number | null = null;
        while (ancestor && background === null) {
          const color = getComputedStyle(ancestor).backgroundColor;
          if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") background = channel(color);
          ancestor = ancestor.parentElement;
        }
        if (foreground === null || background === null) return [];
        const ratio =
          (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
        return [{ label: element.innerText.replace(/\s+/g, " ").trim().slice(0, 80), ratio }];
      });
    }),
    auditQuietFactoryColorBudget(page),
  ]);
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);
  expect(overflow.offscreenActions).toEqual([]);
  expect(colorBudget.lemon.length).toBeLessThanOrEqual(1);
  expect(colorBudget.tangerine.length).toBeLessThanOrEqual(1);
  if (functionalContent) {
    const boundary =
      (await root.getAttribute("data-functional-color-boundary")) === "true"
        ? root
        : root.locator('[data-functional-color-boundary="true"]').first();
    await expect(boundary).toBeVisible({ timeout: 30_000 });
    await expect(boundary).toHaveAttribute("data-functional-color-surface", functionalContent);
    await expect(boundary.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  } else {
    expect(accessibilityOrder.length).toBeGreaterThan(0);
  }
  return {
    accessibilityOrder,
    overflow,
    contrast: contrast.slice(0, 20),
    accent: {
      lemon: colorBudget.lemon.map((action) => action.label),
      tangerine: colorBudget.tangerine.map((action) => action.label),
    },
  };
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Unmeasurable CSS color: ${color}`);
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function auditNamedChrome(
  root: Locator,
  theme: "light" | "dark",
  actions: readonly NamedAction[],
): Promise<NamedChromeAudit> {
  const panel = theme === "light" ? "rgb(241, 244, 235)" : "rgb(42, 37, 25)";
  const measurements = [];
  for (const action of actions) {
    await expect(action.locator).toBeVisible({ timeout: 30_000 });
    const measured = await action.locator.evaluate((element, expectedName) => {
      if (!(element instanceof HTMLElement)) throw new Error("Named action is not an HTML element");
      const text = [...element.querySelectorAll<HTMLElement>("*")].find(
        (child) => child.children.length === 0 && child.textContent?.trim() === expectedName,
      );
      if (!text) {
        throw new Error(`Named action ${expectedName} lacks its exact rendered label`);
      }
      const rect = element.getBoundingClientRect();
      let background: string | null = null;
      for (let ancestor: Element | null = text; ancestor; ancestor = ancestor.parentElement) {
        const color = getComputedStyle(ancestor).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") {
          background = color;
          break;
        }
        if (ancestor === element) break;
      }
      return {
        foreground: getComputedStyle(text).color,
        background,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      };
    }, action.name);
    measurements.push({ name: action.name, ...measured });
  }
  const namedChrome = await root.evaluate(
    (element, input) => {
      // The bottom-sheet background is a sibling of its role=slider content inside the
      // sheet frame. Inspect that frame rather than mistaking transparent content for paint.
      const scope =
        element.getAttribute("role") === "slider"
          ? (element.parentElement?.parentElement ?? element)
          : element;
      const candidates = [scope, ...scope.querySelectorAll<HTMLElement>("*")].flatMap(
        (candidate) => {
          if (!(candidate instanceof HTMLElement)) return [];
          const style = getComputedStyle(candidate);
          const rect = candidate.getBoundingClientRect();
          if (style.backgroundColor !== input.panel || rect.width <= 0 || rect.height <= 0) {
            return [];
          }
          if (
            !input.actionRects.every(
              (action) =>
                rect.left <= (action.left + action.right) / 2 &&
                rect.right >= (action.left + action.right) / 2 &&
                rect.top <= (action.top + action.bottom) / 2 &&
                rect.bottom >= (action.top + action.bottom) / 2,
            )
          ) {
            return [];
          }
          return [
            {
              background: style.backgroundColor,
              radius: style.borderRadius,
              shadow: style.boxShadow,
              opacity: style.opacity,
              borderWidths: [
                style.borderTopWidth,
                style.borderRightWidth,
                style.borderBottomWidth,
                style.borderLeftWidth,
              ],
              area: rect.width * rect.height,
            },
          ];
        },
      );
      return candidates.sort((left, right) => right.area - left.area)[0] ?? null;
    },
    { panel, actionRects: measurements.map((measurement) => measurement.rect) },
  );
  expect(namedChrome, `No opaque Panel surface contains all named actions`).not.toBeNull();
  if (!namedChrome) throw new Error("Named surface has no Panel backing");
  expect(namedChrome.background).toBe(panel);
  expect(namedChrome.radius).toBe("0px");
  expect(namedChrome.shadow).toBe("none");
  expect(namedChrome.opacity).toBe("1");
  expect(namedChrome.borderWidths).toEqual(["0px", "0px", "0px", "0px"]);
  const paintedOrder = [...measurements]
    .sort((left, right) =>
      Math.abs(left.rect.top - right.rect.top) <= 2
        ? left.rect.left - right.rect.left
        : left.rect.top - right.rect.top,
    )
    .map((measurement) => measurement.name);
  expect(paintedOrder).toEqual(actions.map((action) => action.name));
  const actionContrast = measurements.map((measurement) => {
    const background = measurement.background ?? namedChrome.background;
    return {
      name: measurement.name,
      foreground: measurement.foreground,
      background,
      ratio: contrastRatio(measurement.foreground, background),
    };
  });
  for (const action of actionContrast) {
    expect(action.foreground, `${action.name} text must have an opaque computed color`).toMatch(
      /^rgb\(/,
    );
    expect(action.background, `${action.name} backing must be opaque`).toMatch(/^rgb\(/);
    expect(action.ratio, `${action.name} readable text contrast`).toBeGreaterThanOrEqual(4.5);
  }
  return {
    background: namedChrome.background,
    radius: namedChrome.radius,
    shadow: namedChrome.shadow,
    opacity: namedChrome.opacity,
    borderWidths: namedChrome.borderWidths,
    actionOrder: paintedOrder,
    actionContrast,
  };
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  manifest: Manifest,
  input: {
    name: string;
    root: Locator;
    theme: "light" | "dark";
    viewport: "wide" | "compact";
    fontSize?: number;
    grayscale?: boolean;
    functionalContent?: "terminal" | "diff";
    namedActions?: readonly NamedAction[];
  },
) {
  const audit = await surfaceAudit(page, input.root, input.functionalContent);
  if (input.namedActions) {
    audit.namedChrome = await auditNamedChrome(input.root, input.theme, input.namedActions);
  }
  const image = await input.root.screenshot({
    path: testInfo.outputPath(`${input.name}.png`),
  });
  const viewportImage = await page.screenshot({
    path: testInfo.outputPath(`${input.name}-viewport.png`),
  });
  const evidence: EvidenceFile = {
    name: input.name,
    path: testInfo.outputPath(`${input.name}.png`),
    bytes: image.length,
    sha256: sha256(image),
    viewportPath: testInfo.outputPath(`${input.name}-viewport.png`),
    viewportBytes: viewportImage.length,
    viewportSha256: sha256(viewportImage),
    mode: {
      theme: input.theme,
      viewport: input.viewport,
      fontSize: input.fontSize ?? 14,
      grayscale: input.grayscale ?? false,
    },
    audit,
  };
  manifest.screenshots.push(evidence);
  await testInfo.attach(input.name, { body: image, contentType: "image/png" });
  await testInfo.attach(`${input.name} viewport`, {
    body: viewportImage,
    contentType: "image/png",
  });
  return evidence;
}

async function openWorkspaceMenu(
  page: Page,
  input: { serverId: string; workspaceId: string; presentation: "popover" | "sheet" },
) {
  await gotoAppShell(page);
  if (input.presentation === "popover") {
    await waitForWorkspaceInSidebar(page, input);
    await switchWorkspaceViaSidebar({ page, ...input });
  } else {
    await page.goto(buildHostWorkspaceRoute(input.serverId, input.workspaceId));
    await expect(page).toHaveURL(buildHostWorkspaceRoute(input.serverId, input.workspaceId), {
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await waitForWorkspaceInSidebar(page, input);
  }
  const key = `${input.serverId}:${input.workspaceId}`;
  const row = page.getByTestId(`sidebar-workspace-row-${key}`);
  if (input.presentation === "popover") {
    const box = await row.boundingBox();
    if (!box) throw new Error(`Workspace row ${key} has no layout box.`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  } else {
    await row.getByTestId(`sidebar-workspace-kebab-${key}`).click();
  }
  const menu =
    input.presentation === "popover"
      ? page.getByTestId(`sidebar-workspace-context-menu-${key}`).filter({ visible: true }).first()
      : page
          .getByRole("slider", { name: "Bottom Sheet", exact: true })
          .filter({
            has: page.getByTestId(`sidebar-workspace-menu-labels-${key}`).first(),
          })
          .first();
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId(`sidebar-workspace-menu-labels-${key}`)).toBeVisible({
    timeout: 30_000,
  });
  return menu;
}

async function openSettingsSurface(page: Page, presentation: "wide" | "compact") {
  await gotoAppShell(page);
  if (presentation === "compact") {
    await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const settingsButton = page.locator('[data-testid="sidebar-settings"]:visible').first();
    await expect(settingsButton).toBeVisible();
    await settingsButton.click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    return;
  }
  await openSettings(page);
}

async function openHostOverview(
  page: Page,
  input: { serverId: string; presentation: "wide" | "compact" },
) {
  if (input.presentation === "compact") {
    const route = buildSettingsHostSectionRoute(input.serverId, "host");
    await page.goto(route);
    await expect(page).toHaveURL(route, { timeout: 30_000 });
  } else {
    await openSettingsSurface(page, "wide");
    await openSettingsHost(page, input.serverId);
    await openHostSection(page, input.serverId, "host");
  }
  const remove = page.getByTestId("host-page-remove-host-button");
  await expect(remove).toBeVisible({ timeout: 30_000 });
  return remove;
}

async function adaptiveModalContainer(
  page: Page,
  input: {
    testId: string;
    presentation: "dialog" | "sheet";
    actions: readonly string[];
  },
): Promise<Locator> {
  const testIdLocator = page.getByTestId(input.testId).filter({ visible: true }).first();
  await expect(testIdLocator).toBeVisible({ timeout: 30_000 });
  const container =
    input.presentation === "dialog"
      ? testIdLocator.getByRole("dialog").filter({ visible: true }).first()
      : page
          .getByRole("slider", { name: "Bottom Sheet", exact: true })
          .filter({ has: testIdLocator })
          .first();
  await expect(container).toBeVisible({ timeout: 30_000 });
  for (const action of input.actions) {
    await expect(container.getByRole("button", { name: action, exact: true })).toBeVisible({
      timeout: 30_000,
    });
  }
  return container;
}

async function openAddHostOverlay(page: Page, presentation: "dialog" | "sheet"): Promise<Locator> {
  await openAddHostFlow(page);
  return adaptiveModalContainer(page, {
    testId: "add-host-method-modal",
    presentation,
    actions: ["Direct connection", "Paste pairing link"],
  });
}

async function openCompactAppearanceDetail(page: Page): Promise<Locator> {
  await openSettingsSurface(page, "compact");
  await openSettingsSection(page, "appearance");
  const codeColors = page.getByText("Code colors", { exact: true }).first();
  await expect(codeColors).toBeVisible({ timeout: 30_000 });
  const detail = codeColors.locator("xpath=ancestor::*[.//*[@aria-label='Back']][1]");
  await expect(detail).toBeVisible({ timeout: 30_000 });
  await expect(detail.getByRole("button", { name: "Back", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  return detail;
}

async function openDiff(
  page: Page,
  input: {
    serverId: string;
    workspaceId: string;
    presentation: "wide" | "compact";
  },
) {
  const workspaceRoute = buildHostWorkspaceRoute(input.serverId, input.workspaceId);
  await page.goto(workspaceRoute);
  await expect(page).toHaveURL(workspaceRoute, { timeout: 30_000 });
  if (input.presentation === "wide") {
    await openChangesPanel(page);
  } else {
    const changesTab = page.getByTestId("explorer-tab-changes").filter({ visible: true }).first();
    if ((await changesTab.count()) === 0) {
      await page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first().click();
    }
    await expect(changesTab).toBeVisible({ timeout: 30_000 });
    await changesTab.click();
    const content = page.getByTestId("explorer-content-area").filter({ visible: true }).first();
    await expect(content).toBeVisible({ timeout: 30_000 });
    await expect(content.getByTestId("changes-header")).toBeVisible({ timeout: 30_000 });
  }
  await page.getByRole("button", { name: /Commits/i }).click();
  const commit = page.locator('[data-testid^="commit-row-"]').filter({ hasText: COMMIT_SUBJECT });
  await expect(commit).toBeVisible();
  await commit.click();
  if (input.presentation === "compact") {
    const closeExplorer = page.getByTestId("explorer-close").filter({ visible: true }).first();
    await expect(closeExplorer).toBeVisible({ timeout: 30_000 });
    await closeExplorer.click();
    await expect(page.getByTestId("explorer-content-area").filter({ visible: true })).toHaveCount(
      0,
      { timeout: 30_000 },
    );
  }
  const panel = page.getByTestId("commit-diff-panel").filter({ visible: true });
  await expect(panel.getByTestId("git-diff-canvas")).toBeVisible({ timeout: 30_000 });
  return panel;
}

async function openDedicatedTerminal(
  page: Page,
  input: {
    serverId: string;
    workspaceId: string;
    terminalId: string;
    presentation: "wide" | "compact";
  },
) {
  const workspaceRoute = buildHostWorkspaceRoute(input.serverId, input.workspaceId);
  await page.goto(`${workspaceRoute}?open=${encodeURIComponent(`terminal:${input.terminalId}`)}`);
  await page.waitForURL((url) => url.pathname === workspaceRoute && !url.searchParams.has("open"), {
    timeout: 30_000,
  });
  await expect(page).toHaveURL(workspaceRoute, { timeout: 30_000 });
  if (input.presentation === "wide") {
    const terminalTab = page.getByTestId(`workspace-tab-terminal_${input.terminalId}`);
    await expect(terminalTab).toBeVisible({ timeout: 30_000 });
    await terminalTab.click();
  }
  const terminalSurface = page.getByTestId("terminal-surface").filter({ visible: true });
  await expect(terminalSurface).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("terminal-attach-loading").waitFor({ state: "hidden", timeout: 10_000 });
  await expect(terminalSurface.locator(".xterm-screen, canvas").first()).toBeVisible({
    timeout: 30_000,
  });
  return terminalSurface;
}

async function portClosed(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function retainDaemonLog(
  daemon: IsolatedDaemon,
  testInfo: TestInfo,
): Promise<{ path: string; sourcePath: string; bytes: number; sha256: string }> {
  const sourcePath = path.join(daemon.openkalsHome, "daemon.log");
  const body = await readFile(sourcePath);
  const retainedPath = testInfo.outputPath("batch0-missing-cells-isolated-daemon.log");
  await writeFile(retainedPath, body, { flag: "wx" });
  await testInfo.attach("Batch 0 missing cells isolated daemon log", {
    path: retainedPath,
    contentType: "application/x-ndjson",
  });
  return { path: retainedPath, sourcePath, bytes: body.length, sha256: sha256(body) };
}

async function cleanTerminal(workspace: SeededWorkspace, manifest: Manifest): Promise<void> {
  const terminalId = (
    manifest.terminalBackendSnapshots[0] as { created?: { id?: string } } | undefined
  )?.created?.id;
  if (!terminalId) return;
  try {
    const result = await workspace.client.listTerminals(workspace.repoPath, undefined, {
      workspaceId: workspace.workspaceId,
    });
    if (result.terminals.some((candidate) => candidate.id === terminalId)) {
      const killed = (await workspace.client.killTerminal(terminalId)) as unknown as {
        success?: boolean;
        error?: string | null;
      };
      if (killed.error || killed.success === false) {
        manifest.cleanup.errors.push(`kill terminal: ${killed.error ?? "request failed"}`);
      }
    }
    let remains = true;
    const deadline = Date.now() + 10_000;
    while (remains && Date.now() < deadline) {
      const afterKill = await workspace.client.listTerminals(workspace.repoPath, undefined, {
        workspaceId: workspace.workspaceId,
      });
      remains = afterKill.terminals.some((candidate) => candidate.id === terminalId);
      if (remains) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (remains) {
      manifest.cleanup.errors.push(`terminal ${terminalId} remains after cleanup`);
    }
  } catch (error) {
    manifest.cleanup.errors.push(`terminal cleanup: ${errorMessage(error)}`);
  }
}

async function verifyWorkspaceCleanup(
  client: BrowserClient | null,
  workspace: SeededWorkspace,
  manifest: Manifest,
): Promise<void> {
  try {
    await workspace.cleanup();
  } catch (error) {
    manifest.cleanup.errors.push(`workspace cleanup: ${errorMessage(error)}`);
  }
  if (client) {
    try {
      const projects = await client.listProjects();
      if (projects.projects.some((project) => project.projectId === workspace.projectId)) {
        manifest.cleanup.errors.push(`project ${workspace.projectId} remains after cleanup`);
      }
    } catch (error) {
      manifest.cleanup.errors.push(`project cleanup verification: ${errorMessage(error)}`);
    }
  }
  try {
    await access(workspace.repoPath);
    manifest.cleanup.errors.push(`repo ${workspace.repoPath} remains after cleanup`);
  } catch (error) {
    const code = typeof error === "object" && error ? (error as { code?: unknown }).code : null;
    if (code !== "ENOENT") {
      manifest.cleanup.errors.push(`repo cleanup verification: ${errorMessage(error)}`);
    }
  }
}

async function finalizeEvidence(input: {
  daemon: IsolatedDaemon | null;
  workspace: SeededWorkspace | null;
  client: BrowserClient | null;
  manifest: Manifest;
  testInfo: TestInfo;
}): Promise<void> {
  const { daemon, workspace, client, manifest, testInfo } = input;
  if (workspace) {
    await cleanTerminal(workspace, manifest);
    await verifyWorkspaceCleanup(client, workspace, manifest);
  }
  if (client) {
    try {
      await client.close();
    } catch (error) {
      manifest.cleanup.errors.push(`client close: ${errorMessage(error)}`);
    }
  }
  if (daemon) {
    const port = daemon.port;
    try {
      manifest.daemonLog = await retainDaemonLog(daemon, testInfo);
    } catch (error) {
      manifest.cleanup.errors.push(`daemon log retention: ${errorMessage(error)}`);
    }
    try {
      await daemon.close();
    } catch (error) {
      manifest.cleanup.errors.push(`daemon close: ${errorMessage(error)}`);
    }
    manifest.cleanup.daemonPortClosed = await portClosed(port);
    if (!manifest.cleanup.daemonPortClosed) {
      manifest.cleanup.errors.push(`daemon port ${port} remains reachable`);
    }
  }
  if (manifest.ports.defaultPortAccessed) {
    manifest.cleanup.errors.push("default port 6767 was accessed during evidence collection");
  }
  const capturedNames = new Set(manifest.screenshots.map((screenshot) => screenshot.name));
  manifest.gaps = EXPECTED_CAPTURE_NAMES.filter((name) => !capturedNames.has(name));
  if (daemon && manifest.daemonLog === null) manifest.gaps.push("isolated daemon log");
  if (capturedNames.has("terminal-wide-dark") && manifest.terminalBackendSnapshots.length < 4) {
    manifest.gaps.push("terminal backend snapshots");
  }
  if (manifest.gaps.length > 0) {
    manifest.cleanup.errors.push(`evidence gaps: ${manifest.gaps.join(", ")}`);
  }
  if (manifest.failure === null && manifest.cleanup.errors.length > 0) {
    manifest.failure = `Evidence cleanup failed: ${manifest.cleanup.errors.join("; ")}`;
  }
  manifest.completed =
    manifest.failure === null &&
    manifest.cleanup.errors.length === 0 &&
    manifest.cleanup.daemonPortClosed === true &&
    manifest.ports.defaultPortAccessed === false;
  const manifestPath = testInfo.outputPath("batch0-missing-cells-completion-manifest.json");
  const manifestBody = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const checksum = `${sha256(manifestBody)}  batch0-missing-cells-completion-manifest.json\n`;
  await writeFile(manifestPath, manifestBody);
  await writeFile(testInfo.outputPath("batch0-missing-cells-completion-manifest.sha256"), checksum);
  await Promise.all([
    testInfo.attach("Batch 0 missing cells completion manifest", {
      path: manifestPath,
      contentType: "application/json",
    }),
    testInfo.attach("Batch 0 missing cells completion manifest checksum", {
      body: checksum,
      contentType: "text/plain",
    }),
  ]);
}

test.describe("Software Factory Batch 0 missing visual cells", () => {
  test.describe.configure({ timeout: 12 * 60_000 });

  test("captures only the no-provider missing Batch 0 visual cells", async ({ page }, testInfo) => {
    const hostRoot = path.resolve(__dirname, "../../../..");
    const pluginRoot = "/Users/k/work/Software-Factory-Plugins-0791-local-e2e";
    const manifest: Manifest = {
      schemaVersion: 1,
      completed: false,
      failure: null,
      source: {
        host: source(hostRoot, [SPEC_PATH]),
        plugin: source(pluginRoot),
        testSpecSha256: sha256(await readFile(path.join(hostRoot, SPEC_PATH))),
      },
      browser: {
        engine: page.context().browser()?.browserType().name() ?? "unknown",
        project: testInfo.project.name,
        metroPort: Number(process.env.E2E_METRO_PORT),
      },
      ports: { isolated: null, defaultPort: 6767, defaultPortAccessed: false },
      ignoredDevProviderIds: [],
      noProviderSnapshot: [],
      commands: [],
      screenshots: [],
      terminalBackendSnapshots: [],
      gaps: [],
      daemonLog: null,
      cleanup: { errors: [], daemonPortClosed: null },
    };
    expect(manifest.source.host.revision).toBe(EXPECTED_HOST_REVISION);
    expect(manifest.source.plugin.revision).toBe(EXPECTED_PLUGIN_REVISION);
    expect(manifest.source.host.clean, `Host source changed outside ${SPEC_PATH}`).toBe(true);
    expect(manifest.source.plugin.clean, "Plugin source must be clean for evidence").toBe(true);
    expect(manifest.browser.engine).toBe("chromium");
    expect(manifest.browser.project).toBe("local-factory");
    expect(manifest.browser.metroPort).toBeGreaterThan(0);
    const run = async <T>(name: string, fn: () => Promise<T>) => {
      const started = Date.now();
      try {
        const value = await fn();
        manifest.commands.push({ name, result: "ok", durationMs: Date.now() - started });
        return value;
      } catch (error) {
        manifest.commands.push({ name, result: "failed", durationMs: Date.now() - started });
        throw error;
      }
    };

    let daemon: Awaited<ReturnType<typeof startIsolatedHostDaemon>> | null = null;
    let workspace: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
    let client: BrowserClient | null = null;
    page.on("request", (request) => {
      if (/(:|\/)6767(?:\/|$)/.test(request.url())) manifest.ports.defaultPortAccessed = true;
    });
    page.on("websocket", (socket) => {
      if (/(:|\/)6767(?:\/|$)/.test(socket.url())) manifest.ports.defaultPortAccessed = true;
    });

    try {
      daemon = await run("start isolated daemon", () =>
        startIsolatedHostDaemon(
          `srv_batch0_missing_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
        ),
      );
      manifest.ports.isolated = daemon.port;
      expect(daemon.port, "The isolated daemon must never bind the default daemon port").not.toBe(
        6767,
      );
      workspace = await run("seed isolated git workspace", () =>
        seedWorkspace({ repoPrefix: "batch0-missing-cells-", port: daemon!.port }),
      );
      client = (await run("connect public daemon client", () =>
        connectNewWorkspaceDaemonClient({ port: daemon!.port, ownProjects: false }),
      )) as BrowserClient;
      const providerCatalog = await run("load exact provider catalog", loadProviderCatalog);
      await run("disable discovered providers through public config", () =>
        disableProductionProviders(client!, workspace!, manifest, providerCatalog),
      );
      await installHost(page, { serverId: daemon.serverId, port: daemon.port });
      await run("open isolated app shell", async () => {
        await gotoAppShell(page);
        await expect(page.locator('[data-testid="sidebar-settings"]:visible').first()).toBeVisible({
          timeout: 30_000,
        });
      });
      await page.emulateMedia({ reducedMotion: "reduce" });

      await setAppearance(page, { theme: "dark", viewport: COMPACT });
      const settings = await openCompactAppearanceDetail(page);
      await capture(page, testInfo, manifest, {
        name: "settings-compact-dark",
        root: settings,
        theme: "dark",
        viewport: "compact",
      });
      await withGrayscale(page, true, () =>
        capture(page, testInfo, manifest, {
          name: "settings-compact-dark-grayscale",
          root: settings,
          theme: "dark",
          viewport: "compact",
          grayscale: true,
        }),
      );

      for (const mode of [
        { name: "menu-wide-dark", theme: "dark" as const, viewport: WIDE, size: "wide" as const },
        {
          name: "menu-compact-light",
          theme: "light" as const,
          viewport: COMPACT,
          size: "compact" as const,
        },
        {
          name: "menu-compact-dark",
          theme: "dark" as const,
          viewport: COMPACT,
          size: "compact" as const,
        },
      ]) {
        await setAppearance(page, { theme: mode.theme, viewport: mode.viewport });
        const workspaceKey = `${daemon.serverId}:${workspace.workspaceId}`;
        const menu = await openWorkspaceMenu(page, {
          serverId: daemon.serverId,
          workspaceId: workspace.workspaceId,
          presentation: mode.size === "wide" ? "popover" : "sheet",
        });
        await expect(menu.getByRole("menuitem").filter({ visible: true })).toHaveCount(6);
        await capture(page, testInfo, manifest, {
          name: mode.name,
          root: menu,
          theme: mode.theme,
          viewport: mode.size,
          namedActions: [
            {
              name: "Copy path",
              locator: menu.getByTestId(`sidebar-workspace-menu-copy-path-${workspaceKey}`),
            },
            {
              name: "Copy branch name",
              locator: menu.getByTestId(`sidebar-workspace-menu-copy-branch-name-${workspaceKey}`),
            },
            {
              name: "Rename workspace",
              locator: menu.getByTestId(`sidebar-workspace-menu-rename-${workspaceKey}`),
            },
            {
              name: "Pin to top",
              locator: menu.getByTestId(`sidebar-workspace-menu-pin-${workspaceKey}`),
            },
            {
              name: "Labels",
              locator: menu.getByTestId(`sidebar-workspace-menu-labels-${workspaceKey}`),
            },
            {
              name: "Archive",
              locator: menu.getByTestId(`sidebar-workspace-menu-archive-${workspaceKey}`),
            },
          ],
        });
        await page.keyboard.press("Escape");
      }

      await setAppearance(page, { theme: "dark", viewport: WIDE });
      await openSettingsSurface(page, "wide");
      const wideOverlay = await openAddHostOverlay(page, "dialog");
      await capture(page, testInfo, manifest, {
        name: "overlay-wide-dark-dialog",
        root: wideOverlay,
        theme: "dark",
        viewport: "wide",
        namedActions: [
          {
            name: "Direct connection",
            locator: wideOverlay.getByRole("button", { name: "Direct connection", exact: true }),
          },
          {
            name: "Paste pairing link",
            locator: wideOverlay.getByRole("button", { name: "Paste pairing link", exact: true }),
          },
        ],
      });
      await page.keyboard.press("Escape");

      await setAppearance(page, { theme: "dark", viewport: COMPACT });
      await openSettingsSurface(page, "compact");
      const compactOverlay = await openAddHostOverlay(page, "sheet");
      await capture(page, testInfo, manifest, {
        name: "overlay-compact-dark-sheet",
        root: compactOverlay,
        theme: "dark",
        viewport: "compact",
        namedActions: [
          {
            name: "Direct connection",
            locator: compactOverlay.getByRole("button", { name: "Direct connection", exact: true }),
          },
          {
            name: "Paste pairing link",
            locator: compactOverlay.getByRole("button", {
              name: "Paste pairing link",
              exact: true,
            }),
          },
        ],
      });
      await page.keyboard.press("Escape");

      for (const mode of [
        {
          name: "confirmation-wide-dark",
          theme: "dark" as const,
          viewport: WIDE,
          size: "wide" as const,
          fontSize: 14,
          grayscale: false,
        },
        {
          name: "confirmation-compact-light",
          theme: "light" as const,
          viewport: COMPACT,
          size: "compact" as const,
          fontSize: 14,
          grayscale: false,
        },
        {
          name: "confirmation-compact-dark-high-text-grayscale",
          theme: "dark" as const,
          viewport: COMPACT,
          size: "compact" as const,
          fontSize: 21,
          grayscale: true,
        },
      ]) {
        await setAppearance(page, {
          theme: mode.theme,
          viewport: mode.viewport,
          fontSize: mode.fontSize,
        });
        const remove = await openHostOverview(page, {
          serverId: daemon.serverId,
          presentation: mode.size,
        });
        await remove.click();
        const confirmation = await adaptiveModalContainer(page, {
          testId: "remove-host-confirm-modal",
          presentation: mode.size === "wide" ? "dialog" : "sheet",
          actions: ["Cancel", "Remove"],
        });
        const evidence = await withGrayscale(page, mode.grayscale, () =>
          capture(page, testInfo, manifest, {
            name: mode.name,
            root: confirmation,
            theme: mode.theme,
            viewport: mode.size,
            fontSize: mode.fontSize,
            grayscale: mode.grayscale,
            namedActions: [
              {
                name: "Cancel",
                locator: confirmation.getByRole("button", { name: "Cancel", exact: true }),
              },
              {
                name: "Remove",
                locator: confirmation.getByRole("button", { name: "Remove", exact: true }),
              },
            ],
          }),
        );
        expect(evidence.audit.accent.lemon).toEqual([]);
        expect(evidence.audit.accent.tangerine).toEqual(["Remove"]);
        await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(confirmation).toBeHidden({ timeout: 30_000 });
        await expect(remove).toBeVisible({ timeout: 30_000 });
        const hostRoute = buildSettingsHostSectionRoute(daemon.serverId, "host");
        await expect(page).toHaveURL(hostRoute);
        const retainedHost = await page.evaluate((serverId) => {
          const registered = JSON.parse(
            localStorage.getItem("@openkals:daemon-registry") ?? "[]",
          ) as Array<{ serverId?: string }>;
          for (const host of registered) {
            if (host.serverId === serverId) return true;
          }
          return false;
        }, daemon.serverId);
        expect(retainedHost, "Cancel must leave the host registered in the app").toBe(true);
        const projectsAfterCancel = await client.listProjects();
        expect(
          projectsAfterCancel.projects.some(
            (project) => project.projectId === workspace!.projectId,
          ),
        ).toBe(true);
      }

      await run("create no-provider terminal through public daemon", async () => {
        const result = await workspace!.client.createTerminal(
          workspace!.repoPath,
          "batch0-evidence",
          undefined,
          {
            workspaceId: workspace!.workspaceId,
          },
        );
        if (!result.terminal)
          throw new Error(result.error ?? "Terminal creation returned no terminal.");
        manifest.terminalBackendSnapshots.push({ created: result.terminal });
      });
      const terminal = (manifest.terminalBackendSnapshots[0] as { created: { id: string } })
        .created;
      await run("create deterministic commit for no-provider diff", async () => {
        execFileSync("git", ["checkout", "-b", "batch0-evidence"], {
          cwd: workspace!.repoPath,
        });
        await writeFile(path.join(workspace!.repoPath, "batch0-evidence.txt"), "before\nafter\n");
        execFileSync("git", ["add", "batch0-evidence.txt"], { cwd: workspace!.repoPath });
        execFileSync("git", ["commit", "-m", COMMIT_SUBJECT], {
          cwd: workspace!.repoPath,
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: "2020-01-15T12:00:00Z",
            GIT_COMMITTER_DATE: "2020-01-15T12:00:00Z",
          },
        });
        await workspace!.client.checkoutRefresh(workspace!.repoPath);
      });

      for (const mode of [
        { suffix: "wide-dark", theme: "dark" as const, viewport: WIDE, size: "wide" as const },
        {
          suffix: "compact-light",
          theme: "light" as const,
          viewport: COMPACT,
          size: "compact" as const,
        },
        {
          suffix: "compact-dark",
          theme: "dark" as const,
          viewport: COMPACT,
          size: "compact" as const,
        },
      ]) {
        await setAppearance(page, { theme: mode.theme, viewport: mode.viewport });
        const terminalSurface = await openDedicatedTerminal(page, {
          serverId: daemon.serverId,
          workspaceId: workspace.workspaceId,
          terminalId: terminal.id,
          presentation: mode.size,
        });
        await capture(page, testInfo, manifest, {
          name: `terminal-${mode.suffix}`,
          root: terminalSurface,
          theme: mode.theme,
          viewport: mode.size,
          functionalContent: "terminal",
        });
        manifest.terminalBackendSnapshots.push(
          await workspace.client.listTerminals(workspace.repoPath, undefined, {
            workspaceId: workspace.workspaceId,
          }),
        );

        const diff = await openDiff(page, {
          serverId: daemon.serverId,
          workspaceId: workspace.workspaceId,
          presentation: mode.size,
        });
        await capture(page, testInfo, manifest, {
          name: `diff-${mode.suffix}`,
          root: diff,
          theme: mode.theme,
          viewport: mode.size,
          functionalContent: "diff",
        });
      }
      expect(manifest.screenshots.map((screenshot) => screenshot.name)).toEqual(
        EXPECTED_CAPTURE_NAMES,
      );
      expect(sha256(await readFile(path.join(hostRoot, SPEC_PATH)))).toBe(
        manifest.source.testSpecSha256,
      );
    } catch (error) {
      manifest.failure = errorMessage(error);
      throw error;
    } finally {
      await finalizeEvidence({ daemon, workspace, client, manifest, testInfo });
    }
    expect(manifest.ports.defaultPortAccessed).toBe(false);
    expect(manifest.cleanup.errors).toEqual([]);
    expect(manifest.cleanup.daemonPortClosed).toBe(true);
    expect(manifest.completed).toBe(true);
  });
});
