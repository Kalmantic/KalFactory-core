import { expect, test } from "@playwright/test";
import { hasFactoryGroundingEvidence } from "./factory-grounding-catch";

const expected = {
  makerProvider: "codex/gpt-6-luna",
  checkerProvider: "opencode/opencode-go/gpt-6-luna",
};

const report = {
  catches: [
    {
      ...expected,
      bindingEvidence: "resolved",
      summary:
        "The Maker copied Factory Lemon branding instead of grounding the design in the brief.",
    },
  ],
  chains: [
    {
      ...expected,
      bindingEvidence: "resolved",
      independence: "independent",
      verdict: "reject",
    },
  ],
};

test("resolved Codex to exact OpenCode rejection evidence proves the grounding catch", () => {
  expect(hasFactoryGroundingEvidence(report, expected)).toBe(true);
});

test("a terminal report without a catch does not prove grounding", () => {
  expect(hasFactoryGroundingEvidence({ catches: [], chains: report.chains }, expected)).toBe(false);
});

test("provider labels without resolved catch evidence do not prove a grounding catch", () => {
  expect(
    hasFactoryGroundingEvidence(
      {
        ...report,
        catches: report.catches.map(({ bindingEvidence: _, ...caught }) => caught),
      },
      expected,
    ),
  ).toBe(false);
});

test("the wrong OpenCode Checker does not satisfy the exact expected pair", () => {
  expect(
    hasFactoryGroundingEvidence(
      {
        catches: report.catches.map((caught) => ({
          ...caught,
          checkerProvider: "opencode/opencode-go/gpt-6-astra",
        })),
        chains: report.chains.map((chain) => ({
          ...chain,
          checkerProvider: "opencode/opencode-go/gpt-6-astra",
        })),
      },
      expected,
    ),
  ).toBe(false);
});

test("markerless chain evidence cannot prove the resolved pair", () => {
  expect(
    hasFactoryGroundingEvidence(
      {
        ...report,
        chains: report.chains.map(({ bindingEvidence: _, ...chain }) => chain),
      },
      expected,
    ),
  ).toBe(false);
});

test("single-path chain evidence cannot prove independent review", () => {
  expect(
    hasFactoryGroundingEvidence(
      {
        ...report,
        chains: [{ ...report.chains[0]!, independence: "single_path" }],
      },
      expected,
    ),
  ).toBe(false);
});
