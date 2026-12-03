import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { openCompactBoundaryFactoryFloor } from "./factory-boundary-navigation";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openFactoryFloor, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import {
  auditQuietFactoryColorBudget,
  QUIET_FACTORY_LEMON_RGB,
  QUIET_FACTORY_TANGERINE_RGB,
  type QuietFactoryColorBudgetAudit,
} from "../support/helpers/quiet-factory-color-budget";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const execFileAsync = promisify(execFile);
const PLUGIN_ID = "software-factory";
const SETTINGS_KEY = "@openkals:app-settings";
const WORKFLOWS = [
  { label: "New Build", packId: "software-application.v1" },
  { label: "PR", packId: "pull-request.v1" },
] as const;
const ADDITIONAL_HEADINGS =
  "\n### Scope\n\nRecorded scope.\n\n#### Checks\n\nRecorded checks.\n\n##### Summary\n\nRecorded summary.\n\n###### Notes\n\nRecorded notes.\n";
const PROTOTYPE_FILE =
  process.env.FACTORY_WIKI_PROTOTYPE_FILE ??
  "/Users/k/.codex/visualizations/2026/09/26/01a0db88-b7b5-7ad3-a489-74b028525ea2/factory-wiki-directions.html";
const CELLS = [
  { theme: "light", viewport: { width: 1280, height: 900 } },
  { theme: "dark", viewport: { width: 1280, height: 900 } },
  { theme: "light", viewport: { width: 390, height: 844 } },
  { theme: "dark", viewport: { width: 390, height: 844 } },
] as const;

async function wikiSourceBinding(pluginRoot: string) {
  const hostRoot = path.resolve(process.cwd(), "../..");
  const files = [
    ["host-fonts", path.join(hostRoot, "packages/app/src/styles/quiet-factory-fonts.ts")],
    ["host-theme", path.join(hostRoot, "packages/app/src/styles/theme.ts")],
    ["host-plugin-theme", path.join(hostRoot, "packages/app/src/plugins/theme.ts")],
    [
      "host-root-font",
      path.join(hostRoot, "packages/app/src/screens/settings/appearance/apply-root-font.web.ts"),
    ],
    ...[
      "factory-wiki.client.tsx",
      "factory-wiki-library.client.tsx",
      "factory-wiki-library.shared.ts",
      "factory-wiki-control.client.tsx",
      "factory-wiki-theme.shared.ts",
      "factory-wiki-typography.client.ts",
      "factory-typography.client.ts",
      "factory-wiki-bytemd.client.tsx",
    ].map((file) => [file, path.join(pluginRoot, "src", file)]),
  ];
  const host = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: hostRoot });
  const plugin = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: pluginRoot });
  return {
    hostRevision: host.stdout.trim(),
    pluginRevision: plugin.stdout.trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        files.map(async ([name, file]) => [
          name,
          createHash("sha256")
            .update(await readFile(file))
            .digest("hex"),
        ]),
      ),
    ),
  };
}

interface StyleSample {
  color: string;
  backgroundColor: string;
  effectiveBackgroundColor: string;
  fontSize: string;
  fontFamily: string;
  fontWeight: string;
  lineHeight: string;
  bounds: { x: number; y: number; width: number; height: number };
}

interface WikiAudit {
  theme: "light" | "dark";
  viewport: { width: number; height: number };
  path: string;
  chrome: Record<string, StyleSample>;
  content: Record<string, StyleSample>;
  editChrome: Record<string, StyleSample>;
  editStatus: { visible: boolean; style: StyleSample } | null;
  colorBudget: QuietFactoryColorBudgetAudit;
  editColorBudget: QuietFactoryColorBudgetAudit | null;
  editBytemdColorOutsideContent: Array<{ label: string; color: string; backgroundColor: string }>;
  filledAccentActions: Array<{ label: string; backgroundColor: string }>;
  bytemdColorOutsideContent: Array<{ label: string; color: string; backgroundColor: string }>;
  overflow: { viewportWidth: number; documentWidth: number; offscreenActions: string[] };
}

async function readStyleSample(locator: Locator, requireVisible = true): Promise<StyleSample> {
  if (requireVisible) await expect(locator).toBeVisible();
  else await expect(locator).toBeAttached();
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    let ancestor: Element | null = element;
    let effectiveBackgroundColor = style.backgroundColor;
    while (
      ancestor &&
      (effectiveBackgroundColor === "rgba(0, 0, 0, 0)" ||
        effectiveBackgroundColor === "transparent")
    ) {
      ancestor = ancestor.parentElement;
      if (ancestor) effectiveBackgroundColor = getComputedStyle(ancestor).backgroundColor;
    }
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      effectiveBackgroundColor,
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    };
  });
}

type WikiMetricReference = Record<
  "pageTitle" | "contentHeading" | "cardTitle" | "body" | "secondary" | "sectionTitle",
  StyleSample
>;

type PlatformFontProof =
  | {
      available: true;
      fonts: Array<{ familyName: string; postScriptName: string; isCustomFont: boolean }>;
    }
  | { available: false; reason: string };

async function platformFontProof(
  page: Page,
  locator: Locator,
  probe: string,
): Promise<PlatformFontProof> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await locator.evaluate(
      (element, name) => element.setAttribute("data-qa-platform-font", name),
      probe,
    );
    const { root } = await session.send("DOM.getDocument");
    const { nodeId } = await session.send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: `[data-qa-platform-font="${probe}"]`,
    });
    if (!nodeId) throw new Error(`Platform-font probe ${probe} was not found`);
    const { fonts } = await session.send("CSS.getPlatformFontsForNode", { nodeId });
    return {
      available: true,
      fonts: fonts
        .map(({ familyName, postScriptName, isCustomFont }) => ({
          familyName,
          postScriptName,
          isCustomFont,
        }))
        .sort((a, b) =>
          `${a.familyName}:${a.postScriptName}`.localeCompare(
            `${b.familyName}:${b.postScriptName}`,
          ),
        ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/wasn.t found|not supported|Unknown method|Method not found/i.test(message))
      return { available: false, reason: message };
    throw error;
  } finally {
    await locator
      .evaluate((element) => element.removeAttribute("data-qa-platform-font"))
      .catch(() => undefined);
    await session.detach();
  }
}

function expectMatchingPlatformFonts(
  actual: PlatformFontProof,
  reference: PlatformFontProof,
  label: string,
) {
  if (actual.available && reference.available) {
    expect(actual.fonts.length, `${label} has a physical font`).toBeGreaterThan(0);
    expect(actual.fonts, `${label} physical font matches explicit font reference`).toEqual(
      reference.fonts,
    );
  }
}

async function prototypeWikiMetrics(page: Page) {
  const source = await readFile(PROTOTYPE_FILE, "utf8");
  // Compare original CSS in the same Chromium/font environment, without running widget scripts.
  const referencePage = await page.context().newPage();
  try {
    await referencePage.setViewportSize({ width: 1280, height: 900 });
    await referencePage.setContent(
      `<!doctype html><html><body>${source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")}</body></html>`,
    );
    await referencePage
      .locator('[data-variant="Evidence beside the plan"]')
      .evaluate((element) => element.removeAttribute("hidden"));
    const reference: WikiMetricReference = {
      pageTitle: await readStyleSample(
        referencePage.locator('[data-variant="Document library"] h1'),
      ),
      contentHeading: await readStyleSample(referencePage.locator(".wf-plan h2")),
      cardTitle: await readStyleSample(referencePage.locator(".wf-document-title").first()),
      body: await readStyleSample(referencePage.locator(".wf-reference-row > span").first()),
      secondary: await readStyleSample(referencePage.locator(".wf-heading .wf-muted").first()),
      sectionTitle: await readStyleSample(referencePage.locator(".wf-references h3").first()),
    };
    const golden = {
      pageTitle: {
        fontFamily: "Georgia, serif",
        fontWeight: "500",
        fontSize: "28px",
        lineHeight: "35px",
      },
      contentHeading: {
        fontFamily: "Georgia, serif",
        fontWeight: "500",
        fontSize: "22px",
        lineHeight: "28.6px",
      },
      cardTitle: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "500",
        fontSize: "18px",
        lineHeight: "27.9px",
      },
      body: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "400",
        fontSize: "14px",
        lineHeight: "21.7px",
      },
      secondary: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "400",
        fontSize: "12px",
        lineHeight: "18.6px",
      },
      sectionTitle: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "500",
        fontSize: "14px",
        lineHeight: "21px",
      },
    };
    expect(reference).toMatchObject(golden);
    const originalPlatformFonts = {
      hero: await platformFontProof(
        referencePage,
        referencePage.locator('[data-variant="Document library"] h1'),
        "prototype-hero",
      ),
      card: await platformFontProof(
        referencePage,
        referencePage.locator(".wf-document-title").first(),
        "prototype-card",
      ),
    };
    // The latest user request replaces only the prototype's serif heading family.
    // Preserve original evidence, then measure the explicit shared-App-UI reference.
    await referencePage.locator('[data-variant="Document library"] h1').evaluate((element) => {
      (element as HTMLElement).style.fontFamily = "system-ui, sans-serif";
    });
    const platformFonts = {
      hero: await platformFontProof(
        referencePage,
        referencePage.locator('[data-variant="Document library"] h1'),
        "ui-reference-hero",
      ),
      card: originalPlatformFonts.card,
    };
    const appUiReference = Object.fromEntries(
      Object.entries(reference).map(([key, sample]) => [
        key,
        { ...sample, fontFamily: "system-ui, sans-serif" },
      ]),
    ) as WikiMetricReference;
    return {
      path: PROTOTYPE_FILE,
      sha256: createHash("sha256").update(source).digest("hex"),
      originalReference: reference,
      originalPlatformFonts,
      fontPolicy:
        "Original prototype metrics; all Wiki headings explicitly use shared App UI instead of original Georgia.",
      reference: appUiReference,
      platformFonts,
    };
  } finally {
    await referencePage.close();
  }
}

async function appFontReference(page: Page, family: string, size: number, weight: string) {
  const referencePage = await page.context().newPage();
  try {
    await referencePage.setContent('<div id="font-reference">Color containment overview</div>');
    const locator = referencePage.locator("#font-reference");
    await locator.evaluate(
      (element, style) => {
        Object.assign((element as HTMLElement).style, style);
      },
      { fontFamily: family, fontSize: `${size}px`, fontWeight: weight },
    );
    return await platformFontProof(referencePage, locator, "explicit-app-font-reference");
  } finally {
    await referencePage.close();
  }
}

function expectScaledWikiMetrics(sample: StyleSample, reference: StyleSample, label: string) {
  expect(sample.fontFamily, `${label} App font`).toBe("Arial, sans-serif");
  expect(sample.fontWeight, `${label} weight`).toBe(reference.fontWeight);
  expect(parseFloat(sample.fontSize), `${label} base-size scale`).toBeCloseTo(
    (parseFloat(reference.fontSize) * 18) / 14,
    3,
  );
  expect(parseFloat(sample.lineHeight), `${label} line-height scale`).toBeCloseTo(
    (parseFloat(reference.lineHeight) * 18) / 14,
    3,
  );
}

function headingMetricReference(level: number, reference: WikiMetricReference) {
  if (level === 1) return reference.pageTitle;
  if (level === 2) return reference.contentHeading;
  return reference.sectionTitle;
}

async function auditDocumentHeadings(
  markdown: Locator,
  reference: WikiMetricReference,
  family: string,
  scaled = false,
) {
  const samples: Record<string, StyleSample> = {};
  for (const level of [1, 2, 3, 4, 5, 6]) {
    const heading = markdown.locator(`h${level}`).first();
    expect(await heading.getAttribute("data-pdisplay")).toBeNull();
    const sample = await readStyleSample(heading);
    const metrics = headingMetricReference(level, reference);
    if (scaled) expectScaledWikiMetrics(sample, metrics, `scaled h${level}`);
    else
      expectWikiMetrics(
        sample,
        { ...metrics, fontFamily: family },
        `document h${level} uses App UI and authored metrics`,
      );
    samples[`h${level}`] = sample;
  }
  return samples;
}

function expectWikiMetrics(sample: StyleSample, reference: StyleSample, label: string) {
  expect(
    {
      fontFamily: sample.fontFamily,
      fontWeight: sample.fontWeight,
      fontSize: sample.fontSize,
      lineHeight: sample.lineHeight,
    },
    label,
  ).toEqual({
    fontFamily: reference.fontFamily,
    fontWeight: reference.fontWeight,
    fontSize: reference.fontSize,
    lineHeight: reference.lineHeight,
  });
}

function channelSpread(value: string): number {
  const channels =
    value
      .match(/\d+(?:\.\d+)?/g)
      ?.slice(0, 3)
      .map(Number) ?? [];
  if (channels.length !== 3) throw new Error(`Expected computed RGB color, received ${value}`);
  return Math.max(...channels) - Math.min(...channels);
}

async function auditWiki(page: Page, theme: "light" | "dark"): Promise<WikiAudit> {
  const root = page.locator(".factory-wiki-bytemd-preview").filter({ visible: true }).first();
  const markdown = root.locator(".markdown-body");
  const chrome = {
    workspaceHeaderMenu: await readStyleSample(
      page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).first(),
    ),
    factoryWikiTab: await readStyleSample(
      page.getByTestId("factory-stage-wiki").filter({ visible: true }).first(),
    ),
    wikiNav: await readStyleSample(
      page.getByRole("tab", { name: /Ready, openwiki\/overview\.md/ }).first(),
    ),
    currentPage: await readStyleSample(
      page.getByText("PROJECT DOCUMENT", { exact: true }).filter({ visible: true }).first(),
    ),
    selectedTitle: await readStyleSample(
      page.getByRole("heading", { name: "Docs", exact: true }).filter({ visible: true }).first(),
    ),
    documentMode: await readStyleSample(
      page.getByRole("tab", { name: "Preview", exact: true }).first(),
    ),
  };
  const content = {
    heading: await readStyleSample(
      markdown.getByRole("heading", { name: "Color containment overview" }),
    ),
    subheading: await readStyleSample(
      markdown.getByRole("heading", { name: "Verification", exact: true }),
    ),
    link: await readStyleSample(markdown.getByRole("link", { name: "Design reference" })),
    code: await readStyleSample(markdown.locator("pre code").first()),
  };
  const runtime = await page.evaluate(
    ({ lemon, tangerine }) => {
      const visible = (element: HTMLElement): boolean => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          bounds.width > 0 &&
          bounds.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        );
      };
      const label = (element: HTMLElement): string =>
        element.getAttribute("aria-label")?.trim() ||
        element.innerText.replace(/\s+/g, " ").trim().slice(0, 80) ||
        element.getAttribute("data-testid") ||
        element.tagName.toLowerCase();
      const actions = [
        ...document.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"]'),
      ].filter(visible);
      const filledAccentActions = actions.flatMap((element) => {
        const backgroundColor = getComputedStyle(element).backgroundColor;
        return backgroundColor === lemon || backgroundColor === tangerine
          ? [{ label: label(element), backgroundColor }]
          : [];
      });
      const bytemd = document.querySelector<HTMLElement>(".factory-wiki-bytemd-preview");
      const bytemdColorOutsideContent = [...(bytemd?.querySelectorAll<HTMLElement>("*") ?? [])]
        .filter((element) => visible(element) && !element.closest(".markdown-body"))
        .flatMap((element) => {
          const style = getComputedStyle(element);
          const color = style.color;
          const backgroundColor = style.backgroundColor;
          return [color, backgroundColor].some((value) => value === lemon || value === tangerine)
            ? [{ label: label(element), color, backgroundColor }]
            : [];
        });
      const offscreenActions = actions.flatMap((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.left < -1 || bounds.right > window.innerWidth + 1 ? [label(element)] : [];
      });
      return {
        filledAccentActions,
        bytemdColorOutsideContent,
        overflow: {
          viewportWidth: window.innerWidth,
          documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
          offscreenActions,
        },
      };
    },
    { lemon: QUIET_FACTORY_LEMON_RGB, tangerine: QUIET_FACTORY_TANGERINE_RGB },
  );
  return {
    theme,
    viewport: page.viewportSize() ?? { width: 0, height: 0 },
    path: page.url(),
    chrome,
    content,
    editChrome: {},
    editStatus: null,
    colorBudget: await auditQuietFactoryColorBudget(page),
    editColorBudget: null,
    editBytemdColorOutsideContent: [],
    ...runtime,
  };
}

async function editBytemdColorOutsideContent(page: Page) {
  return page
    .locator(".factory-wiki-bytemd-edit")
    .filter({ visible: true })
    .first()
    .evaluate(
      (root, { lemon, tangerine }) =>
        [...root.querySelectorAll<HTMLElement>("*")].flatMap((element) => {
          if (element.closest(".markdown-body, .CodeMirror")) return [];
          const bounds = element.getBoundingClientRect();
          if (bounds.width <= 0 || bounds.height <= 0) return [];
          const style = getComputedStyle(element);
          if (
            ![style.color, style.backgroundColor].some(
              (color) => color === lemon || color === tangerine,
            )
          )
            return [];
          return [
            {
              label:
                element.getAttribute("aria-label") ??
                element.innerText.replace(/\s+/g, " ").trim().slice(0, 80),
              color: style.color,
              backgroundColor: style.backgroundColor,
            },
          ];
        }),
      { lemon: QUIET_FACTORY_LEMON_RGB, tangerine: QUIET_FACTORY_TANGERINE_RGB },
    );
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function auditLibraryEntry(
  page: Page,
  testInfo: TestInfo,
  cell: (typeof CELLS)[number],
  reference: WikiMetricReference,
  referenceFonts: { hero: PlatformFontProof; card: PlatformFontProof },
) {
  const library = page.getByTestId("factory-wiki-library");
  const heading = library.getByRole("heading", { name: "Wiki", exact: true });
  await expect(heading).toBeVisible();
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport();
  const gamePlan = page.getByTestId("factory-wiki-library-game-plan");
  await expect(gamePlan).toHaveAttribute("aria-label", "Open Game Plan, Not written yet");
  await expect(gamePlan).toContainText("PM · Not written yet");
  await expect(page.getByRole("button", { name: "Discuss with PM", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("factory-wiki-library-recipe")).toHaveAttribute(
    "aria-label",
    "Open Recipe, Recorded",
  );
  const context = page.getByTestId("factory-wiki-library-context");
  await expect(context).toContainText(
    "Tests, logs, or notes can help clarify the plan. Additional context is optional.",
  );
  await expect(context).not.toContainText("Approve this Factory run?");
  expect(await heading.evaluate((element) => getComputedStyle(element).fontFamily)).toBe(
    "system-ui, sans-serif",
  );
  const metrics = {
    hero: await readStyleSample(heading),
    subtitle: await readStyleSample(
      library.getByText("The plan, the solution, and the evidence behind them.", { exact: true }),
    ),
    cardTitle: await readStyleSample(gamePlan.getByText("Game Plan", { exact: true })),
    cardDescription: await readStyleSample(
      gamePlan.getByText("Problem, scope, evidence, and tests.", { exact: true }),
    ),
    cardMeta: await readStyleSample(gamePlan.getByText("PM · Not written yet", { exact: true })),
    contextTitle: await readStyleSample(
      context.getByText("Add context to the plan", { exact: true }),
    ),
    contextBody: await readStyleSample(
      context.getByText(
        "Tests, logs, or notes can help clarify the plan. Additional context is optional.",
        { exact: true },
      ),
    ),
    sectionTitle: await readStyleSample(
      library.getByRole("heading", { name: "Supporting documents", exact: true }),
    ),
    supportingBody: await readStyleSample(
      library
        .getByRole("button", { name: "Open Docs, Recorded", exact: true })
        .getByText("Docs", { exact: true }),
    ),
  };
  expectWikiMetrics(metrics.hero, reference.pageTitle, "library hero matches prototype");
  expectWikiMetrics(metrics.cardTitle, reference.cardTitle, "library card title matches prototype");
  for (const key of ["subtitle", "cardDescription", "cardMeta", "contextBody"] as const)
    expectWikiMetrics(metrics[key], reference.secondary, `library ${key} matches prototype`);
  for (const key of ["sectionTitle", "contextTitle"] as const)
    expectWikiMetrics(metrics[key], reference.sectionTitle, `library ${key} matches prototype`);
  expectWikiMetrics(
    metrics.supportingBody,
    reference.body,
    "library supporting row matches prototype",
  );
  const platformFonts = {
    hero: await platformFontProof(page, heading, "actual-library-hero"),
    card: await platformFontProof(
      page,
      gamePlan.getByText("Game Plan", { exact: true }),
      "actual-library-card",
    ),
  };
  expectMatchingPlatformFonts(platformFonts.hero, referenceFonts.hero, "Wiki hero");
  expectMatchingPlatformFonts(platformFonts.card, referenceFonts.card, "Wiki card title");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    cell.viewport.width + 1,
  );
  const screenshot = await capture(
    page,
    testInfo,
    `wiki-${cell.theme}-${cell.viewport.width}x${cell.viewport.height}-library.png`,
  );
  await gamePlan.click();
  await expect(
    page.getByText("This document has not been written yet. Recorded content will appear here.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "All documents", exact: true }).click();
  await expect(library).toBeVisible();
  return { screenshot, metrics, platformFonts };
}

async function revealDocumentChrome(locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const hit = await locator.evaluate((element) => {
    // Wrapped inline links have whitespace at the bounding-box center. Hit a painted fragment.
    const bounds = [...element.getClientRects()].find(
      (rect) =>
        rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight,
    );
    if (!bounds) return false;
    const x = Math.min(window.innerWidth - 1, Math.max(0, bounds.left + bounds.width / 2));
    const y = Math.min(window.innerHeight - 1, Math.max(0, bounds.top + bounds.height / 2));
    const atPoint = document.elementFromPoint(x, y);
    return (
      bounds.width > 0 &&
      bounds.height > 0 &&
      atPoint !== null &&
      (atPoint === element || element.contains(atPoint))
    );
  });
  expect(hit, "document content or toolbar must be visibly in the viewport").toBe(true);
}

async function openWiki(
  page: Page,
  workspaceId: string,
  selectWorkspace: boolean,
  beforeOpenDocument?: () => Promise<void>,
): Promise<void> {
  if (page.viewportSize()?.width === 390) {
    await openCompactBoundaryFactoryFloor({ page, serverId: getServerId(), workspaceId });
  } else if (selectWorkspace) {
    await gotoAppShell(page);
    const serverId = getServerId();
    await waitForWorkspaceInSidebar(page, { serverId, workspaceId });
    await switchWorkspaceViaSidebar({ page, serverId, workspaceId });
    await openFactoryFloor(page);
  } else {
    await expect(
      page.getByTestId("workspace-header-title").filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByTestId("factory-stage-wiki")).toBeVisible();
  }
  await page.getByTestId("factory-stage-wiki").click();
  await expect(page.getByTestId("factory-wiki-reading-room")).toBeVisible();
  await expect(page.getByTestId("factory-wiki-library")).toBeVisible();
  await beforeOpenDocument?.();
  await page.getByRole("button", { name: "Open Docs, Recorded", exact: true }).click();
  await page.getByRole("tab", { name: /Ready, openwiki\/overview\.md/ }).click();
  await expect(
    page.locator(".factory-wiki-bytemd-preview .markdown-body").filter({ visible: true }).first(),
  ).toContainText("Color containment overview");
}

test.describe("Software Factory Wiki color containment", () => {
  test.describe.configure({ timeout: 240_000 });

  for (const workflow of WORKFLOWS) {
    test(`${workflow.label} uses shared App fonts with neutral chrome and real Wiki persistence in four browser cells`, async ({
      page,
    }, testInfo) => {
      const pluginRoot = pairedFactoryPluginRoot();
      await stat(path.join(pluginRoot, "openkals-plugin.json"));
      const sourceBinding = await wikiSourceBinding(pluginRoot);
      const prototype = await prototypeWikiMetrics(page);
      const workspace = await seedWorkspace({ repoPrefix: "factory-wiki-color-" });
      const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const previousConfig = await client.getDaemonConfig();
      const evidence: Array<{ name: string; bytes: number; sha256: string }> = [];
      const audits: WikiAudit[] = [];
      const libraryAudits: Array<{
        cell: (typeof CELLS)[number];
        metrics: Record<string, StyleSample>;
        platformFonts: { hero: PlatformFontProof; card: PlatformFontProof };
      }> = [];
      const savedBodies: string[] = [];
      let customFontAudit: {
        heading: StyleSample;
        link: StyleSample;
        code: StyleSample;
        appLabel: StyleSample;
        libraryHeading: StyleSample;
        libraryBody: StyleSample;
        readerTitle: StyleSample;
      } | null = null;
      let customMonoAudit: { preview: StyleSample; editorFont: string } | null = null;
      const renderedFontAudits: Array<{
        label: string;
        actual: PlatformFontProof;
        reference: PlatformFontProof;
      }> = [];
      let scaledFontAudit: Record<string, StyleSample> | null = null;
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      try {
        await mkdir(path.join(workspace.repoPath, "docs"), { recursive: true });
        await mkdir(path.join(workspace.repoPath, "openwiki"), { recursive: true });
        await writeFile(
          path.join(workspace.repoPath, "docs/design.md"),
          "# Design reference\n\nThe project uses neutral application chrome and keeps document color inside content.\n",
        );
        await writeFile(
          path.join(workspace.repoPath, "openwiki/overview.md"),
          "# Color containment overview\n\nThe editable Wiki displays **real project content**. [Design reference](../docs/design.md) explains the surrounding chrome.\n\n```diff\n+ functional color belongs to the document\n- not to the navigation\n```\n\n## Verification\n\nSynthetic acceptance checks.\n" +
            ADDITIONAL_HEADINGS,
        );
        await execFileAsync("git", ["add", "docs/design.md", "openwiki/overview.md"], {
          cwd: workspace.repoPath,
        });
        await execFileAsync(
          "git",
          [
            "-c",
            "user.email=factory@test",
            "-c",
            "user.name=factory",
            "commit",
            "-m",
            "seed wiki color fixture",
          ],
          { cwd: workspace.repoPath },
        );
        await client.patchDaemonConfig({ pluginsEnabled: true });
        await client.installDirectoryPlugin(pluginRoot);
        const agentsBefore = (await workspace.client.fetchAgents({ scope: "active" })).entries
          .filter((entry) => entry.agent.workspaceId === workspace.workspaceId)
          .map((entry) => entry.agent.id);
        expect(agentsBefore).toEqual([]);
        const started = (await client.invokePluginRpc(PLUGIN_ID, "factory.start", {
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
          goal: "Review the existing project Wiki without changing source files.",
          packId: workflow.packId,
          defaultMakerProvider: "codex/gpt-5.4",
          providerPool: ["codex/gpt-5.4"],
        })) as {
          ok: boolean;
          message: string | null;
          snapshot: { status: string; pendingDecision: { id: string } | null } | null;
        };
        if (!started.ok || !started.snapshot)
          throw new Error(started.message ?? "factory.start returned no snapshot");
        expect(started.snapshot.status).toBe("forming");
        expect(started.snapshot.pendingDecision?.id).toBe("accept_plan");
        expect(
          (await workspace.client.fetchAgents({ scope: "active" })).entries.filter(
            (entry) => entry.agent.workspaceId === workspace.workspaceId,
          ),
        ).toEqual([]);

        const rejected = (await client.invokePluginRpc(PLUGIN_ID, "factory.wiki.write", {
          cwd: workspace.repoPath,
          path: "../outside.md",
          body: "Must not write outside Wiki roots.",
        })) as { ok: boolean; code: string | null };
        expect(rejected).toMatchObject({ ok: false, code: "wiki_path_rejected" });

        for (const [index, cell] of CELLS.entries()) {
          await page.setViewportSize(cell.viewport);
          await page.emulateMedia({ colorScheme: cell.theme });
          if (index === 0) await page.goto("/");
          await page.evaluate(
            ({ key, theme }) => {
              const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<
                string,
                unknown
              >;
              localStorage.setItem(key, JSON.stringify({ ...current, theme }));
            },
            { key: SETTINGS_KEY, theme: cell.theme },
          );
          await page.reload();
          await openWiki(page, workspace.workspaceId, index === 0, async () => {
            const libraryAudit = await auditLibraryEntry(
              page,
              testInfo,
              cell,
              prototype.reference,
              prototype.platformFonts,
            );
            evidence.push(libraryAudit.screenshot);
            libraryAudits.push({
              cell,
              metrics: libraryAudit.metrics,
              platformFonts: libraryAudit.platformFonts,
            });
          });
          const details = page.getByRole("button", { name: "Source and details", exact: true });
          await expect(details).toHaveAttribute("aria-expanded", "false");
          await details.scrollIntoViewIfNeeded();
          await details.focus();
          await page.keyboard.press("Enter");
          await expect(details).toHaveAttribute("aria-expanded", "true");
          await expect(page.getByText("openwiki/overview.md", { exact: true })).toBeVisible();
          await details.click();
          await details.evaluate((element) => (element as HTMLElement).blur());
          const audit = await auditWiki(page, cell.theme);
          expect(audit.content.heading.fontFamily).toBe("system-ui, sans-serif");
          expectWikiMetrics(
            audit.chrome.selectedTitle,
            prototype.reference.pageTitle,
            "selected reader title matches prototype",
          );
          expectWikiMetrics(
            audit.content.heading,
            prototype.reference.pageTitle,
            "document h1 matches prototype",
          );
          expectWikiMetrics(
            audit.content.subheading,
            prototype.reference.contentHeading,
            "document h2 matches prototype",
          );
          expectWikiMetrics(
            audit.content.link,
            prototype.reference.body,
            "document body matches prototype",
          );
          expect(audit.chrome.selectedTitle.fontFamily).toBe("system-ui, sans-serif");
          await expect(
            page
              .getByRole("heading", { name: "Docs", exact: true })
              .filter({ visible: true })
              .first(),
          ).not.toHaveAttribute("data-pdisplay", "true");
          expect(audit.content.link.fontFamily).toBe("system-ui, sans-serif");
          expect(audit.content.code.fontFamily).toMatch(/monospace/);
          const markdown = page
            .locator(".factory-wiki-bytemd-preview .markdown-body")
            .filter({ visible: true })
            .first();
          await auditDocumentHeadings(markdown, prototype.reference, "system-ui, sans-serif");
          const documentFont = await platformFontProof(
            page,
            markdown.locator("h1").first(),
            "actual-doc-heading",
          );
          expectMatchingPlatformFonts(documentFont, prototype.platformFonts.hero, "document h1");
          renderedFontAudits.push({
            label: `${cell.theme}-${cell.viewport.width}-document-h1`,
            actual: documentFont,
            reference: prototype.platformFonts.hero,
          });
          expect(
            (
              await readStyleSample(
                page
                  .getByRole("button", { name: "All documents", exact: true })
                  .getByText(/All documents/)
                  .filter({ visible: true })
                  .first(),
              )
            ).fontFamily,
          ).toBe("system-ui, sans-serif");
          await expect(markdown.locator("pre").first()).toHaveAttribute("data-pmono", "true");
          await expect(markdown.locator("pre code").first()).toHaveAttribute("data-pmono", "true");
          expect(audit.overflow.documentWidth).toBeLessThanOrEqual(
            audit.overflow.viewportWidth + 1,
          );
          expect(audit.filledAccentActions.length).toBeLessThanOrEqual(1);
          expect(audit.colorBudget.lemon).toEqual([]);
          expect(audit.colorBudget.tangerine).toEqual([]);
          expect(audit.bytemdColorOutsideContent).toEqual([]);
          for (const [name, sample] of Object.entries(audit.chrome)) {
            expect(sample.bounds.width, `${name} must be visible`).toBeGreaterThan(0);
            expect(sample.bounds.x, `${name} must not be clipped left`).toBeGreaterThanOrEqual(-1);
            expect(
              sample.bounds.x + sample.bounds.width,
              `${name} must fit viewport`,
            ).toBeLessThanOrEqual(cell.viewport.width + 1);
            expect(
              channelSpread(sample.effectiveBackgroundColor),
              `${name} chrome background must be neutral`,
            ).toBeLessThanOrEqual(24);
          }
          for (const [name, sample] of Object.entries(audit.content)) {
            expect(sample.bounds.width, `${name} content must be visible`).toBeGreaterThan(0);
          }
          audits.push(audit);
          const cellName = `wiki-${cell.theme}-${cell.viewport.width}x${cell.viewport.height}`;
          if (cell.viewport.width === 390) {
            evidence.push(await capture(page, testInfo, `${cellName}-preview-top.png`));
            const visiblePreview = page
              .locator(".factory-wiki-bytemd-preview")
              .filter({ visible: true })
              .first();
            for (const selector of ["h1", "a", "pre code"]) {
              await revealDocumentChrome(
                visiblePreview.locator(`.markdown-body ${selector}`).first(),
              );
            }
          }
          evidence.push(await capture(page, testInfo, `${cellName}-preview.png`));
          await page.getByRole("tab", { name: "Edit", exact: true }).click();
          await expect(
            page
              .locator(".factory-wiki-bytemd-edit .bytemd-toolbar")
              .filter({ visible: true })
              .first(),
          ).toBeVisible();
          await page
            .getByRole("tab", { name: "Edit", exact: true })
            .evaluate((element) => (element as HTMLElement).blur());
          const codeMirror = page
            .locator(".factory-wiki-bytemd-edit .CodeMirror")
            .filter({ visible: true })
            .first();
          await expect(codeMirror).toHaveAttribute("data-pmono", "true");
          expect(
            await codeMirror.evaluate((element) => getComputedStyle(element).fontFamily),
          ).toMatch(/monospace/);
          const status = page.locator(".factory-wiki-bytemd-edit .bytemd-status").first();
          await expect(status).toBeAttached();
          audit.editChrome = {
            toolbar: await readStyleSample(
              page
                .locator(".factory-wiki-bytemd-edit .bytemd-toolbar")
                .filter({ visible: true })
                .first(),
            ),
            activeMode: await readStyleSample(
              page.getByRole("tab", { name: "Edit", exact: true }).first(),
            ),
          };
          audit.editStatus = {
            visible: await status.isVisible(),
            style: await readStyleSample(status, false),
          };
          for (const [name, style] of Object.entries(audit.editChrome)) {
            expect(
              channelSpread(style.effectiveBackgroundColor),
              `${name} ByteMD chrome background must be neutral`,
            ).toBeLessThanOrEqual(24);
          }
          expect(
            channelSpread(audit.editStatus.style.effectiveBackgroundColor),
            "attached ByteMD status color must be neutral",
          ).toBeLessThanOrEqual(24);
          audit.editColorBudget = await auditQuietFactoryColorBudget(page);
          expect(audit.editColorBudget.lemon).toEqual([]);
          expect(audit.editColorBudget.tangerine).toEqual([]);
          audit.editBytemdColorOutsideContent = await editBytemdColorOutsideContent(page);
          expect(audit.editBytemdColorOutsideContent).toEqual([]);
          if (cell.viewport.width === 390) {
            const visibleEditor = page
              .locator(".factory-wiki-bytemd-edit")
              .filter({ visible: true })
              .first();
            await revealDocumentChrome(visibleEditor.locator(".bytemd-toolbar").first());
            evidence.push(await capture(page, testInfo, `${cellName}-edit-top.png`));
            await revealDocumentChrome(visibleEditor.locator(".CodeMirror-line").first());
          }
          evidence.push(await capture(page, testInfo, `${cellName}-edit.png`));
          const savedBody = `# Color containment overview\n\nSaved in ${cellName}.\n\nThe editable Wiki displays **real project content**. [Design reference](../docs/design.md).\n\n\`\`\`diff\n+ functional color belongs to the document\n- not to the navigation\n\`\`\`\n\n## Verification\n\nSynthetic acceptance checks.\n${ADDITIONAL_HEADINGS}`;
          await page
            .locator(".factory-wiki-bytemd-edit .CodeMirror")
            .filter({ visible: true })
            .first()
            .evaluate((element, body) => {
              const editor = element as HTMLElement & {
                CodeMirror: { setValue(value: string): void };
              };
              editor.CodeMirror.setValue(body);
            }, savedBody);
          await page.getByRole("tab", { name: "Preview", exact: true }).click();
          await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
          // Library navigation hides the reader without discarding its unsaved editor state.
          await page.getByRole("button", { name: "All documents", exact: true }).click();
          await expect(page.getByTestId("factory-wiki-library")).toBeVisible();
          await page.getByRole("button", { name: "Open Docs, Recorded", exact: true }).click();
          await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
          await expect(page.getByText(`Saved in ${cellName}.`, { exact: true })).toBeVisible();
          expect(
            await readFile(path.join(workspace.repoPath, "openwiki/overview.md"), "utf8"),
          ).not.toBe(savedBody);
          await page.getByRole("button", { name: "Save", exact: true }).click();
          await expect
            .poll(() => readFile(path.join(workspace.repoPath, "openwiki/overview.md"), "utf8"))
            .toBe(savedBody);
          await expect(page.getByText(`Saved in ${cellName}.`, { exact: true })).toBeVisible();
          savedBodies.push(savedBody);
          // Reload proves projection reads the file written by the real plugin subprocess.
          await page.reload();
          await openWiki(page, workspace.workspaceId, false);
          await expect(page.getByText(`Saved in ${cellName}.`, { exact: true })).toBeVisible();
          await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
        }
        for (const width of [1280, 390]) {
          const light = audits.find(
            (audit) => audit.theme === "light" && audit.viewport.width === width,
          );
          const dark = audits.find(
            (audit) => audit.theme === "dark" && audit.viewport.width === width,
          );
          if (!light || !dark) throw new Error(`Missing theme pair at ${width}px`);
          expect(light.chrome.currentPage.effectiveBackgroundColor).not.toBe(
            dark.chrome.currentPage.effectiveBackgroundColor,
          );
          expect(light.chrome.currentPage.color).not.toBe(dark.chrome.currentPage.color);
          expect(light.editChrome.toolbar.effectiveBackgroundColor).not.toBe(
            dark.editChrome.toolbar.effectiveBackgroundColor,
          );
        }
        // Only this disposable browser session changes appearance; production settings are untouched.
        const priorSessionSettings = await page.evaluate(
          (key) => localStorage.getItem(key),
          SETTINGS_KEY,
        );
        try {
          await page.setViewportSize({ width: 1280, height: 900 });
          await page.emulateMedia({ colorScheme: "light" });
          await page.evaluate((key) => {
            const current = JSON.parse(localStorage.getItem(key) ?? "{}");
            localStorage.setItem(
              key,
              JSON.stringify({ ...current, theme: "light", uiFontFamily: "Arial, sans-serif" }),
            );
          }, SETTINGS_KEY);
          await page.reload();
          await openWiki(page, workspace.workspaceId, false);
          await page.getByRole("button", { name: "All documents", exact: true }).click();
          const library = page.getByTestId("factory-wiki-library");
          const libraryTitle = library.getByRole("heading", { name: "Wiki", exact: true });
          await libraryTitle.scrollIntoViewIfNeeded();
          await expect(libraryTitle).toBeInViewport();
          const libraryHeading = await readStyleSample(libraryTitle);
          const libraryBody = await readStyleSample(
            library.getByText("The plan, the solution, and the evidence behind them.", {
              exact: true,
            }),
          );
          expect(libraryHeading.fontFamily).toBe("Arial, sans-serif");
          expect(libraryBody.fontFamily).toBe("Arial, sans-serif");
          evidence.push(await capture(page, testInfo, "wiki-custom-app-font-library.png"));
          await page.getByRole("button", { name: "Open Docs, Recorded", exact: true }).click();
          const markdown = page
            .locator(".factory-wiki-bytemd-preview .markdown-body")
            .filter({ visible: true })
            .first();
          customFontAudit = {
            heading: await readStyleSample(
              markdown.getByRole("heading", { name: "Color containment overview" }),
            ),
            link: await readStyleSample(markdown.getByRole("link", { name: "Design reference" })),
            code: await readStyleSample(markdown.locator("pre code").first()),
            appLabel: await readStyleSample(
              page.getByText("PROJECT DOCUMENT", { exact: true }).filter({ visible: true }).first(),
            ),
            libraryHeading,
            libraryBody,
            readerTitle: await readStyleSample(
              page
                .getByRole("heading", { name: "Docs", exact: true })
                .filter({ visible: true })
                .first(),
            ),
          };
          expect(customFontAudit.heading.fontFamily).toBe("Arial, sans-serif");
          expect(customFontAudit.readerTitle.fontFamily).toBe("Arial, sans-serif");
          expectWikiMetrics(
            customFontAudit.heading,
            { ...prototype.reference.pageTitle, fontFamily: "Arial, sans-serif" },
            "custom App font preserves document h1 metrics",
          );
          expectWikiMetrics(
            customFontAudit.readerTitle,
            { ...prototype.reference.pageTitle, fontFamily: "Arial, sans-serif" },
            "custom App font preserves selected title metrics",
          );
          expectWikiMetrics(
            customFontAudit.libraryHeading,
            { ...prototype.reference.pageTitle, fontFamily: "Arial, sans-serif" },
            "custom App font preserves library hero metrics",
          );
          expectWikiMetrics(
            customFontAudit.libraryBody,
            { ...prototype.reference.secondary, fontFamily: "Arial, sans-serif" },
            "custom App font preserves library secondary metrics",
          );
          expectWikiMetrics(
            customFontAudit.link,
            { ...prototype.reference.body, fontFamily: "Arial, sans-serif" },
            "custom App font preserves document body metrics",
          );
          expect(customFontAudit.link.fontFamily).toBe("Arial, sans-serif");
          expect(customFontAudit.appLabel.fontFamily).toBe("Arial, sans-serif");
          expect(customFontAudit.code.fontFamily).toBe(audits[0].content.code.fontFamily);
          await auditDocumentHeadings(markdown, prototype.reference, "Arial, sans-serif");
          const arialReference = await appFontReference(page, "Arial, sans-serif", 28, "500");
          const arialHeading = await platformFontProof(
            page,
            markdown.locator("h1").first(),
            "custom-app-doc-heading",
          );
          expectMatchingPlatformFonts(arialHeading, arialReference, "custom App Arial heading");
          renderedFontAudits.push({
            label: "custom-App-Arial-document-h1",
            actual: arialHeading,
            reference: arialReference,
          });
          expect(
            (
              await readStyleSample(
                page
                  .getByRole("button", { name: "All documents", exact: true })
                  .getByText(/All documents/)
                  .filter({ visible: true })
                  .first(),
              )
            ).fontFamily,
          ).toBe("Arial, sans-serif");
          await expect(markdown.locator("pre code").first()).toHaveAttribute("data-pmono", "true");
          expect(
            await readFile(path.join(workspace.repoPath, "openwiki/overview.md"), "utf8"),
          ).toBe(savedBodies.at(-1));
          await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
          evidence.push(await capture(page, testInfo, "wiki-custom-app-font-preview.png"));
          // Code font is an independent setting; App font alone above did not change it.
          await page.evaluate((key) => {
            const current = JSON.parse(localStorage.getItem(key) ?? "{}");
            localStorage.setItem(
              key,
              JSON.stringify({ ...current, monoFontFamily: '"Courier New", monospace' }),
            );
          }, SETTINGS_KEY);
          await page.reload();
          await openWiki(page, workspace.workspaceId, false);
          const code = page
            .locator(".factory-wiki-bytemd-preview .markdown-body pre code")
            .filter({ visible: true })
            .first();
          const preview = await readStyleSample(code);
          expect(preview.fontFamily).toBe('"Courier New", monospace');
          const courierReference = await appFontReference(
            page,
            '"Courier New", monospace',
            parseFloat(preview.fontSize),
            "400",
          );
          const courierFont = await platformFontProof(page, code, "custom-code-font");
          expectMatchingPlatformFonts(
            courierFont,
            courierReference,
            "independent Code Courier font",
          );
          renderedFontAudits.push({
            label: "custom-Code-Courier-preview",
            actual: courierFont,
            reference: courierReference,
          });
          await expect(code).toHaveAttribute("data-pmono", "true");
          await page.getByRole("tab", { name: "Edit", exact: true }).click();
          const editor = page
            .locator(".factory-wiki-bytemd-edit .CodeMirror")
            .filter({ visible: true })
            .first();
          await expect(editor).toHaveAttribute("data-pmono", "true");
          const editorFont = await editor.evaluate(
            (element) => getComputedStyle(element).fontFamily,
          );
          expect(editorFont).toBe('"Courier New", monospace');
          customMonoAudit = { preview, editorFont };
          expect(
            await readFile(path.join(workspace.repoPath, "openwiki/overview.md"), "utf8"),
          ).toBe(savedBodies.at(-1));
          // Changing App base size scales existing semantic metrics, not storage or Code family.
          await page.evaluate((key) => {
            const current = JSON.parse(localStorage.getItem(key) ?? "{}");
            localStorage.setItem(key, JSON.stringify({ ...current, uiBaseFontSize: 18 }));
          }, SETTINGS_KEY);
          await page.reload();
          await openWiki(page, workspace.workspaceId, false);
          await page.getByRole("button", { name: "All documents", exact: true }).click();
          const scaledLibrary = page.getByTestId("factory-wiki-library");
          const scaledHero = scaledLibrary.getByRole("heading", { name: "Wiki", exact: true });
          await scaledHero.scrollIntoViewIfNeeded();
          scaledFontAudit = {
            libraryHero: await readStyleSample(scaledHero),
            cardTitle: await readStyleSample(
              page
                .getByTestId("factory-wiki-library-game-plan")
                .getByText("Game Plan", { exact: true }),
            ),
            libraryBody: await readStyleSample(
              scaledLibrary.getByText("The plan, the solution, and the evidence behind them.", {
                exact: true,
              }),
            ),
          };
          expectScaledWikiMetrics(
            scaledFontAudit.libraryHero,
            prototype.reference.pageTitle,
            "scaled library hero",
          );
          expectScaledWikiMetrics(
            scaledFontAudit.cardTitle,
            prototype.reference.cardTitle,
            "scaled library card",
          );
          expectScaledWikiMetrics(
            scaledFontAudit.libraryBody,
            prototype.reference.secondary,
            "scaled library body",
          );
          evidence.push(await capture(page, testInfo, "wiki-App-Arial-base18-library.png"));
          await page.getByRole("button", { name: "Open Docs, Recorded", exact: true }).click();
          const scaledMarkdown = page
            .locator(".factory-wiki-bytemd-preview .markdown-body")
            .filter({ visible: true })
            .first();
          scaledFontAudit.readerTitle = await readStyleSample(
            page
              .getByRole("heading", { name: "Docs", exact: true })
              .filter({ visible: true })
              .first(),
          );
          expectScaledWikiMetrics(
            scaledFontAudit.readerTitle,
            prototype.reference.pageTitle,
            "scaled reader title",
          );
          Object.assign(
            scaledFontAudit,
            await auditDocumentHeadings(
              scaledMarkdown,
              prototype.reference,
              "Arial, sans-serif",
              true,
            ),
          );
          scaledFontAudit.documentBody = await readStyleSample(
            scaledMarkdown.getByRole("link", { name: "Design reference" }),
          );
          expectScaledWikiMetrics(
            scaledFontAudit.documentBody,
            prototype.reference.body,
            "scaled document body",
          );
          expect(
            (await readStyleSample(scaledMarkdown.locator("pre code").first())).fontFamily,
          ).toBe('"Courier New", monospace');
          expect(
            (
              await readStyleSample(
                page
                  .getByRole("button", { name: "All documents", exact: true })
                  .getByText(/All documents/)
                  .filter({ visible: true })
                  .first(),
              )
            ).fontFamily,
          ).toBe("Arial, sans-serif");
          expect(
            await readFile(path.join(workspace.repoPath, "openwiki/overview.md"), "utf8"),
          ).toBe(savedBodies.at(-1));
          await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
          evidence.push(await capture(page, testInfo, "wiki-App-Arial-base18-preview.png"));
        } finally {
          await page.evaluate(
            ({ key, previous }) => {
              if (previous === null) localStorage.removeItem(key);
              else localStorage.setItem(key, previous);
            },
            { key: SETTINGS_KEY, previous: priorSessionSettings },
          );
        }
        expect(
          (await workspace.client.fetchAgents({ scope: "active" })).entries.filter(
            (entry) => entry.agent.workspaceId === workspace.workspaceId,
          ),
        ).toEqual([]);
        expect(pageErrors).toEqual([]);
        const auditBytes = Buffer.from(
          JSON.stringify(
            {
              audits,
              libraryAudits,
              prototype,
              evidence,
              savedBodies,
              customFontAudit,
              customMonoAudit,
              renderedFontAudits,
              scaledFontAudit,
              pageErrors,
              providersExecuted: false,
              workflow,
              hostRpc: "real isolated daemon/plugin subprocess",
              sourceBinding,
              daemonPort: Number(process.env.E2E_DAEMON_PORT),
            },
            null,
            2,
          ),
        );
        await writeFile(testInfo.outputPath("wiki-color-audit.json"), auditBytes);
        await testInfo.attach("wiki-color-audit.json", {
          body: auditBytes,
          contentType: "application/json",
        });
        console.log(`[wiki-color] ${JSON.stringify({ evidence, audits: audits.length })}`);
      } catch (error) {
        const failure = {
          url: page.url(),
          bodyText: await page
            .locator("body")
            .innerText()
            .then((text) => text.slice(0, 6000))
            .catch(() => "unavailable"),
        };
        const bytes = Buffer.from(JSON.stringify(failure, null, 2));
        await writeFile(testInfo.outputPath("wiki-color-pre-cleanup-failure.json"), bytes);
        await testInfo.attach("wiki-color-pre-cleanup-failure.json", {
          body: bytes,
          contentType: "application/json",
        });
        await capture(page, testInfo, "wiki-color-pre-cleanup-failure.png").catch(() => undefined);
        throw error;
      } finally {
        await client.removePlugin(PLUGIN_ID).catch(() => undefined);
        await client
          .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
          .catch(() => undefined);
        await client.close().catch(() => undefined);
        await workspace.cleanup().catch(() => undefined);
      }
    });
  }
});
