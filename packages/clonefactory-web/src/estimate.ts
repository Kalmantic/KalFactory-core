import type { CapturedPage } from "../../desktop/src/clone/model.js";
import type { EffortItem, Estimate, PreviewPage, UnknownItem } from "./types.js";

function weeksFor(page: CapturedPage): { low: number; high: number } {
  const extra = Math.min(page.headings.length, 4) * 0.25;
  return { low: 0.5 + extra, high: 1.5 + extra };
}

function formatFactory(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) return `${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Effort comes from captured public pages. Unknowns stay out of the totals. */
export function buildEstimate(input: {
  pages: CapturedPage[];
  thumbs: PreviewPage[];
  factoryMs: number;
  unknowns: UnknownItem[];
}): Estimate {
  const breakdown: EffortItem[] = input.pages.map((page) => {
    const range = weeksFor(page);
    const title = page.title || page.name;
    return {
      name: title,
      kind: "page",
      lowWeeks: range.low,
      highWeeks: range.high,
      reasoning: `${title} is a public page with ${page.headings.length} heading${page.headings.length === 1 ? "" : "s"} and ${page.buttons.length} action${page.buttons.length === 1 ? "" : "s"}. A normal team would rebuild the layout, the words, and the main action.`,
      owner: "frontend",
    };
  });
  if (input.pages.length > 0) {
    breakdown.push({
      name: "Local health check",
      kind: "feature",
      lowWeeks: 0.25,
      highWeeks: 0.5,
      reasoning: "The clone needs a small local server so the pages can be opened and checked.",
      owner: "backend",
    });
  }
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
