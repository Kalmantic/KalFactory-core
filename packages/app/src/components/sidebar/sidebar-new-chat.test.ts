import { beforeEach, describe, expect, it, vi } from "vitest";
import { openSidebarNewChat } from "./sidebar-new-chat";

const { push, navigateToWorkspace } = vi.hoisted(() => ({
  push: vi.fn(),
  navigateToWorkspace: vi.fn(),
}));

vi.mock("expo-router", () => ({ router: { push } }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace }));

describe("sidebar new chat", () => {
  beforeEach(() => vi.clearAllMocks());

  it("opens a fresh draft in the selected workspace", () => {
    openSidebarNewChat({ serverId: "host-1", workspaceId: "workspace-1" }, "host-1");
    expect(navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "host-1",
      workspaceId: "workspace-1",
      target: { kind: "draft", draftId: "new" },
    });
    expect(push).not.toHaveBeenCalled();
  });

  it("opens the project chooser on the current host when no workspace is selected", () => {
    openSidebarNewChat(null, "host-1");
    expect(push).toHaveBeenCalledWith("/new?serverId=host-1");
    expect(navigateToWorkspace).not.toHaveBeenCalled();
  });

  it("allows host selection when there is no current host", () => {
    openSidebarNewChat(null, null);
    expect(push).toHaveBeenCalledWith("/new");
    expect(navigateToWorkspace).not.toHaveBeenCalled();
  });
});
