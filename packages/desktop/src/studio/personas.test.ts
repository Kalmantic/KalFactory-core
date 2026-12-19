import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(path.join(tmpdir(), "kf-team-"));

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return { ...actual, homedir: () => home };
});

const { ensureTeam, resetPersona, savePersona } = await import("./personas.js");

afterEach(() => {
  rmSync(path.join(home, "KalFactory"), { recursive: true, force: true });
});

describe("ensureTeam", () => {
  it("writes the nine defaults and keeps a later edit", () => {
    const first = ensureTeam();
    expect(first).toHaveLength(9);
    expect(first[0]?.persona).toBe("April Dunford");
    expect(first[1]?.persona).toBe("Rob Fitzpatrick");
    expect(first.find((item) => item.id === "frontend")?.persona).toBe("Boris Cherny");
    expect(first.find((item) => item.id === "backend")?.persona).toBe("Boris Cherny");
    const file = path.join(home, "KalFactory", "team", "pm.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("Jason Cohen", "Edited PM"));
    const again = ensureTeam();
    expect(again.find((item) => item.id === "pm")?.persona).toBe("Edited PM");
    savePersona({ ...again[0]!, persona: "Jason Cohen" });
    expect(ensureTeam()[0]?.persona).toBe("Jason Cohen");
    expect(resetPersona("researcher").persona).toBe("April Dunford");
    expect(ensureTeam()[0]?.persona).toBe("April Dunford");
  });
});
