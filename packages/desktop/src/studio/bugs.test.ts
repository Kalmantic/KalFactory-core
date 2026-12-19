import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { groupBugs, writeBugs, readBugReport } from "./bugs.js";
import { appendVersionLog, setLogVersion, versionLogsDir } from "./logs.js";

const homes: string[] = [];

function appDir(): string {
  const cwd = mkdtempSync(path.join(tmpdir(), "kf-logs-"));
  homes.push(cwd);
  setLogVersion(cwd, "abc1234");
  return cwd;
}

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
  homes.length = 0;
});

describe("groupBugs", () => {
  it("groups duplicate crashes and names the signup page", () => {
    const cwd = appDir();
    const crash = JSON.stringify({
      kind: "console",
      level: "error",
      message: "Cannot read name",
      stack: "Error: Cannot read name\n    at Page (app/signup/page.tsx:12:3)",
      at: 1_700_000_000_000,
    });
    appendVersionLog(cwd, "abc1234", "browser.jsonl", crash);
    appendVersionLog(cwd, "abc1234", "browser.jsonl", crash);
    const bugs = groupBugs(cwd, "abc1234");
    expect(bugs).toHaveLength(1);
    expect(bugs[0]?.count).toBe(2);
    expect(bugs[0]?.where).toBe("the signup page");
    expect(bugs[0]?.file).toBe("app/signup/page.tsx");
    expect(bugs[0]?.line).toBe(12);
    expect(bugs[0]?.what).toBe("A crash on the signup page");
  });

  it("keeps warnings in the log and out of the bug list", () => {
    const cwd = appDir();
    appendVersionLog(
      cwd,
      "abc1234",
      "browser.jsonl",
      JSON.stringify({ kind: "console", level: "warn", message: "slow image", at: 1 }),
    );
    expect(groupBugs(cwd, "abc1234")).toEqual([]);
  });

  it("records a failed request as an open bug", () => {
    const cwd = appDir();
    appendVersionLog(
      cwd,
      "abc1234",
      "network.jsonl",
      JSON.stringify({ kind: "network", status: 500, url: "/api/signup", at: 2 }),
    );
    const bugs = groupBugs(cwd, "abc1234");
    writeBugs(cwd, "abc1234", bugs, null);
    const report = readBugReport(cwd, "abc1234");
    expect(report.open).toBe(1);
    expect(report.bugs[0]?.what).toContain("request failed");
    expect(versionLogsDir(cwd, "abc1234")).toContain(path.join(".factory", "logs", "abc1234"));
  });

  it("records a 500 from the last run as an open bug", () => {
    const cwd = appDir();
    appendVersionLog(
      cwd,
      "abc1234",
      "server.log",
      "✓ Compiled / in 6s (553 modules)\nGET / 500 in 12ms",
    );
    const bugs = groupBugs(cwd, "abc1234");
    expect(bugs).toHaveLength(1);
    expect(bugs[0]?.status).toBe("open");
  });

  it("reads a Next compile error from the server log", () => {
    const cwd = appDir();
    mkdirSync(versionLogsDir(cwd, "abc1234"), { recursive: true });
    writeFileSync(
      path.join(versionLogsDir(cwd, "abc1234"), "server.log"),
      "Failed to compile\n./app/page.tsx:4:1\nError: Unexpected token\n",
    );
    const bugs = groupBugs(cwd, "abc1234");
    expect(bugs.length).toBeGreaterThan(0);
    expect(bugs.some((bug) => bug.file === "app/page.tsx")).toBe(true);
  });

  it("groups one Next crash and ignores compile noise", () => {
    const cwd = appDir();
    writeFileSync(
      path.join(versionLogsDir(cwd, "abc1234"), "server.log"),
      [
        "✓ Compiled / in 6s (553 modules)",
        "⨯ ./app/page.tsx",
        "Error: Unexpected token",
        "   ,-[/tmp/kf-logs/app/page.tsx:6:1]",
        "Syntax Error",
        "○ Compiling /_error ...",
        "GET / 500 in 12ms",
        "",
      ].join("\n"),
    );
    const bugs = groupBugs(cwd, "abc1234");
    expect(bugs).toHaveLength(1);
    expect(bugs[0]?.file).toBe("app/page.tsx");
    expect(bugs[0]?.line).toBe(6);
    expect(bugs[0]?.where).toBe("the home page");
    expect(bugs[0]?.detail.includes("Compiling")).toBe(false);
  });

  it("ignores Next cache misses and a later compile does not clear a 500", () => {
    const cwd = appDir();
    writeFileSync(
      path.join(versionLogsDir(cwd, "abc1234"), "server.log"),
      [
        "⨯ [Error: ENOENT: no such file or directory, open '/tmp/app/.next/server/app/page.js']",
        "GET / 500 in 12ms",
        "✓ Compiled in 40ms (386 modules)",
        "",
      ].join("\n"),
    );
    const bugs = groupBugs(cwd, "abc1234");
    expect(bugs).toHaveLength(1);
    expect(bugs[0]?.detail).toContain("GET / 500");
    expect(bugs[0]?.status).toBe("open");
  });
});
