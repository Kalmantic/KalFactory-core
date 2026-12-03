import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import {
  auditQuietFactoryColorBudget,
  type QuietFactoryColorBudgetAudit,
} from "../support/helpers/quiet-factory-color-budget";
import {
  FACTORY_PLUGIN_ID,
  archiveFactoryForCleanup,
  cleanupFactoryTestResources,
  ensureFactoryFloorPage,
  expectIndependentOpenCodeClaudePair,
  expectVerifiedOpenCodeDelivery,
  type FactorySnapshot,
  type FactorySettingsResult,
  factoryHostReceiptPathForEvidence,
  factoryReachedTerminal,
  launchCatalogSimpleApp,
  makerHostTurnRunning,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  readFactoryHostEvidenceSource,
  requireOk,
  resolveFactoryHostEvidenceSources,
  simpleAppTemplate,
  snapshotFactory,
  taskByRole,
  waitForFactorySnapshot,
  waitForVerifiedFactoryAfterQuotaWalk,
} from "../support/helpers/factory-local";

const SIMPLE_APP_STATION_TIMEOUT_MINUTES = 60;
const TERMINAL_TIMEOUT_MS = 130 * 60 * 1000;
const LIVE_TIMEOUT_MS = 240 * 60 * 1000;
const APP_SETTINGS_KEY = "@openkals:app-settings";
const APP_APPEARANCE_INIT_SENTINEL = "openkals-live-visual-matrix-appearance-v1";
const EXPECTED_PLUGIN_REVISION = "9c1fd255a6b0aee58343986af0dc8f64ae6848c9";
const EXPECTED_PRODUCT_BASE_REVISION = "96dcabd5676426d5677bba339942dd12e2edbb96";
const EXPECTED_MAKER_PROVIDER = "opencode/opencode-go/glm-5.3";
const EXPECTED_CHECKER_PROVIDER = "claude/claude-opus-5";
const SPEC_PATH = "packages/app/e2e/browser/software-factory-live-visual-matrix.local.spec.ts";
const WIDE_VIEWPORT = { width: 1280, height: 900 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const LEMON_RGB = "rgb(245, 197, 24)";
const TANGERINE_RGB = "rgb(255, 90, 31)";
const EXPECTED_CAPTURE_NAMES = [
  "floor-working-light-wide-normal",
  "floor-working-light-wide-grayscale",
  "floor-working-light-compact-normal",
  "floor-working-light-compact-grayscale",
  "floor-working-light-wide-high-text",
  "floor-working-light-compact-high-text",
  "floor-working-dark-wide-normal",
  "floor-working-dark-wide-grayscale",
  "floor-working-dark-compact-normal",
  "floor-working-dark-compact-grayscale",
  "floor-working-dark-wide-high-text",
  "floor-working-dark-compact-high-text",
  "floor-done-light-wide-normal",
  "floor-done-light-wide-grayscale",
  "floor-done-light-compact-normal",
  "floor-done-light-compact-grayscale",
  "verified-output-light-wide-normal",
  "verified-output-light-wide-grayscale",
  "verified-output-light-compact-normal",
  "verified-output-light-compact-grayscale",
  "verified-verification-light-wide-normal",
  "verified-verification-light-wide-grayscale",
  "verified-verification-light-compact-normal",
  "verified-verification-light-compact-grayscale",
  "floor-done-light-wide-high-text",
  "floor-done-light-compact-high-text",
  "verified-output-light-wide-high-text",
  "verified-output-light-compact-high-text",
  "verified-verification-light-wide-high-text",
  "verified-verification-light-compact-high-text",
  "floor-done-dark-wide-normal",
  "floor-done-dark-wide-grayscale",
  "floor-done-dark-compact-normal",
  "floor-done-dark-compact-grayscale",
  "verified-output-dark-wide-normal",
  "verified-output-dark-wide-grayscale",
  "verified-output-dark-compact-normal",
  "verified-output-dark-compact-grayscale",
  "verified-verification-dark-wide-normal",
  "verified-verification-dark-wide-grayscale",
  "verified-verification-dark-compact-normal",
  "verified-verification-dark-compact-grayscale",
  "floor-done-dark-wide-high-text",
  "floor-done-dark-compact-high-text",
  "verified-output-dark-wide-high-text",
  "verified-output-dark-compact-high-text",
  "verified-verification-dark-wide-high-text",
  "verified-verification-dark-compact-high-text",
] as const;

const TERMINAL_BACKGROUND_RGB = "rgb(17, 17, 17)";
const TERMINAL_SUCCESS_RGB = "rgb(119, 216, 138)";
const TERMINAL_WARNING_RGB = "rgb(255, 209, 102)";
const TERMINAL_DANGER_RGB = "rgb(255, 138, 128)";
const STATUS_ROLE_RGB = {
  light: {
    success: "rgb(62, 112, 74)",
    warning: "rgb(123, 93, 57)",
    danger: "rgb(157, 67, 59)",
  },
  dark: {
    success: "rgb(108, 177, 123)",
    warning: "rgb(192, 150, 100)",
    danger: "rgb(216, 132, 123)",
  },
} as const;
const STATUS_DOT_RGB = {
  light: {
    success: "rgb(41, 159, 81)",
    danger: "rgb(241, 46, 47)",
    warning: "rgb(179, 120, 36)",
    running: "rgb(36, 99, 102)",
  },
  dark: {
    success: "rgb(53, 194, 100)",
    danger: "rgb(247, 121, 109)",
    warning: "rgb(219, 147, 46)",
    running: "rgb(122, 226, 207)",
  },
} as const;
const FOREGROUND_MUTED_RGB = {
  light: "rgb(65, 68, 59)",
  dark: "rgb(210, 205, 189)",
} as const;
const SEMANTIC_STATUS_RGB = new Set([
  ...Object.values(STATUS_ROLE_RGB.light),
  ...Object.values(STATUS_ROLE_RGB.dark),
  ...Object.values(STATUS_DOT_RGB.light),
  ...Object.values(STATUS_DOT_RGB.dark),
  TERMINAL_SUCCESS_RGB,
  TERMINAL_WARNING_RGB,
  TERMINAL_DANGER_RGB,
]);
type AppearanceTheme = "light" | "dark";
type CaptureViewport = "wide" | "compact";
type CaptureMode = "normal" | "grayscale" | "high-text";
type TerminalStatus = "working" | "done";
type StatusFamily = "success" | "warning" | "danger";

interface AccentAction {
  label: string;
  fill: string;
}

interface LayoutEvidence {
  semanticOrder: string[];
  accentActions: AccentAction[];
  colorBudget: QuietFactoryColorBudgetAudit;
  overflow: {
    innerWidth: number;
    scrollWidth: number;
    offscreenActions: string[];
  };
  status: StatusAudit;
}

interface TerminalStatusAudit {
  testId: string;
  accessibleLabel: string | null;
  label: string;
  visible: boolean;
  badgeBackground: string;
  terminalBarBackground: string;
  cardBackground: string;
  shellBackground: string;
  ancestorBackgrounds: string[];
  textColor: string;
  dotColor: string;
  borderColor: string;
  borderWidth: number;
  dot: { width: number; height: number };
  textContrast: number;
  dotContrast: number;
  borderContrast: number;
}

interface OnSurfaceStatusAudit {
  label: string;
  family: StatusFamily;
  textColor: string;
  surfaceColor: string;
  textContrast: number;
  markColor: string | null;
  markContrast: number | null;
  ancestorBackgrounds: string[];
}

interface SidebarFactoryGroupHeadingAudit {
  groupTestId: string;
  label: string;
  textColor: string;
  surfaceColor: string;
  textContrast: number;
  ancestorBackgrounds: string[];
}

interface StatusAudit {
  terminal: TerminalStatusAudit[];
  onSurface: OnSurfaceStatusAudit[];
  sidebarFactoryGroupHeadings: SidebarFactoryGroupHeadingAudit[];
  workingPath: WorkingPathAudit | null;
}

interface WorkingPathAudit {
  reducedMotion: boolean;
  rootBackground: string;
  rootAncestorBackgrounds: string[];
  completeBackground: string;
  completeRailBackground: string;
  activeHaloBorder: string;
  activeBorder: string;
  activeCoreBackground: string;
  pendingBorder: string;
  queuedRailBackground: string;
}

interface ScreenshotEvidence {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  mode: {
    theme: AppearanceTheme;
    viewport: CaptureViewport;
    fontSize: 14 | 21;
    grayscale: boolean;
    reducedMotion: true;
    actualViewport: { width: number; height: number };
  };
  layout: LayoutEvidence;
}

interface SourceRevision {
  revision: string;
  status: string[];
  clean: boolean;
}

type EvidenceFactorySnapshot = FactorySnapshot & {
  runnable?: {
    ready?: boolean;
    crashed?: boolean;
    startCommand?: string[];
  } | null;
  runReport?: FactorySnapshot["runReport"] & {
    runSteps?: string[];
    deploySteps?: string[];
  };
};

interface HostEvidenceRetention {
  sourceReceiptPath: string | null;
  requiredPaths: string[];
  retainedPaths: string[];
  complete: boolean;
  errors: string[];
}

interface FactoryRunReference {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}

interface SnapshotLedger {
  remember: (snapshot: FactorySnapshot) => FactorySnapshot;
  latest: () => FactorySnapshot | null;
  terminal: () => FactorySnapshot | null;
  receipt: () => FactorySnapshot | null;
  receiptPath: () => string | null;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function readSourceRevision(root: string): SourceRevision {
  const status = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean);
  return {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    status,
    clean: status.length === 0,
  };
}

function changedFilesSince(root: string, baseRevision: string): string[] {
  return execFileSync("git", ["diff", "--name-only", `${baseRevision}..HEAD`], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter(Boolean);
}

function observeBrowserPage(observed: Page, evidence: Record<string, unknown>): void {
  observed.on("request", (request) => {
    if (/(:|\/)6767(?:\/|$)/.test(request.url())) evidence.defaultPortAccessed = true;
  });
  observed.on("websocket", (socket) => {
    if (/(:|\/)6767(?:\/|$)/.test(socket.url())) evidence.defaultPortAccessed = true;
  });
  observed.on("console", (message) => {
    (evidence.browserConsole as string[]).push(`${message.type()}: ${message.text()}`);
  });
  observed.on("pageerror", (error) => {
    (evidence.pageErrors as string[]).push(error.message);
  });
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
  input: {
    theme: AppearanceTheme;
    viewport: CaptureViewport;
    fontSize: 14 | 21;
    grayscale: boolean;
    terminalStatus?: TerminalStatus;
    requireOnSurfaceStatus?: boolean;
    requireSidebarFactoryGroupHeadings?: boolean;
  },
): Promise<ScreenshotEvidence> {
  const expectedViewport = input.viewport === "wide" ? WIDE_VIEWPORT : COMPACT_VIEWPORT;
  const observedMode = await page.evaluate((key) => {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    return {
      theme: value.theme,
      fontSize: value.uiBaseFontSize,
      actualViewport: { width: window.innerWidth, height: window.innerHeight },
      colorScheme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
  }, APP_SETTINGS_KEY);
  expect(observedMode).toEqual({
    theme: input.theme,
    fontSize: input.fontSize,
    actualViewport: expectedViewport,
    colorScheme: input.theme,
    reducedMotion: true,
  });
  const screenshot = testInfo.outputPath(`${name}.png`);
  const layout = await layoutEvidence(page);
  expectQuietFactoryLayout(layout);
  expectStatusAudit(
    layout.status,
    input.theme,
    input.terminalStatus,
    input.requireOnSurfaceStatus,
    input.requireSidebarFactoryGroupHeadings,
  );
  const previousRootFilter = await page.evaluate(() => document.documentElement.style.filter);
  let body: Buffer;
  try {
    if (input.grayscale) {
      await page.evaluate(() => {
        document.documentElement.style.filter = "grayscale(1)";
      });
    }
    body = await page.screenshot({ path: screenshot, fullPage: true });
  } finally {
    await page.evaluate((filter) => {
      document.documentElement.style.filter = filter;
    }, previousRootFilter);
  }
  await testInfo.attach(name, { body, contentType: "image/png" });
  return {
    name,
    path: screenshot,
    bytes: body.length,
    sha256: sha256(body),
    mode: {
      theme: input.theme,
      viewport: input.viewport,
      fontSize: input.fontSize,
      grayscale: input.grayscale,
      reducedMotion: true,
      actualViewport: observedMode.actualViewport,
    },
    layout,
  };
}

async function layoutEvidence(page: Page): Promise<LayoutEvidence> {
  const colorBudget = await auditQuietFactoryColorBudget(page);
  const semanticOrder = await page
    .locator(
      '[data-testid^="factory-stage-"], [data-testid^="factory-watch-job-"], [data-testid^="factory-term-status-"], [data-testid="factory-output-run"], [data-testid="factory-output-deploy"], [data-testid="factory-verification-findings"], [data-testid="factory-verification-pairs"]',
    )
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          style.display === "none" ||
          style.visibility === "hidden"
        ) {
          return [];
        }
        const testId = element.getAttribute("data-testid");
        return testId ? [testId] : [];
      }),
    );
  const accentActions = await page
    .locator('button, [role="button"], [role="menuitem"], [role="tab"], a[href]')
    .evaluateAll(
      (elements, actionFills) => {
        const fills = new Set(actionFills);
        const actions = elements.flatMap((element) => {
          if (!(element instanceof HTMLElement)) return [];
          const style = getComputedStyle(element);
          const bounds = element.getBoundingClientRect();
          if (
            bounds.width <= 0 ||
            bounds.height <= 0 ||
            style.display === "none" ||
            style.visibility === "hidden" ||
            !fills.has(style.backgroundColor)
          ) {
            return [];
          }
          return [
            {
              label:
                element.getAttribute("aria-label")?.trim() ||
                element.innerText.replace(/\s+/g, " ").trim() ||
                element.getAttribute("data-testid") ||
                element.tagName.toLowerCase(),
              fill: style.backgroundColor,
            },
          ];
        });
        return [
          ...new Map(actions.map((action) => [`${action.fill}:${action.label}`, action])).values(),
        ].sort((left, right) =>
          `${left.fill}:${left.label}`.localeCompare(`${right.fill}:${right.label}`),
        );
      },
      [LEMON_RGB, TANGERINE_RGB],
    );
  const overflow = await page.evaluate(() => {
    const offscreenActions = [
      ...document.querySelectorAll<HTMLElement>(
        'button, [role="button"], [role="menuitem"], [role="tab"], a[href]',
      ),
    ].flatMap((element) => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      if (
        bounds.width <= 0 ||
        bounds.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        (bounds.left >= -1 && bounds.right <= window.innerWidth + 1)
      ) {
        return [];
      }
      return [
        element.getAttribute("aria-label")?.trim() ||
          element.innerText.replace(/\s+/g, " ").trim() ||
          element.getAttribute("data-testid") ||
          element.tagName.toLowerCase(),
      ];
    });
    return {
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      offscreenActions,
    };
  });
  return {
    semanticOrder,
    accentActions,
    colorBudget,
    overflow,
    status: await statusAudit(page),
  };
}

async function statusAudit(page: Page): Promise<StatusAudit> {
  return page.evaluate(() => {
    const luminance = (color: string): number => {
      const channels =
        color
          .match(/\d+(?:\.\d+)?/g)
          ?.slice(0, 3)
          .map(Number) ?? [];
      const [red = 0, green = 0, blue = 0] = channels.map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return red * 0.2126 + green * 0.7152 + blue * 0.0722;
    };
    const contrast = (foreground: string, background: string): number => {
      const first = luminance(foreground);
      const second = luminance(background);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const visible = (element: HTMLElement): boolean => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return (
        bounds.width > 0 &&
        bounds.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden"
      );
    };
    const surfaceColor = (element: HTMLElement | null): string => {
      for (let current = element; current; current = current.parentElement) {
        const background = getComputedStyle(current).backgroundColor;
        if (background !== "transparent" && background !== "rgba(0, 0, 0, 0)") {
          return background;
        }
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const containerBackgrounds = (element: HTMLElement | null, limit: number): string[] => {
      const backgrounds: string[] = [];
      for (
        let current = element;
        current && backgrounds.length < limit;
        current = current.parentElement
      ) {
        const bounds = current.getBoundingClientRect();
        if (bounds.width <= 12 || bounds.height <= 12) continue;
        backgrounds.push(getComputedStyle(current).backgroundColor);
      }
      return backgrounds;
    };
    const terminal = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="factory-term-status-"]'),
    ]
      .filter(visible)
      .map((badge) => {
        const dot = badge.firstElementChild as HTMLElement | null;
        const text = badge.lastElementChild as HTMLElement | null;
        const bar = badge.parentElement as HTMLElement | null;
        const card = bar?.parentElement as HTMLElement | null;
        const shell = card?.parentElement as HTMLElement | null;
        const badgeStyle = getComputedStyle(badge);
        const dotStyle = dot ? getComputedStyle(dot) : null;
        const textStyle = text ? getComputedStyle(text) : null;
        const dotBounds = dot?.getBoundingClientRect();
        const badgeBackground = badgeStyle.backgroundColor;
        const textColor = textStyle?.color ?? "";
        const dotColor = dotStyle?.backgroundColor ?? "";
        const borderColor = badgeStyle.borderTopColor;
        return {
          testId: badge.dataset.testid ?? "",
          accessibleLabel: badge.getAttribute("aria-label"),
          label: text?.innerText.replace(/\s+/g, " ").trim() ?? "",
          visible: true,
          badgeBackground,
          terminalBarBackground: bar ? getComputedStyle(bar).backgroundColor : "",
          cardBackground: card ? getComputedStyle(card).backgroundColor : "",
          shellBackground: shell ? getComputedStyle(shell).backgroundColor : "",
          ancestorBackgrounds: containerBackgrounds(badge, 4),
          textColor,
          dotColor,
          borderColor,
          borderWidth: Number.parseFloat(badgeStyle.borderTopWidth),
          dot: { width: dotBounds?.width ?? 0, height: dotBounds?.height ?? 0 },
          textContrast: contrast(textColor, badgeBackground),
          dotContrast: contrast(dotColor, badgeBackground),
          borderContrast: contrast(borderColor, badgeBackground),
        };
      });
    const sidebarFactoryGroupHeadingNodes = new Set<HTMLElement>();
    const sidebarFactoryGroupHeadings = [
      ...document.querySelectorAll('[data-testid^="sidebar-factory-group-"]'),
    ].flatMap((group) => {
      if (!(group instanceof HTMLElement)) return [];
      const heading = group.firstElementChild;
      if (!(heading instanceof HTMLElement) || !visible(heading)) return [];
      sidebarFactoryGroupHeadingNodes.add(heading);
      const background = surfaceColor(heading.parentElement);
      const style = getComputedStyle(heading);
      return [
        {
          groupTestId: group.dataset.testid ?? "",
          label: heading.innerText.replace(/\s+/g, " ").trim(),
          textColor: style.color,
          surfaceColor: background,
          textContrast: contrast(style.color, background),
          ancestorBackgrounds: containerBackgrounds(heading.parentElement, 4),
        },
      ];
    });
    const statusFamily = (label: string): StatusFamily | null => {
      const direct = label.toLowerCase();
      // Output's bare "accepted" is a final Checker verdict; Watch progress can
      // still describe an accepted but not-yet-run station below.
      if (/^(working|running|done|completed|verified|succeeded|accepted)$/.test(direct))
        return "success";
      if (/^(queued|waiting|paused|needs permission)$/.test(direct)) return "warning";
      if (/^(failed|failure|error)$/.test(direct)) return "danger";

      // Watch presents its progress as a controlled sentence rather than a bare status label.
      // Only inspect the station phrase after that exact grammar, so arbitrary prose does not
      // become a semantic-status assertion.
      const progress = /^\d+ of \d+ stations done · (.+)$/i.exec(label)?.[1];
      if (!progress) return null;
      if (/\b(failed|failure|error)\b/i.test(progress)) return "danger";
      if (
        /\b(waiting|queued|accepted|paused|pausing|permission|awaiting|resume)\b/i.test(progress)
      ) {
        return "warning";
      }
      if (
        /\b(not verified|not running|no agent turn running|no active agent|agent closed|status unavailable|detached|stopped|archived|idle|unavailable|planned)\b/i.test(
          progress,
        )
      ) {
        return null;
      }
      if (
        /\b(working|running|starting|live|completed|complete|verified|succeeded|done)\b/i.test(
          progress,
        )
      ) {
        return "success";
      }
      return null;
    };
    const onSurface = [...document.querySelectorAll("*")]
      .filter((element): element is HTMLElement => element instanceof HTMLElement)
      .filter((element) => element.children.length === 0 && visible(element))
      .filter((element) => !element.closest('[data-testid^="factory-term-status-"]'))
      .filter((element) => !sidebarFactoryGroupHeadingNodes.has(element))
      .flatMap((element) => {
        const label = element.innerText.replace(/\s+/g, " ").trim();
        const family = statusFamily(label);
        if (!family) return [];
        const style = getComputedStyle(element);
        const previous = element.previousElementSibling as HTMLElement | null;
        const previousBounds = previous?.getBoundingClientRect();
        const mark =
          previous &&
          previousBounds &&
          previousBounds.width <= 12 &&
          previousBounds.height <= 12 &&
          visible(previous)
            ? getComputedStyle(previous).backgroundColor
            : null;
        const background = surfaceColor(element.parentElement);
        return [
          {
            label,
            family,
            textColor: style.color,
            surfaceColor: background,
            textContrast: contrast(style.color, background),
            markColor: mark,
            markContrast: mark ? contrast(mark, background) : null,
            ancestorBackgrounds: containerBackgrounds(element.parentElement, 4),
          },
        ];
      });
    const workingPathRoot = document.querySelector<HTMLElement>(
      '[data-testid="turn-working-path"]',
    );
    const workingPath =
      workingPathRoot && visible(workingPathRoot)
        ? (() => {
            const elementFor = (testId: string) =>
              workingPathRoot.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
            const background = (testId: string) => {
              const element = elementFor(testId);
              return element ? getComputedStyle(element).backgroundColor : "";
            };
            const border = (testId: string) => {
              const element = elementFor(testId);
              return element ? getComputedStyle(element).borderTopColor : "";
            };
            return {
              reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
              rootBackground: getComputedStyle(workingPathRoot).backgroundColor,
              rootAncestorBackgrounds: containerBackgrounds(workingPathRoot, 4),
              completeBackground: background("turn-working-path-complete"),
              completeRailBackground: background("turn-working-path-complete-rail"),
              activeHaloBorder: border("turn-working-path-active-halo"),
              activeBorder: border("turn-working-path-active"),
              activeCoreBackground: background("turn-working-path-active-core"),
              pendingBorder: border("turn-working-path-pending"),
              queuedRailBackground: background("turn-working-path-queued-rail"),
            };
          })()
        : null;
    return { terminal, onSurface, sidebarFactoryGroupHeadings, workingPath };
  });
}

function expectQuietFactoryLayout(evidence: LayoutEvidence): void {
  expect(evidence.overflow.scrollWidth).toBeLessThanOrEqual(evidence.overflow.innerWidth + 1);
  expect(evidence.overflow.offscreenActions).toEqual([]);
  expect(
    evidence.accentActions.filter((action) => action.fill === LEMON_RGB).length,
  ).toBeLessThanOrEqual(1);
  expect(
    evidence.accentActions.filter((action) => action.fill === TANGERINE_RGB).length,
  ).toBeLessThanOrEqual(1);
  expect(evidence.colorBudget.lemon.length).toBeLessThanOrEqual(1);
  expect(evidence.colorBudget.tangerine.length).toBeLessThanOrEqual(1);
}

function rgbChannels(value: string): string | null {
  const channels = value
    .match(/\d+(?:\.\d+)?/g)
    ?.slice(0, 3)
    .map(Number);
  if (!channels || channels.length !== 3) return null;
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`;
}

function expectedStatusMarkColors(
  theme: AppearanceTheme,
  label: string,
  family: StatusFamily,
): readonly string[] {
  const dot = /^(working|running)$/i.test(label)
    ? STATUS_DOT_RGB[theme].running
    : STATUS_DOT_RGB[theme][family];
  return [STATUS_ROLE_RGB[theme][family], dot];
}

function expectNeutralStatusContainers(backgrounds: readonly string[], subject: string): void {
  for (const background of backgrounds) {
    const normalized = rgbChannels(background);
    expect(
      normalized && SEMANTIC_STATUS_RGB.has(normalized),
      `${subject} container must stay neutral: ${background}`,
    ).toBe(false);
  }
}

function expectWorkingPathAudit(workingPath: WorkingPathAudit, theme: AppearanceTheme): void {
  expect(workingPath.reducedMotion).toBe(true);
  expect(workingPath.completeBackground).toBe(STATUS_ROLE_RGB[theme].success);
  expect(workingPath.completeRailBackground).toBe(STATUS_ROLE_RGB[theme].success);
  expect(workingPath.activeHaloBorder).toBe(STATUS_ROLE_RGB[theme].success);
  expect(workingPath.activeBorder).toBe(STATUS_ROLE_RGB[theme].success);
  expect(workingPath.activeCoreBackground).toBe(STATUS_ROLE_RGB[theme].success);
  expect(workingPath.pendingBorder).toBe(STATUS_ROLE_RGB[theme].warning);
  expect(workingPath.queuedRailBackground).toBe(STATUS_ROLE_RGB[theme].warning);
  expectNeutralStatusContainers(
    [workingPath.rootBackground, ...workingPath.rootAncestorBackgrounds],
    "working path",
  );
}

function expectStatusAudit(
  audit: StatusAudit,
  theme: AppearanceTheme,
  terminalStatus?: TerminalStatus,
  requireOnSurfaceStatus = false,
  requireSidebarFactoryGroupHeadings = false,
): void {
  if (requireOnSurfaceStatus) {
    expect(
      audit.onSurface.length,
      "live Floor must expose an on-surface semantic status",
    ).toBeGreaterThan(0);
  }
  if (requireSidebarFactoryGroupHeadings) {
    expect(
      audit.sidebarFactoryGroupHeadings.length,
      "live wide Factory sidebar must expose structural group headings",
    ).toBeGreaterThan(0);
  }
  for (const heading of audit.sidebarFactoryGroupHeadings) {
    expect(heading.textColor, `${heading.label} sidebar heading role`).toBe(
      FOREGROUND_MUTED_RGB[theme],
    );
    expect(
      heading.textContrast,
      `${heading.label} sidebar heading contrast`,
    ).toBeGreaterThanOrEqual(4.5);
    expectNeutralStatusContainers(heading.ancestorBackgrounds, `${heading.label} sidebar heading`);
  }
  for (const status of audit.onSurface) {
    const family = status.family;
    const expectedColor = STATUS_ROLE_RGB[theme][family];
    expect(status.textColor, `${status.label} text role`).toBe(expectedColor);
    expect(status.textContrast, `${status.label} text contrast`).toBeGreaterThanOrEqual(4.5);
    if (status.markContrast !== null) {
      expect(expectedStatusMarkColors(theme, status.label, family)).toContain(status.markColor);
      expect(status.markContrast, `${status.label} mark contrast`).toBeGreaterThanOrEqual(3);
    }
    expectNeutralStatusContainers(status.ancestorBackgrounds, `${status.label} status`);
  }
  if (audit.workingPath) expectWorkingPathAudit(audit.workingPath, theme);
  if (!terminalStatus) return;
  const status = audit.terminal.find(
    (candidate) => candidate.testId === `factory-term-status-${terminalStatus}`,
  );
  expect(status).toBeDefined();
  expect(status).toMatchObject({
    accessibleLabel: `Status ${terminalStatus}`,
    label: terminalStatus.toUpperCase(),
    visible: true,
    badgeBackground: TERMINAL_BACKGROUND_RGB,
    terminalBarBackground: TERMINAL_BACKGROUND_RGB,
    textColor: TERMINAL_SUCCESS_RGB,
    dotColor: TERMINAL_SUCCESS_RGB,
    borderColor: TERMINAL_SUCCESS_RGB,
    borderWidth: 1,
    dot: { width: 6, height: 6 },
  });
  expectNeutralStatusContainers(status?.ancestorBackgrounds ?? [], `${terminalStatus} terminal`);
  expect(status?.textContrast).toBeGreaterThanOrEqual(4.5);
  expect(status?.dotContrast).toBeGreaterThanOrEqual(3);
  expect(status?.borderContrast).toBeGreaterThanOrEqual(3);
}

function expectEquivalentLayouts(wide: LayoutEvidence, compact: LayoutEvidence): void {
  expectQuietFactoryLayout(wide);
  expectQuietFactoryLayout(compact);
  expect(compact.semanticOrder).toEqual(wide.semanticOrder);
  expect(compact.accentActions).toEqual(wide.accentActions);
}

function expectEquivalentScale(normal: LayoutEvidence, highText: LayoutEvidence): void {
  expectQuietFactoryLayout(normal);
  expectQuietFactoryLayout(highText);
  expect(highText.semanticOrder).toEqual(normal.semanticOrder);
  expect(highText.accentActions).toEqual(normal.accentActions);
}

async function initializeDefaultAppearance(page: Page): Promise<void> {
  await page.setViewportSize(WIDE_VIEWPORT);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.addInitScript(
    ({ key, sentinel }) => {
      if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
      if (localStorage.getItem(sentinel) === "seeded") return;
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(key, JSON.stringify({ ...current, theme: "light", uiBaseFontSize: 14 }));
      localStorage.setItem(sentinel, "seeded");
    },
    { key: APP_SETTINGS_KEY, sentinel: APP_APPEARANCE_INIT_SENTINEL },
  );
}

async function setAppearance(page: Page, theme: AppearanceTheme, fontSize: 14 | 21): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.evaluate(
    ({ key, theme: selectedTheme, size }) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
      localStorage.setItem(
        key,
        JSON.stringify({ ...current, theme: selectedTheme, uiBaseFontSize: size }),
      );
    },
    { key: APP_SETTINGS_KEY, theme, size: fontSize },
  );
  await page.reload();
  const appearance = await page.evaluate((key) => {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    return {
      theme: value.theme,
      uiBaseFontSize: value.uiBaseFontSize,
      colorScheme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
  }, APP_SETTINGS_KEY);
  expect(appearance).toEqual({
    theme,
    uiBaseFontSize: fontSize,
    colorScheme: theme,
    reducedMotion: true,
  });
}

type MatrixSurface = "floor-working" | "floor-done" | "verified-output" | "verified-verification";

type SurfacePresenter = (page: Page) => Promise<Page>;

function captureName(
  surface: MatrixSurface,
  theme: AppearanceTheme,
  viewport: CaptureViewport,
  mode: CaptureMode,
): string {
  return `${surface}-${theme}-${viewport}-${mode}`;
}

function terminalStatusForSurface(surface: MatrixSurface): TerminalStatus | undefined {
  if (surface === "floor-working") return "working";
  if (surface === "floor-done") return "done";
  return undefined;
}

async function captureSurfaceAppearance(input: {
  page: Page;
  testInfo: TestInfo;
  screenshots: ScreenshotEvidence[];
  surface: MatrixSurface;
  theme: AppearanceTheme;
  fontSize: 14 | 21;
  modes: readonly CaptureMode[];
  present: SurfacePresenter;
}): Promise<Page> {
  let activePage = input.page;
  for (const viewport of ["wide", "compact"] as const) {
    await activePage.setViewportSize(viewport === "wide" ? WIDE_VIEWPORT : COMPACT_VIEWPORT);
    activePage = await input.present(activePage);
    for (const mode of input.modes) {
      const screenshot = await capture(
        activePage,
        input.testInfo,
        captureName(input.surface, input.theme, viewport, mode),
        {
          theme: input.theme,
          viewport,
          fontSize: input.fontSize,
          grayscale: mode === "grayscale",
          terminalStatus: terminalStatusForSurface(input.surface),
          requireOnSurfaceStatus: input.surface === "floor-working",
          requireSidebarFactoryGroupHeadings:
            input.surface === "floor-working" && viewport === "wide",
        },
      );
      input.screenshots.push(screenshot);
    }
  }
  return activePage;
}

function expectCaptureMatrixLayouts(screenshots: readonly ScreenshotEvidence[]): void {
  for (const surface of [
    "floor-working",
    "floor-done",
    "verified-output",
    "verified-verification",
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      const cells = screenshots.filter((screenshot) =>
        screenshot.name.startsWith(`${surface}-${theme}-`),
      );
      for (const viewport of ["wide", "compact"] as const) {
        const normal = cells.find(
          (screenshot) =>
            screenshot.mode.viewport === viewport &&
            screenshot.mode.fontSize === 14 &&
            !screenshot.mode.grayscale,
        );
        const grayscale = cells.find(
          (screenshot) =>
            screenshot.mode.viewport === viewport &&
            screenshot.mode.fontSize === 14 &&
            screenshot.mode.grayscale,
        );
        const highText = cells.find(
          (screenshot) => screenshot.mode.viewport === viewport && screenshot.mode.fontSize === 21,
        );
        expect(normal, `${surface} ${theme} ${viewport} normal`).toBeDefined();
        expect(grayscale, `${surface} ${theme} ${viewport} grayscale`).toBeDefined();
        expect(highText, `${surface} ${theme} ${viewport} high text`).toBeDefined();
        expect(grayscale?.layout.semanticOrder).toEqual(normal?.layout.semanticOrder);
        expect(grayscale?.layout.accentActions).toEqual(normal?.layout.accentActions);
        expectEquivalentScale(normal!.layout, highText!.layout);
      }
      const wide = cells.find(
        (screenshot) =>
          screenshot.mode.viewport === "wide" &&
          screenshot.mode.fontSize === 14 &&
          !screenshot.mode.grayscale,
      );
      const compact = cells.find(
        (screenshot) =>
          screenshot.mode.viewport === "compact" &&
          screenshot.mode.fontSize === 14 &&
          !screenshot.mode.grayscale,
      );
      expectEquivalentLayouts(wide!.layout, compact!.layout);
    }
  }
}

function expectExactTaskProviderPair(snapshot: FactorySnapshot): void {
  const maker = taskByRole(snapshot, "implementation");
  const checker = taskByRole(snapshot, "checking");
  expect(maker?.provider).toBe(EXPECTED_MAKER_PROVIDER);
  expect(checker?.provider).toBe(EXPECTED_CHECKER_PROVIDER);
}

function expectExactWorkingProviderAssignment(snapshot: FactorySnapshot): void {
  expectExactTaskProviderPair(snapshot);
  const report = snapshot.runReport as
    | {
        chains?: Array<{
          assignedPair?: {
            makerProvider?: string;
            checkerProvider?: string;
            differentClasses?: boolean;
          };
        }>;
      }
    | undefined;
  expect(report?.chains?.length).toBeGreaterThan(0);
  for (const record of report?.chains ?? []) {
    expect(record.assignedPair).toEqual({
      makerProvider: EXPECTED_MAKER_PROVIDER,
      checkerProvider: EXPECTED_CHECKER_PROVIDER,
      differentClasses: true,
    });
  }
}

function expectApprovedResolvedProviderPair(
  snapshot: FactorySnapshot,
  approvedOpenCodeProviders: readonly string[],
): string {
  const resolvedMakerProvider = taskByRole(snapshot, "implementation")?.provider ?? "";
  expect(resolvedMakerProvider).toMatch(/^opencode\//);
  expect(approvedOpenCodeProviders).toContain(resolvedMakerProvider);
  expect(taskByRole(snapshot, "checking")?.provider).toBe(EXPECTED_CHECKER_PROVIDER);

  const chains = snapshot.runReport?.chains ?? [];
  expect(chains.length).toBeGreaterThan(0);
  for (const chain of chains) {
    expect(chain).toMatchObject({
      makerProvider: resolvedMakerProvider,
      checkerProvider: EXPECTED_CHECKER_PROVIDER,
      bindingEvidence: "resolved",
      independence: "independent",
      verdict: "accept",
      assignedPair: {
        makerProvider: EXPECTED_MAKER_PROVIDER,
        checkerProvider: EXPECTED_CHECKER_PROVIDER,
        differentClasses: true,
      },
    });
  }
  for (const caught of snapshot.runReport?.catches ?? []) {
    expect(caught).toMatchObject({
      makerProvider: resolvedMakerProvider,
      checkerProvider: EXPECTED_CHECKER_PROVIDER,
      bindingEvidence: "resolved",
    });
  }
  return resolvedMakerProvider;
}

function assertWorkingFacts(snapshot: FactorySnapshot, expectedMakerProvider: string): void {
  expect(snapshot.status).toBe("running");
  expect(taskByRole(snapshot, "implementation")).toMatchObject({
    status: "started",
    agentActivity: "running",
    provider: expectedMakerProvider,
  });
  expectExactWorkingProviderAssignment(snapshot);
}

function assertVerifiedFacts(
  snapshot: FactorySnapshot,
  approvedOpenCodeProviders: readonly string[],
): EvidenceFactorySnapshot {
  const evidence = snapshot as EvidenceFactorySnapshot;
  expectIndependentOpenCodeClaudePair(snapshot);
  const resolvedMakerProvider = expectApprovedResolvedProviderPair(
    snapshot,
    approvedOpenCodeProviders,
  );
  expect(taskByRole(snapshot, "implementation")).toMatchObject({
    status: "completed",
    agentActivity: expect.stringMatching(/^(idle|finished|closed)$/),
    provider: resolvedMakerProvider,
  });
  expect(taskByRole(snapshot, "checking")).toMatchObject({
    status: "completed",
    agentActivity: expect.stringMatching(/^(idle|finished|closed)$/),
    provider: EXPECTED_CHECKER_PROVIDER,
  });
  expect(evidence.runnable).toMatchObject({ ready: true, crashed: false });
  expect(evidence.runnable?.startCommand?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.runSteps?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.deploySteps?.length).toBeGreaterThan(0);
  expect(evidence.runReport?.runSteps?.join("\n")).not.toContain("Waiting for a crash-free prove");
  expect(evidence.runReport?.deploySteps?.join("\n")).not.toContain(
    "Waiting for a crash-free prove",
  );
  return evidence;
}

function stateEvidence(snapshot: FactorySnapshot): Record<string, unknown> {
  const evidence = snapshot as EvidenceFactorySnapshot;
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    activityRevision: snapshot.activityRevision,
    retryActivityRevision: snapshot.retryActivityRevision,
    status: snapshot.status,
    error: snapshot.error ?? null,
    deliveryLabel: snapshot.deliveryLabel,
    pendingDecision: snapshot.pendingDecision?.id ?? null,
    previewUrl: snapshot.previewUrl ?? null,
    tasks: snapshot.watch.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      status: task.status,
      agentActivity: task.agentActivity,
      agentId: task.agentId,
      provider: task.provider,
    })),
    runnable: evidence.runnable,
    runSteps: evidence.runReport?.runSteps,
    deploySteps: evidence.runReport?.deploySteps,
    chains: evidence.runReport?.chains,
    catches: evidence.runReport?.catches,
    visual: evidence.runReport?.visual,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createSnapshotLedger(): SnapshotLedger {
  let latestSnapshot: FactorySnapshot | null = null;
  let terminalSnapshot: FactorySnapshot | null = null;
  let receiptSnapshot: FactorySnapshot | null = null;
  let receiptSourcePath: string | null = null;
  return {
    remember: (snapshot) => {
      latestSnapshot = snapshot;
      if (factoryReachedTerminal(snapshot)) terminalSnapshot = snapshot;
      const sourcePath = factoryHostReceiptPathForEvidence(snapshot);
      if (sourcePath) {
        receiptSourcePath = sourcePath;
        receiptSnapshot = snapshot;
      }
      return snapshot;
    },
    latest: () => latestSnapshot,
    terminal: () => terminalSnapshot,
    receipt: () => receiptSnapshot,
    receiptPath: () => receiptSourcePath,
  };
}

async function retainHostEvidence(
  sourceReceiptPath: string | null,
  factoryId: string | null,
  testInfo: TestInfo,
): Promise<HostEvidenceRetention> {
  const retention: HostEvidenceRetention = {
    sourceReceiptPath,
    requiredPaths: [],
    retainedPaths: [],
    complete: false,
    errors: [],
  };
  if (!sourceReceiptPath) return retention;
  if (!factoryId) {
    retention.errors.push("Cannot retain Host evidence without a Factory ID.");
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim();
  if (!isolatedHome) {
    retention.errors.push("Cannot retain Host evidence without E2E_OPENKALS_HOME.");
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  let requiredSources: Awaited<
    ReturnType<typeof resolveFactoryHostEvidenceSources>
  >["requiredSources"] = [];
  try {
    const sources = await resolveFactoryHostEvidenceSources({
      openKalsHome: isolatedHome,
      receiptPath: sourceReceiptPath,
      expectedFactoryId: factoryId,
    });
    retention.requiredPaths = sources.requiredPaths;
    requiredSources = sources.requiredSources;
  } catch (error) {
    retention.errors.push(`Rejected Host evidence sources: ${errorMessage(error)}`);
    console.error(`[Factory evidence retention] ${retention.errors[0]}`);
    return retention;
  }

  const retainedDirectory = testInfo.outputPath("tc-121-tc-124-host-evidence");
  try {
    await mkdir(retainedDirectory, { recursive: true });
  } catch (error) {
    retention.errors.push(
      `Could not create retained Host evidence directory: ${errorMessage(error)}`,
    );
  }

  for (const source of requiredSources) {
    const name = path.basename(source.path);
    const retainedPath = path.join(retainedDirectory, name);
    try {
      const bytes = await readFactoryHostEvidenceSource(source);
      await writeFile(retainedPath, bytes);
      retention.retainedPaths.push(retainedPath);
    } catch (error) {
      retention.errors.push(`Could not copy ${source.path}: ${errorMessage(error)}`);
      continue;
    }
    try {
      await testInfo.attach(`Retained Host evidence: ${name}`, {
        path: retainedPath,
        contentType: name.endsWith(".png") ? "image/png" : "application/json",
      });
    } catch (error) {
      retention.errors.push(`Could not attach ${retainedPath}: ${errorMessage(error)}`);
    }
  }

  retention.complete =
    retention.errors.length === 0 &&
    retention.retainedPaths.length === retention.requiredPaths.length;
  for (const error of retention.errors) {
    console.error(`[Factory evidence retention] ${error}`);
  }
  return retention;
}

interface OccupyingSettings {
  ok: boolean;
  message: string | null;
  occupying: Array<{ factoryId: string; occupiesSlot?: boolean }>;
}

async function occupyingSlot(
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  factoryId: string,
): Promise<boolean | undefined> {
  const occupying = requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as OccupyingSettings,
    "factory.settings.get",
  );
  return occupying.occupying.find((row) => row.factoryId === factoryId)?.occupiesSlot;
}

interface LiveRunFinalizationInput {
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>> | null;
  workspace: Awaited<ReturnType<typeof seedWorkspace>> | null;
  factory: FactoryRunReference | null;
  factoryProjectId: string | null;
  previousPluginsEnabled: boolean | null;
  pluginInstallAttempted: boolean;
  ledger: SnapshotLedger;
  retainedHostEvidence: HostEvidenceRetention | null;
  evidence: Record<string, unknown>;
  cleanupErrors: string[];
  hostRoot: string;
  pluginRoot: string;
  hostBefore: SourceRevision;
  pluginBefore: SourceRevision;
  productBaseRevision: string;
  primaryError: unknown;
  testInfo: TestInfo;
}

async function closeLiveRunClient(
  client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>,
  input: { pluginInstallAttempted: boolean; previousPluginsEnabled: boolean | null },
): Promise<void> {
  const errors: string[] = [];
  if (input.pluginInstallAttempted) {
    await client
      .removePlugin(FACTORY_PLUGIN_ID)
      .catch((error) => errors.push(`plugin removal: ${errorMessage(error)}`));
  }
  if (input.previousPluginsEnabled !== null) {
    await client
      .patchDaemonConfig({ pluginsEnabled: input.previousPluginsEnabled })
      .catch((error) => errors.push(`config restoration: ${errorMessage(error)}`));
  }
  await client.close().catch((error) => errors.push(`client close: ${errorMessage(error)}`));
  if (errors.length > 0) throw new Error(errors.join("; "));
}

async function retainFinalRunEvidence(input: LiveRunFinalizationInput): Promise<void> {
  const { client, factory, ledger, retainedHostEvidence, evidence, testInfo } = input;
  let cleanupSnapshot: FactorySnapshot | null = null;
  if (client && factory) {
    try {
      cleanupSnapshot = ledger.remember(await snapshotFactory(client, factory));
    } catch (error) {
      const message = `Could not capture final Factory snapshot before cleanup: ${errorMessage(error)}`;
      evidence.finalSnapshotError = message;
      console.error(`[Factory evidence retention] ${message}`);
    }
  }
  const latestSnapshot = cleanupSnapshot ?? ledger.latest() ?? ledger.terminal();
  const receiptSnapshot = ledger.receipt();
  evidence.latest = latestSnapshot ? stateEvidence(latestSnapshot) : null;
  evidence.hostEvidenceSnapshot = receiptSnapshot ? stateEvidence(receiptSnapshot) : null;
  evidence.hostEvidenceRetention =
    retainedHostEvidence ??
    (await retainHostEvidence(ledger.receiptPath(), factory?.factoryId ?? null, testInfo).catch(
      (error) => {
        const message = `Unexpected Host evidence retention failure: ${errorMessage(error)}`;
        console.error(`[Factory evidence retention] ${message}`);
        return {
          sourceReceiptPath: ledger.receiptPath(),
          requiredPaths: [],
          retainedPaths: [],
          complete: false,
          errors: [message],
        } satisfies HostEvidenceRetention;
      },
    ));
  const isolatedHome = process.env.E2E_OPENKALS_HOME?.trim();
  if (isolatedHome) {
    evidence.isolatedHome = isolatedHome;
    evidence.daemonLogSourcePath = path.join(isolatedHome, "daemon.log");
  }
}

async function cleanupLiveRunResources(input: LiveRunFinalizationInput): Promise<void> {
  const {
    client,
    workspace,
    factory,
    factoryProjectId,
    previousPluginsEnabled,
    pluginInstallAttempted,
    cleanupErrors,
  } = input;
  if (client && workspace && factory) {
    await cleanupFactoryTestResources({
      factory,
      archive: async () => archiveFactoryForCleanup(client, factory),
      removeProject: async () => {
        const resolvedProjectId =
          factoryProjectId ??
          (await client.fetchWorkspaces()).entries.find((entry) => entry.id === factory.workspaceId)
            ?.projectId;
        if (!resolvedProjectId) throw new Error("Factory project ID was not retained");
        await client.removeProject(resolvedProjectId);
        const listed = await client.fetchWorkspaces();
        expect(listed.entries.some((entry) => entry.projectId === resolvedProjectId)).toBe(false);
      },
      removeWorkspace: async () => workspace.cleanup(),
      closeClient: async () =>
        closeLiveRunClient(client, { pluginInstallAttempted, previousPluginsEnabled }),
    }).catch((error) => cleanupErrors.push(errorMessage(error)));
    return;
  }
  if (factory) cleanupErrors.push("Factory resources were incomplete before cleanup");
  if (client) {
    await closeLiveRunClient(client, { pluginInstallAttempted, previousPluginsEnabled }).catch(
      (error) => cleanupErrors.push(errorMessage(error)),
    );
  }
  if (workspace) {
    await workspace
      .cleanup()
      .catch((error) => cleanupErrors.push(`workspace cleanup: ${errorMessage(error)}`));
  }
}

function recordFinalSourceState(input: LiveRunFinalizationInput): void {
  const {
    evidence,
    cleanupErrors,
    hostRoot,
    pluginRoot,
    hostBefore,
    pluginBefore,
    productBaseRevision,
  } = input;
  const sourceAfter = {
    host: readSourceRevision(hostRoot),
    plugin: readSourceRevision(pluginRoot),
    productBaseRevision,
    productDelta: changedFilesSince(hostRoot, productBaseRevision),
  };
  evidence.sourceAfter = sourceAfter;
  if (
    JSON.stringify(sourceAfter.host) !== JSON.stringify(hostBefore) ||
    !sourceAfter.host.clean ||
    sourceAfter.host.status.length > 0
  ) {
    cleanupErrors.push("host source changed during the live visual run");
  }
  if (
    JSON.stringify(sourceAfter.plugin) !== JSON.stringify(pluginBefore) ||
    !sourceAfter.plugin.clean ||
    sourceAfter.plugin.status.length > 0
  ) {
    cleanupErrors.push("plugin source changed during the live visual run");
  }
  if (JSON.stringify(sourceAfter.productDelta) !== JSON.stringify([SPEC_PATH])) {
    cleanupErrors.push("product delta changed during the live visual run");
  }
  if (evidence.defaultPortAccessed !== false) {
    cleanupErrors.push("default port 6767 was accessed during the live visual run");
  }
}

async function finalizeLiveVisualRun(input: LiveRunFinalizationInput): Promise<void> {
  await retainFinalRunEvidence(input);
  await cleanupLiveRunResources(input);
  recordFinalSourceState(input);
  const completedInTest =
    input.primaryError === undefined &&
    input.evidence.capturesCompleted === true &&
    input.cleanupErrors.length === 0;
  input.evidence.completedInTest = completedInTest;
  input.evidence.finalization = {
    capturesCompleted: input.evidence.capturesCompleted === true,
    primaryRunSucceeded: input.primaryError === undefined,
    cleanupErrors: input.cleanupErrors,
  };
  input.evidence.cleanup = { errors: input.cleanupErrors };

  const statePath = input.testInfo.outputPath("live-visual-matrix-provisional-run.json");
  await writeFile(statePath, `${JSON.stringify(input.evidence, null, 2)}\n`);
  await input.testInfo.attach("Batch 0 live visual matrix provisional run", {
    path: statePath,
    contentType: "application/json",
  });
}

test.describe("Software Factory Batch 0 live visual matrix", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("captures the complete reduced-motion Factory status matrix", async ({
    context,
    page,
  }, testInfo) => {
    const hostRoot = path.resolve(__dirname, "../../../..");
    const evidence: Record<string, unknown> = {
      schemaVersion: 1,
      capturesCompleted: false,
      completedInTest: false,
      requirements: ["BR-04", "BR-05", "BR-06", "BR-08", "TC-117", "TC-118", "TC-121", "TC-124"],
      screenshots: [] as ScreenshotEvidence[],
      defaultPortAccessed: false,
      browserConsole: [] as string[],
      pageErrors: [] as string[],
    };
    const pluginRoot = pairedFactoryPluginRoot();
    const expectedHostRevision = process.env.E2E_EXPECTED_HOST_REVISION?.trim() ?? "";
    const expectedSpecSha256 = process.env.E2E_EXPECTED_SPEC_SHA256?.trim() ?? "";
    const daemonPort = getE2EDaemonPort();
    expect(daemonPort).not.toBe("6767");
    expect(expectedHostRevision).toMatch(/^[a-f0-9]{40}$/);
    expect(expectedSpecSha256).toMatch(/^[a-f0-9]{64}$/);
    const hostBefore = readSourceRevision(hostRoot);
    const pluginBefore = readSourceRevision(pluginRoot);
    expect(hostBefore).toEqual({ revision: expectedHostRevision, status: [], clean: true });
    expect(pluginBefore).toEqual({ revision: EXPECTED_PLUGIN_REVISION, status: [], clean: true });
    const productDelta = changedFilesSince(hostRoot, EXPECTED_PRODUCT_BASE_REVISION);
    expect(productDelta).toEqual([SPEC_PATH]);
    const specBytes = await readFile(path.join(hostRoot, SPEC_PATH));
    expect(sha256(specBytes)).toBe(expectedSpecSha256);
    expect(process.env.E2E_FACTORY_MAKER_PROVIDER).toBe(EXPECTED_MAKER_PROVIDER);
    evidence.sourceBefore = {
      host: hostBefore,
      plugin: pluginBefore,
      productBaseRevision: EXPECTED_PRODUCT_BASE_REVISION,
      harnessRevision: hostBefore.revision,
      productDelta,
      specSha256: expectedSpecSha256,
    };
    evidence.daemonPort = daemonPort;

    context.pages().forEach((observed) => observeBrowserPage(observed, evidence));
    context.on("page", (observed) => observeBrowserPage(observed, evidence));
    await initializeDefaultAppearance(page);
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    let workspace: Awaited<ReturnType<typeof seedWorkspace>> | null = null;
    let client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>> | null = null;
    let previousPluginsEnabled: boolean | null = null;
    let pluginInstallAttempted = false;
    let factoryProjectId: string | null = null;
    let factory: FactoryRunReference | null = null;
    let retainedHostEvidence: HostEvidenceRetention | null = null;
    let primaryError: unknown;
    const cleanupErrors: string[] = [];
    const snapshots = createSnapshotLedger();

    try {
      workspace = await seedWorkspace({ repoPrefix: "factory-batch0-live-matrix-" });
      client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const previousConfig = await client.getDaemonConfig();
      previousPluginsEnabled = previousConfig.config.pluginsEnabled ?? false;
      await client.patchDaemonConfig({
        pluginsEnabled: true,
      });
      pluginInstallAttempted = true;
      await client.installDirectoryPlugin(pluginRoot);
      const pinned = await pinOpenCodeClaudeSlots(client, { skipMakerIncludes: ["deepseek"] });
      expect(pinned).toEqual({
        opencode: EXPECTED_MAKER_PROVIDER,
        claude: EXPECTED_CHECKER_PROVIDER,
      });
      evidence.providerPin = pinned;
      const settings = requireOk(
        (await client.invokePluginRpc(
          FACTORY_PLUGIN_ID,
          "factory.settings.get",
          {},
        )) as FactorySettingsResult,
        "factory.settings.get",
      );
      const liveBindings = settings.liveProviders as Array<{
        provider: string;
        independenceClass: string;
      }>;
      const makerIndependenceClass = liveBindings.find(
        ({ provider }) => provider === EXPECTED_MAKER_PROVIDER,
      )?.independenceClass;
      expect(makerIndependenceClass).toBe("opencode-agent");
      const approvedOpenCodeProviders = [
        ...new Set(
          liveBindings
            .filter(
              ({ provider, independenceClass }) =>
                provider.startsWith("opencode/") && independenceClass === makerIndependenceClass,
            )
            .map(({ provider }) => provider),
        ),
      ].sort();
      expect(approvedOpenCodeProviders).toContain(EXPECTED_MAKER_PROVIDER);
      evidence.makerIndependenceClass = makerIndependenceClass;
      evidence.approvedOpenCodeProviders = approvedOpenCodeProviders;
      const selectedTemplate = await simpleAppTemplate(client);
      expect(selectedTemplate).toMatchObject({
        limits: { stationTimeoutMinutes: SIMPLE_APP_STATION_TIMEOUT_MINUTES },
      });
      evidence.stationTimeoutMinutes = SIMPLE_APP_STATION_TIMEOUT_MINUTES;
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `batch0-live-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "batch0-live-visual-matrix",
      });
      factory = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;

      const making = snapshots.remember(
        await waitForFactorySnapshot(
          client,
          factory,
          makerHostTurnRunning,
          20 * 60 * 1000,
          "OpenCode Maker host turn did not start",
          page,
        ),
      );
      assertWorkingFacts(making, EXPECTED_MAKER_PROVIDER);
      expect(await occupyingSlot(client, launched.factoryId)).toBe(true);

      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      await expect(page.getByTestId("factory-term-status-working")).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByText("WORKING", { exact: true })).toBeVisible();
      const pendingAssignedPair = page.getByText(
        "OpenCode → Claude · different families assigned · verification pending",
        { exact: true },
      );
      await expect(pendingAssignedPair).toHaveCount(2);
      await expect(pendingAssignedPair.first()).toBeVisible();
      const matrixClient = client;
      const matrixFactory = factory;
      const allScreenshots = evidence.screenshots as ScreenshotEvidence[];
      const workingGroups: Array<Record<string, unknown>> = [];
      const presentWorking: SurfacePresenter = async (activePage) => {
        const floor = await ensureFactoryFloorPage(activePage, context, launched.workspaceId);
        await floor.getByTestId("factory-stage-floor").click();
        await expect(floor.getByTestId("factory-term-status-working")).toBeVisible({
          timeout: 60_000,
        });
        await expect(floor.getByText("WORKING", { exact: true })).toBeVisible();
        return floor;
      };
      let floorPage = page;
      for (const appearance of [
        { theme: "light", fontSize: 14, modes: ["normal", "grayscale"] },
        { theme: "light", fontSize: 21, modes: ["high-text"] },
        { theme: "dark", fontSize: 14, modes: ["normal", "grayscale"] },
        { theme: "dark", fontSize: 21, modes: ["high-text"] },
      ] as const) {
        if (!(appearance.theme === "light" && appearance.fontSize === 14)) {
          await setAppearance(floorPage, appearance.theme, appearance.fontSize);
        }
        const before = snapshots.remember(await snapshotFactory(matrixClient, matrixFactory));
        assertWorkingFacts(before, EXPECTED_MAKER_PROVIDER);
        floorPage = await captureSurfaceAppearance({
          page: floorPage,
          testInfo,
          screenshots: allScreenshots,
          surface: "floor-working",
          theme: appearance.theme,
          fontSize: appearance.fontSize,
          modes: appearance.modes,
          present: presentWorking,
        });
        const after = snapshots.remember(await snapshotFactory(matrixClient, matrixFactory));
        assertWorkingFacts(after, EXPECTED_MAKER_PROVIDER);
        workingGroups.push({
          theme: appearance.theme,
          fontSize: appearance.fontSize,
          before: stateEvidence(before),
          after: stateEvidence(after),
        });
      }
      evidence.working = { groups: workingGroups };

      floorPage = await ensureFactoryFloorPage(floorPage, context, launched.workspaceId);
      const finished = snapshots.remember(
        await waitForVerifiedFactoryAfterQuotaWalk(
          matrixClient,
          matrixFactory,
          TERMINAL_TIMEOUT_MS,
          "Factory did not reach Verified with an approved OpenCode/Claude pair",
          floorPage,
          {
            maxAcceptedProviderRetries: 0,
            observeRetryableTerminal: (snapshot) => {
              snapshots.remember(snapshot);
            },
          },
        ),
      );
      evidence.terminal = stateEvidence(finished);
      await expectVerifiedOpenCodeDelivery(finished, launched.cwd);
      const verifiedFacts = assertVerifiedFacts(finished, approvedOpenCodeProviders);
      expect(await occupyingSlot(client, launched.factoryId)).not.toBe(true);
      floorPage = await ensureFactoryFloorPage(floorPage, context, launched.workspaceId);
      await expect(floorPage.getByTestId("factory-term-status-working")).toHaveCount(0);
      await expect(floorPage.getByText("WORKING", { exact: true })).toHaveCount(0);
      const presentDone: SurfacePresenter = async (activePage) => {
        const floor = await ensureFactoryFloorPage(activePage, context, launched.workspaceId);
        const floorTab = floor.getByTestId("factory-stage-floor");
        await floorTab.click();
        const doneBadges = floor.getByTestId("factory-term-status-done").filter({ visible: true });
        await expect.poll(() => doneBadges.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
        await expect(floor.getByText("DONE", { exact: true }).first()).toBeVisible();
        await expect(floor.getByText("The app is verified.", { exact: true })).toHaveCount(0);
        return floor;
      };
      const presentOutput: SurfacePresenter = async (activePage) => {
        const floor = await ensureFactoryFloorPage(activePage, context, launched.workspaceId);
        await floor.getByTestId("factory-stage-output").click();
        await expect(floor.getByText("The app is verified.", { exact: true })).toBeVisible({
          timeout: 30_000,
        });
        await expect(
          floor.getByRole("button", { name: /^(Open in browser|Start locally|Start this app)$/ }),
        ).toBeEnabled();
        await expect(floor.getByTestId("factory-output-run")).toBeVisible();
        await expect(floor.getByTestId("factory-output-run")).not.toContainText(
          "Waiting for a crash-free prove",
        );
        await expect(floor.getByTestId("factory-output-deploy")).toBeVisible();
        await expect(floor.getByTestId("factory-output-deploy")).not.toContainText(
          "Waiting for a crash-free prove",
        );
        const acceptedReview = floor.getByText(/^Maker wrote\. Checker accepted\./);
        await expect(acceptedReview).toHaveCount(1);
        await expect(acceptedReview).toBeVisible();
        await expect(floor.getByText(/Checker accepted\. Checker accepted\./)).toHaveCount(0);
        await expect(
          floor.getByText(
            "Factory is checking which station is ready next. Select this station to review it.",
            { exact: true },
          ),
        ).toHaveCount(0);
        return floor;
      };
      const presentVerification: SurfacePresenter = async (activePage) => {
        const floor = await ensureFactoryFloorPage(activePage, context, launched.workspaceId);
        await floor.getByTestId("factory-stage-verification").click();
        const findings = floor.getByTestId("factory-verification-findings");
        const pairs = floor.getByTestId("factory-verification-pairs");
        await expect(floor.getByText("Named findings")).toBeVisible({ timeout: 30_000 });
        await expect(findings).toBeVisible();
        await expect(findings.getByText("OpenCode → Claude · independent")).toBeVisible();
        await expect(pairs).toBeVisible();
        await expect(pairs.getByText(/OpenCode/).first()).toBeVisible();
        await expect(pairs.getByText(/Claude/).first()).toBeVisible();
        await expect(
          floor.getByText(
            "Factory is checking which station is ready next. Select this station to review it.",
            { exact: true },
          ),
        ).toHaveCount(0);
        return floor;
      };
      for (const appearance of [
        { theme: "light", fontSize: 14, modes: ["normal", "grayscale"] },
        { theme: "light", fontSize: 21, modes: ["high-text"] },
        { theme: "dark", fontSize: 14, modes: ["normal", "grayscale"] },
        { theme: "dark", fontSize: 21, modes: ["high-text"] },
      ] as const) {
        await setAppearance(floorPage, appearance.theme, appearance.fontSize);
        // A verified run restores to Output after its async preflight/snapshot RPCs. Wait for
        // that settled surface before selecting Floor; a click during restore is not a
        // completed-state capture.
        await expect(floorPage.getByText("The app is verified.", { exact: true })).toBeVisible({
          timeout: 30_000,
        });
        for (const [surface, present] of [
          ["floor-done", presentDone],
          ["verified-output", presentOutput],
          ["verified-verification", presentVerification],
        ] as const) {
          floorPage = await captureSurfaceAppearance({
            page: floorPage,
            testInfo,
            screenshots: allScreenshots,
            surface,
            theme: appearance.theme,
            fontSize: appearance.fontSize,
            modes: appearance.modes,
            present,
          });
        }
      }
      expectCaptureMatrixLayouts(allScreenshots);
      evidence.verified = { rpc: stateEvidence(verifiedFacts) };

      const stillVerified = snapshots.remember(await snapshotFactory(client, factory));
      await expectVerifiedOpenCodeDelivery(stillVerified, launched.cwd);
      assertVerifiedFacts(stillVerified, approvedOpenCodeProviders);
      retainedHostEvidence = await retainHostEvidence(
        snapshots.receiptPath(),
        launched.factoryId,
        testInfo,
      );
      expect(retainedHostEvidence.complete).toBe(true);
      expect(retainedHostEvidence.errors).toEqual([]);
      expect(retainedHostEvidence.requiredPaths.map((value) => path.basename(value))).toEqual(
        expect.arrayContaining(["request.v1.json", "receipt.v1.json"]),
      );
      expect(retainedHostEvidence.requiredPaths.length).toBeGreaterThanOrEqual(4);
      expect(retainedHostEvidence.requiredPaths.length).toBeLessThanOrEqual(8);
      expect(retainedHostEvidence.retainedPaths).toHaveLength(
        retainedHostEvidence.requiredPaths.length,
      );
      await Promise.all(
        retainedHostEvidence.retainedPaths.map((retainedPath) => access(retainedPath)),
      );
      evidence.hostEvidenceFiles = await Promise.all(
        retainedHostEvidence.retainedPaths.map(async (retainedPath) => {
          const bytes = await readFile(retainedPath);
          return {
            path: retainedPath,
            bytes: bytes.length,
            sha256: sha256(bytes),
          };
        }),
      );
      expect(
        (evidence.screenshots as ScreenshotEvidence[]).map((screenshot) => screenshot.name),
      ).toEqual(EXPECTED_CAPTURE_NAMES);
      expect(evidence.pageErrors).toEqual([]);
      evidence.capturesCompleted = true;
    } catch (error) {
      primaryError = error;
      evidence.failure = errorMessage(error);
      const failurePage = !page.isClosed()
        ? page
        : context.pages().find((candidate) => !candidate.isClosed());
      if (failurePage) {
        try {
          const failurePath = testInfo.outputPath("live-visual-precleanup-failure.png");
          await failurePage.screenshot({ path: failurePath, fullPage: true });
          await testInfo.attach("Live visual failure before cleanup", {
            path: failurePath,
            contentType: "image/png",
          });
          evidence.preCleanupFailureScreenshot = failurePath;
        } catch (captureError) {
          evidence.preCleanupFailureCaptureError = errorMessage(captureError);
        }
      }
    } finally {
      await finalizeLiveVisualRun({
        client,
        workspace,
        factory,
        factoryProjectId,
        previousPluginsEnabled,
        pluginInstallAttempted,
        ledger: snapshots,
        retainedHostEvidence,
        evidence,
        cleanupErrors,
        hostRoot,
        pluginRoot,
        hostBefore,
        pluginBefore,
        productBaseRevision: EXPECTED_PRODUCT_BASE_REVISION,
        primaryError,
        testInfo,
      });
    }
    if (primaryError !== undefined) throw primaryError;
    expect(cleanupErrors).toEqual([]);
  });
});
