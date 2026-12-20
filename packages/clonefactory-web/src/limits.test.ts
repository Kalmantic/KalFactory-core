import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(path.join(tmpdir(), "cf-limits-"));

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => home };
});

const { checkLimits, recordRun, resetLimits } = await import("./limits.js");

afterEach(() => {
  rmSync(path.join(home, "KalFactory"), { recursive: true, force: true });
});

describe("limits", () => {
  it("allows the first run and blocks a second run for the same company", () => {
    resetLimits();
    expect(checkLimits("mtrajan.com").ok).toBe(true);
    recordRun("mtrajan.com", "abc");
    const second = checkLimits("mtrajan.com");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.message).toMatch(/already has a clone/);
  });

  it("lets a demo reset the company limit", () => {
    resetLimits();
    recordRun("mtrajan.com", "abc");
    resetLimits();
    expect(checkLimits("mtrajan.com").ok).toBe(true);
  });
});
