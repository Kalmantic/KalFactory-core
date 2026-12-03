import { describe, expect, it } from "vitest";
import { resolveRouteFeatureScreen, resolveWorkspaceTabFeatureScreen } from "./feature-catalog";

describe("desktop feature catalog", () => {
  it("maps host routes to product screens", () => {
    expect(resolveRouteFeatureScreen({ pathname: "/", addProjectOpen: false })).toBe("home");
    expect(resolveRouteFeatureScreen({ pathname: "/sessions", addProjectOpen: false })).toBe(
      "history",
    );
    expect(resolveRouteFeatureScreen({ pathname: "/schedules", addProjectOpen: false })).toBe(
      "schedules",
    );
    expect(
      resolveRouteFeatureScreen({ pathname: "/settings/account", addProjectOpen: false }),
    ).toBe("settings");
    expect(
      resolveRouteFeatureScreen({ pathname: "/settings/diagnostics", addProjectOpen: false }),
    ).toBe("help");
    expect(resolveRouteFeatureScreen({ pathname: "/new", addProjectOpen: false })).toBe(
      "new-workspace",
    );
    expect(
      resolveRouteFeatureScreen({
        pathname: "/h/srv/plugin/software-factory/sidebar/factory",
        addProjectOpen: false,
      }),
    ).toBe("new-factory");
    expect(
      resolveRouteFeatureScreen({
        pathname: "/h/srv/workspace/wks_1",
        addProjectOpen: false,
      }),
    ).toBeNull();
    expect(resolveRouteFeatureScreen({ pathname: "/", addProjectOpen: true })).toBe("add-project");
  });

  it("maps workspace tabs to product screens", () => {
    expect(
      resolveWorkspaceTabFeatureScreen({
        tabKind: "plugin",
        pluginPanelId: "factory-floor",
        floorStage: "wiki",
      }),
    ).toBe("wiki");
    expect(
      resolveWorkspaceTabFeatureScreen({
        tabKind: "plugin",
        pluginPanelId: "factory-floor",
      }),
    ).toBe("floor");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "agent" })).toBe("agent");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "terminal" })).toBe("terminal");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "browser" })).toBe("browser");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "files" })).toBe("files");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "working_diff" })).toBe("changes");
    expect(resolveWorkspaceTabFeatureScreen({ tabKind: "pull_request" })).toBe("pull-request");
  });
});
