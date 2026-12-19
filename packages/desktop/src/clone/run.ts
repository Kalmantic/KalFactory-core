import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { classifyBlock } from "./block.js";
import { chooseDesignChange } from "./design.js";
import { paintDesignAfter } from "./design-shot.js";
import { humanReasonFrom, looksLoggedIn } from "./human.js";
import type { CapturedPage, CloneRun, ObservedPage, SiteBrowser } from "./model.js";
import {
  buildProject,
  createIdentity,
  readIdentity,
  repairProject,
  setupProject,
  writeIdentity,
} from "./project.js";
import type { CloneServer } from "./serve.js";
import { readCloneRun, writeCloneRun } from "./store.js";
import { teamFor } from "./team.js";
import { verifyClone } from "./verify.js";

const browsers = new Map<string, SiteBrowser>();
const shots = new Map<string, Buffer>();

export interface CloneRuntime {
  root: string;
  headless: boolean;
  launch: (sessionId: string, headless: boolean) => Promise<SiteBrowser>;
  launchChrome: (sessionId: string) => Promise<SiteBrowser | null>;
  serve: (projectPath: string) => Promise<CloneServer>;
  fileBug: (title: string, description: string) => Promise<string | null>;
}

function blank(id: string, url: string, projectPath: string): CloneRun {
  return {
    id,
    url,
    stage: "setup",
    status: "running",
    checkpoint: null,
    pause: null,
    pages: [],
    design: null,
    team: [],
    projectPath,
    attempt: 0,
    repair: null,
    report: null,
    bugUrl: null,
    compares: [],
    error: null,
  };
}

function saveShot(root: string, id: string, name: string, bytes: Buffer): string {
  const dir = path.join(root, id, "original");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  writeFileSync(file, bytes);
  shots.set(file, bytes);
  return file;
}

function remember(
  root: string,
  id: string,
  page: ObservedPage,
  loggedIn: boolean,
  index: number,
): CapturedPage {
  const name = `${loggedIn ? "in" : "out"}-${index}`;
  const screenshot = page.screenshot ? saveShot(root, id, name, page.screenshot) : null;
  return {
    name,
    url: page.url,
    title: page.title,
    headings: page.headings,
    buttons: page.buttons,
    loggedIn,
    screenshot,
  };
}

async function browserFor(run: CloneRun, runtime: CloneRuntime): Promise<SiteBrowser> {
  const existing = browsers.get(run.id);
  if (existing) return existing;
  const created = await runtime.launch(run.id, runtime.headless);
  browsers.set(run.id, created);
  return created;
}

async function closeBrowser(id: string): Promise<void> {
  const browser = browsers.get(id);
  browsers.delete(id);
  if (browser) await browser.close();
}

function pause(
  runtime: CloneRuntime,
  run: CloneRun,
  checkpoint: CloneRun["checkpoint"],
  message: string,
): CloneRun {
  run.status = "paused";
  run.checkpoint = checkpoint;
  run.pause = message;
  writeCloneRun(runtime.root, run);
  return run;
}

function propose(runtime: CloneRuntime, run: CloneRun): CloneRun {
  const design = chooseDesignChange(run.pages);
  const before = run.pages[0]?.screenshot ?? null;
  // Each pick gets its own After picture. The captured page stays the Before.
  design.options = design.options.map((option) => ({
    ...option,
    after: paintDesignAfter(runtime.root, run.id, before, option.id, option.detail),
  }));
  run.design = design;
  run.team = teamFor(run.url, run.pages, design);
  run.stage = "design";
  return pause(runtime, run, "design", "Pick one change, edit it, or write your own.");
}

async function collect(
  runtime: CloneRuntime,
  run: CloneRun,
  browser: SiteBrowser,
  page: ObservedPage,
  loggedIn: boolean,
): Promise<void> {
  run.stage = "capture";
  writeCloneRun(runtime.root, run);
  const linked = await browser.captureLinked(page);
  const seen = [page, ...linked];
  const start = run.pages.length;
  // Write each page as it lands so the working screen can show the thumbnails.
  for (const [index, item] of seen.entries()) {
    run.pages.push(remember(runtime.root, run.id, item, loggedIn, start + index));
    writeCloneRun(runtime.root, run);
  }
}

function requireRun(runtime: CloneRuntime): CloneRun {
  const run = readCloneRun(runtime.root);
  if (!run) throw new Error("No clone is running.");
  return run;
}

function blockHit(page: ObservedPage) {
  return classifyBlock({
    title: page.title,
    text: page.text,
    url: page.url,
    status: page.status,
    headings: page.headings,
  });
}

const SIGN_IN = "Finish sign-in in the KalFactory R Edition browser, then continue.";

/** An empty page is a failed open, not a check the person can finish. */
function failEmpty(
  runtime: CloneRuntime,
  run: CloneRun,
  kind: string | null,
  haveSite: boolean,
): CloneRun | null {
  if (kind !== "empty" || haveSite) return null;
  run.status = "failed";
  run.error = "The site did not open. Try another URL.";
  run.pause = run.error;
  writeCloneRun(runtime.root, run);
  return run;
}

/** A block is not saved. A captcha after a real page stays a sign-in pause. */
async function ingest(
  runtime: CloneRuntime,
  run: CloneRun,
  browser: SiteBrowser,
  opened: ObservedPage,
): Promise<CloneRun> {
  const hit = blockHit(opened);
  const blocked = hit?.message ?? null;
  const haveSite = run.pages.length > 0;
  const failedOpen = failEmpty(runtime, run, hit?.kind ?? null, haveSite);
  if (failedOpen) return failedOpen;
  if (blocked && (!haveSite || !blocked.startsWith("This is a captcha"))) {
    run.stage = "setup";
    return pause(runtime, run, "blocked", blocked);
  }
  if (!haveSite) await collect(runtime, run, browser, opened, false);
  if (opened.loggedIn || looksLoggedIn(opened.text, opened.hasPassword)) {
    await collect(runtime, run, browser, opened, true);
    return propose(runtime, run);
  }
  if (opened.humanReason || blocked) {
    return pause(runtime, run, "login", opened.humanReason ?? blocked ?? SIGN_IN);
  }
  // A public page with no password does not need a sign-in step.
  if (!opened.hasPassword) return propose(runtime, run);
  return finishSignup(runtime, run, browser);
}

async function finishSignup(
  runtime: CloneRuntime,
  run: CloneRun,
  browser: SiteBrowser,
): Promise<CloneRun> {
  const identity = readIdentity(run.projectPath) ?? createIdentity();
  writeIdentity(run.projectPath, identity);
  const signed = await browser.trySignup(identity);
  const signedBlock = blockHit(signed)?.message ?? null;
  if (signedBlock && !signedBlock.startsWith("This is a captcha")) {
    return pause(runtime, run, "blocked", signedBlock);
  }
  const reason = signed.humanReason ?? humanReasonFrom(signed.text) ?? signedBlock;
  if (reason || !looksLoggedIn(signed.text, signed.hasPassword)) {
    return pause(runtime, run, "login", reason ?? SIGN_IN);
  }
  await collect(runtime, run, browser, signed, true);
  return propose(runtime, run);
}

export async function startCloneRun(url: string, runtime: CloneRuntime): Promise<CloneRun> {
  const id = randomBytes(4).toString("hex");
  const projectPath = path.join(runtime.root, id, "project");
  const run = blank(id, url, projectPath);
  writeCloneRun(runtime.root, run);
  setupProject(projectPath, url);
  writeIdentity(projectPath, createIdentity());
  run.stage = "login";
  writeCloneRun(runtime.root, run);
  const browser = await browserFor(run, runtime);
  return ingest(runtime, run, browser, await browser.open(url));
}

async function resumeLogin(runtime: CloneRuntime, run: CloneRun): Promise<CloneRun> {
  const browser = await browserFor(run, runtime);
  return ingest(runtime, run, browser, await browser.open(run.url));
}

export async function openCloneInChrome(runtime: CloneRuntime): Promise<CloneRun> {
  const run = requireRun(runtime);
  await closeBrowser(run.id);
  const chrome = await runtime.launchChrome(run.id);
  if (!chrome) {
    return pause(
      runtime,
      run,
      "blocked",
      "Google Chrome is not installed. Finish the check in the browser beside this card, then continue.",
    );
  }
  browsers.set(run.id, chrome);
  return ingest(runtime, run, chrome, await chrome.open(run.url));
}

async function buildAndVerify(runtime: CloneRuntime, run: CloneRun): Promise<CloneRun> {
  if (!run.design) return pause(runtime, run, "design", "The design change is missing.");
  if (!run.design.selectedId) {
    return pause(runtime, run, "design", "Pick one change, edit it, or write your own.");
  }
  run.stage = "build";
  run.status = "running";
  run.checkpoint = null;
  writeCloneRun(runtime.root, run);
  buildProject(run.projectPath, run.url, run.pages, run.design, run.team);
  run.stage = "verify";
  writeCloneRun(runtime.root, run);
  const server = await runtime.serve(run.projectPath);
  try {
    const browser = await browserFor(run, runtime);
    const headings = run.pages.flatMap((page) => page.headings);
    while (run.attempt < 3) {
      const result = await verifyClone({
        root: runtime.root,
        id: run.id,
        pages: run.pages,
        design: run.design,
        server,
        browser,
        originals: shots,
      });
      run.compares = result.compares;
      run.report = result.report;
      if (result.passed) {
        run.status = "passed";
        run.stage = "done";
        run.checkpoint = null;
        run.pause = null;
        writeCloneRun(runtime.root, run);
        await closeBrowser(run.id);
        return run;
      }
      run.attempt += 1;
      run.repair = result.report;
      if (run.attempt < 3) repairProject(run.projectPath, run.design, headings);
    }
    run.bugUrl = await runtime.fileBug(
      `Clone check failed for ${run.url}`,
      run.report ?? "The check failed.",
    );
    return pause(runtime, run, "verify", run.report ?? "The check needs you.");
  } finally {
    await server.close();
  }
}

export async function continueCloneRun(runtime: CloneRuntime): Promise<CloneRun> {
  const run = requireRun(runtime);
  if (run.checkpoint === "login" || run.checkpoint === "blocked") {
    return resumeLogin(runtime, run);
  }
  if (run.checkpoint === "design" || run.checkpoint === "verify")
    return buildAndVerify(runtime, run);
  return run;
}

export async function redirectCloneRun(text: string, runtime: CloneRuntime): Promise<CloneRun> {
  const run = requireRun(runtime);
  if (run.design && run.checkpoint === "design") {
    run.design = { ...run.design, detail: text, selectedId: "custom", title: "Your change" };
    run.team = teamFor(run.url, run.pages, run.design);
    return pause(runtime, run, "design", text);
  }
  return pause(runtime, run, run.checkpoint, text);
}

export function chooseCloneOption(id: string, runtime: CloneRuntime): CloneRun {
  const run = requireRun(runtime);
  const design = run.design;
  if (!design) return pause(runtime, run, "design", "There is no change to pick yet.");
  const picked =
    id === "keep"
      ? {
          id: "keep",
          title: "Keep the original design",
          rationale: "The captured pages already say what the site does.",
          detail: "Build the pages as captured.",
        }
      : design.options.find((item) => item.id === id);
  if (!picked) return pause(runtime, run, "design", "That change is not one of the three.");
  run.design = {
    ...design,
    title: picked.title,
    reason: picked.rationale,
    detail: picked.detail,
    selectedId: picked.id,
  };
  run.team = teamFor(run.url, run.pages, run.design);
  return pause(runtime, run, "design", picked.detail);
}

export function saveClonePrompt(roleId: string, prompt: string, runtime: CloneRuntime): CloneRun {
  const run = requireRun(runtime);
  const role = run.team.find((item) => item.id === roleId);
  if (!role) throw new Error("That role is not on this team.");
  role.prompt = prompt;
  writeCloneRun(runtime.root, run);
  return run;
}
