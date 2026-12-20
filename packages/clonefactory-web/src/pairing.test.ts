import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(path.join(tmpdir(), "cf-pair-"));

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => home };
});

const { pairingToken, tokenMatches, noteWorker, workerOnline } = await import("./pairing.js");

afterEach(() => {
  rmSync(path.join(home, "KalFactory"), { recursive: true, force: true });
});

describe("pairing", () => {
  it("accepts the generated token and rejects another", () => {
    const token = pairingToken();
    expect(token.length).toBeGreaterThan(20);
    expect(tokenMatches(`Bearer ${token}`)).toBe(true);
    expect(tokenMatches("Bearer nope")).toBe(false);
  });

  it("marks the worker online after a hello", () => {
    expect(workerOnline()).toBe(false);
    noteWorker({
      platform: "linux",
      localTest: true,
      machine: "test",
      chip: "x64",
      badge: "Local test worker · test · not a Mac",
    });
    expect(workerOnline()).toBe(true);
  });
});
