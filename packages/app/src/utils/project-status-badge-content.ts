import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

export type ProjectStatusBadgeDotBucket = "attention" | "running";

export type ProjectStatusBadgeContent =
  | { kind: "alert" }
  | { kind: "failed" }
  | { kind: "dot"; bucket: ProjectStatusBadgeDotBucket };

/**
 * What the project status badge should render for a project's aggregate bucket, or null when
 * no badge should show at all. Kept as plain data (no React) so it's testable without JSDOM
 * or component mounting — see docs/testing.md's two test categories.
 *
 * Running and attention use the existing activity marks. Needs-input and failed use distinct
 * glyphs so their meaning survives without color; their semantic color belongs only to the mark.
 */
export function getProjectStatusBadgeContent(
  statusBucket: SidebarStateBucket | null,
): ProjectStatusBadgeContent | null {
  if (statusBucket === "needs_input") {
    return { kind: "alert" };
  }
  if (statusBucket === "failed") {
    return { kind: "failed" };
  }
  if (statusBucket === "attention" || statusBucket === "running") {
    return { kind: "dot", bucket: statusBucket };
  }
  return null;
}
