import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ObservedPage, SiteBrowser } from "./model.js";
import { chooseCloneOption, continueCloneRun, startCloneRun, type CloneRuntime } from "./run.js";
import { serveCloneProject } from "./serve.js";

const homes: string[] = [];

function page(overrides: Partial<ObservedPage>): ObservedPage {
  return {
    url: "https://example.test/",
    title: "Example",
    headings: ["Welcome"],
    buttons: ["Submit"],
    text: "Welcome",
    loggedIn: false,
    hasPassword: true,
    humanReason: null,
    status: null,
    screenshot: null,
    ...overrides,
  };
}

function scripted(opens: ObservedPage[], signup: ObservedPage): SiteBrowser {
  let cursor = 0;
  return {
    open: () => Promise.resolve(opens[Math.min(cursor++, opens.length - 1)] ?? opens[0]!),
    captureLinked: (from) => Promise.resolve([from]),
    trySignup: () => Promise.resolve(signup),
    screenshot: () => Promise.resolve(null),
    close: () => Promise.resolve(),
  };
}

function runtime(home: string, browser: SiteBrowser): CloneRuntime {
  homes.push(home);
  return {
    root: home,
    headless: true,
    launch: () => Promise.resolve(browser),
    launchChrome: () => Promise.resolve(null),
    serve: serveCloneProject,
    fileBug: () => Promise.resolve(null),
  };
}

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
  homes.length = 0;
});

describe("clone line", () => {
  it("pauses on a captcha and continues once the session is signed in", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "clone-line-"));
    const loggedOut = page({ text: "Create your account", hasPassword: true });
    const captcha = page({
      text: "Please complete the captcha",
      humanReason: "The site is asking for a captcha.",
    });
    const signedIn = page({
      text: "Sign out",
      loggedIn: true,
      hasPassword: false,
      headings: ["Welcome", "Account"],
    });
    const browser = scripted([loggedOut, signedIn], captcha);
    const started = await startCloneRun("https://example.test/", runtime(home, browser));
    expect(started.checkpoint).toBe("login");
    expect(started.pause).toContain("captcha");
    const next = await continueCloneRun(runtime(home, browser));
    expect(next.checkpoint).toBe("design");
    expect(next.design?.selectedId).toBeNull();
    expect(next.design?.options).toHaveLength(3);
    expect(next.design?.options[0]?.title).toContain("Submit");
    expect(next.team.map((role) => role.id)).toEqual([
      "researcher",
      "interviewer",
      "pm",
      "designer",
      "architect",
      "frontend",
      "backend",
      "tester",
      "verifier",
    ]);
  });

  it("builds the local project and passes the check after the design change is approved", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "clone-line-"));
    const signedIn = page({ text: "Sign out", loggedIn: true, hasPassword: false });
    const browser = scripted([page({})], signedIn);
    const started = await startCloneRun("https://example.test/", runtime(home, browser));
    expect(started.checkpoint).toBe("design");
    chooseCloneOption("label", runtime(home, browser));
    const done = await continueCloneRun(runtime(home, browser));
    expect(done.status).toBe("passed");
    expect(done.stage).toBe("done");
    expect(done.report).toContain("one change");
  });

  it("proposes a change for a public page that has no sign-in", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "clone-line-"));
    const open = page({ text: "Welcome", hasPassword: false, loggedIn: false });
    const browser = scripted([open], open);
    const started = await startCloneRun("https://example.test/", runtime(home, browser));
    expect(started.checkpoint).toBe("design");
    expect(started.design?.options).toHaveLength(3);
  });
});
