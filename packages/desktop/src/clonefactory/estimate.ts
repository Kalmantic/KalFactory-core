import type { CapturedPage } from "../clone/model.js";
import { nameParts } from "./names.js";
import type { EffortItem, Estimate, PreviewPage, UnknownItem } from "./types.js";
import type { SeenFeatures } from "./visual.js";

/** Always report the real run in minutes, even when the build is short. */
export function formatFactory(ms: number): string {
  const minutes = ms / 60000;
  if (minutes < 1) return "under 1 minute";
  const rounded = Math.max(1, Math.round(minutes));
  return `${rounded} minute${rounded === 1 ? "" : "s"}`;
}

/** Effort comes from named pages and the capabilities the capture saw. */
export function buildEstimate(input: {
  pages: CapturedPage[];
  features: SeenFeatures[];
  thumbs: PreviewPage[];
  factoryMs: number;
  unknowns: UnknownItem[];
}): Estimate {
  const breakdown: EffortItem[] = nameParts(input.pages, input.features).map((part) => ({
    name: part.name,
    kind: part.kind,
    lowWeeks: part.lowWeeks,
    highWeeks: part.highWeeks,
    reasoning: part.reasoning,
    owner: part.owner,
  }));
  const personWeeksLow = breakdown.reduce((sum, item) => sum + item.lowWeeks, 0);
  const personWeeksHigh = breakdown.reduce((sum, item) => sum + item.highWeeks, 0);
  return {
    label: "Estimate",
    disclaimer: "These are estimates. They are not a quote, a promise, or a result.",
    built: input.thumbs,
    features: breakdown.map((item) => item.name),
    personWeeksLow,
    personWeeksHigh,
    calendarWeeksLow: Math.max(1, Math.ceil(personWeeksLow / 5)),
    calendarWeeksHigh: Math.max(1, Math.ceil(personWeeksHigh / 3)),
    calendarNote: "Person-weeks split across a typical 3–5 person team.",
    teamSize: "a typical 3–5 person team",
    factoryMs: input.factoryMs,
    factoryLabel: formatFactory(input.factoryMs),
    breakdown,
    unknowns: input.unknowns,
    unknownsNote:
      "Anything the factory could not see is listed as Unknown and left out of the totals.",
  };
}

export function estimateMarkdown(estimate: Estimate, url: string): string {
  const lines = [
    "# Estimate",
    "",
    estimate.disclaimer,
    "",
    `Site: ${url}`,
    "",
    "## What was built",
    ...estimate.built.map((page) => `- ${page.title || page.name}`),
    "",
    "## A normal team",
    `${estimate.personWeeksLow.toFixed(1)}–${estimate.personWeeksHigh.toFixed(1)} person-weeks`,
    `${estimate.calendarWeeksLow}–${estimate.calendarWeeksHigh} calendar weeks for ${estimate.teamSize}`,
    estimate.calendarNote,
    "",
    "## This factory run",
    estimate.factoryLabel,
    "",
    "## Architect's breakdown",
    ...estimate.breakdown.map(
      (item) =>
        `- ${item.name}: ${item.lowWeeks.toFixed(2)}–${item.highWeeks.toFixed(2)} person-weeks. ${item.reasoning}`,
    ),
    "",
    "## Unknown",
    estimate.unknownsNote,
    ...estimate.unknowns.map((item) => `- ${item.name}: ${item.reason}`),
    "",
  ];
  return lines.join("\n");
}
