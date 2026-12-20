import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(path.join(tmpdir(), "cf-limits-"));

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => home };
});

const { checkLimits, recordRun, releaseDomain, resetLimits } = await import("./limits.js");

function writeStatus(runId: string, status: string): void {
  const dir = path.join(home, "KalFactory", "clonefactory", "front", "jobs", runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "run.json"), `${JSON.stringify({ status })}\n`);
}

afterEach(() => {
  rmSync(path.join(home, "KalFactory"), { recursive: true, force: true });
});

describe("limits", () => {
  it("allows the first run and blocks a second run after a pass", () => {
    resetLimits();
    expect(checkLimits("mtrajan.com").ok).toBe(true);
    recordRun("mtrajan.com", "abc");
    writeStatus("abc", "passed");
    const second = checkLimits("mtrajan.com");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.message).toMatch(/already has a clone/);
  });

  it("frees the company when the recorded run failed", () => {
    resetLimits();
    recordRun("mtrajan.com", "abc");
    writeStatus("abc", "failed");
    expect(checkLimits("mtrajan.com").ok).toBe(true);
    recordRun("mtrajan.com", "def");
    writeStatus("def", "failed");
    releaseDomain("mtrajan.com", "def");
    expect(checkLimits("mtrajan.com").ok).toBe(true);
  });

  it("lets a demo reset the company limit", () => {
    resetLimits();
    recordRun("mtrajan.com", "abc");
    writeStatus("abc", "passed");
    resetLimits();
    expect(checkLimits("mtrajan.com").ok).toBe(true);
  });
});
