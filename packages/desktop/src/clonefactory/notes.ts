import type { CapturedPage } from "../clone/model.js";
import type { RoleId } from "../studio/personas.js";
import { namePage } from "./names.js";

export const TEMPLATE_MARK = "Templated note. No model answered.";

function picked(pages: CapturedPage[]): string {
  if (pages.length === 0) return "no public pages";
  return pages.map((page, index) => `${namePage(page, index)} (${page.url})`).join("; ");
}

/** Plain notes used when Antigravity and the model address both fail. */
export function templatedNote(id: RoleId, pages: CapturedPage[], note: string): string {
  const pagesLine = picked(pages);
  const extra = note.trim() || "none";
  const body: Record<RoleId, string> = {
    researcher: `Pages picked: ${pagesLine}.`,
    interviewer: `Simulated. A reader would ask what ${pagesLine} does not show.`,
    pm: `Brief: rebuild the public pages. ${pagesLine}. Note: ${extra}.`,
    designer: `Keep the captured layout, type, and color for ${pagesLine}.`,
    architect: `One Next.js app for ${pagesLine}. Navigation and images follow the capture.`,
    frontend: "Build the Next.js clone from the captured layout, styles, and images.",
    backend: "Serve the captured pages and open /health.",
    tester: "Check /health and the first page of the local clone.",
    verifier: "Compare the clone screenshots to the original pages.",
  };
  return `${TEMPLATE_MARK}\n${body[id]}`;
}
