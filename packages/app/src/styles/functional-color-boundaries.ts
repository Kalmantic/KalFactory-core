export type FunctionalColorSurface =
  | "terminal"
  | "syntax"
  | "diff"
  | "chart"
  | "browser-media"
  | "camera-scanner-overlay"
  | "os-owned-control";

export interface FunctionalColorBoundary {
  readonly surface: FunctionalColorSurface;
  readonly role: string;
  readonly reason: string;
}

/**
 * Exhaustive Quiet Factory exceptions for color that belongs to content or the platform.
 * The surrounding app chrome remains neutral and still obeys the Lemon/Tangerine budget.
 */
export const FUNCTIONAL_COLOR_BOUNDARIES = [
  {
    surface: "terminal",
    role: "Program-owned ANSI foregrounds, backgrounds, cursor, and terminal palette",
    reason: "Terminal color is user and program data whose semantics must survive host theming.",
  },
  {
    surface: "syntax",
    role: "Language-token foregrounds inside source and code previews",
    reason: "Syntax color distinguishes token classes inside code without coloring pane chrome.",
  },
  {
    surface: "diff",
    role: "Addition, deletion, and syntax colors inside diff content",
    reason: "Diff color communicates source changes and remains contained below neutral headers.",
  },
  {
    surface: "chart",
    role: "Series, thresholds, and measured ranges inside charts and meters",
    reason: "Data color distinguishes plotted values while labels and containers stay neutral.",
  },
  {
    surface: "browser-media",
    role: "Third-party browser content and user-owned image, video, canvas, or document pixels",
    reason:
      "Embedded content keeps its authored pixels and cannot redefine surrounding app chrome.",
  },
  {
    surface: "camera-scanner-overlay",
    role: "Camera feed plus accessibility-required operating-system overlay color",
    reason:
      "The camera feed is media; scanner reticles stay high-contrast neutral unless the OS requires color.",
  },
  {
    surface: "os-owned-control",
    role: "Operating-system-rendered controls whose platform styling cannot be safely replaced",
    reason:
      "Native accessibility and platform correctness take precedence inside the OS-owned control only.",
  },
] as const satisfies readonly FunctionalColorBoundary[];

export function functionalColorBoundaryFor(
  surface: FunctionalColorSurface,
): FunctionalColorBoundary {
  const boundary = FUNCTIONAL_COLOR_BOUNDARIES.find((candidate) => candidate.surface === surface);
  if (!boundary) {
    throw new Error(`Unclassified functional-color surface: ${surface}`);
  }
  return boundary;
}
