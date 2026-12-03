import { describe, expect, it } from "vitest";
import {
  canAddPair,
  clampPairsPerWorkspace,
  DEFAULT_PAIRS_PER_WORKSPACE,
  normalizeStoredPairs,
  pairAgents,
  pairedAgentIds,
  pairOf,
  partnerOf,
  unpairAgent,
  withoutAgents,
  type PairsByWorkspace,
} from "./state";

const KEY = "srv:wks";
const LIMIT = 5;

function pairsOf(...agents: [string, string][]): PairsByWorkspace {
  return agents.reduce<PairsByWorkspace>(
    (pairs, [left, right]) => pairAgents(pairs, KEY, left, right, LIMIT),
    {},
  );
}

describe("pair split state", () => {
  it("pairs two agents of a workspace, and each names the other as its partner", () => {
    const pairs = pairsOf(["ada", "lin"]);
    expect(partnerOf(pairs, KEY, "ada")).toBe("lin");
    expect(partnerOf(pairs, KEY, "lin")).toBe("ada");
    expect(partnerOf(pairs, KEY, "kai")).toBeNull();
    expect(partnerOf(pairs, "srv:other", "ada")).toBeNull();
  });

  it("never pairs an agent with itself", () => {
    expect(pairAgents({}, KEY, "ada", "ada", LIMIT)).toEqual({});
  });

  it("holds several pairs in one workspace, each with its own colour", () => {
    const pairs = pairsOf(["ada", "lin"], ["kai", "mo"], ["ivy", "zed"]);
    expect(pairs[KEY]).toEqual([
      { left: "ada", right: "lin", color: 0 },
      { left: "kai", right: "mo", color: 1 },
      { left: "ivy", right: "zed", color: 2 },
    ]);
    expect(partnerOf(pairs, KEY, "mo")).toBe("kai");
    expect(pairedAgentIds(pairs, KEY)).toEqual(new Set(["ada", "lin", "kai", "mo", "ivy", "zed"]));
  });

  it("keeps an agent in one pair at a time", () => {
    const pairs = pairsOf(["ada", "lin"]);
    expect(pairAgents(pairs, KEY, "ada", "kai", LIMIT)).toBe(pairs);
    expect(pairAgents(pairs, KEY, "kai", "lin", LIMIT)).toBe(pairs);
  });

  it("stops at the limit", () => {
    const two = pairAgents(pairsOf(["ada", "lin"]), KEY, "kai", "mo", 2);
    expect(two[KEY]).toHaveLength(2);
    expect(canAddPair(two, KEY, 2)).toBe(false);
    expect(pairAgents(two, KEY, "ivy", "zed", 2)).toBe(two);
    expect(canAddPair(two, KEY, 3)).toBe(true);
    expect(pairAgents(two, KEY, "ivy", "zed", 3)[KEY]).toHaveLength(3);
  });

  it("never goes past five pairs, whatever the limit says", () => {
    let pairs: PairsByWorkspace = {};
    for (let index = 0; index < 7; index += 1) {
      pairs = pairAgents(pairs, KEY, `l${index}`, `r${index}`, 99);
    }
    expect(pairs[KEY]).toHaveLength(5);
  });

  it("clamps the limit to 1–5 and defaults to 2", () => {
    expect(DEFAULT_PAIRS_PER_WORKSPACE).toBe(2);
    expect(clampPairsPerWorkspace(undefined)).toBe(2);
    expect(clampPairsPerWorkspace(0)).toBe(1);
    expect(clampPairsPerWorkspace(3.7)).toBe(3);
    expect(clampPairsPerWorkspace(9)).toBe(5);
  });

  it("unpairs one pair and leaves the others and their colours alone", () => {
    const pairs = pairsOf(["ada", "lin"], ["kai", "mo"], ["ivy", "zed"]);
    const next = unpairAgent(pairs, KEY, "lin");
    expect(next[KEY]).toEqual([
      { left: "kai", right: "mo", color: 1 },
      { left: "ivy", right: "zed", color: 2 },
    ]);
    // The freed colour goes to the next pair made.
    expect(pairOf(pairAgents(next, KEY, "ada", "bo", LIMIT), KEY, "bo")?.color).toBe(0);
  });

  it("unpairs, and leaves other workspaces alone", () => {
    const pairs = pairAgents(pairsOf(["ada", "lin"]), "srv:b", "x", "y", LIMIT);
    expect(unpairAgent(pairs, KEY, "ada")).toEqual({
      "srv:b": [{ left: "x", right: "y", color: 0 }],
    });
    expect(unpairAgent(pairs, KEY, "nobody")).toBe(pairs);
  });

  it("ends only the pair whose agent is gone", () => {
    const pairs = pairsOf(["ada", "lin"], ["kai", "mo"]);
    expect(withoutAgents(pairs, KEY, new Set(["ada", "lin", "kai", "mo", "x"]))).toBe(pairs);
    expect(withoutAgents(pairs, KEY, new Set(["ada", "kai", "mo"]))[KEY]).toEqual([
      { left: "kai", right: "mo", color: 1 },
    ]);
    expect(withoutAgents(pairs, KEY, new Set())).toEqual({});
  });
});

describe("saved pairs", () => {
  it("loads the old single pair per workspace as that workspace's one pair", () => {
    expect(
      normalizeStoredPairs({
        [KEY]: { left: "ada", right: "lin" },
        "srv:b": { left: "x", right: "y" },
      }),
    ).toEqual({
      [KEY]: [{ left: "ada", right: "lin", color: 0 }],
      "srv:b": [{ left: "x", right: "y", color: 0 }],
    });
  });

  it("keeps saved colours and repairs missing, clashing or out-of-range ones", () => {
    expect(
      normalizeStoredPairs({
        [KEY]: [
          { left: "ada", right: "lin", color: 2 },
          { left: "kai", right: "mo", color: 2 },
          { left: "ivy", right: "zed" },
          { left: "bo", right: "cy", color: 11 },
        ],
      })[KEY],
    ).toEqual([
      { left: "ada", right: "lin", color: 2 },
      { left: "kai", right: "mo", color: 0 },
      { left: "ivy", right: "zed", color: 1 },
      { left: "bo", right: "cy", color: 3 },
    ]);
  });

  it("drops self-pairs and an agent saved in two pairs", () => {
    expect(
      normalizeStoredPairs({
        [KEY]: [
          { left: "ada", right: "ada" },
          { left: "ada", right: "lin", color: 0 },
          { left: "lin", right: "kai", color: 1 },
        ],
        "srv:empty": [],
      }),
    ).toEqual({ [KEY]: [{ left: "ada", right: "lin", color: 0 }] });
    expect(normalizeStoredPairs(undefined)).toEqual({});
  });
});
