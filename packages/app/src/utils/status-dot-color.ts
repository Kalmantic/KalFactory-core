import type { Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

export function getStatusDotColor(input: {
  theme: Theme;
  bucket: SidebarStateBucket;
  showDoneAsInactive?: boolean;
}): string | null {
  const { theme, bucket, showDoneAsInactive = false } = input;

  // This is the sole category-color seam for host status markers. Callers only name a bucket;
  // they never choose a hue, so all project, workspace, tab, composer, and agent marks agree.
  if (bucket === "running" || bucket === "attention") {
    return theme.colors.statusSuccess;
  }
  if (bucket === "needs_input") {
    return theme.colors.statusWarning;
  }
  if (bucket === "failed") {
    return theme.colors.statusDanger;
  }
  if (bucket === "done") {
    return showDoneAsInactive ? theme.colors.border : null;
  }
  return null;
}
