import type { CapturedPage, ObservedPage } from "../clone/model.js";
import { classifyBlock } from "./desktop.js";
import { launchPublicChrome, chromeProfile, type PublicBrowser } from "./browser.js";
import { allowedByRobots, loadRobots, type RobotsRules } from "./robots.js";
import { writeRunFile } from "./store.js";
import type { UnknownItem } from "./types.js";
import { materializeVisual, type VisualPage } from "./visual.js";

const MAX_PAGES = 6;
const MAX_DEPTH = 2;
const DELAY_MS = 1000;
const LOGIN_PATH = /\/(login|signin|sign-in|signup|sign-up|account|auth|oauth|password)(\/|$)/i;

export interface CrawlResult {
  pages: CapturedPage[];
  visuals: VisualPage[];
  unknowns: UnknownItem[];
  browser: PublicBrowser;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

function blockedPath(url: string): boolean {
  return LOGIN_PATH.test(new URL(url).pathname);
}

function crawlPath(url: string): string {
  return new URL(url).pathname.replace(/\/+$/, "") || "/";
}

/** Stay on the requested path and its children. The site root may crawl the whole site. */
export function inRequestedPath(url: string, startUrl: string): boolean {
  try {
    const prefix = crawlPath(startUrl);
    const pathName = crawlPath(url);
    if (prefix === "/") return true;
    return pathName === prefix || pathName.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

function remember(runId: string, page: ObservedPage, index: number): CapturedPage {
  const name = `out-${index}`;
  const screenshot = page.screenshot
    ? writeRunFile(runId, `original/${name}.png`, page.screenshot)
    : null;
  return {
    name,
    url: page.url,
    title: page.title,
    headings: page.headings,
    buttons: page.buttons,
    loggedIn: false,
    screenshot,
  };
}

function defaultUnknowns(): UnknownItem[] {
  return [
    {
      name: "Pages behind login",
      reason: "The factory never signs in, so private pages stay unseen.",
    },
    { name: "Backend logic", reason: "Public pages do not show server code." },
    { name: "Integrations", reason: "Third-party services are not visible from the public pages." },
    { name: "Data", reason: "Stored records are not on the public pages." },
  ];
}

function enqueueLinks(
  queue: { url: string; depth: number }[],
  links: string[],
  origin: string,
  startUrl: string,
  seen: Set<string>,
  pageCount: number,
  depth: number,
): void {
  if (depth >= MAX_DEPTH) return;
  for (const link of links) {
    if (pageCount + queue.length >= MAX_PAGES) break;
    const normalized = link.split("#")[0] ?? link;
    if (!sameOrigin(normalized, origin) || seen.has(normalized)) continue;
    if (!inRequestedPath(normalized, startUrl)) continue;
    queue.push({ url: normalized, depth: depth + 1 });
  }
}

async function captureOne(
  browser: PublicBrowser,
  runId: string,
  url: string,
  index: number,
  unknowns: UnknownItem[],
): Promise<CapturedPage | null> {
  const opened = await browser.open(url);
  const block = classifyBlock(opened);
  if (block) return null;
  if (opened.hasPassword || opened.loggedIn || opened.humanReason) {
    unknowns.push({
      name: opened.title || url,
      reason: "This page asked for a sign-in or a human check, so it was not captured.",
    });
    return null;
  }
  for (const iframe of await browser.iframes()) {
    unknowns.push({
      name: "Embedded content",
      reason: `The page embeds ${iframe}, which the factory could not fully read.`,
    });
  }
  return remember(runId, opened, index);
}

async function captureVisual(
  browser: PublicBrowser,
  runId: string,
  page: CapturedPage,
): Promise<VisualPage> {
  return materializeVisual(runId, page.name, await browser.visual(), page.url);
}

function skipReason(url: string, origin: string, rules: RobotsRules): string | null {
  if (!sameOrigin(url, origin)) return "offsite";
  if (blockedPath(url)) return "login";
  if (!allowedByRobots(url, rules)) return "robots";
  return null;
}

/** Public pages only. Never logs in, never submits, respects robots.txt. */
export async function crawlPublicSite(
  runId: string,
  startUrl: string,
  profileRoot: string,
  onPage: (pages: CapturedPage[], visuals: VisualPage[]) => void,
): Promise<CrawlResult> {
  const start = new URL(startUrl);
  let origin = start.origin;
  const rules = await loadRobots(start.origin);
  const unknowns = defaultUnknowns();
  if (!allowedByRobots(startUrl, rules)) {
    throw new Error("robots.txt asks crawlers to leave this page alone.");
  }
  const browser = await launchPublicChrome(chromeProfile(profileRoot));
  const pages: CapturedPage[] = [];
  const visuals: VisualPage[] = [];
  const seen = new Set<string>();
  const queue: { url: string; depth: number }[] = [{ url: startUrl, depth: 0 }];

  try {
    while (queue.length > 0 && pages.length < MAX_PAGES) {
      const next = queue.shift();
      if (!next) break;
      const normalized = next.url.split("#")[0] ?? next.url;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      if (!inRequestedPath(normalized, startUrl)) continue;
      const skip = skipReason(normalized, origin, rules);
      if (skip === "login") {
        unknowns.push({
          name: "A sign-in page",
          reason: `${normalized} looks like a login page, so it was skipped.`,
        });
      }
      if (skip) continue;
      if (pages.length > 0) await sleep(DELAY_MS);
      const captured = await captureOne(browser, runId, normalized, pages.length, unknowns);
      if (!captured) {
        if (pages.length === 0) throw new Error("The site did not open. Try another URL.");
        continue;
      }
      pages.push(captured);
      visuals.push(await captureVisual(browser, runId, captured));
      origin = new URL(captured.url).origin;
      onPage(pages, visuals);
      enqueueLinks(queue, await browser.links(), origin, startUrl, seen, pages.length, next.depth);
    }
    return { pages, visuals, unknowns, browser };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
