export type DesktopFeatureScreen =
  | "onboarding"
  | "home"
  | "history"
  | "schedules"
  | "new-workspace"
  | "add-project"
  | "new-factory"
  | "floor"
  | "brief"
  | "input"
  | "wiki"
  | "watch"
  | "prototype"
  | "verification"
  | "output"
  | "agent"
  | "terminal"
  | "browser"
  | "files"
  | "changes"
  | "pull-request"
  | "health"
  | "settings"
  | "help"
  | "root-recovery";

const FLOOR_SCREENS = new Set<DesktopFeatureScreen>([
  "floor",
  "brief",
  "wiki",
  "prototype",
  "verification",
  "output",
]);

export function isFactoryFloorFeatureScreen(screen: string): screen is DesktopFeatureScreen {
  return FLOOR_SCREENS.has(screen as DesktopFeatureScreen);
}

export function resolveRouteFeatureScreen(input: {
  pathname: string;
  addProjectOpen: boolean;
}): DesktopFeatureScreen | null {
  if (input.addProjectOpen) {
    return "add-project";
  }

  const path = input.pathname.split("?")[0] ?? "";
  if (path.includes("/settings/") && path.includes("diagnostics")) {
    return "help";
  }
  if (path.includes("/settings")) {
    return "settings";
  }
  if (path.includes("/sessions")) {
    return "history";
  }
  if (path.includes("/schedules")) {
    return "schedules";
  }
  if (path === "/new" || path.endsWith("/new")) {
    return "new-workspace";
  }
  if (path.includes("/plugin/")) {
    return "new-factory";
  }
  if (path.includes("/welcome")) {
    return "home";
  }
  if (path.includes("/workspace/")) {
    return null;
  }
  if (path === "/" || path === "") {
    return "home";
  }
  return null;
}

export function resolveWorkspaceTabFeatureScreen(input: {
  tabKind: string;
  pluginPanelId?: string;
  floorStage?: string | null;
}): DesktopFeatureScreen | null {
  const isFactoryFloor = input.tabKind === "plugin" && input.pluginPanelId === "factory-floor";
  if (isFactoryFloor) {
    if (input.floorStage && isFactoryFloorFeatureScreen(input.floorStage)) {
      return input.floorStage;
    }
    return "floor";
  }
  const isAgentTab =
    input.tabKind === "agent" || input.tabKind === "provider_subagent" || input.tabKind === "draft";
  if (isAgentTab) {
    return "agent";
  }
  if (input.tabKind === "terminal") {
    return "terminal";
  }
  if (input.tabKind === "browser") {
    return "browser";
  }
  if (input.tabKind === "files" || input.tabKind === "file") {
    return "files";
  }
  if (input.tabKind === "working_diff") {
    return "changes";
  }
  if (input.tabKind === "pull_request") {
    return "pull-request";
  }
  return null;
}
